'use strict';
// =====================================================================================
// lib/scope.js — REFEREE: "if an agent breaks a rule, its whole step is undone"
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Before each agent step it notes the current commit (the "photo"); after the step it compares
//   every file with that commit, and if ANY rule is broken it puts all files back as in that commit.
//   So the project must be committed (clean) before a step: uncommitted work would be undone too.
//
// THE RULES (checked after every step of the unattended pipeline)
//   1. The agent may change only the files its row in hooks/lib/policy.js allows.
//        test-writer edits tests/login.spec.ts      → OK
//        test-writer edits src/pages/HomePage.ts    → whole step UNDONE
//   2. Protected files (CLAUDE.md, .claude/, config/, package.json ...) may not change → UNDONE
//   3. pom-builder may only ADD code to Page Objects                                 → else UNDONE
//   4. test-writer: tests may not get weaker (anti-cheat), data values may not change → else UNDONE
//   5. If git's own internals changed (.git/config, git hooks, branches/refs ...), the folder can
//      no longer be trusted: the result is "compromised" and the runner must start again from a
//      fresh clone.
//
// WHY IT EXISTS: hooks only see the tools (Edit, Bash); a clever shell command or test code could
// still change files behind their back. This check looks at the files on disk, so HOW the change
// was made doesn't matter. It is the real authority; the hooks are only early warnings.
//
// USE (from the pipeline runner, not built yet):
//   const snap = snapshot(root);
//   ...run agent...
//   const r = enforce({ root, agent: 'test-writer', snapshot: snap });
//   if (!r.ok) { /* step was undone; r.violations says why; if r.compromised, re-clone */ }

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');
const { writeViolation, isArtifact, isPipelineAgent, isTestFile, isDataFile, AGENTS } = require('../../hooks/lib/policy');
const { compareTests, addOnlyViolations, jsonAddOnlyViolations } = require('../../hooks/lib/ast');

const git = (root, args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
  cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
});
const zsplit = (s) => s.split('\0').filter((x) => x !== '');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function headSha(root) { return git(root, ['rev-parse', 'HEAD']).trim(); }
function currentBranch(root) { try { return git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).trim(); } catch { return null; } }
function gitDir(root) { return path.resolve(root, git(root, ['rev-parse', '--git-common-dir']).trim()); }
function readIf(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } }

/** Git internals an agent (or test code) must not change. */
function gitState(root) {
  const dir = gitDir(root);
  const hooksDir = path.join(dir, 'hooks');
  const hooks = {};
  if (fs.existsSync(hooksDir)) for (const f of fs.readdirSync(hooksDir)) hooks[f] = readIf(path.join(hooksDir, f));
  const flagged = zsplit(git(root, ['ls-files', '-v', '-z'])).filter((l) => /^([a-z]|S) /.test(l)).map((l) => l.slice(2));
  return {
    refs: git(root, ['for-each-ref', '--format=%(refname) %(objectname)']),
    config: readIf(path.join(dir, 'config')),
    exclude: readIf(path.join(dir, 'info', 'exclude')),
    hooks,
    flagged,
  };
}

/** Taken by the runner before each step. */
function snapshot(root) {
  return { head: headSha(root), branch: currentBranch(root), git: gitState(root) };
}

/** Every path that differs from `base`: tracked changes, untracked files, and new ignored files. */
function changedFiles(root, base) {
  const out = new Map();
  const ns = zsplit(git(root, ['diff', '--name-status', '--no-renames', '-z', base]));
  for (let i = 0; i + 1 < ns.length; i += 2) out.set(ns[i + 1], ns[i][0]);
  zsplit(git(root, ['ls-files', '-o', '-z', '--exclude-standard'])).forEach((f) => out.set(f, 'U'));
  zsplit(git(root, ['ls-files', '-o', '-i', '-z', '--exclude-standard', '--directory'])).forEach((f) => {
    const rel = f.replace(/\/$/, '');
    if (!isArtifact(f) && !isArtifact(`${rel}/`)) out.set(rel, 'I');
  });
  return [...out].map(([rel, status]) => ({ rel, status })).filter((f) => !isArtifact(f.rel));
}

function existsAt(root, base, rel) {
  return spawnSync('git', ['cat-file', '-e', `${base}:${rel}`], { cwd: root }).status === 0;
}
function atBase(root, base, rel) {
  return existsAt(root, base, rel) ? git(root, ['show', `${base}:${rel}`]) : '';
}

function gitStateDiff(a, b) {
  const v = [];
  if (a.refs !== b.refs) v.push('git refs changed (branches, tags or stash)');
  if (a.config !== b.config) v.push('.git/config changed');
  if (a.exclude !== b.exclude) v.push('.git/info/exclude changed');
  if (sha(JSON.stringify(a.hooks)) !== sha(JSON.stringify(b.hooks))) v.push('.git/hooks changed');
  const newFlags = b.flagged.filter((f) => !a.flagged.includes(f));
  if (newFlags.length) v.push(`skip-worktree/assume-unchanged set on: ${newFlags.join(', ')}`);
  return v;
}

