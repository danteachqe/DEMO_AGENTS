'use strict';
// =====================================================================================
// tests/pre-edit-pages.test.js — TESTS FOR the src/pages approval rule
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Proves that, in a normal session, creating a NEW Page Object needs no approval, but changing
//   an existing one always asks you.
//
// WHAT IS CHECKED
//   1. Write of a new file in src/pages → allowed; Edit/Write of an existing one → asks.
//   2. A broken symlink in src/pages counts as an existing file → asks.
// Uses a plain temp repo, so it runs even without the framework files or typescript package.
// =====================================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { runHook, decision, reasonOf, tmpRepo } = require('./helpers');

function call(dir, tool, toolInput, { agent, mode = 'default' } = {}) {
  const input = { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput, cwd: dir, permission_mode: mode };
  if (agent) input.agent_type = agent;
  return runHook('pre-edit.js', input, dir);
}
function expectD(res, want, label) {
  assert.equal(decision(res), want, `${label}\n${reasonOf(res)}${res.stderr}`);
}

test('main session: creating a new page needs no approval; changing an existing one asks', () => {
  const { dir } = tmpRepo();
  const P = (rel) => path.join(dir, rel);
  expectD(call(dir, 'Write', { file_path: P('src/pages/LoginPage.ts'), content: 'export class LoginPage {}' }), 'none', 'new page');
  expectD(call(dir, 'Write', { file_path: P('src/pages/HomePage.ts'), content: 'x' }), 'ask', 'overwrite existing page');
  expectD(call(dir, 'Edit', { file_path: P('src/pages/HomePage.ts'), old_string: 'a', new_string: 'b' }), 'ask', 'edit existing page');
  expectD(call(dir, 'Write', { file_path: P('src/pages/NewPage.ts'), content: 'x' }, { agent: 'Code-reviewer' }), 'ask', 'other agent, new page');
  expectD(call(dir, 'Write', { file_path: P('src/pages/HomePage.ts'), content: 'x' }, { mode: 'dontAsk' }), 'deny', 'headless overwrite');
  expectD(call(dir, 'Write', { file_path: P('src/pages/LoginPage.ts'), content: 'x' }, { mode: 'dontAsk' }), 'deny', 'headless new page');
});

test('a dangling symlink in src/pages counts as existing', (t) => {
  const { dir } = tmpRepo();
  try {
    fs.symlinkSync(path.join(dir, 'outside-target.ts'), path.join(dir, 'src/pages/Link.ts'));
  } catch {
    t.skip('symlinks need extra rights on this machine');
    return;
  }
  expectD(call(dir, 'Write', { file_path: path.join(dir, 'src/pages/Link.ts'), content: 'x' }), 'ask', 'dangling link');
});
