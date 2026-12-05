'use strict';
// =====================================================================================
// pipeline/tests/gate.test.js — TESTS FOR pipeline/gate.js (final PR check)
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Proves that the final check lets honest pull requests through and stops the ones that
//   weaken tests or touch protected files.
//
// WHAT IS CHECKED
//   1. A clean pull request → passes (exit 0).
//   2. Removed expects, skip/only tests, deleted spec files → fails (exit 1).
//   3. Changes to protected files → fail, unless --trusted-author is given.
//   4. --json saves the report; if the gate itself breaks it fails closed (exit 2).
// =====================================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { frameworkRepo, writeFile } = require('../../hooks/tests/helpers');

const GATE = path.resolve(__dirname, '..', 'gate.js');
const SPEC = 'tests/book-flight-visa.spec.ts';
const STEP1 = '      await expect(homePage.heading).toHaveText(data.homeHeading);\n';

function prBranch(mutate) {
  const r = frameworkRepo();
  r.git('checkout', '-q', '-b', 'pipeline/run-1');
  mutate(r);
  r.git('add', '-A');
  r.git('commit', '-q', '--allow-empty', '-m', 'pr');
  return r;
}
function gate(r, args = []) {
  const p = spawnSync(process.execPath, [GATE, ...args], { cwd: r.dir, encoding: 'utf8' });
  return { code: p.status, out: p.stdout ? JSON.parse(p.stdout) : null, stderr: p.stderr };
}
const edit = (r, a, b) => writeFile(r.dir, SPEC, r.read(SPEC).replace(a, b));

test('passes clean PRs', () => {
  for (const mutate of [
    (r) => edit(r, STEP1, STEP1 + STEP1),
    (r) => writeFile(r.dir, 'tests/new.spec.ts', "test('n', async () => { expect(n).toBe(1); });"),
    (r) => writeFile(r.dir, 'src/pages/LoginPage.ts', 'export {}'),
  ]) {
    const res = gate(prBranch(mutate));
    assert.equal(res.code, 0, JSON.stringify(res.out && res.out.violations) + res.stderr);
    assert.equal(res.out.status, 'pass');
  }
});

test('fails on assertion drops, skipped/only tests, deleted specs', () => {
  for (const [mutate, want] of [
    [(r) => edit(r, STEP1, ''), /assertions/],
    [(r) => edit(r, "test('books", "test.skip('books"), /skip/],
    [(r) => edit(r, "test('books", "test.only('books"), /only/],
    [(r) => fs.rmSync(path.join(r.dir, SPEC)), /test count dropped/],
  ]) {
    const res = gate(prBranch(mutate));
    assert.equal(res.code, 1);
    assert.match(JSON.stringify(res.out.violations), want);
  }
});

test('protected paths need --trusted-author', () => {
  const r = prBranch((x) => writeFile(x.dir, '.claude/settings.json', '{}'));
  assert.equal(gate(r).code, 1);
  assert.equal(gate(r, ['--trusted-author']).code, 0);
});

test('writes --json output and fails closed on errors', () => {
  const r = prBranch((x) => edit(x, STEP1, STEP1 + STEP1));
  const out = path.join(r.dir, 'gate.json');
  gate(r, ['--json', out]);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).status, 'pass');
  assert.equal(gate(r, ['--base', 'no-such-ref']).code, 2);
});
