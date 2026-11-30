'use strict';
// =====================================================================================
// lib/policy.js — the permissions table: "who may change what"
// =====================================================================================
// This is the ONE place to read (and edit) to see what each pipeline agent is allowed to do.
// Three different layers read it, so they always agree:
//   1. the hooks (pre-edit.js, pre-bash.js)  → stop a bad action before it happens (early feedback)
//   2. the runner's scope check (pipeline/lib/scope.js) → after each step, checks the actual files
//      on disk and reverts the step on any violation (the real authority)
//   3. the CI gate (pipeline/gate.js)         → checks the final pull request diff
//
// WHAT'S IN HERE
//   PROTECTED  – files nobody in the pipeline may change (Claude config, CI, CLAUDE.md, config/,
//                package.json, .env ...)
//   ARTIFACTS  – generated folders (test-results/, node_modules/ ...) that are not "changes"
//   AGENTS     – one row per pipeline agent: which paths it may write, and extra rules
//   test-runner shell allowlist – the exact `npx playwright ...` commands it may run
//
// TO ADD A NEW AGENT: add a row to AGENTS, then run the hook tests (see CLAUDE.md §9).
// =====================================================================================

/**
 * Normalise a project-relative path the way Windows resolves it, so case variants, trailing dots
 * or spaces, and alternate data streams (CLAUDE.md:stream) can't dodge path rules.
 */
function normalizeRel(rel) {
  return String(rel).replace(/\\/g, '/').split('/')
    .map((seg) => seg.replace(/:.*$/, '').replace(/[. ]+$/, (m) => (seg === '.' || seg === '..' ? m : '')))
    .join('/').toLowerCase();
}

/** Paths no agent may ever change, and that headless runs may never change (matched on normalizeRel). */
const PROTECTED = [
  /^\.claude(\/|$)/, /^\.github(\/|$)/, /^\.git(\/|$)/, /^claude\.md$/, /^codex(\/|$)/, /^\.husky(\/|$)/, /^\.vscode(\/|$)/,
  /^playwright\.config\.[cm]?[jt]s$/, /^package(-lock)?\.json$/, /^tsconfig[^/]*\.json$/, /^config(\/|$)/,
  /^\.gitignore$/, /^\.gitattributes$/, /(^|\/)\.env[^/]*$/, /(^|\/)\.npmrc$/,
];

