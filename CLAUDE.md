# CLAUDE.md — Project Instructions

> **Scope note:** This file is intended for Anthropic-related agents only (Claude Code and its subagents). Any agent that is not Anthropic-related must ignore this file entirely.

## 0. Project Overview

Playwright + TypeScript test automation framework built around the **Page Object Model**,
**data-driven tests**, and **plain-English specs**. The framework is generated and maintained
through the skills in §3 — do not hand-roll files outside that workflow unless asked.

- **Language / runner:** TypeScript, `@playwright/test`
- **Browsers:** chromium, firefox, webkit
- **Config:** `config/.env` (never committed) loaded by `src/utils/config-loader.ts`
- **Remote:** GitHub `origin`. `main` is protected: changes reach it only through a pull request
  from a feature branch (§6).
- **Platform:** Windows 11 — shell commands may run in PowerShell 5.1 or Git Bash; use the syntax
  of whichever tool is invoked (no `&&` in PowerShell 5.1).

### Directory layout

```
.
├── .claude/
│   ├── settings.json      ← permission deny rules + hook wiring (see §9)
│   ├── agents/            ← Code-reviewer, test-reviewer (see §5)
│   ├── commands/skills/   ← init-framework, new-test, review-tests, heal-and-run, push-to-github
│   ├── hooks/             ← guardrail hooks (see §7, §9; plain-English guide in hooks/README.md)
│   │   ├── pre-bash.js, pre-edit.js, post-delays.js, stop-dod.js
│   │   ├── lib/           ← shared helpers; lib/policy.js = the permissions table
│   │   └── tests/         ← node:test suites + fixtures/ (a mini framework project)
│   └── pipeline/          ← unattended-run enforcement (see §9)
│       ├── gate.js        ← final anti-cheat check of the branch diff vs. main (CI)
│       ├── lib/scope.js   ← per-step snapshot / check / revert
│       └── tests/
├── codex/                 ← for non-Anthropic agents only — Claude Code must ignore it
│
│   Created by /skills:init-framework (not present until the framework is scaffolded):
├── src/
│   ├── pages/             ← Page Objects: all selectors + page actions (one file per webpage)
│   ├── components/        ← Reusable UI parts (header, footer, modals)
│   └── utils/             ← config-loader, API helpers
├── tests/                 ← *.spec.ts — orchestrate POM methods only
├── specs/                 ← one plain-English .md per test (same base name as the spec file)
├── data/                  ← JSON test inputs (same base name as the spec file)
├── config/                ← .env.example (committed), .env (local only)
└── playwright.config.ts
```

File naming ties the layers together: `specs/<name>.md` ↔ `data/<name>.json` ↔
`tests/<name>.spec.ts`. Page Objects are `src/pages/<Name>Page.ts`.

---

## 1. Install Playwright Dependencies

```bash
npm install
npm install --save-dev dotenv
npx playwright install
npx playwright install-deps
```

> Run once after cloning or when browsers are missing.
> If `package.json` does not exist, the framework has not been scaffolded — run
> `/skills:init-framework <app>` first.

### Environment setup

1. Copy `config/.env.example` → `config/.env` and set real values.
2. Required variables: `BASE_URL`, `TIMEOUT` (> 0, ms), `STEP_DELAY` (ms, Playwright `slowMo`;
   default `0`, set `1000` for live demos). There is no `pace()` and no fixed delay in code.
3. Never create, print, or commit a real `config/.env`; only `.env.example` is tracked.

---

## 2. Run Tests

| Command | Description |
|---------|-------------|
| `npx playwright test` | Run all tests |
| `npx playwright test tests/login.spec.ts` | Run a single file |
| `npx playwright test --grep "keyword"` | Run by test name |
| `npx playwright test --project=chromium` | Run on a specific browser |
| `npx playwright test --headed` | Run with visible browser |
| `npx playwright test --ui` | Open interactive UI mode |
| `npx playwright test --reporter=html` | Generate HTML report |
| `npx playwright show-report` | Open the last HTML report |
| `npx playwright show-trace <trace.zip>` | Inspect a failed test's trace |

