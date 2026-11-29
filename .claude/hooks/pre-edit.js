#!/usr/bin/env node
'use strict';
// PreToolUse hook for Edit/Write/MultiEdit/NotebookEdit. Early feedback only: the runner's scope
// check after each step is the authority.
//
// Pipeline agents (agent_type in lib/policy.js): writes limited to the agent's paths; protected
//   paths denied; pom-builder is add-only (existing members, including locators, unchanged);
//   test-writer edits pass anti-cheat and data add-only. Each agent may write its own
//   runs/<run-id>/<agent>.json.
// Other agents: protected paths denied; src/pages → ask (deny when headless).
// Main session: src/pages → ask (deny when headless), except an interactive Write creating a new
//   file there (no existing selector changes); headless also gets protection + anti-cheat.

const fs = require('fs');
const path = require('path');
const { run, projectDir, relPath, preToolDecision } = require('./lib/common');
const { policyFor, writeViolation, isProtected, isHeadless, isTestFile, isDataFile, normalizeRel } = require('./lib/policy');
const { proposedContent } = require('./lib/edits');
const { compareTests, addOnlyViolations, jsonAddOnlyViolations } = require('./lib/ast');

const isPages = (rel) => /^src\/pages\//.test(normalizeRel(rel));
const pathExists = (abs) => {
  try { fs.lstatSync(abs); return true; } catch { return fs.existsSync(abs); }
};

/** Content rules for a proposed change; returns violation messages. */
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

  if (!rel) return headless || policy ? deny(`writing outside the project is not allowed (${file})`) : null;

  if (policy && !policy.unknown) {
    if (new RegExp(`^runs/[\\w.-]+/${agent}\\.json$`).test(rel)) return null;
    const v = writeViolation(agent, rel);
    if (v) return deny(v);
    if (input.tool_name === 'NotebookEdit') return deny('NotebookEdit is not allowed for pipeline agents');
    const { before, after } = content();
    const cv = contentViolations(policy, rel, before, after);
    return cv.length ? deny(cv.join(' ')) : null;
  }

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
