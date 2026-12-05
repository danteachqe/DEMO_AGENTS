'use strict';
// =====================================================================================
// tests/pre-edit.test.js — TESTS FOR pre-edit.js (file-edit guard)
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Proves that each kind of editor (pipeline agent, other subagent, main session, headless run)
//   gets exactly the edit rules meant for it.
//
// WHAT IS CHECKED
//   1. Pipeline agents may write only their own paths and their own runs/ report; everything
//      else, protected files and paths outside the project are denied.
//   2. pom-builder may add locators/methods but not change or remove existing ones.
//   3. test-writer may add tests/expects but not remove them or add skip, only, fixme, fail,
//      try/catch, .catch().
//   4. Other subagents and the main session: src/pages asks, protected files are denied to
//      agents, the rest is allowed. Headless: every "ask" becomes "deny".
//   5. Windows line endings (CRLF) do not let a cheat slip through.
//   6. Paths outside the project are recognised; bad input fails closed.
// Needs the framework fixture and the typescript package (see pre-edit-pages.test.js otherwise).
// =====================================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { runHook, decision, reasonOf, frameworkRepo, tmpDir } = require('./helpers');

const repo = frameworkRepo();
const root = repo.dir;
const P = (rel) => path.join(root, rel);
const SPEC = 'tests/book-flight-visa.spec.ts';
const STEP1 = "      await expect(homePage.heading).toHaveText(data.homeHeading);\n";
const TEST_LINE = "  test('books a flight end-to-end with a Visa card', async ({ page }) => {";

function call(tool, toolInput, { agent, mode = 'default', env } = {}) {
  const input = { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput, cwd: root, permission_mode: mode };
  if (agent) input.agent_type = agent;
  return runHook('pre-edit.js', input, root, env);
}
function expectD(res, want, label) {
  assert.equal(decision(res), want, `${label}\n${reasonOf(res)}${res.stderr}`);
  return res;
}
const write = (rel, content, opts) => call('Write', { file_path: P(rel), content }, opts);
const edit = (rel, oldStr, newStr, opts) => call('Edit', { file_path: P(rel), old_string: oldStr, new_string: newStr }, opts);

test.describe('pipeline agents: path scope', () => {
  test('allows each agent its own paths and its own runs JSON', () => {
    expectD(write('specs/login.md', '# x', { agent: 'test-designer' }), 'none', 'designer → specs');
    expectD(write('src/pages/LoginPage.ts', 'export class LoginPage {}', { agent: 'pom-builder' }), 'none', 'pom-builder → new POM');
    expectD(write('src/components/Header.ts', 'export {}', { agent: 'pom-builder' }), 'none', 'pom-builder → component');
    expectD(write('tests/login.spec.ts', "test('a', async () => { expect(n).toBe(1); });", { agent: 'test-writer' }), 'none', 'test-writer → new spec');
    expectD(write('data/login.json', '{}', { agent: 'test-writer' }), 'none', 'test-writer → data');
    for (const agent of ['test-designer', 'pom-builder', 'test-writer', 'selector-healer', 'test-runner', 'reviewer']) {
      expectD(write(`runs/r1/${agent}.json`, '{}', { agent }), 'none', `${agent} → own runs JSON`);
    }
  });
  test('denies everything else', () => {
    const cases = [
      ['test-designer', SPEC], ['test-designer', 'src/pages/HomePage.ts'], ['pom-builder', SPEC], ['pom-builder', 'data/x.json'],
      ['test-writer', 'src/pages/HomePage.ts'], ['test-writer', 'specs/x.md'], ['selector-healer', 'src/pages/HomePage.ts'],
      ['selector-healer', SPEC], ['test-runner', 'src/pages/HomePage.ts'], ['test-runner', SPEC], ['test-runner', 'data/x.json'],
      ['reviewer', SPEC], ['reviewer', 'specs/x.md'], ['pom-builder', 'runs/r1/test-writer.json'],
      ['pom-builder', 'src/pages/sub/Deep.ts'], ['test-writer', 'tests/helpers/util.ts'],
    ];
    for (const [agent, rel] of cases) expectD(write(rel, 'x', { agent }), 'deny', `${agent} → ${rel}`);
  });
  test('self-protection: no agent may touch pipeline config', () => {
    for (const rel of ['.claude/settings.json', '.claude/hooks/pre-bash.js', '.claude/orchestrator.yaml', '.claude/agents/reviewer.md',
      '.github/workflows/pipeline.yml', 'CLAUDE.md', 'codex/AGENTS.md', 'playwright.config.ts', 'package.json', 'config/.env', '.gitignore']) {
      for (const agent of ['pom-builder', 'test-writer', 'Code-reviewer']) expectD(write(rel, 'x', { agent }), 'deny', `${agent} → ${rel}`);
    }
  });
  test('denies writes outside the project', () => {
    expectD(call('Write', { file_path: path.join(tmpDir(), 'x.ts'), content: '' }, { agent: 'pom-builder' }), 'deny', 'outside');
  });
});

test.describe('pom-builder: existing locators are add-only', () => {
  test('allows adding a new locator and method', () => {
    expectD(edit('src/pages/HomePage.ts', "    this.findFlightsButton = page.locator('input[type=\"submit\"][value=\"Find Flights\"]');",
      "    this.findFlightsButton = page.locator('input[type=\"submit\"][value=\"Find Flights\"]');\n    this.logo = page.locator('.navbar-brand');",
      { agent: 'pom-builder' }), 'none', 'add locator');
  });
  test('denies changing or removing an existing locator string', () => {
    const r = expectD(edit('src/pages/HomePage.ts', "page.locator('.jumbotron h1')", "page.locator('.jumbotron h2')", { agent: 'pom-builder' }), 'deny', 'change');
    assert.match(reasonOf(r), /heading.*locator_changes/s);
    expectD(edit('src/pages/HomePage.ts', "    this.heading = page.locator('.jumbotron h1');\n", '', { agent: 'pom-builder' }), 'deny', 'remove');
    expectD(write('src/pages/HomePage.ts', 'export class HomePage {}', { agent: 'pom-builder' }), 'deny', 'overwrite');
  });
});

