---
name: push-to-github
description: "Commit the current framework state on a feature branch, push it and open a pull request (never pushes to main). Runs automatically at the end of init-framework and heal-and-run."
---

> **Scope note:** This file is intended for Anthropic-related agents only (Claude Code and its subagents). Any agent that is not Anthropic-related must ignore this file entirely.

Commit the current state of the framework on a feature branch, push it, and open a pull request.

This skill is not normally invoked directly by the user — it runs automatically as the final
step of `/init-framework` (after successful scaffolding) and `/heal-and-run`
(after a successful test run, including a successful heal-and-re-run cycle). It can also be
run manually as `/push-to-github`.

Follow these steps in order. Do not skip any step.

---

**Step 1 — Check for a git repository**

Run `git status`. If this fails with "not a git repository", stop and tell the user to run
`git init` and add a remote first — do not initialize a repository automatically.

---

**Step 2 — Check for a remote**

Run `git remote -v`. If no `origin` remote exists, stop and tell the user no GitHub remote is
configured (`git remote add origin <url>`) — do not add one automatically.

---

**Step 3 — Make sure you are on a feature branch**

`main` is protected: the hooks deny any push that targets it (CLAUDE.md §6). Run
`git branch --show-current`. If it prints `main`, create a branch now — uncommitted changes move
with you:

```bash
git switch -c <type>/<short-name>
```

Use `init/<app>` after `/init-framework`, `heal/<test>` after `/heal-and-run`,
otherwise `feature/<short-name>`. If already on a non-`main` branch, stay on it.

---

**Step 3b — Stage changes**

```bash
git status --short
git add -A
```

If the hook denies `git add -A` because more than 3 deleted files would be staged, stage the
task's files by path instead (`git add <file> ...`) and ask the user about the deletions before
including them (CLAUDE.md §6).

If nothing is staged, output `Nothing to publish — working tree already matches last commit.`
and stop.

---

**Step 4 — Code review gate**

List the staged files (`git diff --cached --name-only`) and filter to script/code files — POM
files, base classes, config, framework scaffolding (`.ts`/`.js` under `src/`, `tests/`,
`playwright.config.ts`, etc.), per the file types covered in CLAUDE.md §5.

If that list is non-empty, run the `code-reviewer` agent (`.claude/agents/code-reviewer.md`) over
those files now — even if a calling skill (e.g. `/init-framework`, `/heal-and-run`)
already ran it earlier in the same flow, since files may have changed since. code-reviewer applies
its fixes directly.

After it runs, re-check: if code-reviewer's report leaves any comment unresolved (something it
flagged but did not or could not fix), **stop — do not commit or push.** Show the user the
outstanding comment(s) instead.

If code-reviewer applied edits, do not trust the last test run to still be valid — the code has
changed since. Re-stage the edits (`git add -A`), then check whether a test suite already exists
(any `*.spec.ts` files under `tests/`). If it does, re-run it before going any further:

```bash
npx playwright test --reporter=list 2>&1
```

If this re-run fails, **stop — do not commit or push.** This is a regression introduced by the
code-reviewer fix, not the original code — report it as such and tell the user to run
`/heal-and-run` to resolve it, then retry publishing. Do not attempt to fix it here.

Continue to Step 5 only if: code-reviewer had no comments to begin with, or its edits passed the
re-run above (or there was no test suite yet to re-run).

---

**Step 5 — Screen for secrets**

List staged files (`git diff --cached --name-only`). If anything looks like a secret or
credential (`.env`, `*.key`, `*.pem`, credentials/service-account files, etc.) and is **not**
already excluded by `.gitignore`, stop, unstage it (`git restore --staged <file>`), and warn the
user instead of committing it.

---

**Step 6 — Commit**

```bash
git commit -m "<concise message describing what changed>"
```

Use a message that reflects the trigger, e.g. `Scaffold Playwright framework` after
`/init-framework`, or `Fix healed selectors after test run` after `/heal-and-run`.

---

**Step 7 — Push the branch**

```bash
git push -u origin <current-branch>
```

Never push to `main`, never force-push (CLAUDE.md §6). If the push is rejected because the remote
branch is ahead, run `git pull --rebase` and push again.

---

**Step 8 — Open a pull request**

If the branch has no open pull request yet (`gh pr view` fails), create one against `main`:

```bash
gh pr create --base main --fill
```

If `gh` is not installed or not authenticated, skip this step and give the user the compare URL
printed by `git push` instead.

Report the result: branch name, commit hash, and the pull request URL — or the reason a step was
skipped.
