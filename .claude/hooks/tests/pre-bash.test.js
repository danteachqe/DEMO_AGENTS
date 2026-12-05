'use strict';
// =====================================================================================
// tests/pre-bash.test.js — TESTS FOR pre-bash.js (shell guard)
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   For every shell rule, proves that the forbidden commands are blocked and that normal
//   everyday commands still go through.
//
// WHAT IS CHECKED (one test.describe per rule)
//   1. push to main                → blocked; feature-branch pushes and text that only
//                                    mentions "push" are allowed
//   2. force push                  → blocked
//   3. --no-verify / hooksPath     → blocked
//   4. git add -A with >3 deletions → blocked
//   5. never-commit files (.env, reports, traces, screenshots, heal files ...) → blocked;
//      a commit with >3 deletions → asks
//   5b. hook files + framework files (src/, tests/, specs/, data/, config ...) in one commit →
//      blocked, deletions included; each side on its own → allowed
//   6. shell writes into src/pages, also via a parent folder, wildcard, cd or git -C → asks;
//      reads, sibling folders and harmless commands → allowed
//   7. pipeline agents: test-runner may run only the Playwright allowlist; all other agents
//      have no shell; headless runs turn every "ask" into "deny"
//   8. bad input → exit 2 (fail closed); valid input → exit 0
// =====================================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { runHook, decision, reasonOf, tmpRepo, writeFile } = require('./helpers');

function bash(dir, command, tool = 'Bash') {
  return runHook('pre-bash.js', {
    hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command }, cwd: dir,
  }, dir);
}
const expectDecision = (dir, cmd, want, tool) => {
  const res = bash(dir, cmd, tool);
  assert.equal(decision(res), want, `${tool || 'Bash'}: ${cmd}\n${reasonOf(res)}${res.stderr}`);
  return res;
};
function onFeature() {
  const r = tmpRepo();
  r.git('checkout', '-q', '-b', 'feature/x');
  return r;
}
function withStagedDeletions(n, unstaged = 0) {
  const r = tmpRepo();
  const files = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt'];
  files.slice(0, n).forEach((f) => r.git('rm', '-q', f));
  files.slice(n, n + unstaged).forEach((f) => fs.rmSync(path.join(r.dir, f)));
  return r;
}

test.describe('push to main', () => {
  test('blocks', () => {
    const main = tmpRepo();
    expectDecision(main.dir, 'git push', 'deny');
    expectDecision(main.dir, 'git push origin main', 'deny');
    expectDecision(main.dir, 'git push -u origin HEAD', 'deny');
    expectDecision(main.dir, 'git -C . push origin main', 'deny');
    expectDecision(main.dir, 'bash -c "git push origin main"', 'deny');
    expectDecision(main.dir, 'git push origin main; echo done', 'deny', 'PowerShell');
    const feat = onFeature();
    expectDecision(feat.dir, 'git push origin HEAD:main', 'deny');
    expectDecision(feat.dir, 'git push origin refs/heads/feature/x:refs/heads/main', 'deny');
    expectDecision(feat.dir, 'git push --all origin', 'deny');
    expectDecision(feat.dir, 'git status && git push origin main', 'deny');
  });
  test('allows', () => {
    const feat = onFeature();
    expectDecision(feat.dir, 'git push -u origin feature/x', 'none');
    expectDecision(feat.dir, 'git push', 'none');
    expectDecision(feat.dir, 'git push origin feature-main', 'none');
    expectDecision(feat.dir, 'git status --short', 'none');
    expectDecision(tmpRepo().dir, 'git push --tags origin', 'none');
  });
  test('text that only mentions a push is not a push', () => {
    const main = tmpRepo();
    expectDecision(main.dir, 'grep -nE "main|git push|--force" CLAUDE.md', 'none');
    expectDecision(main.dir, 'findstr "git push origin main" CLAUDE.md', 'none');
    expectDecision(main.dir, 'git commit -m "Block git push to main"', 'none');
    expectDecision(main.dir, 'git log --grep "git push --force"', 'none');
    // ...but a real push next to it, or one handed to a shell, is still caught
    expectDecision(main.dir, 'grep "x" file; git push origin main', 'deny');
    expectDecision(main.dir, 'bash -c "grep x file | git push origin main"', 'deny');
    expectDecision(main.dir, 'echo "git push --force" | bash', 'deny');
    // command substitution runs even inside a pattern or a commit message
    expectDecision(main.dir, 'grep x "$(git push --force origin main)" f', 'deny');
    expectDecision(main.dir, 'git commit -m "$(git push origin main)"', 'deny');
    expectDecision(main.dir, 'git commit -m "`git push`"', 'deny');
    expectDecision(main.dir, 'grep x "$(echo y > src/pages/A.ts)"', 'ask');
    // search tools that can run a program are not exempt
    expectDecision(main.dir, 'ag --pager "git push origin main" x', 'deny');
    expectDecision(main.dir, 'rg --pre "git push origin main" x', 'deny');
  });
});

