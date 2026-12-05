#!/usr/bin/env node
'use strict';
// =====================================================================================
// post-delays.js — NO FIXED WAITS: "tests wait for things, never for a number of seconds"
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   After every edit, if the file now contains a fixed wait like waitForTimeout(2000), Claude is
//   told to remove it and use a real wait (waitFor* / expect) instead.
//
// WHEN IT RUNS
//   AFTER every Edit / Write / MultiEdit (settings.json → PostToolUse).
//   The edit is already saved; this hook cannot undo it.
//
// THE RULE — no fixed delays in test or framework code
//   Scope:   code files (lib/common.js → CODE_EXT) under src/ or tests/. Other files are ignored.
//   Flagged: waitForTimeout(   setTimeout(   sleep(   pace(
//            an import of 'timers/promises' or 'node:timers/promises'
//            (comment-only lines are ignored)
//   Result:  if any are found in the edited file, Claude gets a message listing each hit as
//            file:line and must remove them
//            in its next step (use waitFor* / web-first assertions; demo pacing = slowMo via
//            STEP_DELAY in playwright.config.ts). If none are found, the hook stays silent.
//   Backstop: stop-dod.js repeats this scan before Claude may finish its reply.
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
