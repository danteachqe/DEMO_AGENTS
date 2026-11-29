#!/usr/bin/env node
'use strict';
// Stop hook: Definition of Done (CLAUDE.md §9).
// If this session changed framework code (src/, tests/, data/, config files), finishing is blocked
// until, after the last such change:
//   1. a reviewer agent has returned a verdict, and
//   2. a Playwright run has produced results (passes or reported failures).
// It also always blocks while _heal_probe.ts / _heal_snapshot*.html are left behind, and blocks while
// edited code contains fixed delays.
// It blocks at most MAX_BLOCKS times in a row for the same prompt. After that it lets the stop
// through with a visible "DoD NOT MET" message, so a DoD that can't be met can't trap the session.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, projectDir, relPath, gitLines, findDelays, inDelayScope, walkFiles } = require('./lib/common');
const { allSegments } = require('./lib/shell');
const { segmentMayWrite } = require('./lib/writes');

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

/** Tool uses from the main transcript and all subagent transcripts, with their results. */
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

function stateFile(input) {
  const dir = input.scratchpad_dir && fs.existsSync(input.scratchpad_dir) ? input.scratchpad_dir : os.tmpdir();
  return path.join(dir, `dod-stop-${String(input.session_id || 'nosession').replace(/[^\w-]/g, '')}.json`);
}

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
