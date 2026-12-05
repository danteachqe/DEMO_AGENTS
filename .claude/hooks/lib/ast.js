'use strict';
// =====================================================================================
// lib/ast.js — ANTI-CHEAT: "you may not make a test pass by weakening it"
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   When a test fails, the fix must be in the app code or the selectors, not in the test.
//   This file compares a file BEFORE and AFTER an edit and reports anything that makes a test
//   weaker. pre-edit.js then blocks the edit (in the pipeline / headless runs).
//
// RULES FOR TEST FILES (tests/*.spec.ts) — compareTests()
//   1. You may not delete a test.                    3 tests before, 2 after          → blocked
//   2. You may not rename a test.                    "login works" → "login ok"       → blocked
//   3. You may not remove an expect(...).            a test had 4 expects, now 3      → blocked
//   4. Every test must have at least one real expect.  a new test with no expect     → blocked
//      Fake expects do not count: expect(true).toBe(true), expect(x).toBe(x).
//   5. You may not ADD anything that hides a failure:
//        test.skip / test.only / test.fixme / test.fail    → the test no longer really runs
//        try { ... } catch                                  → the error is swallowed
//        .catch(...)  .then(ok, fail)  Promise.allSettled   → the error is swallowed
//        return inside a test                               → the rest of the test is skipped
//        if (false) { ... }                                 → the code never runs
//        const t = test / const e = expect                  → hides calls from these checks
//      Constructs that were already there before the edit are allowed to stay.
//
// RULE FOR PAGE OBJECTS (src/pages/*.ts, pom-builder agent) — addOnlyViolations()
//   6. You may only ADD new code. Every existing locator, method, property and constructor line
//      must stay the same (spacing/formatting and imports may change). Changing a selector goes through the runner's validated heal instead,
//      where selectorOnlyDiff() checks that ONLY selector strings changed.
//
// RULE FOR TEST DATA (data/*.json) — jsonAddOnlyViolations()
//   7. You may only ADD new keys or files. Existing values are the "expected answers":
//      "price": "200.00" → "price": "250.00"   → blocked (changing the answer to match the bug)
//      adding "newField": "x"                  → allowed
//
// HOW (only if you care): the code is parsed with the TypeScript compiler, so formatting or
// whitespace changes don't matter. It needs the `typescript` package (`npm install` in
// .claude/hooks; the project's copy is used as a fallback). If it is missing, the hook crashes
// and the edit is blocked. Used by pre-edit.js, pipeline/lib/scope.js and pipeline/gate.js.

const path = require('path');

let tsCache = null;
function loadTs() {
  if (tsCache) return tsCache;
  const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  // The hooks' own copy (.claude/hooks/node_modules, from .claude/hooks/package.json) comes first,
  // so the checks work even when the framework (and its typescript) is absent.
  tsCache = require(require.resolve('typescript', { paths: [__dirname, root, path.resolve(__dirname, '../../..')] }));
  return tsCache;
}

function parse(source, fileName = 'file.ts') {
  const ts = loadTs();
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

const lineOf = (sf, node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
const norm = (s) => s.replace(/\s+/g, ' ').trim();

/** `test.describe.only` → ['test','describe','only']; roots that are calls (test.info()) → ['test','info()', ...]. */
function calleeChain(expr) {
  const ts = loadTs();
  const parts = [];
  let e = expr;
  for (;;) {
    if (ts.isPropertyAccessExpression(e)) { parts.unshift(e.name.text); e = e.expression; } else if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
      parts.unshift(`${e.expression.name.text}()`); e = e.expression.expression;
    } else break;
  }
  if (!ts.isIdentifier(e)) return null;
  parts.unshift(e.text);
  return parts;
}

const TEST_ROOTS = new Set(['test', 'it']);
const SKIP_LIKE = new Set(['skip', 'fixme', 'only', 'fail']);
const MODIFIERS = new Set(['not', 'resolves', 'rejects']);

function isLiteral(node) {
  const ts = loadTs();
  return !!node && (ts.isStringLiteral(node) || ts.isNumericLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
    || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)
    || (ts.isIdentifier(node) && node.text === 'undefined'));
}

/**
 * A real assertion: expect(x)[.not|.resolves|.rejects]*.matcher(...) where x isn't a literal
 * and the matcher argument isn't the same expression as x (expect(a).toBe(a)).
 */