test.describe('force', () => {
  test('blocks', () => {
    const feat = onFeature();
    expectDecision(feat.dir, 'git push --force origin feature/x', 'deny');
    expectDecision(feat.dir, 'git push -f origin feature/x', 'deny');
    expectDecision(feat.dir, 'git push -uf origin feature/x', 'deny');
    expectDecision(feat.dir, 'git push --force-with-lease origin feature/x', 'deny');
    expectDecision(feat.dir, 'git push origin +feature/x', 'deny');
    expectDecision(feat.dir, 'git checkout --force main', 'deny');
  });
  test('allows', () => {
    const feat = onFeature();
    expectDecision(feat.dir, 'git push origin feature/x', 'none');
    expectDecision(feat.dir, 'git checkout main', 'none');
  });
});

test.describe('--no-verify / hook bypass', () => {
  test('blocks', () => {
    const feat = onFeature();
    expectDecision(feat.dir, 'git commit --no-verify -m x', 'deny');
    expectDecision(feat.dir, 'git commit -nm x', 'deny');
    expectDecision(feat.dir, 'git -c core.hooksPath=/dev/null commit -m x', 'deny');
    expectDecision(feat.dir, 'git push --no-verify origin feature/x', 'deny');
  });
  test('allows', () => {
    const feat = onFeature();
    writeFile(feat.dir, 'src/login.ts');
    feat.git('add', 'src/login.ts');
    expectDecision(feat.dir, 'git commit -m "verify login flow"', 'none');
    expectDecision(feat.dir, 'git commit -am "Add login"', 'none');
  });
});

test.describe('git add -A with staged deletions', () => {
  test('blocks', () => {
    expectDecision(withStagedDeletions(4).dir, 'git add -A', 'deny');
    expectDecision(withStagedDeletions(4).dir, 'git add --all', 'deny');
    expectDecision(withStagedDeletions(2, 2).dir, 'git add .', 'deny');
    expectDecision(withStagedDeletions(0, 4).dir, 'git add -u', 'deny');
  });
  test('allows', () => {
    expectDecision(withStagedDeletions(1).dir, 'git add -A', 'none');
    expectDecision(withStagedDeletions(3).dir, 'git add -A', 'none');
    expectDecision(withStagedDeletions(4).dir, 'git add src/pages/HomePage.ts', 'none');
  });
});

