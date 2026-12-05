'use strict';
// =====================================================================================
// lib/writes.js — SHELL SIDE DOOR: "the shell may not change selectors without asking you"
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   pre-edit.js stops Claude from editing src/pages/ with the Edit tool; this file stops it from
//   doing the same thing through a shell command. If a command MIGHT change src/pages/,
//   pre-bash.js asks you first.
//
// THE RULES — a command "may change src/pages/" when:
//   1. It names src/pages and is not a read-only command.
//        cat src/pages/HomePage.ts                 → fine (only reads)
//        sed -i 's/a/b/' src/pages/HomePage.ts     → ASK  (-i edits the file)
//        rm src/pages/HomePage.ts                  → ASK
//        echo x > src/pages/HomePage.ts            → ASK  (output redirected into it)
//        node -e "...src/pages..."                 → ASK  (inline code that names it)
//   2. It hits src/pages WITHOUT naming it, by targeting a parent folder or a wildcard:
//        rm -rf src     rm -rf .     rm -rf *      → ASK
//        cd src && rm -rf pages                    → ASK  (cd is followed)
//        git -C src clean -fd                      → ASK
//        git reset --hard / git clean / git stash  → ASK  (they rewrite the whole folder tree)
//   Never counted: read-only commands (cat, grep, ls, git status/diff/log, ...), `npx playwright`
//   and `npx tsc`. mkdir on a parent folder (mkdir src) is fine, but `mkdir src/pages/x` still asks.
//   git add/commit are checked by pre-bash.js's own rules.
//
//   It is deliberately cautious: when unsure it says "may change", so you get asked.
// =====================================================================================

const path = require('path');
const { baseName, isRedirect } = require('./shell');

// Commands that only read files (when used without their in-place / delete flags).
const READ_ONLY = new Set([
  'cat', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'rg', 'ls', 'dir', 'wc', 'diff', 'file',
  'stat', 'type', 'echo', 'printf', 'find', 'sed', 'awk', 'sort', 'uniq', 'cut', 'tr', 'nl',
  'get-content', 'gc', 'select-string', 'sls', 'get-childitem', 'gci', 'get-item', 'test-path',
  'resolve-path', 'measure-object', 'npx', 'node', 'ts-node',
]);
// git subcommands that don't touch working-tree files. add/commit only change the index or history;
// pre-bash.js checks them with its own rules.
const GIT_READ_ONLY = new Set([
  'diff', 'log', 'show', 'status', 'blame', 'ls-files', 'grep', 'check-ignore', 'rev-parse', 'add',
  'commit',
]);
const INPLACE_FLAG = /^(-i\S*|--in-place\S*|-delete|-exec\S*|-execdir|-ok)$/;

function segmentCommand(seg) {
  // Skip env assignments and common wrappers to find the real command.
  const wrappers = new Set(['env', 'command', 'builtin', 'nohup', 'time', 'nice', 'sudo', 'exec', 'xargs']);
  let i = 0;
  while (i < seg.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(seg[i]) || wrappers.has(baseName(seg[i])))) i++;
  return { name: baseName(seg[i] || '').replace(/\.exe$/, ''), index: i };
}

/**
 * True when the segment mentions a path matching `pathRe` and either redirects output or runs
 * a command that is not known to be read-only. `node`/`npx` count as writes when they get
 * inline code (-e / -p / --eval) that mentions the path.
 */
function segmentMayWrite(seg, pathRe) {
  const mentions = seg.some((t) => pathRe.test(t.replace(/\\/g, '/')));
  if (!mentions) return false;
  // A redirect is a write only when its target is a matching path (2>&1, >/dev/null are not).
  if (seg.some((t, i) => isRedirect(t) && t.includes('>') && pathRe.test(String(seg[i + 1] || '').replace(/\\/g, '/')))) {
    return true;
  }
  return commandMayWrite(seg);
}

/** True when the segment's command is not known to be read-only (ignores which paths it names). */
function commandMayWrite(seg) {
  const { name, index } = segmentCommand(seg);
  const args = seg.slice(index + 1);
  if (name === 'git') {
    const sub = args.find((a) => !a.startsWith('-'));
    return !GIT_READ_ONLY.has(sub);
  }
  if (name === 'node' || name === 'npx' || name === 'ts-node') {
    return args.some((a) => /^(-e|-p|--eval|--print)$/.test(a));
  }
  if (!READ_ONLY.has(name)) return true;
  return args.some((a) => INPLACE_FLAG.test(a));
}

