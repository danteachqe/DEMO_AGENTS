#!/usr/bin/env node
'use strict';
// =====================================================================================
// stop-dod.js — the "Definition of Done" checker
// =====================================================================================
// WHEN IT RUNS
//   Every time Claude is about to finish its reply and hand control back to you
//   (registered under Stop in .claude/settings.json).
//
// WHAT IT CHECKS (CLAUDE.md §9)
//   It reads the conversation log (transcript) to see what Claude did. If Claude changed framework
//   code in this session (src/, tests/, data/, config/, playwright.config, package.json, tsconfig),
//   then, AFTER the last such change, all of these must be true:
//     1. a reviewer agent (Code-reviewer / test-reviewer / reviewer) returned a verdict
//     2. Playwright tests were run and printed results ("3 passed", "1 failed" ... failures are OK
//        as long as they were run and reported)
//     3. no fixed delays (waitForTimeout, sleep, ...) remain in src/ or tests/
//   And always: no temporary heal files (_heal_probe.ts, _heal_snapshot*.html) are left behind.
//   If the changed files are back to exactly what's on origin/main, nothing needs review.
//
// WHAT HAPPENS IF SOMETHING IS MISSING
//   It "blocks" the stop: Claude is NOT allowed to finish and gets the list of missing items, so it
//   keeps working (runs the reviewer, runs the tests, ...).
//   Safety valve: after MAX_BLOCKS (3) blocks in a row for the same prompt it lets Claude stop,
//   with a visible "DoD NOT MET" warning, so an impossible requirement can't loop forever.
// =====================================================================================

const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, projectDir, relPath, gitLines, findDelays, inDelayScope, walkFiles } = require('./lib/common');
const { allSegments } = require('./lib/shell');
const { segmentMayWrite } = require('./lib/writes');

// ---- Settings: which tools/agents/paths/commands count for the checks above ----
const MAX_BLOCKS = 3;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const REVIEWERS = new Set(['reviewer', 'Code-reviewer', 'test-reviewer']);
const TEST_RUNNERS = new Set(['test-runner']);
const DOD_SCOPE = /^(src\/|tests\/|data\/|config\/(?!.*\.md$)|playwright\.config\.[cm]?[jt]s$|package\.json$|tsconfig\.json$)/;
const DOD_SHELL_PATH = /(^|[^\w-])(src|tests|data|config)\/|playwright\.config\.|(^|[^\w-])(package|tsconfig)\.json/;
const TEST_CMD = /\bplaywright(\.cmd)?\s+test\b|\bnpm(\.cmd)?\s+(run\s+)?test\b/;
const TEST_RESULTS = /\b\d+\s+(passed|failed|flaky|skipped|did not run|interrupted)\b/;

function readJsonl(file) {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

function resultText(block) {
  const c = block.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join('\n');
  return '';
}

/**
 * Reads the session log (and each subagent's log) and returns every tool call Claude made:
 * { name: 'Edit' | 'Bash' | 'Agent' ..., input, ts (time), result: { text, isError, ts } }.
 */
function loadToolUses(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) throw new Error(`transcript not found: ${transcriptPath}`);
  const files = [transcriptPath];
  const subDir = path.join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents');
  if (fs.existsSync(subDir)) {
    for (const f of fs.readdirSync(subDir)) if (f.endsWith('.jsonl')) files.push(path.join(subDir, f));
  }
  const uses = new Map();
  const results = new Map();
  for (const f of files) {
    for (const o of readJsonl(f)) {
      const content = o.message && o.message.content;
      if (!Array.isArray(content)) continue;
      const ts = Date.parse(o.timestamp) || 0;
      for (const b of content) {
        if (b.type === 'tool_use') uses.set(b.id, { id: b.id, name: b.name, input: b.input || {}, ts });
        else if (b.type === 'tool_result') results.set(b.tool_use_id, { ts, isError: !!b.is_error, text: resultText(b) });
      }
    }
  }
  return [...uses.values()].map((u) => ({ ...u, result: results.get(u.id) || null }));
}

/** If this tool call changed framework code, returns a short description of it; otherwise null. */
function codeEditOf(use, root) {
  if (EDIT_TOOLS.has(use.name)) {
    const rel = relPath(root, use.input.file_path || use.input.notebook_path);
    return rel && DOD_SCOPE.test(rel) ? rel : null;
  }
  if (SHELL_TOOLS.has(use.name)) {
    const seg = allSegments(use.input.command).find((s) => segmentMayWrite(s, DOD_SHELL_PATH));
    return seg ? `(shell) ${seg.join(' ').slice(0, 80)}` : null;
  }
  return null;
}

const doneAt = (u) => (u.result ? u.result.ts : 0);