/**
 * Check a step. Pass `snapshot` (preferred), or `base` (commit before the step) + `branch`.
 * Returns { violations: [{file, reason}], files, compromised }.
 */
function scopeCheck({ root, agent, snapshot: snap, base = snap && snap.head, branch = snap && snap.branch }) {
  const violations = [];
  let compromised = false;
  if (!isPipelineAgent(agent)) violations.push({ file: '-', reason: `unknown agent "${agent}"` });
  if (headSha(root) !== base) violations.push({ file: '-', reason: 'HEAD moved: agents may not commit, reset or switch commits' });
  if (branch && currentBranch(root) !== branch) violations.push({ file: '-', reason: `branch changed from ${branch} to ${currentBranch(root)}` });
  if (snap && snap.git) {
    const gv = gitStateDiff(snap.git, gitState(root));
    if (gv.length) {
      compromised = true;
      gv.forEach((reason) => violations.push({ file: '.git', reason }));
    }
  }

  const files = changedFiles(root, base);
  const policy = isPipelineAgent(agent) ? AGENTS[agent] : {};
  for (const { rel, status } of files) {
    const pathV = writeViolation(agent, rel);
    if (pathV) { violations.push({ file: rel, reason: pathV }); continue; }
    const abs = path.join(root, rel);
    if (status !== 'D' && fs.existsSync(abs) && fs.lstatSync(abs).isSymbolicLink()) {
      violations.push({ file: rel, reason: 'symlinks are not allowed' });
      continue;
    }
    const before = atBase(root, base, rel);
    const after = status === 'D' || !fs.existsSync(abs) || !fs.statSync(abs).isFile() ? '' : fs.readFileSync(abs, 'utf8');
    const add = (list) => list.forEach((reason) => violations.push({ file: rel, reason }));
    if (policy.addOnly && before) add(addOnlyViolations(before, after, rel));
    if (policy.antiCheat && isTestFile(rel)) add(compareTests(before, after, rel));
    if (policy.dataAddOnly && isDataFile(rel)) add(jsonAddOnlyViolations(before, after, rel));
  }
  return { violations, files, compromised };
}

/** Put the tree back exactly at `base` on `branch`, removing everything the step added. */
function revertStep({ root, snapshot: snap, base = snap && snap.head, branch = snap && snap.branch, files }) {
  if (snap && snap.git) {
    // Best effort; the workspace is still treated as compromised and discarded by the runner.
    const dir = gitDir(root);
    if (snap.git.config !== null) fs.writeFileSync(path.join(dir, 'config'), snap.git.config);
    if (snap.git.exclude !== null) fs.writeFileSync(path.join(dir, 'info', 'exclude'), snap.git.exclude);
    const flagged = gitState(root).flagged.filter((f) => !snap.git.flagged.includes(f));
    if (flagged.length) git(root, ['update-index', '--no-skip-worktree', '--no-assume-unchanged', '--', ...flagged]);
  }
  if (branch && currentBranch(root) !== branch) git(root, ['checkout', '-q', '-f', branch]);
  if (headSha(root) !== base) git(root, ['reset', '-q', base]);
  const list = files || changedFiles(root, base);
  // Remove new paths first, so a tracked file replaced by a directory can be restored afterwards.
  for (const { rel } of list.filter((f) => !existsAt(root, base, f.rel))) {
    fs.rmSync(path.join(root, rel), { recursive: true, force: true });
    spawnSync('git', ['rm', '-q', '-r', '--cached', '--ignore-unmatch', '--', rel], { cwd: root });
  }
  for (const { rel } of list.filter((f) => existsAt(root, base, f.rel))) {
    const abs = path.join(root, rel);
    if (fs.existsSync(abs) && fs.lstatSync(abs).isDirectory()) fs.rmSync(abs, { recursive: true, force: true });
    git(root, ['restore', `--source=${base}`, '--staged', '--worktree', '--', rel]);
  }
  const left = changedFiles(root, base);
  if (left.length) throw new Error(`revert incomplete: ${left.map((f) => f.rel).join(', ')}`);
}

/** Check, and revert the whole step on any violation. */
function enforce(opts) {
  const result = scopeCheck(opts);
  if (result.violations.length) {
    revertStep({ ...opts, files: result.files });
    return { ok: false, reverted: true, ...result };
  }
  return { ok: true, reverted: false, ...result };
}

module.exports = { snapshot, changedFiles, scopeCheck, revertStep, enforce, headSha };
