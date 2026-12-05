'use strict';
// =====================================================================================
// tests/stop-dod.test.js — TESTS FOR stop-dod.js (Definition of Done)
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Proves that Claude cannot finish while leaving heal files or fixed waits behind, and is
//   never blocked for anything else.
//
// WHAT IS CHECKED
//   1. A clean project → Claude may stop (no review or test run is required by this hook).
//   2. Leftover _heal_probe.ts / _heal_snapshot*.html → blocked.
//   3. Fixed waits in src/ or tests/ → blocked; comments and other folders are ignored.
//   4. Blocks at most 3 times per prompt, then lets Claude stop with a warning.
//   5. Bad input → fails closed.
// =====================================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const { runHook, tmpDir, writeFile } = require('./helpers');

function project(files = {}) {
  const root = tmpDir('dodproj-');
  for (const [rel, content] of Object.entries(files)) writeFile(root, rel, content);
  return { root, scratch: tmpDir('dodscratch-') };
}
function stop(env, extra = {}) {
  return runHook('stop-dod.js', {
    hook_event_name: 'Stop', session_id: 's1', prompt_id: 'p1', scratchpad_dir: env.scratch,
    cwd: env.root, stop_hook_active: false, ...extra,
  }, env.root);
}
const isBlocked = (r) => r.code === 0 && r.out && r.out.decision === 'block';

test('allows a clean project, including code edits without a review or test run', () => {
  const r = stop(project({ 'src/pages/HomePage.ts': 'export class HomePage {}', 'tests/a.spec.ts': 'await expect(page).toHaveURL(/x/);' }));
  assert.equal(r.code, 0);
  assert.equal(r.out, null);
});

test('blocks on leftover heal files', () => {
  for (const f of ['_heal_probe.ts', '_heal_snapshot_HomePage.html']) {
    const r = stop(project({ [f]: '' }));
    assert.ok(isBlocked(r), f);
    assert.match(r.out.reason, new RegExp(f.replace('.', '\\.')));
  }
});

test('blocks on fixed delays in src/ or tests/, ignores comments and other folders', () => {
  const r = stop(project({ 'src/pages/HomePage.ts': 'await this.page.waitForTimeout(1000);' }));
  assert.ok(isBlocked(r));
  assert.match(r.out.reason, /src\/pages\/HomePage\.ts:1 waitForTimeout/);
  assert.ok(isBlocked(stop(project({ 'tests/a.spec.ts': 'await sleep(500);' }))));
  assert.equal(stop(project({ 'tests/a.spec.ts': '// waitForTimeout(1000) is banned' })).out, null);
  assert.equal(stop(project({ 'scripts/x.js': 'setTimeout(f, 10);' })).out, null);
});

test('blocks 3 times per prompt, then lets the stop through with a warning', () => {
  const env = project({ '_heal_probe.ts': '' });
  for (const n of [1, 2, 3]) {
    const r = stop(env, { stop_hook_active: n > 1 });
    assert.ok(isBlocked(r), `attempt ${n}`);
    assert.match(r.out.reason, new RegExp(`attempt ${n}/3`));
  }
  const fourth = stop(env, { stop_hook_active: true });
  assert.equal(fourth.code, 0);
  assert.match(fourth.out.systemMessage, /^DoD NOT MET/);
  const nextPrompt = stop(env, { prompt_id: 'p2' });
  assert.ok(isBlocked(nextPrompt));
  assert.match(nextPrompt.out.reason, /attempt 1\/3/);
});

test('fails closed on bad input', () => {
  assert.equal(runHook('stop-dod.js', 'garbage', project().root).code, 2);
});
