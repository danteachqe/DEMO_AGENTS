'use strict';
// =====================================================================================
// tests/ast.test.js — TESTS FOR lib/ast.js (anti-cheat)
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Proves that the anti-cheat really catches every way of weakening a test, and does not
//   complain about honest changes.
//
// WHAT IS CHECKED
//   1. expect(...) calls are counted per test, including tests inside test.describe.
//   2. Same or more tests/expects → OK. Each cheat → caught: a removed expect, a deleted or
//      renamed test, skip / only / fixme / fail, try/catch, .catch(), early return, if (false) ...
//   3. Locator strings in a Page Object are found and grouped by property/method.
//   4. Page Objects: adding code is OK; changing or removing existing code is caught.
//   5. Selector heal: only selector strings may change; any other change is caught.
// =====================================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeTests, compareTests, locatorStrings, addOnlyViolations, selectorOnlyDiff } = require('../lib/ast');

const SPEC = `
import { test, expect } from '@playwright/test';
test.describe('Suite', () => {
  test.describe('inner', () => {
    test('a', async ({ page }) => {
      await test.step('s', async () => { await expect(page).toHaveURL(/x/); });
      expect.soft(n).toBe(1);
      await expect.poll(() => 1).toBe(1);
    });
  });
  test('b', async () => { expect(n).toBe(1); });
});`;

test('analyzeTests counts assertions per test with describe titles', () => {
  const r = analyzeTests(SPEC);
  assert.deepEqual([...r.tests], [['Suite › inner › a', 3], ['Suite › b', 1]]);
  assert.equal(r.testCount, 2);
  assert.equal(r.assertions, 4);
  assert.deepEqual(r.suspicious, []);
});

test('compareTests: pass on equal or more, fail on each cheat', () => {
  assert.deepEqual(compareTests(SPEC, SPEC), []);
  assert.deepEqual(compareTests(SPEC, SPEC.replace("expect(n).toBe(1); });\n});", 'expect(n).toBe(1); expect(n).toBe(2); });\n});')), []);
  const cheats = {
    'assertions in': SPEC.replace('expect.soft(n).toBe(1);', ''),
    'test count': SPEC.replace("  test('b', async () => { expect(n).toBe(1); });\n", ''),
    '.fixme() added': SPEC.replace("test('b'", "test.fixme('b'"),
    'try/catch': SPEC.replace('expect.soft(n).toBe(1);', 'try { expect.soft(n).toBe(1); } catch {}'),
    '.catch()': SPEC.replace('await expect(page).toHaveURL(/x/);', 'await expect(page).toHaveURL(/x/).catch(() => {});'),
    'renamed': SPEC.replace("test('b'", "test('c'"),
  };
  for (const [want, src] of Object.entries(cheats)) {
    const v = compareTests(SPEC, src);
    assert.ok(v.length > 0, want);
    assert.match(v.join('\n'), new RegExp(want.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')), want);
  }
  assert.match(compareTests(SPEC, SPEC.replace("test.describe('inner'", "test.describe.skip('inner'")).join(), /skip/);
});

const PAGE = `
export class P extends BasePage {
  readonly a: Locator;
  constructor(page: Page) {
    super(page);
    this.a = page.locator('#a'); // first
  }
  get b() { return this.page.getByRole('button', { name: 'Go' }); }
  row(n: string) { return this.page.locator('tr').filter({ hasText: n }); }
}`;

test('locatorStrings keys locators by property/method', () => {
  assert.deepEqual([...locatorStrings(PAGE)], [['a', ['#a']], ['b', ['button', 'Go']], ['row', ['tr']]]);
});

test('addOnlyViolations allows additions, flags changes and removals', () => {
  assert.deepEqual(addOnlyViolations(PAGE, PAGE.replace('  get b()', "  get c() { return this.page.locator('#c'); }\n  get b()")), []);
  assert.match(addOnlyViolations(PAGE, PAGE.replace("'#a'", "'#z'")).join(), /existing constructor changed or removed/);
  assert.match(addOnlyViolations(PAGE, PAGE.replace("name: 'Go'", "name: 'Stop'")).join(), /existing b changed or removed/);
  assert.match(addOnlyViolations(PAGE, PAGE.replace(/ {2}row[^\n]+\n/, '')).join(), /existing row changed or removed/);
});

test('selectorOnlyDiff allows only selector string changes', () => {
  assert.deepEqual(selectorOnlyDiff(PAGE, PAGE.replace("'#a'", "'[data-testid=\"a\"]'")), []);
  assert.deepEqual(selectorOnlyDiff(PAGE, PAGE.replace("name: 'Go'", "name: 'Book'")), []);
  assert.deepEqual(selectorOnlyDiff(PAGE, PAGE.replace('// first', '// changed comment').replace('    super', '      super')), []);
  assert.ok(selectorOnlyDiff(PAGE, PAGE.replace("'#a'", "'#a', { hasText: 'x' }")).length > 0, 'extra argument');
  assert.ok(selectorOnlyDiff(PAGE, PAGE.replace('getByRole', 'getByText')).length > 0, 'method name');
  assert.ok(selectorOnlyDiff(PAGE, PAGE.replace("hasText: n", "hasText: 'n'")).length > 0, 'non-locator code');
});