/**
 * In-scope files that differ from origin/main (or HEAD when there is no origin/main), including
 * untracked ones. Returns null when this isn't a git repo, so the transcript alone decides.
 * Restoring files to their published state is therefore not a change that needs review.
 */
function changedInScope(root) {
  let base = 'HEAD';
  try { gitLines(root, ['rev-parse', '--verify', '--quiet', 'origin/main']); base = 'origin/main'; } catch { /* no remote */ }
  try {
    const files = [
      ...gitLines(root, ['diff', '--name-only', base]),
      ...gitLines(root, ['ls-files', '-o', '--exclude-standard']),
    ];
    return files.filter((f) => DOD_SCOPE.test(f));
  } catch {
    return null;
  }
}

/** Runs all Definition-of-Done checks; returns the list of what is still missing (empty = done). */
function checkDoD(input) {
  const root = projectDir(input);
  const uses = loadToolUses(input.transcript_path);
  const missing = [];

  const edits = [];
  for (const u of uses) {
    const what = codeEditOf(u, root);
    if (what) edits.push({ what, ts: Math.max(u.ts, doneAt(u)) });
  }

  const changed = edits.length ? changedInScope(root) : null;
  if (edits.length && !(changed && changed.length === 0)) {
    const lastEdit = Math.max(...edits.map((e) => e.ts));
    const after = (u) => u.result && !u.result.isError && u.result.ts >= lastEdit;
    const isAgent = (u, set) => AGENT_TOOLS.has(u.name) && set.has(u.input.subagent_type);

    // A background agent's launch acknowledgement is not a verdict; its real result arrives later.
    const verdict = (u) => after(u) && !/Async agent launched/i.test(u.result.text);
    if (!uses.some((u) => isAgent(u, REVIEWERS) && verdict(u))) {
      missing.push('No reviewer verdict after the last code change. Run the reviewer agent on the changed files.');
    }
    // A failing run exits non-zero (is_error), but its pass/fail counts still count as results.
    const ranTests = uses.some((u) => (isAgent(u, TEST_RUNNERS) && after(u))
      || (SHELL_TOOLS.has(u.name) && u.result && u.result.ts >= lastEdit
        && TEST_CMD.test(String(u.input.command || '')) && TEST_RESULTS.test(u.result.text)));
    if (!ranTests) {
      missing.push('No Playwright test results after the last code change. Run `npx playwright test <file> --reporter=list` ' +
        'and report the outcome (failures are OK if reported).');
    }

    const delays = [];
    for (const f of [...walkFiles(path.join(root, 'src')), ...walkFiles(path.join(root, 'tests'))]) {
      const rel = relPath(root, f);
      if (!inDelayScope(rel)) continue;
      findDelays(fs.readFileSync(f, 'utf8')).forEach((h) => delays.push(`${rel}:${h.line} ${h.label}`));
    }
    if (delays.length) missing.push(`Fixed delays remain:\n    ${delays.join('\n    ')}`);
  }

  const leftovers = fs.readdirSync(root).filter((f) => f === '_heal_probe.ts' || /^_heal_snapshot.*\.html$/.test(f));
  if (leftovers.length) missing.push(`Temporary heal files left behind: ${leftovers.join(', ')}. Delete them.`);

  return missing;
}

/** Small temp file that remembers how many times in a row this prompt was blocked. */
function stateFile(input) {
  const dir = input.scratchpad_dir && fs.existsSync(input.scratchpad_dir) ? input.scratchpad_dir : os.tmpdir();
  return path.join(dir, `dod-stop-${String(input.session_id || 'nosession').replace(/[^\w-]/g, '')}.json`);
}

// ---- Main: all good → stay silent (Claude stops). Something missing → block, up to MAX_BLOCKS. ----
run((input) => {
  const missing = checkDoD(input);
  const sf = stateFile(input);
  if (!missing.length) {
    fs.rmSync(sf, { force: true });
    return null;
  }

  let state = {};
  try { state = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch { state = {}; }
  const samePrompt = input.prompt_id ? state.promptId === input.prompt_id : !!input.stop_hook_active;
  const count = (samePrompt ? state.count || 0 : 0) + 1;
  fs.writeFileSync(sf, JSON.stringify({ promptId: input.prompt_id || null, count }));

  const list = missing.map((m) => `  - ${m}`).join('\n');
  if (count > MAX_BLOCKS) {
    return { systemMessage: `DoD NOT MET (stop allowed after ${MAX_BLOCKS} blocked attempts):\n${list}` };
  }
  return {
    decision: 'block',
    reason: `Definition of Done not met (CLAUDE.md §9), attempt ${count}/${MAX_BLOCKS}:\n${list}\n` +
      'Fix these, or if one cannot be done, say exactly why in your final message.',
  };
});
