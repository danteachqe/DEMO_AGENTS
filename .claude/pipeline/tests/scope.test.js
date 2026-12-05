'use strict';
// =====================================================================================
// pipeline/tests/scope.test.js — TESTS FOR pipeline/lib/scope.js (the referee)
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Proves that an agent step that breaks a rule is undone completely, and an honest step is kept.
//
// WHAT IS CHECKED
//   1. A step that follows the rules → passes and its changes stay.
//   2. Generated folders (runs/, test-results/, node_modules/) do not count as changes.
//   3. One bad file → the WHOLE step is undone, including the files that were allowed.
//   4. Also caught: git-ignored files, protected files, new commits and branch switches.
// =====================================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { frameworkRepo, writeFile } = require('../../hooks/tests/helpers');
const { enforce, changedFiles } = require('../lib/scope');

const PAGE = 'src/pages/HomePage.ts';
const SPEC = 'tests/book-flight-visa.spec.ts';
const STEP1 = '      await expect(homePage.heading).toHaveText(data.homeHeading);\n';

function step(agent, mutate) {
  const r = frameworkRepo();
  r.git('checkout', '-q', '-b', 'pipeline/run-1');
  const base = r.head();
  mutate(r);
  return { r, base, res: enforce({ root: r.dir, agent, base, branch: 'pipeline/run-1' }) };
}
const replaceIn = (r, rel, a, b) => writeFile(r.dir, rel, r.read(rel).replace(a, b));

test('legitimate steps pass and are kept', () => {
  const cases = [
    ['test-designer', (r) => writeFile(r.dir, 'specs/login.md', '# Login\n')],
    ['pom-builder', (r) => writeFile(r.dir, 'src/pages/LoginPage.ts', "export class LoginPage { x = this.page.locator('#a'); }\n")],
    ['pom-builder', (r) => replaceIn(r, PAGE, '  async open()', "  get logo() { return this.page.locator('.brand'); }\n\n  async open()")],
    ['test-writer', (r) => replaceIn(r, SPEC, STEP1, STEP1 + STEP1)],
    ['test-writer', (r) => writeFile(r.dir, 'data/login.json', '{}\n')],
  ];
  for (const [agent, mutate] of cases) {
    const { r, base, res } = step(agent, mutate);
    assert.equal(res.ok, true, `${agent}: ${JSON.stringify(res.violations)}`);
    assert.ok(changedFiles(r.dir, base).length > 0, 'change kept');
  }
});

test('artifacts (runs/, test-results/, node_modules/) are not changes', () => {
  const { res } = step('test-runner', (r) => {
    writeFile(r.dir, 'runs/r1/test-runner.json', '{}');
    writeFile(r.dir, 'test-results/x/trace.zip', 'zip');
    writeFile(r.dir, 'node_modules/x/index.js', '');
  });
  assert.equal(res.ok, true, JSON.stringify(res.violations));
});

test('violations revert the whole step, including allowed files', () => {
  const { r, base, res } = step('test-writer', (rr) => {
    writeFile(rr.dir, 'data/new.json', '{}');
    replaceIn(rr, SPEC, STEP1, '');
  });
  assert.equal(res.ok, false);
  assert.match(res.violations.map((v) => v.reason).join('\n'), /assertions/);
  assert.deepEqual(changedFiles(r.dir, base), []);
  assert.equal(fs.existsSync(path.join(r.dir, 'data/new.json')), false);
});

test('catches ignored files, protected paths, commits and branch switches', () => {
  const cases = [
    ['test-writer', (r) => writeFile(r.dir, 'config/.env', 'SECRET=1'), /protected/],
    ['test-writer', (r) => writeFile(r.dir, '.claude/settings.json', '{}'), /protected/],
    ['pom-builder', (r) => { replaceIn(r, PAGE, '  async open()', '  async x() {}\n  async open()'); r.git('commit', '-qam', 'sneaky'); }, /HEAD moved/],
    ['pom-builder', (r) => r.git('checkout', '-q', 'main'), /branch changed/],
    ['test-designer', (r) => fs.rmSync(path.join(r.dir, SPEC)), /may not change/],
    ['test-writer', (r) => fs.rmSync(path.join(r.dir, SPEC)), /test count dropped/],
  ];
  for (const [agent, mutate, want] of cases) {
    const { r, base, res } = step(agent, mutate);
    assert.equal(res.ok, false, `${agent}: ${want}`);
    assert.match(res.violations.map((v) => v.reason).join('\n'), want);
    assert.deepEqual(changedFiles(r.dir, base), [], `${want} not reverted`);
    assert.equal(r.head(), base);
    assert.equal(r.git('symbolic-ref', '--short', 'HEAD').trim(), 'pipeline/run-1');
  }
});
