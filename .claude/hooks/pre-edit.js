#!/usr/bin/env node
'use strict';
// =====================================================================================
// pre-edit.js — FILE-EDIT GUARD: "selectors need your OK, settings are off-limits to agents"
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Before any file is edited, it asks you before a selector in src/pages/ changes, keeps
//   subagents away from the framework's settings, and keeps each pipeline agent inside its own files.
//
// WHEN IT RUNS
//   BEFORE every Edit / Write / MultiEdit / NotebookEdit (settings.json → PreToolUse). It sees the
//   file path and replays the edit in memory, so it judges the file AFTER the change before it is
//   written. Output: silence (= allowed), "ask" (= the user must approve), "deny" (= blocked).
//
// PROTECTED FILES (lib/policy.js → PROTECTED; case-insensitive, Windows path tricks normalised)
//   .claude/  .github/  .git/  .husky/  .vscode/  codex/  config/  CLAUDE.md  playwright.config.*
//   package.json  package-lock.json  tsconfig*.json  .gitignore  .gitattributes  .env*  .npmrc
//
// THE RULES — they depend on WHO is editing
//
//   A. Main session (you chatting with Claude, interactive)
//     A1  Edit/Write of an existing file in src/pages/ (selectors, CLAUDE.md §7)      → ASK
//     A2  Write of a NEW file in src/pages/ (file does not exist yet)                  → allowed
//         (a dangling symlink counts as existing, so it still gets ASK)
//     A3  Everything else, including files outside the project                         → allowed
//
//   B. Main session in a headless run (permission_mode "dontAsk" or PIPELINE_HEADLESS=1)
//     B1  Protected file                                                               → DENY
//     B2  tests/**/*.spec|test.ts fails anti-cheat (see below)                        → DENY
//     B3  data/**/*.json changes an existing value (add-only)                          → DENY
//     B4  Any change in src/pages/, also new files (A1's ASK becomes DENY)             → DENY
//     B5  File outside the project                                                     → DENY
//
//   C. Other subagents (code-reviewer, test-reviewer, ...)
//     C1  Protected file                                                               → DENY
//     C2  File in src/pages/                                                           → ASK
//     C3  File outside the project                                                     → DENY
//     C4  Any edit in a headless run                                                   → DENY
//
//   D. Pipeline agents (lib/policy.js → AGENTS)
//     D1  Only the paths in the agent's row; protected files, "..", outside project    → DENY
//           test-designer → specs/*.md
//           pom-builder   → src/pages/*.ts, src/components/*.ts
//           test-writer   → tests/*.spec.ts, data/*.json
//           selector-healer, test-runner, reviewer → nothing
//     D2  Each agent may always write its own report runs/<run-id>/<agent>.json         → allowed
//     D3  pom-builder: add-only — existing class members/locators must stay identical   → DENY
//     D4  test-writer: anti-cheat on tests, add-only on data                           → DENY
//     D5  NotebookEdit                                                                 → DENY
//
//   Anti-cheat (lib/ast.js): a test file may not lose or rename tests, may not lose assertions,
//   no test may end up with zero real assertions, and it may not gain skip / only / fixme /
//   try-catch or similar constructs that hide failures.
//
// IMPORTANT: this hook is early feedback only. In the unattended pipeline the real authority is
// .claude/pipeline/lib/scope.js, which checks the files on disk after each step and reverts.
// =====================================================================================

const fs = require('fs');
const path = require('path');
const { run, projectDir, relPath, preToolDecision } = require('./lib/common');
const { policyFor, writeViolation, isProtected, isHeadless, isTestFile, isDataFile, normalizeRel } = require('./lib/policy');
const { proposedContent } = require('./lib/edits');
const { compareTests, addOnlyViolations, jsonAddOnlyViolations } = require('./lib/ast');

// True for any file under src/pages/ (case-insensitive, Windows path tricks normalised).
const isPages = (rel) => /^src\/pages\//.test(normalizeRel(rel));
// True if anything exists at that path, including a broken symlink (so it can't count as "new").
const pathExists = (abs) => {
  try { fs.lstatSync(abs); return true; } catch { return fs.existsSync(abs); }
};

