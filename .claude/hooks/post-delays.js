#!/usr/bin/env node
'use strict';
// PostToolUse hook for Edit/Write/MultiEdit on tests/ and src/.
// Flags waitForTimeout, setTimeout, sleep, pace() and timers/promises, and feeds the finding back
// to the agent ("decision": "block" adds the reason after the tool output; the edit has already happened).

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
