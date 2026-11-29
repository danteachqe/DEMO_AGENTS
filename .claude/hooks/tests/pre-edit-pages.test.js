'use strict';
// src/pages approval rule for the main session. Uses a plain temp repo, so it runs even when the
// framework files (and the typescript package) that pre-edit.test.js needs are absent.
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
