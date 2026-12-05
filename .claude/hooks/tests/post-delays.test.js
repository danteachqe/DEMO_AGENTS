'use strict';
// =====================================================================================
// tests/post-delays.test.js — TESTS FOR post-delays.js (no fixed waits)
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Proves that a fixed wait added to test or framework code is always reported to Claude.
//
// WHAT IS CHECKED
//   1. waitForTimeout / setTimeout / sleep / pace / timers/promises in tests/ or src/ → reported.
//   2. Clean code, waits inside comments, and files outside tests/ and src/ → silent.
//   3. Bad input → the hook fails closed (exit 2).
// =====================================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const { runHook, tmpDir, writeFile } = require('./helpers');

function postEdit(rel, content) {
  const root = tmpDir();
  const file = writeFile(root, rel, content);
  return runHook('post-delays.js', {
    hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: file, content }, tool_response: {}, cwd: root,
  }, root);
}
const blocked = (res) => res.code === 0 && res.out && res.out.decision === 'block';

test('flags fixed delays in tests/ and src/', () => {
  const cases = [
    ['tests/a.spec.ts', "test('x', async ({ page }) => {\n  await page.waitForTimeout(1000);\n});", /tests\/a\.spec\.ts:2: waitForTimeout/],
    ['src/utils/wait.ts', 'export const w = () => new Promise((r) => setTimeout(r, 500));', /setTimeout/],
    ['src/pages/HomePage.ts', 'async go() { await this.click(); await this.pace(); }', /pace\(\)/],
    ['src/utils/s.ts', "import { setTimeout as sleep } from 'node:timers/promises';\nawait sleep(100);", /timers\/promises/],
  ];
  for (const [rel, content, want] of cases) {
    const res = postEdit(rel, content);
    assert.ok(blocked(res), `${rel} should be flagged: ${JSON.stringify(res)}`);
    assert.match(res.out.reason, want);
    assert.equal(res.out.hookSpecificOutput.hookEventName, 'PostToolUse');
  }
});

test('allows clean code, comments and files out of scope', () => {
  const cases = [
    ['tests/a.spec.ts', "await expect(page.locator('#x')).toBeVisible();\nawait page.waitForURL('**/done');"],
    ['tests/b.spec.ts', '// never use waitForTimeout here\n * setTimeout is banned'],
    ['docs/example.ts', 'setTimeout(() => {}, 10);'],
    ['playwright.config.ts', 'use: { launchOptions: { slowMo: config.stepDelay } }'],
    ['tests/notes.md', 'waitForTimeout(1)'],
  ];
  for (const [rel, content] of cases) {
    const res = postEdit(rel, content);
    assert.equal(res.code, 0, res.stderr);
    assert.equal(res.out, null, `${rel} should not be flagged: ${JSON.stringify(res.out)}`);
  }
});

test('fails closed', () => {
  const root = tmpDir();
  assert.equal(runHook('post-delays.js', 'nope', root).code, 2);
  assert.equal(runHook('post-delays.js', { tool_name: 'Write', tool_input: {} }, root).code, 2);
});