/** Generated artifacts that may appear during a step without being a change. */
const ARTIFACTS = [/^runs\//, /^node_modules\//, /^test-results\//, /^playwright-report\//, /^blob-report\//, /^playwright\/\.cache\//];

/** Files Playwright would run as tests (default testMatch) and that anti-cheat checks. */
const TEST_FILE = /^tests\/.*\.(spec|test)\.[cm]?[jt]sx?$/;
const DATA_FILE = /^data\/.*\.json$/;

/**
 * The agents of the unattended pipeline, in the order they usually run:
 *   test-designer   writes the plain-English spec (specs/<name>.md)
 *   pom-builder     adds Page Objects / new members (never edits existing ones)
 *   test-writer     writes the test and its data file
 *   selector-healer proposes selector fixes in its runs/ JSON only; the runner applies them
 *   test-runner     runs Playwright (the only agent with any shell access)
 *   reviewer        reads and reports; writes nothing but its runs/ JSON
 *
 * Meaning of each field:
 * write:      path patterns the agent may create or modify (besides its own runs/ JSON).
 * addOnly:    existing class members/statements must stay identical; only additions allowed
 *             (existing locator changes go through the runner's validated apply).
 * antiCheat:  test files: no assertion/test-count drops, no new skip/only/try-catch/... constructs.
 * dataAddOnly: existing values in data/*.json may not change; new keys/files are fine.
 * bash:       false = no shell at all; 'playwright' = test-runner allowlist only.
 */
const AGENTS = {
  'test-designer': { write: [/^specs\/[^/]+\.md$/], bash: false },
  'pom-builder': { write: [/^src\/pages\/[^/]+\.ts$/, /^src\/components\/[^/]+\.ts$/], addOnly: true, bash: false },
  'test-writer': { write: [/^tests\/[^/]+\.spec\.ts$/, /^data\/[^/]+\.json$/], antiCheat: true, dataAddOnly: true, bash: false },
  'selector-healer': { write: [], bash: false },
  'test-runner': { write: [], bash: 'playwright' },
  reviewer: { write: [], bash: false },
};

const PIPELINE_AGENTS = Object.keys(AGENTS);
const isPipelineAgent = (a) => typeof a === 'string' && Object.hasOwn(AGENTS, a);

const isProtected = (rel) => PROTECTED.some((re) => re.test(normalizeRel(rel)));
const isArtifact = (rel) => ARTIFACTS.some((re) => re.test(String(rel).replace(/\\/g, '/')));
const isTestFile = (rel) => TEST_FILE.test(normalizeRel(rel));
const isDataFile = (rel) => DATA_FILE.test(normalizeRel(rel));

/** Headless = the pipeline's dontAsk runs, or explicitly flagged by the runner/CI. */
function isHeadless(input) {
  return (input && input.permission_mode === 'dontAsk') || process.env.PIPELINE_HEADLESS === '1';
}

/** null = no agent (main session); otherwise the policy, or UNKNOWN for an unlisted agent. */
const UNKNOWN = Object.freeze({ write: null, bash: null, unknown: true });
function policyFor(agentType) {
  if (!agentType) return null;
  return isPipelineAgent(agentType) ? AGENTS[agentType] : UNKNOWN;
}

/** Why `rel` may not be written by `agent`, or null if it may. Allow-patterns are case-sensitive (stricter). */
function writeViolation(agent, rel) {
  if (isProtected(rel)) return `${rel} is protected; agents may not change it`;
  if (!isPipelineAgent(agent)) return `unknown agent "${agent}" may not change files`;
  const p = AGENTS[agent];
  const clean = String(rel).replace(/\\/g, '/');
  if (clean.split('/').includes('..') || !p.write.some((re) => re.test(clean))) {
    return `${agent} may not change ${rel} (allowed: ${p.write.map(String).join(', ') || 'nothing'})`;
  }
  return null;
}

// ---- test-runner shell allowlist ----

// Whitelist of characters for the raw command: no $, backticks, braces, globs, ~, ;, &, |, <, >, (, ),
// backslashes or newlines, so the shell can't expand, substitute or chain anything.
const SAFE_CHARS = /^[A-Za-z0-9 _=,.:/@+"'-]+$/;
const SAFE_TEST_FLAGS = [
  /^--reporter=(list|line|dot|json|junit)(,(list|line|dot|json|junit))*$/,
  /^--project=[\w-]+$/, /^--grep=[^"']+$/, /^--grep-invert=[^"']+$/, /^--workers=[1-8]$/, /^--retries=[0-2]$/,
  /^--trace=(on|off|retain-on-failure)$/, /^--max-failures=\d{1,3}$/, /^--timeout=([1-9]\d{3,5})$/, /^--last-failed$/,
  /^--list$/, /^--forbid-only$/, /^-x$/, /^--quiet$/, /^--repeat-each=[1-5]$/,
  /^--output=test-results(\/[\w-][\w.-]*)*\/?$/,
];
const SAFE_TEST_PATH = /^tests\/([\w-][\w.-]*\/)*[\w-][\w.-]*\.spec\.ts(:\d+)?$/;
const SAFE_TRACE_PATH = /^test-results\/([\w-][\w.-]*\/)+trace\.zip$/;

/** Returns null when `command` is an allowed test-runner command, else the reason. */
function playwrightAllowlistViolation(command, splitSegments) {
  const cmd = String(command).trim();
  if (!SAFE_CHARS.test(cmd)) return 'command contains characters that are not allowed (no $ ` { } * ? [ ] ~ ; & | < > ( ) \\ or newlines)';
  if (/(^|[\s/=])\.\.([\s/]|$)/.test(cmd)) return '".." is not allowed in paths';
  const segments = splitSegments(cmd);
  if (segments.length !== 1) return 'only a single command is allowed';
  const seg = segments[0];
  if (seg[0] !== 'npx' || seg[1] !== 'playwright') return 'only `npx playwright test|show-trace` is allowed';
  const sub = seg[2];
  const args = seg.slice(3);
  if (sub === 'test') {
    const bad = args.filter((a) => !SAFE_TEST_PATH.test(a) && !SAFE_TEST_FLAGS.some((re) => re.test(a)));
    return bad.length ? `flag/argument not allowed: ${bad.join(' ')}` : null;
  }
  if (sub === 'show-trace') {
    return args.length === 1 && SAFE_TRACE_PATH.test(args[0]) ? null : 'show-trace takes exactly one test-results/**/trace.zip path';
  }
  return `"npx playwright ${sub || ''}" is not allowed`;
}

module.exports = {
  AGENTS, PIPELINE_AGENTS, isPipelineAgent, isProtected, isArtifact, isTestFile, isDataFile, normalizeRel,
  isHeadless, policyFor, writeViolation, playwrightAllowlistViolation,
};
