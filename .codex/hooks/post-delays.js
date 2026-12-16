#!/usr/bin/env node
'use strict';
// =====================================================================================
// post-delays.js — NO FIXED WAITS: "tests wait for things, never for a number of seconds"
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   After every edit, if the file now contains a fixed wait like waitForTimeout(2000), Codex is
//   told to remove it and use a real wait (waitFor* / expect) instead.
//
// WHEN IT RUNS
//   AFTER every Edit / Write / MultiEdit (hooks.json → PostToolUse).
//   The edit is already saved; this hook cannot undo it.
//
// THE RULE — no fixed delays in test or framework code
//   Scope:   code files (lib/common.js → CODE_EXT) under src/ or tests/. Other files are ignored.
//   Flagged: waitForTimeout(   setTimeout(   sleep(   pace(
//            an import of 'timers/promises' or 'node:timers/promises'
//            (comment-only lines are ignored)
//   Result:  if any are found in the edited file, Codex gets a message listing each hit as
//            file:line and must remove them
//            in its next step (use waitFor* / web-first assertions; demo pacing = slowMo via
//            STEP_DELAY in playwright.config.ts). If none are found, the hook stays silent.
//   Backstop: stop-dod.js repeats this scan before Codex may finish its reply.
//
// WHY
//   Fixed sleeps make tests slow and flaky. Playwright already waits automatically.
//   (Technically "decision: block" here does not block anything; it just puts the message in
//   front of Codex right after the tool result.)
// =====================================================================================

const fs = require('fs');
const path = require('path');
const { run, projectDir, relPath, findDelays, inDelayScope, DELAY_RULE } = require('./lib/common');

run((input) => {
  const ti = input.tool_input || {};
  const files = [];
  if (input.tool_name === 'apply_patch') {
    for (const line of String(ti.command || '').split(/\r?\n/)) {
      const m = line.match(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/);
      if (m) files.push(m[1].trim());
    }
  } else files.push(ti.file_path || ti.notebook_path);
  if (!files.filter(Boolean).length) throw new Error(`no file path in tool_input for ${input.tool_name}`);
  const root = projectDir(input);
  const found = [];
  for (const file of [...new Set(files.filter(Boolean))]) {
    const rel = relPath(root, file);
    if (!inDelayScope(rel)) continue;
    const abs = path.resolve(root, rel);
    if (!fs.existsSync(abs)) continue;
    findDelays(fs.readFileSync(abs, 'utf8')).forEach((h) => found.push({ rel, ...h }));
  }
  if (!found.length) return null;
  const reason = `Fixed delay(s) found:\n` +
    found.map((h) => `  - ${h.rel}:${h.line}: ${h.label}: ${h.text}`).join('\n') +
    `\n${DELAY_RULE} Remove them before continuing.`;
  return {
    decision: 'block',
    reason,
    hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: reason },
  };
});
