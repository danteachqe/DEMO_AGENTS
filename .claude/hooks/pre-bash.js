#!/usr/bin/env node
'use strict';
// PreToolUse hook for Bash and PowerShell.
// deny: git push to main, force pushes / --force, --no-verify and hook bypasses,
//       `git add -A` (or -u / .) while more than 3 deletions would be staged,
//       commits that include files on the CLAUDE.md never-commit list.
// ask:  commits carrying more than 3 staged deletions; shell writes into src/pages/, including writes
//       aimed at a directory that contains it (rm -rf src, rm -rf *, cd src && ..., git -C src clean).
//       In headless runs (permission_mode dontAsk or PIPELINE_HEADLESS=1) every ask becomes deny.
// Pipeline agents (lib/policy.js): no shell, except test-runner's `npx playwright` allowlist.

const path = require('path');
const { run, projectDir, gitLines, currentBranch, preToolDecision } = require('./lib/common');
const { allSegments, executedSegments, splitSegments, baseName } = require('./lib/shell');
const { policyFor, isHeadless, playwrightAllowlistViolation } = require('./lib/policy');
const { segmentMayWrite, protectedDirTargets } = require('./lib/writes');

const PROTECTED_BRANCH = 'main';
const MAX_DELETIONS = 3;

// CLAUDE.md §6 never-commit list (project-relative POSIX paths).
const NEVER_COMMIT = [
  { re: /(^|\/)\.env$/, label: '.env file' },
  { re: /(^|\/)\.env\.(?!example$)[^/]+$/, label: '.env.* file' },
  { re: /(^|\/)node_modules\//, label: 'node_modules/' },
  { re: /(^|\/)test-results\//, label: 'test-results/' },
  { re: /(^|\/)playwright-report\//, label: 'playwright-report/' },
  { re: /(^|\/)blob-report\//, label: 'blob-report/' },
  { re: /(^|\/)playwright\/\.cache\//, label: 'playwright/.cache/' },
  { re: /(^|\/)[^/]*trace[^/]*\.zip$/i, label: 'Playwright trace' },
  { re: /(^|\/)screenshots?\//i, label: 'screenshot folder' },
  { re: /^(?!docs\/|\.github\/).*\.(png|jpe?g|webm)$/i, label: 'screenshot/video (outside docs/)' },
  { re: /(^|\/)_heal_probe\.ts$/, label: 'heal probe script' },
  { re: /(^|\/)_heal_snapshot[^/]*\.html$/, label: 'heal snapshot' },
];

// git global options that take a separate value.
const GLOBAL_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix']);

function parseGit(seg) {
  const gi = seg.findIndex((t) => /^git(\.exe)?$/.test(baseName(t)));
  if (gi < 0) return null;
  const globals = [];
  let dir = null;
  let i = gi + 1;
  while (i < seg.length && seg[i].startsWith('-')) {
    const t = seg[i];
    if (GLOBAL_WITH_VALUE.has(t)) {
      globals.push([t, seg[i + 1] || '']);
      if (t === '-C') dir = seg[i + 1];
      i += 2;
    } else {
      globals.push([t, '']);
      i += 1;
    }
  }
  return { sub: seg[i] || '', args: seg.slice(i + 1), globals, dir };
}

function shortFlags(args) {
  // Combined short flags such as -nm or -fu; ignores long options.
  return args.filter((a) => /^-[A-Za-z]+$/.test(a)).join('');
}

const PUSH_WITH_VALUE = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);

function checkPush(g, cwd, deny) {
  const { args } = g;
  if (args.some((a) => /^--force(-with-lease|-if-includes)?(=|$)/.test(a)) || shortFlags(args).includes('f')) {
    deny.push('Force push is not allowed (CLAUDE.md §6: never force-push).');
  }
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (PUSH_WITH_VALUE.has(args[i])) { i++; continue; }
    if (!args[i].startsWith('-')) positional.push(args[i]);
  }
  const refspecs = positional.slice(1);
  if (refspecs.some((r) => r.startsWith('+'))) deny.push('Force refspec (+ref) is not allowed (never force-push).');
  if (args.includes('--all') || args.includes('--mirror') || args.includes('--branches')) {
    deny.push(`"git push ${args.join(' ')}" would push ${PROTECTED_BRANCH}; push a feature branch instead.`);
    return;
  }
  const branch = currentBranch(cwd);
  const targets = refspecs.length
    ? refspecs.map((r) => {
      const spec = r.replace(/^\+/, '');
      const dst = spec.includes(':') ? spec.slice(spec.lastIndexOf(':') + 1) : spec;
      return dst === 'HEAD' || dst === '@' ? branch : dst;
    })
    : args.includes('--tags') ? [] : [branch];
  const hitsMain = targets.some((t) => t && t.replace(/^refs\/heads\//, '') === PROTECTED_BRANCH);
  if (hitsMain) {
    deny.push(`Direct push to ${PROTECTED_BRANCH} is blocked. Push a feature branch and open a pull request.`);
  }
}

function checkAdd(g, cwd, deny) {
  const stagesDeletions = g.args.some((a) => ['-A', '--all', '-u', '--update', '--no-ignore-removal', '.', ':/', '*'].includes(a))
    || /[Au]/.test(shortFlags(g.args));
  if (!stagesDeletions) return;
  const staged = gitLines(cwd, ['diff', '--cached', '--name-only', '--diff-filter=D']);
  const unstaged = gitLines(cwd, ['diff', '--name-only', '--diff-filter=D']);
  const total = new Set([...staged, ...unstaged]).size;
  if (staged.length > MAX_DELETIONS || total > MAX_DELETIONS) {
    deny.push(
      `"git add ${g.args.join(' ')}" blocked: ${staged.length} deletion(s) already staged, ${total} after this add ` +
      `(limit ${MAX_DELETIONS}). Stage the task's files by path, and ask the user about the deletions (CLAUDE.md §6).`,
    );
  }
}

const COMMIT_WITH_VALUE = new Set(['-m', '-F', '-C', '-c', '-t', '--message', '--file', '--author', '--date',
  '--template', '--reuse-message', '--reedit-message', '--fixup', '--squash', '--trailer', '--cleanup']);

function checkCommit(g, cwd, deny, ask) {
  const { args } = g;
  if (shortFlags(args).includes('n')) deny.push('git commit -n skips hooks (same as --no-verify); not allowed.');
  const pathspecs = [];
  let afterDashDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (afterDashDash) { pathspecs.push(a); continue; }
    if (a === '--') { afterDashDash = true; continue; }
    if (COMMIT_WITH_VALUE.has(a) || /^-[A-Za-z]*[mFCct]$/.test(a)) { i++; continue; }
    if (!a.startsWith('-')) pathspecs.push(a);
  }
  const all = args.includes('--all') || shortFlags(args).includes('a');
  const files = new Set(gitLines(cwd, ['diff', '--cached', '--name-only', '--diff-filter=d']));
  if (all) gitLines(cwd, ['diff', '--name-only', '--diff-filter=d']).forEach((f) => files.add(f));
  if (pathspecs.length) gitLines(cwd, ['ls-files', '-m', '-o', '--exclude-standard', '--', ...pathspecs]).forEach((f) => files.add(f));
  pathspecs.forEach((p) => files.add(p.replace(/\\/g, '/').replace(/^\.\//, '')));

  const bad = [];
  for (const f of files) {
    const hit = NEVER_COMMIT.find((r) => r.re.test(f));
    if (hit) bad.push(`${f} (${hit.label})`);
  }
  if (bad.length) {
    deny.push(`Commit blocked: never-commit files would be committed (CLAUDE.md §6):\n  - ${bad.join('\n  - ')}\n` +
      'Unstage them with `git restore --staged <file>`.');
  }
  const deletions = gitLines(cwd, ['diff', '--cached', '--name-only', '--diff-filter=D']);
  if (deletions.length > MAX_DELETIONS) {
    ask.push(`This commit includes ${deletions.length} staged deletions (limit ${MAX_DELETIONS} without confirmation, CLAUDE.md §6).`);
  }
}

function checkGit(seg, root, deny, ask) {
  const g = parseGit(seg);
  if (!g) return;
  const cwd = g.dir ? path.resolve(root, g.dir) : root;

  if (seg.includes('--no-verify')) deny.push('--no-verify is not allowed (CLAUDE.md §6: never skip hooks).');
  if (g.globals.some(([k, v]) => k === '-c' && /^core\.hookspath=/i.test(v))) {
    deny.push('Overriding core.hooksPath skips git hooks; not allowed.');
  }
  if (g.sub !== 'push' && g.args.some((a) => /^--force(=|$)/.test(a))) {
    deny.push(`git ${g.sub} --force is not allowed without explicit user approval.`);
  }
  if (g.sub === 'push') checkPush(g, cwd, deny);
  else if (g.sub === 'add') checkAdd(g, cwd, deny);
  else if (g.sub === 'commit') checkCommit(g, cwd, deny, ask);
}

run((input) => {
  const root = projectDir(input);
  const command = (input.tool_input && input.tool_input.command) || '';
  if (typeof command !== 'string') throw new Error('tool_input.command is not a string');

  const agent = input.agent_type || null;
  const policy = policyFor(agent);
  const headless = isHeadless(input);
  if (policy && !policy.unknown) {
    if (policy.bash !== 'playwright') return preToolDecision('deny', [`agent "${agent}" has no shell access.`]);
    const v = playwrightAllowlistViolation(command, splitSegments);
    return v ? preToolDecision('deny', [`agent "${agent}": ${v}. Allowed: npx playwright test [tests/*.spec.ts] [safe flags] | npx playwright show-trace <test-results/**/trace.zip>`]) : null;
  }
  if (policy && policy.unknown && headless) return preToolDecision('deny', [`unknown agent "${agent}" has no shell access in headless runs.`]);

  const deny = [];
  const ask = [];
  const segments = allSegments(command);
  for (const seg of segments) {
    checkGit(seg, root, deny, ask);
    if (segmentMayWrite(seg, /(^|[^\w-])src\/pages\b/)) {
      ask.push('This shell command may change files in src/pages/ (selectors). User approval required (CLAUDE.md §7).');
    }
  }
  // Writes aimed at src/pages without naming it: an ancestor (src, ., *, ..), a cd into it, git -C.
  const targets = protectedDirTargets(executedSegments(command), { root, cwd: input.cwd, dirRel: 'src/pages' });
  if (targets.length) {
    ask.push(`This shell command may change files in src/pages/ (selectors): it writes to ${targets.join(', ')}, ` +
      'which is src/pages or contains it. User approval required (CLAUDE.md §7).');
  }
  if (deny.length) return preToolDecision('deny', [...new Set(deny)]);
  if (ask.length && headless) return preToolDecision('deny', [...new Set(ask)].map((a) => `${a} (headless run: approval impossible, denied)`));
  if (ask.length) return preToolDecision('ask', [...new Set(ask)]);
  return null;
});
