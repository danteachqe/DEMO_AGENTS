#!/usr/bin/env node
'use strict';
// =====================================================================================
// gate.js — the "pipeline gate": last check before a change can be merged
// =====================================================================================
// WHAT IT IS
//   A normal command-line script (not a Claude hook). It looks at everything your branch changed
//   compared to main — the same diff a pull request shows — and fails if the change looks like
//   cheating or touches files it shouldn't.
//
// WHO RUNS IT
//   - the unattended pipeline runner, before it publishes its branch
//   - CI (GitHub Actions) on every pull request, as a required check
//   - you, by hand:   node .claude/pipeline/gate.js
//
// RESULT (exit code)
//   0 = pass,  1 = violations found (listed in the JSON output),  2 = the gate itself broke
//   (treated as a failure: "fail closed").
//
// Options: --base <ref> (default origin/main), --json <file> (also save the report),
//          --trusted-author (repo owner's own PRs may change protected files and data values).
//
// Technical summary: compares HEAD with the merge-base of --base (default origin/main):
//   - test files (tests/**/*.{spec,test}.*): no drop in assertions per test, total assertions or
//     test count; no test without a real assertion; no new skip/only/fixme/fail, try/catch,
//     .catch(), early return, if(false), aliases of test/expect
//   - unless --trusted-author (CI sets it only for PRs by the repo owner):
//     no changes to protected paths (.claude/, .github/, CLAUDE.md, config, ...), and existing
//     values in data/*.json unchanged
// Usage: node .claude/pipeline/gate.js [--base origin/main] [--trusted-author] [--json <file>]
// Exit 0 = pass, 1 = violations, 2 = gate error (fail closed).

const fs = require('fs');
const { execFileSync } = require('child_process');
const { isProtected, isTestFile, isDataFile } = require('../hooks/lib/policy');
const { compareTests, jsonAddOnlyViolations } = require('../hooks/lib/ast');

function main(argv, root = process.cwd()) {
  const arg = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
  const git = (args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
  });
  const show = (ref, rel) => { try { return git(['show', `${ref}:${rel}`]); } catch { return ''; } };
  const trusted = argv.includes('--trusted-author');

  // 1. Find where this branch split off from main, and list every file changed since then.
  const mergeBase = git(['merge-base', arg('--base', 'origin/main'), 'HEAD']).trim();
  const parts = git(['diff', '--name-status', '--no-renames', '-z', mergeBase, 'HEAD']).split('\0').filter(Boolean);
  const changes = [];
  for (let i = 0; i + 1 < parts.length; i += 2) changes.push({ status: parts[i][0], rel: parts[i + 1] });

  // 2. For each changed file, compare the old and new version with the matching rule.
  const violations = [];
  const add = (rel, list) => list.forEach((reason) => violations.push({ file: rel, reason }));
  for (const { status, rel } of changes) {
    const before = show(mergeBase, rel);
    const after = status === 'D' ? '' : show('HEAD', rel);
    if (!trusted && isProtected(rel)) violations.push({ file: rel, reason: 'protected path changed' });
    if (isTestFile(rel)) add(rel, compareTests(before, after, rel));
    if (!trusted && isDataFile(rel)) add(rel, jsonAddOnlyViolations(before, after, rel));
  }
  // 3. Report: pass/fail plus the list of problems.
  const result = { status: violations.length ? 'fail' : 'pass', base: mergeBase, files: changes.length, violations };
  const out = arg('--json', null);
  if (out) fs.writeFileSync(out, JSON.stringify(result, null, 2));
  return result;
}

if (require.main === module) {
  try {
    const r = main(process.argv.slice(2));
    console.log(JSON.stringify(r, null, 2));
    process.exitCode = r.status === 'pass' ? 0 : 1;
  } catch (err) {
    console.error(`pipeline-gate error, failing closed: ${(err && err.stack) || err}`);
    process.exitCode = 2;
  }
}

module.exports = { main };
