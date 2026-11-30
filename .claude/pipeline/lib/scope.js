'use strict';
// =====================================================================================
// lib/scope.js — the "referee" of the unattended pipeline
// =====================================================================================
// IN PLAIN ENGLISH
//   Hooks can be fooled in theory (a clever shell command, test code that writes files ...).
//   So the pipeline doesn't just trust them. It works like a referee with a photo:
//     1. snapshot()  – before an agent's step: "take a photo" of the repo (commit, branch, git internals)
//     2. the agent does its work
//     3. enforce()   – after the step: compare the repo to the photo. Every changed file is checked
//                      against that agent's row in hooks/lib/policy.js (allowed paths, add-only,
//                      anti-cheat, data add-only).
//     4. If anything is wrong, revertStep() puts EVERY file back exactly as in the photo,
//        so a bad step leaves no trace. How the change was made doesn't matter.
//   If git's own internals were touched (.git/config, hooks, refs ...), the result is marked
//   "compromised" and the runner must throw the folder away and start from a fresh clone.
//
// USE (from the runner):
//   const snap = snapshot(root);
//   ...run agent...
//   const r = enforce({ root, agent: 'test-writer', snapshot: snap });
//   if (!r.ok) { /* step was reverted; r.violations says why; if r.compromised, re-clone */ }
//
// Technical details:
// The authority on what an agent step changed. Before every step the runner takes snapshot();
// after it, enforce(): it diffs the working tree against the snapshot's commit, checks every change
// against the agent's policy (paths, add-only, anti-cheat, data add-only), and on any violation
// reverts the whole step. It doesn't matter whether the change came from Edit, a shell trick, git,
// or test code run by Playwright.
//
// It also compares git internals (refs, config, hooks, info/exclude, skip-worktree/assume-unchanged
// flags). Those can't be trusted after a change, so the result is marked `compromised`: the runner
// must discard the workspace and continue from a fresh clone.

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
