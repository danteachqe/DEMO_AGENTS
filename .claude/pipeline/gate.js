#!/usr/bin/env node
'use strict';
// =====================================================================================
// gate.js — FINAL GATE: "a pull request may not weaken tests or touch protected files"
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   The last check before merging: it looks at everything the branch changed compared to main
//   (the same diff a pull request shows) and fails if the change cheats or touches files it shouldn't.
//
// THE RULES
//   1. Tests may not get weaker (same anti-cheat as lib/ast.js), in tests/**/*.spec|test.*:
//        no test deleted or renamed, no expect(...) removed, every test has a real expect,
//        no new skip / only / fixme / fail / try-catch / .catch() / early return / if (false).
//   2. Protected files may not change (.claude/, .github/, CLAUDE.md, config/, package.json ...,
//      full list in hooks/lib/policy.js).
//   3. Existing values in data/*.json may not change; new keys and files are fine.
//   Rules 2 and 3 are skipped with --trusted-author (meant for the repo owner's own PRs).
//
// RESULT (exit code): 0 = pass · 1 = rules broken (listed in the JSON output) ·
//   2 = the gate itself broke → treated as a failure (fail closed).
//
// HOW TO RUN IT: by hand for now — the pipeline runner and CI (.github/workflows) are not built yet.
//   node .claude/pipeline/gate.js [--base origin/main] [--trusted-author] [--json <file>]
//   --base: branch to compare with (default origin/main) · --json: also save the report to a file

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