// ---- writes aimed at a protected directory or any of its ancestors ----
// segmentMayWrite only sees a path that literally names the directory. `rm -rf src`, `rm -rf .`,
// `rm -rf *`, `cd src && rm -rf pages` or `git -C src clean -fd` change it without naming it.

const NAVIGATION = new Set(['cd', 'pushd', 'chdir', 'set-location', 'sl', 'push-location']);
const CREATE_ONLY = new Set(['mkdir', 'md']); // can't change existing files
const NPX_SAFE = new Set(['playwright', 'tsc']);
const GIT_GLOBAL_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix']);
const IS_WIN = process.platform === 'win32';

/** Absolute POSIX path (Git Bash /c/... and backslashes handled; lower-cased on Windows). */
function toAbs(p, base) {
  let s = String(p).replace(/\\/g, '/');
  if (IS_WIN) s = s.replace(/^\/([a-zA-Z])(\/|$)/, '$1:/');
  const abs = path.resolve(base, s).replace(/\\/g, '/');
  return IS_WIN ? abs.toLowerCase() : abs;
}

function globPart(part) {
  const re = part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]');
  return new RegExp(`^${re}$`, IS_WIN ? 'i' : '');
}

/** True when `target` (may contain * ? **) is `dir`, inside it, or one of its ancestors. */
function overlaps(target, dir) {
  const t = target.split('/').filter(Boolean);
  const d = dir.split('/').filter(Boolean);
  for (let i = 0; i < Math.min(t.length, d.length); i++) {
    if (t[i] === '**') return true;
    if (!globPart(t[i]).test(d[i])) return false;
  }
  return true;
}

/** Operands of a command: plain arguments plus the value of --flag=value. */
function operands(args) {
  return args.filter((a) => !isRedirect(a)).flatMap((a) => {
    if (!a.startsWith('-')) return [a];
    const eq = a.indexOf('=');
    return eq > 0 ? [a.slice(eq + 1)] : [];
  });
}

/** Quoted string literals in inline code (node -e "..."). */
function literals(args) {
  return args.flatMap((a) => [...a.matchAll(/(['"`])([^'"`\n]+)\1/g)].map((m) => m[2]));
}

/** Paths a writing git command may touch, resolved against `base` (handles -C). */
function gitTargets(args, base) {
  let i = 0;
  let dir = base;
  while (i < args.length && args[i].startsWith('-')) {
    if (GIT_GLOBAL_WITH_VALUE.has(args[i])) {
      if (args[i] === '-C') dir = toAbs(args[i + 1] || '.', dir);
      i += 2;
    } else {
      i += 1;
    }
  }
  const sub = args[i] || '';
  if (GIT_READ_ONLY.has(sub)) return { dir, paths: [] };
  const rest = args.slice(i + 1);
  const paths = operands(rest);
  // Path-less commands that rewrite the whole working tree.
  const wholeTree = sub === 'clean' || (sub === 'reset' && rest.includes('--hard'))
    || (sub === 'stash' && !['list', 'show'].includes(rest[0]));
  if (wholeTree && !rest.includes('--')) paths.push('.');
  return { dir, paths };
}

/**
 * Operands of writing commands in `segments` that are `dirRel` (project-relative), inside it, or
 * one of its ancestors. Tracks cd / Set-Location across segments, starting at `cwd`.
 */
function protectedDirTargets(segments, { root, cwd, dirRel }) {
  const dir = toAbs(dirRel, root);
  let here = toAbs(cwd || root, root);
  const hits = [];
  for (const seg of segments) {
    const { name, index } = segmentCommand(seg);
    const args = seg.slice(index + 1);
    if (NAVIGATION.has(name)) {
      const dest = operands(args)[0];
      if (dest && dest !== '-') here = toAbs(dest, here);
      continue;
    }
    if (CREATE_ONLY.has(name)) continue;

    let base = here;
    let paths;
    if (name === 'git') {
      ({ dir: base, paths } = gitTargets(args, here));
    } else if (['node', 'npx', 'ts-node'].includes(name) && args.some((a) => /^(-e|-p|--eval|--print)$/.test(a))) {
      paths = literals(args);
    } else if (name === 'npx') {
      const pkg = args.find((a) => !a.startsWith('-'));
      paths = NPX_SAFE.has(pkg) ? [] : operands(args.slice(args.indexOf(pkg) + 1));
    } else if (commandMayWrite(seg)) {
      paths = operands(args);
    } else {
      paths = [];
    }
    for (const p of paths) if (overlaps(toAbs(p, base), dir)) hits.push(p);
  }
  return [...new Set(hits)];
}

module.exports = { segmentMayWrite, protectedDirTargets };