function isAssertion(call) {
  const ts = loadTs();
  const chain = calleeChain(call.expression);
  if (!chain || chain[0] !== 'expect' || !(chain.length === 1 || ['soft', 'poll'].includes(chain[1]))) return false;
  let p = call.parent;
  while (p && ts.isPropertyAccessExpression(p) && MODIFIERS.has(p.name.text) && p.expression !== undefined) p = p.parent;
  if (!(p && ts.isPropertyAccessExpression(p) && p.parent && ts.isCallExpression(p.parent) && p.parent.expression === p)) return false;
  const subject = call.arguments[0];
  if (!subject || isLiteral(subject)) return false;
  const matcherArgs = p.parent.arguments;
  if (matcherArgs.length === 1 && norm(matcherArgs[0].getText()) === norm(subject.getText())) return false;
  return true;
}

function isFalsyConstant(node) {
  const ts = loadTs();
  return node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword
    || (ts.isNumericLiteral(node) && Number(node.text) === 0) || (ts.isStringLiteral(node) && node.text === '')
    || (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken && isLiteral(node.operand));
}

function stringArg(node) {
  const ts = loadTs();
  const a = node.arguments[0];
  return a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) ? a.text : null;
}

/** Suspicious construct at `node`, as { kind, text } or null. */
function suspicious(node, inTest) {
  const ts = loadTs();
  if (ts.isTryStatement(node)) return { kind: 'try/catch' };
  if (ts.isIfStatement(node) && isFalsyConstant(node.expression)) return { kind: 'if (constant false)' };
  if (inTest && ts.isReturnStatement(node)) return { kind: 'return inside a test' };
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const name = node.expression.name.text;
    if (SKIP_LIKE.has(name)) return { kind: `.${name}()` };
    if (name === 'catch') return { kind: '.catch()' };
    if (name === 'then' && node.arguments.length >= 2) return { kind: '.then(ok, fail)' };
    if (name === 'allSettled') return { kind: 'Promise.allSettled' };
  }
  const aliasOf = (init) => {
    if (!init) return false;
    const chain = ts.isIdentifier(init) || ts.isPropertyAccessExpression(init) ? calleeChain(init) : null;
    return !!chain && (TEST_ROOTS.has(chain[0]) || chain[0] === 'expect');
  };
  if (ts.isVariableDeclaration(node) && aliasOf(node.initializer)) return { kind: 'alias of test/expect' };
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && aliasOf(node.right)) return { kind: 'alias of test/expect' };
  return null;
}

/**
 * Analyse a spec file.
 * Returns { tests: Map<fullTitle, assertions>, testCount, assertions, suspicious: [{kind, text, line}] }.
 */
function analyzeTests(source, fileName) {
  const ts = loadTs();
  const sf = parse(source, fileName);
  const tests = new Map();
  const out = { tests, testCount: 0, assertions: 0, suspicious: [] };

  const countAssertions = (node) => {
    let n = 0;
    const visit = (x) => { if (ts.isCallExpression(x) && isAssertion(x)) n += 1; ts.forEachChild(x, visit); };
    visit(node);
    return n;
  };

  function walk(node, describePath, inTest) {
    const s = suspicious(node, inTest);
    if (s) out.suspicious.push({ ...s, text: norm(node.getText(sf)).slice(0, 200), line: lineOf(sf, node) });
    if (ts.isCallExpression(node)) {
      const chain = calleeChain(node.expression);
      if (chain && TEST_ROOTS.has(chain[0])) {
        const mods = chain.slice(1);
        const title = stringArg(node);
        const fn = node.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
        if (mods.includes('describe') && fn) {
          node.arguments.forEach((a) => { if (a !== fn) walk(a, describePath, inTest); });
          ts.forEachChild(fn.body, (c) => walk(c, title !== null ? [...describePath, title] : describePath, false));
          return;
        }
        if (title !== null && fn && mods.every((m) => SKIP_LIKE.has(m))) {
          const full = [...describePath, title].join(' › ');
          const count = countAssertions(fn.body);
          tests.set(full, (tests.get(full) || 0) + count);
          out.testCount += 1;
          out.assertions += count;
          ts.forEachChild(fn.body, (c) => walk(c, describePath, true));
          return;
        }
      }
    }
    if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) && inTest) {
      // Nested callbacks (test.step bodies) are still inside the test, but their returns are normal.
      ts.forEachChild(node, (c) => walk(c, describePath, false));
      return;
    }
    ts.forEachChild(node, (c) => walk(c, describePath, inTest));
  }
  walk(sf, [], false);
  return out;
}