/**
 * Content rules: compares the file BEFORE and AFTER the proposed edit and returns a list of
 * problems (empty list = fine). Which checks run depends on the agent's policy flags.
 */
function contentViolations(policy, rel, before, after) {
  if (after === null) return ['content of this edit cannot be checked'];
  if (policy.addOnly && before) {
    const v = addOnlyViolations(before, after, rel);
    if (v.length) {
      return [`${v.join('; ')}. Existing members (including locators) may not be edited directly: add the change to ` +
        '"locator_changes" in your runs JSON; the runner applies it only if the probe finds exactly 1 match and the test passes.'];
    }
  }
  if (policy.antiCheat && isTestFile(rel)) {
    const v = compareTests(before, after, rel);
    if (v.length) return [`anti-cheat: ${v.join('; ')}`];
  }
  if (policy.dataAddOnly && isDataFile(rel)) {
    const v = jsonAddOnlyViolations(before, after, rel);
    if (v.length) return [`data is add-only: ${v.join('; ')}`];
  }
  return [];
}

run((input) => {
  const ti = input.tool_input || {};
  const file = ti.file_path || ti.notebook_path || ti.path;
  if (!file) throw new Error(`no file path in tool_input for ${input.tool_name}`);
  const root = projectDir(input);
  const rel = relPath(root, file);
  const agent = input.agent_type || null;
  const policy = policyFor(agent);
  const headless = isHeadless(input);
  const who = agent ? `agent "${agent}"` : 'main session';
  const deny = (msg) => preToolDecision('deny', [`${who}: ${msg}`]);
  const ask = (msg) => (headless
    ? preToolDecision('deny', [`${who}: ${msg} (headless run: approval impossible, denied)`])
    : preToolDecision('ask', [`${who}: ${msg}`]));
  const content = () => proposedContent(input.tool_name, ti, path.resolve(root, rel));

  // Files outside the project: agents and headless runs may not write there; the main session may.
  if (!rel) return headless || policy ? deny(`writing outside the project is not allowed (${file})`) : null;

  // Case 1: a known pipeline agent → its row in lib/policy.js decides.
  if (policy && !policy.unknown) {
    if (new RegExp(`^runs/[\\w.-]+/${agent}\\.json$`).test(rel)) return null;
    const v = writeViolation(agent, rel);
    if (v) return deny(v);
    if (input.tool_name === 'NotebookEdit') return deny('NotebookEdit is not allowed for pipeline agents');
    const { before, after } = content();
    const cv = contentViolations(policy, rel, before, after);
    return cv.length ? deny(cv.join(' ')) : null;
  }

  // Case 2: any other agent (reviewers etc.).
  if (policy && policy.unknown) {
    if (headless) return deny('unknown agents may not change files in headless runs');
    if (isProtected(rel)) return deny(`${rel} is protected; agents may not change it`);
    if (isPages(rel)) return ask(`change to ${rel} (selectors) needs explicit user approval (CLAUDE.md §7)`);
    return null;
  }

  // Main session.
  if (headless) {
    if (isProtected(rel)) return deny(`${rel} is protected in headless runs`);
    if (isTestFile(rel) || isDataFile(rel)) {
      const { before, after } = content();
      const cv = contentViolations({ antiCheat: true, dataAddOnly: true }, rel, before, after);
      if (cv.length) return deny(cv.join(' '));
    }
  }
  if (isPages(rel)) {
    // Interactive only: creating a new Page Object changes no existing selector (e.g. scaffolding a
    // framework). lstat also counts a dangling symlink as existing, so its target can't be created silently.
    if (!headless && input.tool_name === 'Write' && !pathExists(path.resolve(root, rel))) return null;
    return ask(`${input.tool_name} on ${rel}: selector changes need explicit user approval (CLAUDE.md §7)`);
  }
  return null;
});