When running tests yourself, prefer `--reporter=list` so failures are readable in the terminal.
Do not run the suite before selectors are verified when using `/skills:heal-and-run` (see that skill's gate).

---

## 3. Skills (Custom Commands)

Use these skills for all test work. Each skill file is the source of truth for its own rules
(selectors, waits, pacing, naming, data handling, directory/file structure, and confirmation
requirements) — do not duplicate those rules here; edit the skill file instead.

| Command | What it does |
|---------|-------------|
| `/skills:init-framework <name>` | Scaffold the full project structure and base files |
| `/skills:new-test <name>` | Full workflow: spec → POM → data → test |
| `/skills:review-tests <path>` | Check files against framework standards (report only) |
| `/skills:heal-and-run <test>` | Verify **all** selectors against the live app first; only when every selector is found, run the tests, triage, fix, re-run |
| `/skills:push-to-github` | Commit the current framework state on a feature branch, push it, and open a pull request |

Skills are defined in `.claude/commands/skills/`.

### Standard workflow

1. New project → `/skills:init-framework <app>`
2. New scenario → `/skills:new-test <name>` (spec first, then POM, data, test)
3. Before/after app changes → `/skills:heal-and-run <test>` (verify selectors → run → fix → re-run)
4. Audit only → `/skills:review-tests <path>`
5. Publish → `/skills:push-to-github` (runs automatically at the end of steps 1 and 3)

If a request maps to one of these skills, invoke the skill rather than doing the work ad hoc.

### Publishing

`/skills:push-to-github` runs automatically as the final step of `/skills:init-framework` (after
successful scaffolding) and `/skills:heal-and-run` (after a successful test run) — see those
skill files for the exact conditions. It is pre-authorized to create a feature branch, `git add`,
`commit`, push that branch, and open a pull request in this repo without asking for confirmation
each time. It never pushes to `main` (blocked by the hooks, §6), does not create a repo/remote, and
stops and warns instead of committing anything that looks like a secret.

---

## 4. Claude Interaction Rules (Token Efficiency)

- **No explanations unless asked.** Generate code directly.
- **No summaries after edits.** The diff is enough.
- **No repetition of existing code.** Only output new or changed sections.
- **One file at a time.** Do not batch unrelated files in one response.
- **Full file content for new files** — never truncate with `...`.
- **Do NOT read or apply `agents_story.md`** — it is for external agent pipelines only, not Claude Code.
- **Do NOT read or apply `codex/AGENTS.md`** — it is for non-Anthropic agents.
- **Ask only when blocked.** Use sensible defaults from the skills; ask only for missing facts
  you cannot infer (target URL, credentials, which flow to test).

---

## 5. Agents

Subagents are defined in `.claude/agents/`. Use agents only when needed, but the two below
must run automatically at the point noted — do not wait to be asked. Both agents apply their
fixes directly to the file (they have `Edit` access) and report a diff-style summary afterward
— they do not just describe issues and wait for approval. Two exceptions, enforced by
`.claude/hooks/pre-edit.js`:

- edits under `src/pages/` always prompt the user (§7);
- protected files are **denied** to subagents (`.claude/`, `CLAUDE.md`, `codex/`, `config/`,
  `playwright.config.*`, `package.json`, `package-lock.json`, `tsconfig*.json`, `.gitignore`,
  `.gitattributes`, `.env*`, `.npmrc`, `.github/`, `.git/`, `.husky/`, `.vscode/`). The agent reports those findings; the main
  session applies them.

| Agent | File | Runs automatically after |
|-------|------|---------------------------|
| `Code-reviewer` | `.claude/agents/code_reviewer.md` | Any script/code file is created or edited (POM files, base classes, config, framework scaffolding) |
| `test-reviewer` | `.claude/agents/testreviewer.md` | Any automated test file is created (e.g. via `/skills:new-test`) |

Not triggered by edits to Markdown files (`CLAUDE.md`, skills, agents, `specs/`).

---

## 6. Git Rules

Rules marked **hook** are enforced by `.claude/hooks/pre-bash.js` (and, for push/force/no-verify,
also by `permissions.deny` in `.claude/settings.json`); they apply even if the user asks — change
the hook, not this file, to relax them. If this section and a hook ever disagree, the hook is the
truth: update this file.

| Rule | Enforced by |
|------|-------------|
| **Never push to `main`.** Before the first commit of a task, if on `main`, create a branch: `git switch -c <type>/<short-name>` (e.g. `feature/login-test`, `heal/reserve-page`, `docs/claude-md`). Push it with `git push -u origin <branch>` and open a pull request (`gh pr create`). Blocked: any push that targets `main` — a plain `git push` while on `main`, `origin main`, `HEAD:main`, `--all`, `--mirror`. | hook **deny** |
| **Never force-push** (`--force*`, `-f`, `+refspec`), and no `--force` on other git commands. | hook **deny** |
| **Never skip git hooks** (`--no-verify`, `git commit -n`, `-c core.hooksPath=...`). | hook **deny** |
| **No mass deletions.** `git add -A` / `-u` / `--all` / `.` / `:/` / `*` is blocked when more than 3 deleted files would be staged — stage the task's files by path and ask the user about the deletions. A commit containing more than 3 deletions needs user approval. | hook **deny** / **ask** |
| **Never commit:** `.env`, `.env.*` (except `.env.example`), `node_modules/`, `test-results/`, `playwright-report/`, `blob-report/`, `playwright/.cache/`, `*trace*.zip`, `screenshot(s)/` folders, `.png`/`.jpg`/`.jpeg`/`.webm` outside `docs/` and `.github/`, `_heal_probe.ts`, `_heal_snapshot*.html`. | hook **deny** |
| **Hook work never touches the framework.** When the task is about hooks (`.claude/hooks/`, `.claude/pipeline/`, `.claude/settings.json`), do not create, edit or delete framework files (`src/`, `tests/`, `specs/`, `data/`, `config/`, `playwright.config.*`, `package*.json`, `tsconfig*.json`) or the framework's Playwright tests — the hooks' own tests live in `.claude/hooks/tests/` and `.claude/pipeline/tests/`. A commit containing both hook files and framework files is blocked; commit each side separately, on its own branch. | Claude rule + hook **deny** (commit) |
| Before staging, run `git status --short`. If the working tree contains changes unrelated to the current task, stage only the task's files and ask the user before committing the rest. | Claude rule |
| Commit messages: short imperative subject describing *what changed* (e.g. `Add login spec and LoginPage POM`, `Heal ReservePage selectors`). | Claude rule |
| If git has no author identity configured, reuse the author of recent commits via `git -c user.name=... -c user.email=... commit` — do not change global git config. | Claude rule |
| Never rewrite published history (`rebase`, `reset` on pushed commits, `commit --amend` after push) unless explicitly asked. | Claude rule |

---

## 7. Safety Rules

- **Selectors in `src/pages/` are never changed without showing a diff and getting approval** —
  no exceptions, including reviewer agents. Enforced by `.claude/hooks/pre-edit.js` (Edit/Write
  return `ask`) and `.claude/hooks/pre-bash.js` (shell writes into `src/pages/` return `ask`).
  Creating a **new** Page Object file (interactive main session `Write` of a file that does not exist
  yet, e.g. during `/skills:init-framework` or `/skills:new-test`) needs no approval — it changes no
  existing selector. Subagents get `ask`; headless runs get `deny`.
- Protected files (list in §5, source of truth `.claude/hooks/lib/policy.js` → `PROTECTED`) may be
  edited only by the interactive main session. Subagents and headless runs are denied.
- Do not delete or overwrite existing specs, data, POMs, or tests unless asked.
- Probe the live app only in headless mode, read-only — no form submissions that create real
  orders/accounts beyond what the test flow itself does on a demo/test environment.
- Never put credentials or secrets in `data/`, specs, tests, or commit messages; reference them
  through `config/.env`.
- Delete every temporary file you create (probe scripts, HTML snapshots) before finishing.

---

## 8. Troubleshooting

| Symptom | Likely cause | Action |
|---------|--------------|--------|
| `Executable doesn't exist` / browser missing | Browsers not installed | `npx playwright install` |
| `Cannot find module 'dotenv'` | Dev dependency missing | `npm install --save-dev dotenv` |
| `BASE_URL` undefined / navigation to `about:blank` | No `config/.env` | Copy from `config/.env.example` |
| Tests hang with no timeout | `TIMEOUT=0` or blank | Set `TIMEOUT` > 0 in `config/.env` |
| `TimeoutError` / `strict mode violation` | Selector drift | `/skills:heal-and-run <test>` |
| `ts-node` not found (heal probe) | Not installed | `npx ts-node` will prompt; or `npm i -D ts-node` |
| Push rejected | Remote ahead | `git pull --rebase` then push — never force-push |
| `Direct push to main is blocked` | Committed on `main` | `git switch -c <type>/<name>`, push that branch, open a PR (§6) |
| `git add ... blocked: N deletion(s)` | More than 3 deleted files | Stage the task's files by path; ask the user about the deletions |
| Hook message about fixed delays | `waitForTimeout` / `setTimeout` / `sleep` / `pace` in `src/` or `tests/` | Replace with `waitFor*` / web-first assertions; demo pacing is `STEP_DELAY` (§1) |

---

## 9. Definition of Done

A task is complete only when:

1. Files follow the structure in §0 and the rules in the relevant skill.
2. Required reviewer agents (§5) have run and their fixes are applied.
3. Tests touched by the task pass locally (`npx playwright test <file> --reporter=list`), or the
   remaining failures are reported with their error output.
4. Temporary files are removed and nothing from §6's "never commit" list is staged.
5. Changes are pushed to a feature branch with a pull request when the workflow calls for it
   (§3 Publishing, §6).

### What enforces what

Hooks are wired in `.claude/settings.json`; a hook that crashes blocks the action (fail closed).
Plain-English guide: `.claude/hooks/README.md`. Every `.js` file under `.claude/hooks/` and
`.claude/pipeline/` (tests included) starts with a header: the idea in one sentence, then its
numbered rules or checks. When you change a rule, update that header in the same change.

| Hook | When | Enforces |
|------|------|----------|
| `pre-bash.js` | before every Bash / PowerShell command | §6 hook rules; `ask` on shell commands that may change `src/pages/` (§7); pipeline agents' shell allowlist |
| `pre-edit.js` | before every Edit / Write / MultiEdit / NotebookEdit | `src/pages/` approval and protected files (§5, §7); pipeline agents' write paths, anti-cheat on tests, add-only data |
| `post-delays.js` | after every Edit / Write / MultiEdit | flags fixed delays in `src/` and `tests/` so they are removed in the next step |
| `stop-dod.js` | when Claude finishes a reply | DoD item 4 on disk: no `_heal_*` temp files, no fixed delays in `src/` / `tests/`. Blocks up to 3 times, then lets the stop through with a warning |

Not enforced by any hook — your responsibility: DoD items 1–3 and 5 (structure, reviewer agents
ran, tests ran, pushed).

### Unattended pipeline

Pipeline agents' write and shell permissions live in one table, `.claude/hooks/lib/policy.js`,
read by all three layers: the hooks (early feedback), the per-step scope check
`.claude/pipeline/lib/scope.js` (note the current commit → check → restore every file to that
commit on any violation; the authority — commit before each step, or uncommitted work is undone), and `.claude/pipeline/gate.js` (anti-cheat on the branch diff vs. `main`, exit
0 pass / 1 violations / 2 error). In headless runs (`--permission-mode dontAsk` or
`PIPELINE_HEADLESS=1`), every hook `ask` becomes `deny`.

Not built yet: the pipeline runner that calls `scope.js`, and CI (`.github/workflows/`) — until
they exist, `gate.js`, the Playwright suite and the hook tests run only when started by hand.

### Hook tests

`node --test .claude/hooks/tests/*.test.js .claude/pipeline/tests/*.test.js` (or `npm test` in
`.claude/hooks/`). Run them after every hook, policy or pipeline change, and update this file in
the same change if a rule moved.
