# Hooks and pipeline — how they work

Plain-English guide to the guardrails in `.codex/hooks/` and `.codex/pipeline/`.
Every `.js` file (hooks, `lib/`, pipeline and tests) starts with the same kind of header:
a title, **the idea in one sentence**, then the numbered rules (or checks) with concrete examples.
Read the header of a file to know its rules without reading the code.

## What is a hook?

A hook is a small script that **Codex runs automatically** at a fixed moment, e.g. "before
every shell command". Codex sends it JSON describing what is about to happen; the hook can
stay silent (OK), **ask** you to approve, or **deny** with a reason Codex sees and adapts to.
Hooks are wired up in `.codex/hooks.json`; Codex cannot skip them.

## Where they are wired: `.codex/hooks.json`

| Section | Meaning |
|---|---|
| `.codex/rules/git-safety.rules` | Hard "never" rules matched on the command (push to main, force push, `--no-verify`); Codex's equivalent of `permissions.deny`. A first, simple fence; `pre-bash.js` repeats them more thoroughly. |
| `hooks.PreToolUse` `Bash` → `pre-bash.js` | Checked **before** every shell command. |
| `hooks.PreToolUse` `apply_patch\|Edit\|Write` → `pre-edit.js` | Checked **before** every file edit (an `apply_patch` is judged file by file). |
| `hooks.PostToolUse` `apply_patch\|Edit\|Write` → `post-delays.js` | Checked **after** every file edit. |
| `hooks.Stop` → `stop-dod.js` | Checked when Codex wants to **finish** its answer. |
| exit code 2 | If the hook crashes, it exits 2 and the action is blocked (fail closed; Codex has no `onFailure`). |
| `timeout` | Seconds before the hook is considered failed. |

Commands find the project with `$(git rev-parse --show-toplevel)` (Codex sets no project-dir variable).
Note: Codex 0.146 does not support `permissionDecision: "ask"` yet; the hooks still return *ask*
exactly like the Claude version, which Codex currently lets through.

## The four hooks

| Hook | When | What it does |
|---|---|---|
| `pre-bash.js` | before a shell command | Blocks push to main, force push, skipping git hooks, committing secrets/reports, mass deletions, and commits that mix hook files with framework files (`src/`, `tests/`, `specs/`, `data/`, config). Asks you before anything that may change `src/pages/` (selectors). |
| `pre-edit.js` | before a file edit | `src/pages/` edits need your OK (new Page Object files are allowed). Pipeline agents may only write their own paths; anti-cheat on tests, add-only on data. |
| `post-delays.js` | after a file edit | Tells Codex to remove fixed waits (`waitForTimeout`, `sleep`, ...) from `tests/`, `src/`. |
| `stop-dod.js` | when Codex wants to stop | Simple Definition of Done, checked on disk only: no temp heal files left, no fixed waits in `src/` or `tests/`. Max 3 blocks, then it lets Codex stop with a warning. (Reviewer and test runs are AGENTS.md rules, not checked here.) |

Decision summary: **silence = allowed · ask = you decide · deny = blocked**.
In **headless** runs (CI or `PIPELINE_HEADLESS=1`, `--permission-mode dontAsk`) nobody can answer,
so every *ask* becomes *deny*.

## Shared helpers: `lib/`

| File | Role |
|---|---|
These are not hooks (Codex never runs them directly); the hooks and the pipeline load them.

| File | The idea in one sentence |
|---|---|
| `policy.js` | **The permissions table**: no agent touches the framework's settings, each pipeline agent touches only its own files, only `test-runner` has a shell (Playwright only). Edit here to change rules. |
| `ast.js` | **Anti-cheat**: you may not make a test pass by weakening it (no removed/renamed tests or `expect`s, no new `skip`/`only`/`try-catch`...); Page Objects and data are add-only. |
| `writes.js` | The shell may not change `src/pages/` without asking, even via `rm -rf src`, `cd src && ...`, `git -C src clean`. |
| `common.js` | A crashing hook blocks (fail closed); no fixed waits in `src/`/`tests/`. Plus JSON in/out and git helpers. |
| `shell.js` | No rules: splits `a && b; bash -c "c"` into separate commands so a forbidden one can't hide. |
| `edits.js` | No rules: builds the file *after* an edit in memory, so `pre-edit.js` can compare before/after. |

## The pipeline: `.codex/pipeline/`

Used for **unattended** runs, where agents work without a human watching.

| File | Role |
|---|---|
| `lib/scope.js` | The referee. Notes the current commit before each agent step, checks every changed file against `policy.js` after it, and **restores all files to that commit** on any violation. The project must be committed before a step, or uncommitted work is undone too. This is the real authority; the hooks are early warnings. |
| `gate.js` | Final check on the whole branch vs. `main` (same diff as the PR): anti-cheat on tests, no protected files, no changed data values (the last two skipped with `--trusted-author`). Meant for CI; run by hand until CI exists. Exit 0 pass / 1 violations / 2 error. |

Not built yet: the pipeline runner that calls `scope.js`, and CI (`.github/workflows/`).

## Tests: `tests/` and `pipeline/tests/`

One test file per hook / helper (`pre-bash.test.js` tests `pre-bash.js`, etc.), plus
`settings.test.js` (the hooks are really wired up) and `pipeline/tests/bypass.test.js` (sneaky
tricks are stopped by at least one layer). Each file's header lists what it checks.

Three layers, one rulebook (`policy.js`):
1. **hook** — stops a bad action before it happens
2. **scope check** — after each step, reverts anything out of policy
3. **gate** — on the final pull request

## How to use / demo it

```bash
# one-time: install the TypeScript package the anti-cheat needs
cd .codex/hooks && npm install

# run all hook + pipeline tests (do this after every change here)
node --test .codex/hooks/tests/*.test.js .codex/pipeline/tests/*.test.js

# try a hook by hand: feed it the JSON Codex would send
echo '{"tool_name":"Bash","tool_input":{"command":"git push --force"}}' | node .codex/hooks/pre-bash.js

# run the gate on the current branch
node .codex/pipeline/gate.js --base origin/main
```

Live demo ideas: ask Codex to `git push origin main` (denied), to change a selector in
`src/pages/` (approval prompt), or to add `waitForTimeout(2000)` to a test (post-delays message).

## Changing the rules

- Who may write what → `lib/policy.js`
- Never-commit list, push/commit rules → `pre-bash.js`
- What "done" means → `stop-dod.js`
- Which hook runs when → `.codex/hooks.json`

After any change, run the tests above.
