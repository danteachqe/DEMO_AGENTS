'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { runHook, tmpDir, writeFile } = require('./helpers');

const T0 = Date.parse('2026-11-29T10:00:00Z');
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const use = (id, name, input, s) => ({ type: 'assistant', timestamp: iso(s), message: { content: [{ type: 'tool_use', id, name, input }] } });
const res = (id, text, s, isError = false) => ({
  type: 'user', timestamp: iso(s), message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }] },
});

const edit = (root, rel, s) => [use(`e${s}`, 'Edit', { file_path: path.join(root, rel) }, s), res(`e${s}`, 'ok', s + 1)];
const review = (s, type = 'Code-reviewer') => [use(`r${s}`, 'Agent', { subagent_type: type, prompt: 'review' }, s), res(`r${s}`, 'No issues found.', s + 5)];
const pwRun = (s, text = '  2 passed (5.1s)', isError = false) => [
  use(`t${s}`, 'Bash', { command: 'npx playwright test tests/login.spec.ts --reporter=list' }, s), res(`t${s}`, text, s + 5, isError)];

function setup(entries, { subagents = {}, files = {} } = {}) {
  const root = tmpDir('dodproj-');
  const tdir = tmpDir('dodtx-');
  const transcript = path.join(tdir, 'sess.jsonl');
  const flat = entries(root).flat();
  fs.writeFileSync(transcript, flat.map((e) => JSON.stringify(e)).join('\n'));
  for (const [name, list] of Object.entries(subagents)) {
    writeFile(tdir, `sess/subagents/${name}.jsonl`, list(root).flat().map((e) => JSON.stringify(e)).join('\n'));
  }
  for (const [rel, content] of Object.entries(files)) writeFile(root, rel, content);
  return { root, transcript, scratch: tmpDir('dodscratch-') };
}
function stop(env, extra = {}) {
  return runHook('stop-dod.js', {
    hook_event_name: 'Stop', session_id: 's1', prompt_id: 'p1', transcript_path: env.transcript,
    scratchpad_dir: env.scratch, cwd: env.root, stop_hook_active: false, ...extra,
  }, env.root);
}
const isBlocked = (r) => r.code === 0 && r.out && r.out.decision === 'block';
const isAllowed = (r) => r.code === 0 && (!r.out || r.out.decision !== 'block');

test('allows when no framework code changed', () => {
  const r = stop(setup((root) => [use('b1', 'Bash', { command: 'git status' }, 1), res('b1', '', 2), edit(root, 'docs/notes.md', 3)]));
  assert.ok(isAllowed(r), JSON.stringify(r));
  assert.equal(r.out, null);
});

test('blocks a code change with no review and no test results', () => {
  const r = stop(setup((root) => [edit(root, 'src/pages/HomePage.ts', 1)]));
  assert.ok(isBlocked(r));
  assert.match(r.out.reason, /No reviewer verdict/);
  assert.match(r.out.reason, /No Playwright test results/);
  assert.match(r.out.reason, /attempt 1\/3/);
});

test('allows when review and test results follow the last change', () => {
  assert.ok(isAllowed(stop(setup((root) => [edit(root, 'tests/login.spec.ts', 1), review(10), pwRun(20)]))));
  assert.ok(isAllowed(stop(setup((root) => [edit(root, 'data/login.json', 1), review(10, 'reviewer'), pwRun(20, '  1 failed\n  1 passed', true)]))));
  assert.ok(isAllowed(stop(setup((root) => [edit(root, 'src/a.ts', 1), review(10, 'test-reviewer'),
    use('tr', 'Agent', { subagent_type: 'test-runner' }, 20), res('tr', '{"status":"fail"}', 30)]))));
});

test('blocks when the review happened before the last change', () => {
  const r = stop(setup((root) => [review(1), edit(root, 'src/pages/HomePage.ts', 10), pwRun(20)]));
  assert.ok(isBlocked(r));
  assert.match(r.out.reason, /No reviewer verdict/);
  assert.doesNotMatch(r.out.reason, /Playwright/);
});

test('blocks when the test command produced no results', () => {
  const r = stop(setup((root) => [edit(root, 'tests/a.spec.ts', 1), review(10), pwRun(20, "Error: Cannot find module '@playwright/test'", true)]));
  assert.ok(isBlocked(r));
  assert.match(r.out.reason, /No Playwright test results/);
});

test('blocks on leftover heal files even without code changes', () => {
  for (const f of ['_heal_probe.ts', '_heal_snapshot_HomePage.html']) {
    const r = stop(setup(() => [], { files: { [f]: '' } }));
    assert.ok(isBlocked(r), f);
    assert.match(r.out.reason, new RegExp(f.replace('.', '\\.')));
  }
});

