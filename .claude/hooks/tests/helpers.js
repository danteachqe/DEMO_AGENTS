'use strict';
// =====================================================================================
// tests/helpers.js — TEST TOOLBOX (not a test itself)
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Small helpers shared by all test files, so each test can start a hook the way Claude Code
//   does and read its answer.
//
// WHAT IS IN HERE
//   runHook(script, json)  – starts a hook and sends it JSON, exactly like Claude Code would
//   decision(result)       – reads the answer: "deny", "ask", "none" (= allowed) or "crash"
//   reasonOf(result)       – the reason text the hook gave
//   tmpDir / tmpRepo       – an empty temp folder / a temp git repo to test in
//   frameworkRepo          – a temp copy of the mini framework project from tests/fixtures/
//   writeFile              – creates a file (and its folders) inside a temp project
// =====================================================================================
const { spawnSync, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOKS = path.resolve(__dirname, '..');

/** Run a hook script with a JSON (or raw string) payload on stdin. */
function runHook(script, input, projectDir, env = {}) {
  const base = { ...process.env };
  delete base.PIPELINE_HEADLESS;
  const r = spawnSync(process.execPath, [path.join(HOOKS, script)], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: { ...base, CLAUDE_PROJECT_DIR: projectDir || os.tmpdir(), ...env },
  });
  const out = r.stdout && r.stdout.trim() ? JSON.parse(r.stdout) : null;
  return { code: r.status, out, stderr: r.stderr };
}

/** PreToolUse decision: allow-by-silence is "none"; crash is "crash". */
function decision(res) {
  if (res.code === 2) return 'crash';
  const d = res.out && res.out.hookSpecificOutput && res.out.hookSpecificOutput.permissionDecision;
  return d || 'none';
}

function reasonOf(res) {
  return (res.out && res.out.hookSpecificOutput && res.out.hookSpecificOutput.permissionDecisionReason) || '';
}

function tmpDir(prefix = 'hooktest-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root, rel, content = 'x\n') {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

/** A git repo on main with an initial commit containing `files`. */
function tmpRepo(files = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt', 'src/pages/HomePage.ts']) {
  const dir = tmpDir('hookrepo-');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  files.forEach((f) => writeFile(dir, f));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  return { dir, git };
}

const PROJECT = path.resolve(HOOKS, '..', '..');
// Frozen copies of framework files, so the suite doesn't depend on the live framework existing.
const FIXTURES = path.join(__dirname, 'fixtures');
const FIXTURE_FILES = ['src/pages/BasePage.ts', 'src/pages/HomePage.ts', 'src/pages/ReservePage.ts',
  'tests/book-flight-visa.spec.ts', 'data/book-flight-visa.json', 'specs/book-flight-visa.md'];

/** A git repo on branch `main` holding the fixture framework files (origin/main = HEAD). */
function frameworkRepo() {
  const r = tmpRepo(['README.md']);
  for (const f of FIXTURE_FILES) writeFile(r.dir, f, fs.readFileSync(path.join(FIXTURES, f), 'utf8').replace(/\r\n/g, '\n'));
  writeFile(r.dir, '.gitignore', 'node_modules/\ntest-results/\nruns/\n.env\n');
  r.git('add', '-A');
  r.git('commit', '-q', '-m', 'framework');
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  r.head = () => r.git('rev-parse', 'HEAD').trim();
  r.read = (rel) => fs.readFileSync(path.join(r.dir, rel), 'utf8');
  return r;
}

module.exports = { HOOKS, PROJECT, runHook, decision, reasonOf, tmpDir, writeFile, tmpRepo, frameworkRepo };
