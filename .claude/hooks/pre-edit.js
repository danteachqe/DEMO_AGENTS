#!/usr/bin/env node
'use strict';
// =====================================================================================
// pre-edit.js — the "file-edit guard"
// =====================================================================================
// WHEN IT RUNS
//   BEFORE every Edit / Write / MultiEdit / NotebookEdit that Claude (or a subagent) wants to make
//   (registered in .claude/settings.json under PreToolUse). It sees the file path and the new
//   content, so it can judge the change before it touches the disk.
//
// WHAT IT CAN ANSWER
//   silence = allowed, "ask" = the user must approve, "deny" = blocked with a reason.
//
// WHO GETS WHICH RULES — it depends on who is editing:
//   1. Pipeline agents (test-designer, pom-builder, test-writer, ... — the table in lib/policy.js):
//        - may only write the paths their row allows (e.g. test-writer → tests/*.spec.ts, data/*.json)
//        - may never touch protected files (.claude/, CLAUDE.md, config, package.json, ...)
//        - pom-builder may only ADD to a Page Object; existing members/locators must stay identical
//        - test-writer's test edits pass "anti-cheat" (no fewer assertions/tests, no new .skip,
//          try/catch, ...) and data edits are add-only (existing values can't change)
//        - each agent may always write its own report file runs/<run-id>/<agent>.json
//   2. Any other agent (e.g. Code-reviewer, test-reviewer):
//        - protected files → deny;  src/pages/ → ask (the user sees the diff)
//   3. The main Claude session (you chatting with Claude):
//        - src/pages/ → ask, so selectors never change without your approval (CLAUDE.md §7)
//        - EXCEPT creating a brand-new Page Object file in an interactive session → allowed
//          silently (nothing existing changes; this keeps framework scaffolding smooth)
//   Headless runs (CI / unattended): every "ask" becomes "deny", and the main session also gets
//   the protected-file and anti-cheat rules.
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