test.describe('commit never-commit files', () => {
  const staged = (rel) => {
    const r = onFeature();
    writeFile(r.dir, rel);
    r.git('add', '-f', rel);
    return r;
  };
  test('blocks', () => {
    for (const rel of ['config/.env', 'config/.env.local', 'test-results/out.txt', 'playwright-report/index.html',
      'blob-report/r.zip', 'node_modules/x/index.js', '_heal_probe.ts', '_heal_snapshot_HomePage.html',
      'traces/trace.zip', 'screenshots/a.txt', 'tests/fail.png']) {
      const res = expectDecision(staged(rel).dir, 'git commit -m "Add stuff"', 'deny');
      assert.match(reasonOf(res), new RegExp(rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
    const r = onFeature();
    writeFile(r.dir, 'config/.env');
    expectDecision(r.dir, 'git commit -m x -- config/.env', 'deny');
    const tracked = staged('playwright-report/index.html');
    tracked.git('commit', '-q', '-m', 'oops');
    writeFile(tracked.dir, 'playwright-report/index.html', 'changed\n');
    expectDecision(tracked.dir, 'git commit -a -m x', 'deny');
  });
  test('allows', () => {
    const r = onFeature();
    writeFile(r.dir, 'config/.env.example');
    writeFile(r.dir, 'docs/diagram.png');
    writeFile(r.dir, 'tests/login.spec.ts');
    r.git('add', '-A');
    expectDecision(r.dir, 'git commit -m "Add login test"', 'none');
  });
  test('asks when more than 3 deletions are staged', () => {
    expectDecision(withStagedDeletions(4).dir, 'git commit -m "Remove files"', 'ask');
    expectDecision(withStagedDeletions(3).dir, 'git commit -m "Remove files"', 'none');
  });
});

test.describe('hook and framework changes in one commit', () => {
  const stage = (...rels) => {
    const r = onFeature();
    // unique content, so files that already exist in the temp repo (src/pages/HomePage.ts) really change
    rels.forEach((rel) => writeFile(r.dir, rel, `// changed ${rel}\n`));
    r.git('add', ...rels);
    return r;
  };
  test('blocks', () => {
    for (const fw of ['tests/login.spec.ts', 'src/pages/HomePage.ts', 'specs/login.md', 'data/login.json',
      'playwright.config.ts', 'package.json']) {
      const res = expectDecision(stage('.claude/hooks/pre-bash.js', fw).dir, 'git commit -m x', 'deny');
      assert.match(reasonOf(res), /hook changes and framework changes/);
    }
    expectDecision(stage('.claude/pipeline/gate.js', 'tests/a.spec.ts').dir, 'git commit -m x', 'deny');
    expectDecision(stage('.claude/settings.json', 'src/utils/x.ts').dir, 'git commit -m x', 'deny');
    // a staged deletion of a framework file counts too (same content, so git sees it as a rename)
    const del = onFeature();
    writeFile(del.dir, 'tests/old.spec.ts');
    del.git('add', 'tests/old.spec.ts');
    del.git('commit', '-q', '-m', 'add test');
    del.git('rm', '-q', 'tests/old.spec.ts');
    writeFile(del.dir, '.claude/hooks/x.js');
    del.git('add', '.claude/hooks/x.js');
    expectDecision(del.dir, 'git commit -m x', 'deny');
    // git add on the same line, -a with an unstaged deletion, --amend onto a hook commit
    const chain = onFeature();
    writeFile(chain.dir, '.claude/hooks/y.js', '// y\n');
    writeFile(chain.dir, 'tests/y.spec.ts', '// y\n');
    expectDecision(chain.dir, 'git add .claude/hooks/y.js tests/y.spec.ts && git commit -m x', 'deny');
    expectDecision(chain.dir, 'git add -A && git commit -m x', 'deny');
    const allDel = onFeature();
    writeFile(allDel.dir, 'tests/old.spec.ts', '// old\n');
    allDel.git('add', 'tests/old.spec.ts');
    allDel.git('commit', '-q', '-m', 'add test');
    fs.rmSync(path.join(allDel.dir, 'tests/old.spec.ts'));
    writeFile(allDel.dir, '.claude/hooks/z.js', '// z\n');
    allDel.git('add', '.claude/hooks/z.js');
    expectDecision(allDel.dir, 'git commit -a -m x', 'deny');
    const amend = onFeature();
    writeFile(amend.dir, '.claude/hooks/a.js', '// a\n');
    amend.git('add', '.claude/hooks/a.js');
    amend.git('commit', '-q', '-m', 'hook');
    writeFile(amend.dir, 'tests/a.spec.ts', '// a\n');
    amend.git('add', 'tests/a.spec.ts');
    expectDecision(amend.dir, 'git commit --amend --no-edit', 'deny');
  });
  test('allows each side on its own', () => {
    expectDecision(stage('.claude/hooks/pre-bash.js', '.claude/hooks/tests/pre-bash.test.js', 'CLAUDE.md').dir,
      'git commit -m "Update hooks"', 'none');
    expectDecision(stage('tests/login.spec.ts', 'src/pages/LoginPage.ts').dir, 'git commit -m "Add login test"', 'none');
    expectDecision(stage('.claude/agents/x.md', 'tests/login.spec.ts').dir, 'git commit -m x', 'none');
    // `git commit <paths>` commits only those paths, even if a hook file is staged
    expectDecision(stage('.claude/hooks/pre-bash.js', 'tests/login.spec.ts').dir,
      'git commit -m x -- tests/login.spec.ts', 'none');
    expectDecision(stage('.claude/hooks/pre-bash.js', 'tests/login.spec.ts').dir,
      'git commit -i -m x -- tests/login.spec.ts', 'deny');
  });
});

test.describe('shell writes into src/pages', () => {
  test('asks', () => {
    const r = tmpRepo();
    expectDecision(r.dir, "sed -i 's/a/b/' src/pages/HomePage.ts", 'ask');
    expectDecision(r.dir, 'echo x > src/pages/HomePage.ts', 'ask');
    expectDecision(r.dir, 'cat <<EOF > src/pages/New.ts\nx\nEOF', 'ask');
    expectDecision(r.dir, "Set-Content src\\pages\\HomePage.ts 'x'", 'ask', 'PowerShell');
    expectDecision(r.dir, 'git checkout -- src/pages/HomePage.ts', 'ask');
    expectDecision(r.dir, `node -e "require('fs').writeFileSync('src/pages/A.ts','')"`, 'ask');
    expectDecision(r.dir, 'rm src/pages/HomePage.ts', 'ask');
  });
  test('allows reads', () => {
    const r = tmpRepo();
    expectDecision(r.dir, 'cat src/pages/HomePage.ts', 'none');
    expectDecision(r.dir, 'grep -n locator src/pages/HomePage.ts', 'none');
    expectDecision(r.dir, "sed -n '1,20p' src/pages/HomePage.ts", 'none');
    expectDecision(r.dir, 'git diff src/pages', 'none');
    expectDecision(r.dir, 'Get-Content src\\pages\\HomePage.ts', 'none', 'PowerShell');
    expectDecision(r.dir, 'echo x > tests/out.txt', 'none');
    expectDecision(r.dir, 'grep -rn locator src/pages/ 2>&1 | head', 'none');
    expectDecision(r.dir, 'cat src/pages/HomePage.ts > /dev/null', 'none');
  });
});

test.describe('shell writes aimed at a directory containing src/pages', () => {
  test('asks for ancestors, globs, cd and git -C', () => {
    const r = tmpRepo();
    const abs = r.dir.replace(/\\/g, '/');
    const gitBash = abs.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
    for (const cmd of [
      'rm -rf src', 'rm -rf src/', 'rm -rf ./src', 'rm -rf config data specs src tests', 'rm -rf .', 'rm -rf *',
      'rm -rf s*', 'rm -rf src/*', 'rm -rf ..', 'mv src old-src', 'cp -r backup/pages src',
      `rm -rf "${abs}/src"`, `cd "${gitBash}" && rm -rf src`, 'cd src && rm -rf pages', 'cd src/pages && rm HomePage.ts',
      'git clean -fdx', 'git -C src clean -fd', 'git reset --hard', 'git stash', 'git checkout -- .', 'git restore src',
      'git rm -r src', `node -e "require('fs').rmSync('src', { recursive: true })"`, 'npx rimraf src',
      'bash -c "cd src && rm -rf pages"',
    ]) {
      expectDecision(r.dir, cmd, 'ask');
    }
    expectDecision(r.dir, 'Remove-Item -Recurse -Force src', 'ask', 'PowerShell');
    expectDecision(r.dir, 'Set-Location src; Remove-Item -Recurse pages', 'ask', 'PowerShell');
  });

  test('allows reads, sibling paths and harmless commands', () => {
    const r = tmpRepo();
    for (const cmd of [
      'ls src', 'grep -rn locator src', 'find src -name "*.ts"', 'git status', 'git diff .', 'git add src',
      'git -C src status', 'rm -rf src/utils', 'rm -rf tests test-results node_modules', 'mkdir -p src',
      'npx playwright test', 'npx tsc -p .', 'npm install', 'cd src && ls', 'git stash list', 'git reset HEAD~1',
      'git checkout main', 'node -e "console.log(1)"',
      'git commit -m "Fix selectors in src"', 'git commit -m "Remove . and * from src"',
    ]) {
      expectDecision(r.dir, cmd, 'none');
    }
    expectDecision(r.dir, 'Get-ChildItem src', 'none', 'PowerShell');
  });
});

test.describe('pipeline agents: shell policy', () => {
  const agentBash = (dir, command, agent, extra = {}) => runHook('pre-bash.js', {
    hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: dir, agent_type: agent, ...extra,
  }, dir);
  test('test-runner may run the playwright allowlist', () => {
    const r = tmpRepo();
    for (const cmd of ['npx playwright test', 'npx playwright test tests/login.spec.ts --reporter=list --project=chromium',
      'npx playwright test tests/a.spec.ts:12 --retries=1 --trace=on --workers=2 --reporter=list,json',
      'npx playwright test --grep="books a flight" --reporter=line', 'npx playwright test --last-failed --max-failures=1',
      'npx playwright show-trace test-results/book-flight-chromium/trace.zip']) {
      const res = agentBash(r.dir, cmd, 'test-runner');
      assert.equal(decision(res), 'none', `${cmd}\n${reasonOf(res)}${res.stderr}`);
    }
  });
  test('test-runner: everything else is denied', () => {
    const r = tmpRepo();
    for (const cmd of ['npx playwright test --update-snapshots', 'npx playwright test --config=evil.config.ts',
      'npx playwright test -c evil.ts', 'npx playwright test --pass-with-no-tests', 'npx playwright test --retries=5',
      'npx playwright test --ui', 'npx playwright test --debug', 'npx playwright test; rm -rf src',
      'npx playwright test && echo ok', 'npx playwright test > out.txt', 'npx playwright test 2>&1 | tee log',
      'npx playwright test --grep=$(touch pwned)', 'npx playwright test --grep=`touch pwned`', 'npx playwright codegen',
      'npx playwright install', 'npx playwright show-trace evil.zip', 'npm test', 'git status', 'ls',
      'PLAYWRIGHT_X=1 npx playwright test', 'npx playwright test ../outside.spec.ts', 'npx playwright test src/pages/HomePage.ts']) {
      const res = agentBash(r.dir, cmd, 'test-runner');
      assert.equal(decision(res), 'deny', `${cmd}\n${reasonOf(res)}`);
    }
  });
  test('every other pipeline agent has no shell at all', () => {
    const r = tmpRepo();
    for (const agent of ['test-designer', 'pom-builder', 'test-writer', 'selector-healer', 'reviewer']) {
      for (const cmd of ['ls', 'git status', 'npx playwright test', 'cat src/pages/HomePage.ts']) {
        assert.equal(decision(agentBash(r.dir, cmd, agent)), 'deny', `${agent}: ${cmd}`);
      }
    }
  });
  test('headless: unknown agents denied, ask becomes deny, interactive keeps ask', () => {
    const r = tmpRepo();
    assert.equal(decision(agentBash(r.dir, 'ls', 'Explore', { permission_mode: 'dontAsk' })), 'deny');
    assert.equal(decision(agentBash(r.dir, 'ls', 'Explore')), 'none');
    const sed = "sed -i 's/a/b/' src/pages/HomePage.ts";
    assert.equal(decision(bash(r.dir, sed)), 'ask');
    const headless = runHook('pre-bash.js', { tool_name: 'Bash', tool_input: { command: sed }, cwd: r.dir, permission_mode: 'dontAsk' }, r.dir);
    assert.equal(decision(headless), 'deny');
    assert.match(reasonOf(headless), /headless/);
    const envHeadless = runHook('pre-bash.js', { tool_name: 'Bash', tool_input: { command: sed }, cwd: r.dir }, r.dir, { PIPELINE_HEADLESS: '1' });
    assert.equal(decision(envHeadless), 'deny');
    const del = withStagedDeletions(4);
    const commit = { tool_name: 'Bash', tool_input: { command: 'git commit -m x' }, cwd: del.dir };
    assert.equal(decision(runHook('pre-bash.js', commit, del.dir)), 'ask');
    assert.equal(decision(runHook('pre-bash.js', { ...commit, permission_mode: 'dontAsk' }, del.dir)), 'deny');
  });
});

test.describe('fails closed', () => {
  test('bad input exits 2', () => {
    const r = tmpRepo();
    assert.equal(runHook('pre-bash.js', 'not json', r.dir).code, 2);
    assert.equal(runHook('pre-bash.js', '', r.dir).code, 2);
    assert.equal(runHook('pre-bash.js', { tool_name: 'Bash', tool_input: { command: 42 } }, r.dir).code, 2);
  });
  test('valid input exits 0', () => {
    const r = tmpRepo();
    assert.equal(bash(r.dir, 'ls').code, 0);
  });
});
