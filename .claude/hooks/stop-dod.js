#!/usr/bin/env node
'use strict';
// =====================================================================================
// stop-dod.js — DEFINITION OF DONE: "don't say you're finished while leaving a mess"
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Before Claude ends its reply, it checks that no temporary heal files are left behind and no
//   fixed waits remain in the code; if there are, Claude must clean up first.
//
// WHEN IT RUNS
//   Every time Claude is about to finish its reply and hand control back to you
//   (settings.json → Stop).
//
// THE RULES — checked only ON DISK, so it never guesses
//   R1  No temporary heal files in the project root: _heal_probe.ts, _heal_snapshot*.html
//       → delete them.
//   R2  No fixed delays in code under src/ or tests/: waitForTimeout(, setTimeout(, sleep(,
//       pace(, timers/promises imports (same scan as post-delays.js) → replace with waitFor* /
//       web-first assertions.
//   Result: all good → silent, Claude stops. Otherwise the stop is BLOCKED and Claude gets the list.
//   After 3 blocks in a row for the same prompt, the stop is allowed with a "DoD NOT MET" warning.
//
// WHAT IT DOES NOT CHECK
//   Whether the reviewer agent ran or whether the tests ran. Those are CLAUDE.md rules
//   (§5 and §9); tests are run by hand until CI exists. Checking them here meant reading
//   the session log, which caused false blocks.
//
// IF SOMETHING IS WRONG
//   It "blocks" the stop: Claude may not finish yet and gets the list of problems to fix.
//   Safety valve: after MAX_BLOCKS (3) blocks in a row for the same prompt it lets Claude stop
//   with a visible "DoD NOT MET" warning, so an impossible requirement can't loop forever.
// =====================================================================================

const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, projectDir, relPath, findDelays, inDelayScope, walkFiles } = require('./lib/common');

const MAX_BLOCKS = 3;
const HEAL_FILE = /^(_heal_probe\.ts|_heal_snapshot.*\.html)$/;

/** Runs the checks; returns the list of problems (empty = done). */
function checkDoD(root) {
  const missing = [];

  const leftovers = fs.readdirSync(root).filter((f) => HEAL_FILE.test(f));
  if (leftovers.length) missing.push(`Temporary heal files left behind: ${leftovers.join(', ')}. Delete them.`);

  const delays = [];
  for (const f of [...walkFiles(path.join(root, 'src')), ...walkFiles(path.join(root, 'tests'))]) {
    const rel = relPath(root, f);
    if (!inDelayScope(rel)) continue;
    findDelays(fs.readFileSync(f, 'utf8')).forEach((h) => delays.push(`${rel}:${h.line} ${h.label}`));
  }
  if (delays.length) missing.push(`Fixed delays remain (use waitFor* / web-first assertions):\n    ${delays.join('\n    ')}`);

  return missing;
}

/** Small temp file that remembers how many times in a row this prompt was blocked. */
function stateFile(input) {
  const dir = input.scratchpad_dir && fs.existsSync(input.scratchpad_dir) ? input.scratchpad_dir : os.tmpdir();
  return path.join(dir, `dod-stop-${String(input.session_id || 'nosession').replace(/[^\w-]/g, '')}.json`);
}

// ---- Main: all good → stay silent (Claude stops). Something wrong → block, up to MAX_BLOCKS. ----
run((input) => {
  const missing = checkDoD(projectDir(input));
  const sf = stateFile(input);
  if (!missing.length) {
    fs.rmSync(sf, { force: true });
    return null;
  }

  let state = {};
  try { state = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch { state = {}; }
  const samePrompt = input.prompt_id ? state.promptId === input.prompt_id : !!input.stop_hook_active;
  const count = (samePrompt ? state.count || 0 : 0) + 1;
  fs.writeFileSync(sf, JSON.stringify({ promptId: input.prompt_id || null, count }));

  const list = missing.map((m) => `  - ${m}`).join('\n');
  if (count > MAX_BLOCKS) {
    return { systemMessage: `DoD NOT MET (stop allowed after ${MAX_BLOCKS} blocked attempts):\n${list}` };
  }
  return {
    decision: 'block',
    reason: `Definition of Done not met (CLAUDE.md §9), attempt ${count}/${MAX_BLOCKS}:\n${list}\n` +
      'Fix these, or if one cannot be done, say exactly why in your final message.',
  };
});
