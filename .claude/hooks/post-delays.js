#!/usr/bin/env node
'use strict';
// =====================================================================================
// post-delays.js — the "no fixed waits" checker
// =====================================================================================
// WHEN IT RUNS
//   AFTER every Edit / Write / MultiEdit (registered under PostToolUse in .claude/settings.json).
//   The edit has already been saved; this hook cannot undo it.
//
// WHAT IT DOES
//   If the edited file is code under tests/ or src/, it scans it for fixed delays:
//   waitForTimeout(), setTimeout(), sleep(), pace(), or an import of timers/promises.
//   If it finds any, it sends Claude a message listing file:line and the rule
//   ("use waitFor* / web-first assertions; demo pacing is slowMo via STEP_DELAY"),
//   so Claude removes them in its next step. Otherwise it stays silent.
//
// WHY
//   Fixed sleeps make tests slow and flaky. Playwright already waits automatically.
//   (Technically "decision: block" here does not block anything; it just puts the message in
//   front of Claude right after the tool result.)
// =====================================================================================

const fs = require('fs');
const path = require('path');
const { run, projectDir, relPath, findDelays, inDelayScope, DELAY_RULE } = require('./lib/common');

run((input) => {
  const ti = input.tool_input || {};
  const file = ti.file_path || ti.notebook_path;
  if (!file) throw new Error(`no file path in tool_input for ${input.tool_name}`);
  const root = projectDir(input);
  const rel = relPath(root, file);
  if (!inDelayScope(rel)) return null;

  const abs = path.resolve(root, rel);
  if (!fs.existsSync(abs)) return null; // file was removed by the edit
  const hits = findDelays(fs.readFileSync(abs, 'utf8'));
  if (!hits.length) return null;

  const reason = `Fixed delay(s) found in ${rel}:\n` +
    hits.map((h) => `  - ${rel}:${h.line}: ${h.label}: ${h.text}`).join('\n') +
    `\n${DELAY_RULE} Remove them before continuing.`;
  return {
    decision: 'block',
    reason,
    hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: reason },
  };
});
