'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeTests, compareTests, locatorStrings, changedExistingLocators, selectorOnlyDiff } = require('../lib/ast');

const SPEC = `
import { test, expect } from '@playwright/test';
test.describe('Suite', () => {
  test.describe('inner', () => {
    test('a', async ({ page }) => {
      await test.step('s', async () => { await expect(page).toHaveURL(/x/); });
      expect.soft(1).toBe(1);
      await expect.poll(() => 1).toBe(1);
    });
  });
  test('b', async () => { expect(1).toBe(1); });
});`;

test('analyzeTests counts assertions per test with describe titles', () => {
  const r = analyzeTests(SPEC);
  assert.deepEqual([...r.tests], [['Suite › inner › a', 3], ['Suite › b', 1]]);
  assert.equal(r.testCount, 2);
  assert.equal(r.assertions, 4);
  assert.deepEqual(r.skipLike, []);
});

test('compareTests: pass on equal or more, fail on each cheat', () => {
  assert.deepEqual(compareTests(SPEC, SPEC), []);
  assert.deepEqual(compareTests(SPEC, SPEC.replace("expect(1).toBe(1); });\n});", 'expect(1).toBe(1); expect(2).toBe(2); });\n});')), []);
  const cheats = {
    'assertions in': SPEC.replace('expect.soft(1).toBe(1);', ''),
    'test count': SPEC.replace("  test('b', async () => { expect(1).toBe(1); });\n", ''),
    'skip/fixme/only/fail added': SPEC.replace("test('b'", "test.fixme('b'"),
    'try/catch': SPEC.replace('expect.soft(1).toBe(1);', 'try { expect.soft(1).toBe(1); } catch {}'),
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

test('changedExistingLocators allows additions, flags changes and removals', () => {
  assert.deepEqual(changedExistingLocators(PAGE, PAGE.replace('  get b()', "  get c() { return this.page.locator('#c'); }\n  get b()")), []);
  assert.match(changedExistingLocators(PAGE, PAGE.replace("'#a'", "'#z'")).join(), /"a" changed/);
  assert.match(changedExistingLocators(PAGE, PAGE.replace("name: 'Go'", "name: 'Stop'")).join(), /"b" changed/);
  assert.match(changedExistingLocators(PAGE, PAGE.replace(/ {2}row[^\n]+\n/, '')).join(), /"row" was removed/);
});

test('selectorOnlyDiff allows only selector string changes', () => {
  assert.deepEqual(selectorOnlyDiff(PAGE, PAGE.replace("'#a'", "'[data-testid=\"a\"]'")), []);
  assert.deepEqual(selectorOnlyDiff(PAGE, PAGE.replace("name: 'Go'", "name: 'Book'")), []);
  assert.deepEqual(selectorOnlyDiff(PAGE, PAGE.replace('// first', '// changed comment').replace('    super', '      super')), []);
  assert.ok(selectorOnlyDiff(PAGE, PAGE.replace("'#a'", "'#a', { hasText: 'x' }")).length > 0, 'extra argument');
  assert.ok(selectorOnlyDiff(PAGE, PAGE.replace('getByRole', 'getByText')).length > 0, 'method name');
  assert.ok(selectorOnlyDiff(PAGE, PAGE.replace("hasText: n", "hasText: 'n'")).length > 0, 'non-locator code');
});