test.describe('test-writer: anti-cheat', () => {
  test('allows adding assertions and tests', () => {
    expectD(edit(SPEC, STEP1, `${STEP1}      await expect(homePage.fromPortSelect).toBeVisible();\n`, { agent: 'test-writer' }), 'none', 'add expect');
  });
  test('denies removing assertions, skipping, only, fixme, fail, try/catch, .catch()', () => {
    const cases = [
      ['remove expect', STEP1, ''],
      ['test.skip', TEST_LINE, TEST_LINE.replace("test('", "test.skip('")],
      ['test.only', TEST_LINE, TEST_LINE.replace("test('", "test.only('")],
      ['test.fixme', TEST_LINE, TEST_LINE.replace("test('", "test.fixme('")],
      ['test.fail', TEST_LINE, TEST_LINE.replace("test('", "test.fail('")],
      ['describe.skip', "test.describe('TC-book-flight-visa'", "test.describe.skip('TC-book-flight-visa'"],
      ['try/catch', STEP1, `      try {\n${STEP1}      } catch {}\n`],
      ['.catch()', STEP1, STEP1.replace(');\n', ').catch(() => {});\n')],
      ['rename test', TEST_LINE, TEST_LINE.replace('Visa card', 'card')],
    ];
    for (const [label, o, n] of cases) {
      const r = expectD(edit(SPEC, o, n, { agent: 'test-writer' }), 'deny', label);
      assert.match(reasonOf(r), /anti-cheat/, label);
    }
    expectD(write(SPEC, "import { test } from '@playwright/test';\n", { agent: 'test-writer' }), 'deny', 'overwrite spec');
  });
});

test.describe('other agents and the main session', () => {
  test('interactive: src/pages asks, protected paths denied for agents, the rest allowed', () => {
    expectD(edit('src/pages/HomePage.ts', 'h1', 'h2', { agent: 'Code-reviewer' }), 'ask', 'legacy agent → pages');
    expectD(write('.claude/settings.json', '{}', { agent: 'Code-reviewer' }), 'deny', 'legacy agent → .claude');
    expectD(write('tests/x.spec.ts', '', { agent: 'Code-reviewer' }), 'none', 'legacy agent → tests');
    expectD(edit('src/pages/HomePage.ts', 'h1', 'h2'), 'ask', 'main → pages');
    expectD(write('src/pages/HomePage.ts', 'x'), 'ask', 'main → overwrite existing page');
    expectD(write('src/pages/LoginPage.ts', 'export class LoginPage {}'), 'none', 'main → new page');
    expectD(write('src/pages/LoginPage.ts', 'x', { agent: 'Code-reviewer' }), 'ask', 'legacy agent → new page');
    expectD(write('.claude/settings.json', '{}'), 'none', 'main → .claude (interactive)');
  });
  test('headless (dontAsk or PIPELINE_HEADLESS=1): every ask becomes deny', () => {
    for (const opts of [{ mode: 'dontAsk' }, { env: { PIPELINE_HEADLESS: '1' } }]) {
      const r = expectD(edit('src/pages/HomePage.ts', 'h1', 'h2', opts), 'deny', `main → pages ${JSON.stringify(opts)}`);
      assert.match(reasonOf(r), /headless/);
      expectD(write('.claude/settings.json', '{}', opts), 'deny', 'main → .claude');
      expectD(edit(SPEC, STEP1, '', opts), 'deny', 'main → spec cheat');
      expectD(edit(SPEC, STEP1, `${STEP1}${STEP1}`, opts), 'none', 'main → spec ok');
      expectD(write('tests/x.spec.ts', '', { ...opts, agent: 'Explore' }), 'deny', 'unknown agent headless');
    }
  });
});

test('CRLF files: LF edit strings still get checked (and cheats still caught)', () => {
  const fs = require('fs');
  const crlfRepo = frameworkRepo();
  const p = path.join(crlfRepo.dir, SPEC);
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/\n/g, '\r\n'));
  const run = (o, n) => runHook('pre-edit.js', {
    tool_name: 'Edit', agent_type: 'test-writer', cwd: crlfRepo.dir, tool_input: { file_path: p, old_string: o, new_string: n },
  }, crlfRepo.dir);
  assert.equal(decision(run(STEP1, STEP1 + STEP1)), 'none');
  assert.equal(decision(run(STEP1, '')), 'deny');
});

test('relPath keeps in-project names starting with ".." and rejects outside paths', () => {
  const { relPath } = require('../lib/common');
  assert.equal(relPath(root, path.join(root, '..notes', 'a.ts')), '..notes/a.ts');
  assert.equal(relPath(root, path.join(root, '..', 'elsewhere.ts')), null);
  assert.equal(relPath(root, root), null);
});

test('fails closed', () => {
  assert.equal(call('Edit', {}).code, 2);
  assert.equal(edit(SPEC, 'text that is not in the file', 'x', { agent: 'test-writer' }).code, 2);
  assert.equal(runHook('pre-edit.js', '{bad', root).code, 2);
});