test('blocks on fixed delays left in code', () => {
  const r = stop(setup((root) => [edit(root, 'src/pages/HomePage.ts', 1), review(10), pwRun(20)],
    { files: { 'src/pages/HomePage.ts': 'await this.page.waitForTimeout(1000);' } }));
  assert.ok(isBlocked(r));
  assert.match(r.out.reason, /src\/pages\/HomePage\.ts:1 waitForTimeout/);
});

test('counts edits made inside subagents and by shell commands', () => {
  const sub = setup(() => [use('a1', 'Agent', { subagent_type: 'pom-builder' }, 1), res('a1', 'done', 30)],
    { subagents: { 'agent-x': (root) => [edit(root, 'src/pages/LoginPage.ts', 5)] } });
  assert.ok(isBlocked(stop(sub)));
  const shell = setup(() => [use('s1', 'Bash', { command: "echo 'x' > tests/a.spec.ts" }, 1), res('s1', '', 2)]);
  assert.ok(isBlocked(stop(shell)));
  const readOnly = setup(() => [use('s2', 'Bash', { command: 'cat tests/a.spec.ts' }, 1), res('s2', '', 2)]);
  assert.ok(isAllowed(stop(readOnly)));
  const stderrRedirect = setup(() => [use('s3', 'Bash', { command: 'node --test .claude/hooks/tests/*.test.js 2>&1 | tail' }, 1), res('s3', '', 2)]);
  assert.ok(isAllowed(stop(stderrRedirect)));
});

test('a background reviewer launch is not a verdict', () => {
  const r = stop(setup((root) => [edit(root, 'src/a.ts', 1),
    use('bg', 'Agent', { subagent_type: 'Code-reviewer' }, 10), res('bg', 'Async agent launched successfully.', 11), pwRun(20)]));
  assert.ok(isBlocked(r));
  assert.match(r.out.reason, /No reviewer verdict/);
});

test('blocks 3 times per prompt, then lets the stop through with a warning', () => {
  const env = setup((root) => [edit(root, 'src/a.ts', 1)]);
  for (const n of [1, 2, 3]) {
    const r = stop(env, { stop_hook_active: n > 1 });
    assert.ok(isBlocked(r), `attempt ${n}`);
    assert.match(r.out.reason, new RegExp(`attempt ${n}/3`));
  }
  const fourth = stop(env, { stop_hook_active: true });
  assert.ok(isAllowed(fourth));
  assert.match(fourth.out.systemMessage, /^DoD NOT MET/);
  const nextPrompt = stop(env, { prompt_id: 'p2' });
  assert.ok(isBlocked(nextPrompt));
  assert.match(nextPrompt.out.reason, /attempt 1\/3/);
});

test.describe('in a git repo, only files that differ from origin/main count', () => {
  const { tmpRepo } = require('./helpers');
  const repoEnv = () => {
    const r = tmpRepo(['src/a.ts', 'README.md']);
    r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const tdir = tmpDir('dodtx-');
    const transcript = path.join(tdir, 'sess.jsonl');
    const entries = [use('g1', 'Bash', { command: 'git restore --source=HEAD -- src/a.ts' }, 1), res('g1', '', 2)];
    fs.writeFileSync(transcript, entries.map((e) => JSON.stringify(e)).join('\n'));
    return { r, env: { root: r.dir, transcript, scratch: tmpDir('dodscratch-') } };
  };
  test('allows a restore that leaves the tree equal to origin/main', () => {
    const { env } = repoEnv();
    assert.ok(isAllowed(stop(env)));
  });
  test('blocks when a file still differs', () => {
    const { r, env } = repoEnv();
    writeFile(r.dir, 'src/a.ts', 'changed\n');
    assert.ok(isBlocked(stop(env)));
  });
  test('blocks when the change is committed locally but not on origin/main', () => {
    const { r, env } = repoEnv();
    writeFile(r.dir, 'src/a.ts', 'changed\n');
    r.git('commit', '-qam', 'local');
    assert.ok(isBlocked(stop(env)));
  });
  test('blocks on a new untracked file in scope', () => {
    const { r, env } = repoEnv();
    writeFile(r.dir, 'tests/new.spec.ts', 'x\n');
    assert.ok(isBlocked(stop(env)));
  });
});

test('fails closed', () => {
  const env = setup(() => []);
  assert.equal(stop(env, { transcript_path: path.join(env.root, 'missing.jsonl') }).code, 2);
  assert.equal(runHook('stop-dod.js', 'garbage', env.root).code, 2);
});