/**
 * Anti-cheat comparison of a test file before/after. Returns a list of violation messages.
 * Flags: fewer tests, fewer assertions (in total or in any one test), a test removed/renamed,
 * a test with zero real assertions, or any newly added suspicious construct (skip, only,
 * try/catch, .catch(), early return, if(false), aliasing test/expect).
 */
function compareTests(oldSrc, newSrc, rel = 'spec') {
  const a = analyzeTests(oldSrc || '', rel);
  const b = analyzeTests(newSrc || '', rel);
  const v = [];
  if (b.testCount < a.testCount) v.push(`${rel}: test count dropped ${a.testCount} → ${b.testCount}`);
  if (b.assertions < a.assertions) v.push(`${rel}: total assertions dropped ${a.assertions} → ${b.assertions}`);
  for (const [title, n] of a.tests) {
    if (!b.tests.has(title)) v.push(`${rel}: test removed or renamed: "${title}"`);
    else if (b.tests.get(title) < n) v.push(`${rel}: assertions in "${title}" dropped ${n} → ${b.tests.get(title)}`);
  }
  for (const [title, n] of b.tests) {
    if (n === 0 && a.tests.get(title) !== 0) v.push(`${rel}: test "${title}" has no real assertion`);
  }
  const before = new Map();
  a.suspicious.forEach((s) => before.set(s.text, (before.get(s.text) || 0) + 1));
  for (const s of b.suspicious) {
    const left = before.get(s.text) || 0;
    if (left > 0) before.set(s.text, left - 1);
    else v.push(`${rel}:${s.line}: ${s.kind} added: ${s.text.slice(0, 80)}`);
  }
  return v;
}

// ---- Page objects ----
// Helpers to find locator strings (page.locator('...'), getByRole(...) ...) and to check that a
// Page Object only GREW (pom-builder) or that only selector strings changed (validated heal).

const LOCATOR_CALLS = new Set(['locator', 'getByTestId', 'getByRole', 'getByText', 'getByLabel', 'getByPlaceholder',
  'getByAltText', 'getByTitle', 'frameLocator', '$', '$$']);

function insideExpect(node) {
  const ts = loadTs();
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isCallExpression(p)) {
      const chain = calleeChain(p.expression);
      if (chain && chain[0] === 'expect') return true;
    }
  }
  return false;
}

function isLocatorStringArg(node) {
  const ts = loadTs();
  if (!(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) return false;
  let p = node.parent;
  // getByRole('button', { name: 'Go' }) → the string sits inside an object literal argument.
  if (p && ts.isPropertyAssignment(p) && p.initializer === node) p = p.parent && p.parent.parent;
  if (!p || !ts.isCallExpression(p) || !p.arguments.some((a) => a === node || a === node.parent?.parent)) return false;
  const callee = p.expression;
  const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : null;
  return LOCATOR_CALLS.has(name) && !insideExpect(p);
}

function locatorKey(node) {
  const ts = loadTs();
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isBinaryExpression(p) && ts.isPropertyAccessExpression(p.left)) return p.left.name.text;
    if ((ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p) || ts.isGetAccessor(p)) && p.name) return p.name.getText();
    if (ts.isVariableDeclaration(p)) return p.name.getText();
  }
  return '(top level)';
}

