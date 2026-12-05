'use strict';
// =====================================================================================
// tests/settings.test.js — TESTS FOR .claude/settings.json (hook wiring)
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Proves that the hooks are actually connected: a guard that exists but is not wired up
//   protects nothing.
//
// WHAT IS CHECKED
//   1. Every hook listed in settings.json points to a script that exists.
//   2. The before/after-tool hooks block if they crash (fail closed) and cover the right tools.
//   3. The hook command works through Git Bash even when the project path contains spaces.
//   4. The permissions.deny list repeats the dangerous git commands for Bash AND PowerShell.
// =====================================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { HOOKS, tmpDir, writeFile } = require('./helpers');

const PROJECT = path.resolve(HOOKS, '..', '..');
const settings = JSON.parse(fs.readFileSync(path.join(PROJECT, '.claude', 'settings.json'), 'utf8'));
const handlers = (event) => (settings.hooks[event] || []).flatMap((g) => g.hooks.map((h) => ({ ...h, matcher: g.matcher })));

test('every hook points to an existing script', () => {
  for (const event of Object.keys(settings.hooks)) {
    for (const h of handlers(event)) {
      const m = h.command.match(/\$\{CLAUDE_PROJECT_DIR\}\/(\S+?\.js)/);
      assert.ok(m, `${event}: ${h.command}`);
      assert.ok(fs.existsSync(path.join(PROJECT, m[1])), `${event}: missing ${m[1]}`);
    }
  }
});

test('tool hooks fail closed and cover the right tools', () => {
  for (const event of ['PreToolUse', 'PostToolUse']) {
    for (const h of handlers(event)) assert.equal(h.onFailure, 'block', `${event} ${h.command}`);
  }
  const matchers = handlers('PreToolUse').map((h) => h.matcher);
  assert.ok(matchers.includes('Bash|PowerShell'));
  assert.ok(matchers.includes('Edit|Write|MultiEdit|NotebookEdit'));
  assert.equal(handlers('Stop').length, 1);
});

test('hook command runs through bash with a project path containing spaces', () => {
  const which = spawnSync('bash', ['-c', 'exit 0']);
  if (which.error) return; // no bash on this machine; Claude Code would use PowerShell
  const root = path.join(tmpDir(), 'with space');
  fs.cpSync(path.join(PROJECT, '.claude', 'hooks'), path.join(root, '.claude', 'hooks'), { recursive: true });
  writeFile(root, 'src/pages/HomePage.ts');
  const cmd = handlers('PreToolUse').find((h) => h.command.includes('pre-edit.js')).command;
  const r = spawnSync('bash', ['-c', cmd], {
    input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: path.join(root, 'src', 'pages', 'HomePage.ts') } }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'ask');
});

test('deny rules mirror the dangerous git commands for Bash and PowerShell', () => {
  const deny = settings.permissions.deny;
  for (const tool of ['Bash', 'PowerShell']) {
    for (const rule of ['git push * main', 'git push *:main*', 'git push --force*', 'git push * --force*', 'git push -f*',
      'git push * +*', 'git commit --no-verify*', 'git commit * --no-verify*', 'git push * --no-verify*', 'git -c core.hooksPath*']) {
      assert.ok(deny.includes(`${tool}(${rule})`), `missing ${tool}(${rule})`);
    }
  }
});
