'use strict';
// =====================================================================================
// tests/settings.test.js — TESTS FOR .codex/hooks.json (hook wiring) and .codex/rules/
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Proves that the hooks are actually connected: a guard that exists but is not wired up
//   protects nothing.
//
// WHAT IS CHECKED (same checks as .claude/hooks/tests/settings.test.js, in Codex terms)
//   1. Every hook listed in hooks.json points to a script that exists (Codex has no
//      CODEX_PROJECT_DIR: the command finds the project with `git rev-parse --show-toplevel`).
//   2. The before/after-tool hooks block if they crash (fail closed: Codex has no "onFailure",
//      so a crash must exit 2) and cover the right tools (Codex: Bash, apply_patch|Edit|Write).
//   3. The hook command works through Git Bash even when the project path contains spaces.
//   4. The dangerous git commands are forbidden by .codex/rules/git-safety.rules (Codex's
//      equivalent of permissions.deny); every rule's match / not_match examples hold, as Codex
//      checks when it loads the file.
// =====================================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { HOOKS, tmpDir, writeFile } = require('./helpers');

const PROJECT = path.resolve(HOOKS, '..', '..');
const settings = JSON.parse(fs.readFileSync(path.join(PROJECT, '.codex', 'hooks.json'), 'utf8'));
const handlers = (event) => (settings.hooks[event] || []).flatMap((g) => g.hooks.map((h) => ({ ...h, matcher: g.matcher })));
const ROOT_CMD = '$(git rev-parse --show-toplevel)';
const scriptOf = (h) => {
  const i = h.command.indexOf(`${ROOT_CMD}/`);
  const m = i >= 0 && h.command.slice(i + ROOT_CMD.length + 1).match(/^(\S+?\.js)/);
  return m ? m[1] : null;
};

test('every hook points to an existing script', () => {
  for (const event of Object.keys(settings.hooks)) {
    for (const h of handlers(event)) {
      const rel = scriptOf(h);
      assert.ok(rel, `${event}: ${h.command}`);
      assert.ok(fs.existsSync(path.join(PROJECT, rel)), `${event}: missing ${rel}`);
    }
  }
});

test('tool hooks fail closed and cover the right tools', () => {
  for (const event of ['PreToolUse', 'PostToolUse']) {
    for (const h of handlers(event)) {
      const r = spawnSync(process.execPath, [path.join(PROJECT, scriptOf(h))], { input: 'not json', encoding: 'utf8' });
      assert.equal(r.status, 2, `${event} ${h.command} must exit 2 on a crash`);
    }
  }
  const matchers = handlers('PreToolUse').map((h) => h.matcher);
  assert.ok(matchers.includes('Bash'));
  assert.ok(matchers.includes('apply_patch|Edit|Write'));
  assert.ok(handlers('PostToolUse').some((h) => h.matcher === 'apply_patch|Edit|Write'));
  assert.equal(handlers('Stop').length, 1);
});

test('hook command runs through bash with a project path containing spaces', () => {
  const which = spawnSync('bash', ['-c', 'exit 0']);
  if (which.error) return; // no bash on this machine; Codex would use PowerShell
  const root = path.join(tmpDir(), 'with space');
  fs.cpSync(path.join(PROJECT, '.codex', 'hooks'), path.join(root, '.codex', 'hooks'), { recursive: true });
  writeFile(root, 'src/pages/HomePage.ts');
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
  const cmd = handlers('PreToolUse').find((h) => h.command.includes('pre-edit.js')).command;
  const r = spawnSync('bash', ['-c', cmd], {
    cwd: root,
    input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: path.join(root, 'src', 'pages', 'HomePage.ts') } }),
    env: { ...process.env, CODEX_PROJECT_DIR: root },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'ask');
});

// ---- .codex/rules/git-safety.rules: a small reader for the prefix_rule(...) blocks it uses ----
const RULES = path.join(PROJECT, '.codex', 'rules', 'git-safety.rules');
const field = (block, name) => {
  const m = block.match(new RegExp(`\\b${name}\\s*=\\s*(\\[[\\s\\S]*?\\]|"[^"]*")\\s*,\\s*\\n`));
  return m ? JSON.parse(m[1]) : undefined;
};
const rules = fs.readFileSync(RULES, 'utf8').replace(/^\s*#.*$/gm, '').split(/\bprefix_rule\s*\(/).slice(1)
  .map((b) => ({ pattern: field(b, 'pattern'), decision: field(b, 'decision'), match: field(b, 'match') || [], notMatch: field(b, 'not_match') || [] }));
const matches = (pattern, cmd) => {
  const tokens = cmd.trim().split(/\s+/);
  return tokens.length >= pattern.length && pattern.every((p, i) => (Array.isArray(p) ? p.includes(tokens[i]) : p === tokens[i]));
};
const forbidden = (cmd) => rules.some((r) => r.decision === 'forbidden' && matches(r.pattern, cmd));

test('deny rules mirror the dangerous git commands for Bash and PowerShell', () => {
  assert.ok(rules.length > 0, 'no prefix_rule in git-safety.rules');
  for (const r of rules) {
    assert.ok(Array.isArray(r.pattern) && r.pattern.length, `bad pattern ${JSON.stringify(r.pattern)}`);
    for (const c of r.match) assert.ok(matches(r.pattern, c), `match example not matched: ${c}`);
    for (const c of r.notMatch) assert.ok(!matches(r.pattern, c), `not_match example matched: ${c}`);
  }
  // one example per entry of .claude/settings.json permissions.deny that a prefix rule can express
  for (const cmd of ['git push origin main', 'git push origin main --tags', 'git push origin HEAD:main',
    'git push --force', 'git push origin --force', 'git push -f', 'git push origin -f',
    'git commit --no-verify -m x', 'git push origin --no-verify', 'git push --no-verify', 'git commit -n -m x']) {
    assert.ok(forbidden(cmd), `not forbidden: ${cmd}`);
  }
  for (const cmd of ['git push -u origin feature/x', 'git commit -m x', 'git push origin heal/main-page']) {
    assert.ok(!forbidden(cmd), `wrongly forbidden: ${cmd}`);
  }
});