/** Map<key, string[]> of locator strings in a page-object source (used to list what to probe). */
function locatorStrings(source, fileName) {
  const ts = loadTs();
  const sf = parse(source, fileName);
  const map = new Map();
  const visit = (n) => {
    if (isLocatorStringArg(n)) map.set(locatorKey(n), [...(map.get(locatorKey(n)) || []), n.text]);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return map;
}

/** Normalised texts of every existing "unit": top-level statements (except imports), class members, constructor statements. */
function units(source, fileName) {
  const ts = loadTs();
  const sf = parse(source, fileName);
  const out = [];
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st)) continue;
    if (ts.isClassDeclaration(st)) {
      const head = norm(st.getText(sf).slice(0, st.members.pos - st.getStart(sf)));
      out.push({ key: `class ${st.name ? st.name.text : '?'}`, text: head });
      for (const m of st.members) {
        if (ts.isConstructorDeclaration(m) && m.body) {
          out.push({ key: 'constructor signature', text: norm(m.getText(sf).slice(0, m.body.getStart(sf) - m.getStart(sf))) });
          m.body.statements.forEach((s) => out.push({ key: 'constructor', text: norm(s.getText(sf)) }));
        } else {
          out.push({ key: m.name ? m.name.getText(sf) : 'member', text: norm(m.getText(sf)) });
        }
      }
    } else {
      out.push({ key: 'top level', text: norm(st.getText(sf)) });
    }
  }
  return out;
}

/** pom-builder rule: every existing unit must still exist verbatim (whitespace-insensitive). */
function addOnlyViolations(oldSrc, newSrc, rel = 'page') {
  if (!oldSrc) return [];
  const remaining = new Map();
  units(newSrc || '', rel).forEach((u) => remaining.set(u.text, (remaining.get(u.text) || 0) + 1));
  const v = [];
  for (const u of units(oldSrc, rel)) {
    const n = remaining.get(u.text) || 0;
    if (n > 0) remaining.set(u.text, n - 1);
    else v.push(`${rel}: existing ${u.key} changed or removed: ${u.text.slice(0, 80)}`);
  }
  return v;
}

function tokens(source) {
  const ts = loadTs();
  const sf = parse(source);
  const out = [];
  const visit = (n) => {
    if (n.kind >= ts.SyntaxKind.FirstJSDocNode && n.kind <= ts.SyntaxKind.LastJSDocNode) return;
    if (n.getChildCount(sf) === 0 && n.kind !== ts.SyntaxKind.EndOfFileToken) out.push(n);
    n.getChildren(sf).forEach(visit);
  };
  visit(sf);
  return out;
}

/**
 * Violations unless the only differences between old and new are locator string arguments
 * (whitespace and comments are ignored). Used for the runner's validated selector apply.
 */
function selectorOnlyDiff(oldSrc, newSrc, rel = 'page') {
  const a = tokens(oldSrc);
  const b = tokens(newSrc);
  if (a.length !== b.length) return [`${rel}: code structure changed (${a.length} → ${b.length} tokens); only selector strings may change`];
  const v = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i].kind === b[i].kind && a[i].getText() === b[i].getText()) continue;
    if (!(isLocatorStringArg(a[i]) && isLocatorStringArg(b[i]))) {
      v.push(`${rel}: non-selector change "${a[i].getText().slice(0, 40)}" → "${b[i].getText().slice(0, 40)}"`);
    }
  }
  return v;
}

// ---- Data files ----
// Test data is the "expected answer". Changing an existing value to match a wrong result would be
// cheating, so existing values must stay the same; adding new keys or new files is fine.

/** Existing JSON values (by path) must be unchanged; new keys and array items appended at the end are fine. */
function jsonAddOnlyViolations(oldSrc, newSrc, rel = 'data') {
  if (!oldSrc) return [];
  let a;
  let b;
  try { a = JSON.parse(oldSrc); } catch { return []; }
  try { b = JSON.parse(newSrc); } catch (e) { return [`${rel}: invalid JSON (${e.message})`]; }
  const v = [];
  const walk = (x, y, p) => {
    if (x !== null && typeof x === 'object') {
      if (y === null || typeof y !== 'object' || Array.isArray(x) !== Array.isArray(y)) { v.push(`${rel}: ${p || '(root)'} changed type`); return; }
      for (const k of Object.keys(x)) {
        if (!Object.hasOwn(y, k)) v.push(`${rel}: ${p}${p ? '.' : ''}${k} removed`);
        else walk(x[k], y[k], `${p}${p ? '.' : ''}${k}`);
      }
    } else if (x !== y) {
      v.push(`${rel}: ${p} changed ${JSON.stringify(x)} → ${JSON.stringify(y)}`);
    }
  };
  walk(a, b, '');
  return v;
}

module.exports = {
  loadTs, analyzeTests, compareTests, locatorStrings, addOnlyViolations, selectorOnlyDiff, jsonAddOnlyViolations,
};
