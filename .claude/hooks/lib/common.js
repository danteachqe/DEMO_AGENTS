'use strict';
// =====================================================================================
// lib/common.js — SHARED TOOLBOX used by every hook
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   Common code for all hooks, plus two rules that apply everywhere: a broken hook blocks, and
//   tests may not use fixed waits.
//
// THE RULES
//   1. Fail closed: if a hook crashes (bug, missing package, bad input), the action is BLOCKED,
//      not allowed. A broken guard must never become an open door. (Exception: post-delays.js
//      runs after the edit is saved, so a crash there can only report the error.)
//   2. Fixed delays are not allowed in code under src/ and tests/. These are detected:
//        waitForTimeout(...)  setTimeout(...)  sleep(...)  pace(...)  import from 'timers/promises'
//      Lines that are only comments are ignored. Use waitFor* / expect(...) instead; slow demos
//      use STEP_DELAY (Playwright slowMo). Used by post-delays.js and stop-dod.js.
//
// ALSO HERE (no rules, just helpers): read the JSON Claude Code sends, print the hook's answer,
// turn paths into project-relative ones, ask git for the current branch / changed files.
//
// HOW A HOOK TALKS TO CLAUDE CODE: Claude Code sends JSON on stdin (tool name, input, ...); the
// hook answers with JSON on stdout, or nothing = "no objection". Exit code 2 = blocking error.
// =====================================================================================

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

/** Reads and parses the JSON that Claude Code sends on stdin. */
function readInput() {
  const raw = fs.readFileSync(0, 'utf8');
  if (!raw.trim()) throw new Error('empty hook input on stdin');
  const input = JSON.parse(raw);
  if (!input || typeof input !== 'object') throw new Error('hook input is not a JSON object');
  return input;
}

/** The project root folder (Claude Code sets CLAUDE_PROJECT_DIR for hooks). */
function projectDir(input) {
  return path.resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
}

/** Project-relative POSIX path, or null when the file is outside the project. */
function relPath(root, file) {
  if (!file || typeof file !== 'string') return null;
  const rel = path.relative(root, path.resolve(root, file));
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

function git(cwd, args) {
  // quotePath=false: non-ASCII file names come back verbatim, not as quoted octal escapes.
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function gitLines(cwd, args) {
  return git(cwd, args).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

/** Current branch name, or null when HEAD is detached. */
function currentBranch(cwd) {
  try {
    return git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']).trim() || null;
  } catch {
    return null;
  }
}

function emit(obj) {
  if (obj) process.stdout.write(JSON.stringify(obj));
}

/**
 * Builds the answer a PreToolUse hook prints: decision is 'allow' | 'ask' | 'deny', and the
 * reasons are shown to the user (ask) or to Claude (deny).
 */
function preToolDecision(decision, reasons) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: decision,
      permissionDecisionReason: reasons.join('\n'),
    },
  };
}

/** Run a hook body; it returns an output object (or null). Crashes exit 2 (fail closed). */
function run(main) {
  try {
    const input = readInput();
    emit(main(input));
    process.exitCode = 0;
  } catch (err) {
    const name = path.basename(process.argv[1] || 'hook');
    process.stderr.write(`[${name}] internal error, failing closed: ${(err && err.stack) || err}\n`);
    process.exitCode = 2;
  }
}

// ---- Fixed-delay detection (shared by post-delays.js and stop-dod.js) ----
// Patterns that mean "wait a fixed amount of time". Only code files under tests/ and src/ are
// scanned, and lines that are only comments are ignored.

const DELAY_PATTERNS = [
  { re: /\bwaitForTimeout\s*\(/, label: 'waitForTimeout()' },
  { re: /\bsetTimeout\s*\(/, label: 'setTimeout()' },
  { re: /\bsleep\s*\(/, label: 'sleep()' },
  { re: /\bpace\s*\(/, label: 'pace() (removed: pacing is slowMo via STEP_DELAY)' },
  { re: /['"](node:)?timers\/promises['"]/, label: 'timers/promises import' },
];

const DELAY_SCOPES = [/^tests\//, /^src\//];
const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs)$/;

function inDelayScope(rel) {
  return !!rel && CODE_EXT.test(rel) && DELAY_SCOPES.some((re) => re.test(rel));
}

/** Returns [{line, label, text}] for fixed delays in source text, ignoring comment-only lines. */
function findDelays(text) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
    for (const p of DELAY_PATTERNS) {
      if (p.re.test(line)) hits.push({ line: i + 1, label: p.label, text: t.slice(0, 120) });
    }
  });
  return hits;
}

/** Every file under `dir` (recursively), skipping node_modules and hidden folders. */
function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, out);
    else out.push(p);
  }
  return out;
}

const DELAY_RULE =
  'Rule: no fixed delays in tests/ or src/. Use waitFor* / web-first ' +
  'assertions. Visible pacing for demos is Playwright slowMo driven by STEP_DELAY in playwright.config.ts.';

module.exports = {
  projectDir, relPath, gitLines, currentBranch, preToolDecision, run,
  findDelays, inDelayScope, walkFiles, DELAY_RULE,
};
