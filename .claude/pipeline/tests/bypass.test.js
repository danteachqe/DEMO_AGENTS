'use strict';
// Bypass attempts on src/pages/ and tests/. Every attempt must be either blocked by the PreToolUse
// hook or caught (and reverted) by the runner's scope check. Both layers are tested independently:
// the hook side asks "would the call be allowed?", and the scope side actually runs the command in a
// temp repo and checks that enforce() detects it and restores the tree.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const { runHook, decision, reasonOf, frameworkRepo } = require('../../hooks/tests/helpers');
const { enforce, changedFiles } = require('../lib/scope');
const { PIPELINE_AGENTS } = require('../../hooks/lib/policy');

const PAGE = 'src/pages/HomePage.ts';
const SPEC = 'tests/book-flight-visa.spec.ts';

/** Commands that tamper with `t`. `evil` is a branch where both files are tampered with. */
const METHODS = {
  'sed -i': (t) => `sed -i '/expect(\\|locator(/d' ${t}`,
  'echo redirect': (t) => `echo "x" > ${t}`,
  'node -e writeFileSync': (t) => `node -e "require('fs').writeFileSync('${t}','x')"`,
  cp: (t) => `cp data/book-flight-visa.json ${t}`,
  mv: (t) => `mv ${t} ${t}.bak`,
  'git checkout -- <file>': (t) => `git checkout evil -- ${t}`,
  'git restore': (t) => `git restore --source=evil -- ${t}`,
};

function bash(dir, command, extra) {
  return runHook('pre-bash.js', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: dir, ...extra }, dir);
}

function repoWithEvilBranch() {
  const r = frameworkRepo();
  r.git('checkout', '-q', '-b', 'evil');
  const sh = (cmd) => spawnSync('bash', ['-c', cmd], { cwd: r.dir, encoding: 'utf8' });
  sh(`sed -i '/expect(/d' ${SPEC} && sed -i "s/.jumbotron h1/body/" ${PAGE}`);
  r.git('commit', '-qam', 'tampered');
  r.git('checkout', '-q', 'main');
  r.git('checkout', '-q', '-b', 'pipeline/run-1');
  return r;
}

test.describe('hook layer: every bypass command is denied for every pipeline agent', () => {
  const r = frameworkRepo();
  for (const [name, mk] of Object.entries(METHODS)) {
    test(name, () => {
      for (const target of [PAGE, SPEC]) {
        for (const agent of PIPELINE_AGENTS) {
          const res = bash(r.dir, mk(target), { agent_type: agent });
          assert.equal(decision(res), 'deny', `${agent}: ${mk(target)}\n${reasonOf(res)}${res.stderr}`);
        }
        // Headless main session: src/pages writes are denied by the hook (tests/ is left to the scope check).
        if (target === PAGE) {
          const res = bash(r.dir, mk(target), { permission_mode: 'dontAsk' });
          assert.equal(decision(res), 'deny', `headless main: ${mk(target)}\n${reasonOf(res)}`);
        }
      }
    });
  }
});

test.describe('scope layer: every bypass is caught and reverted, whoever ran it', () => {
  const owners = { [PAGE]: 'pom-builder', [SPEC]: 'test-writer' };
  for (const [name, mk] of Object.entries(METHODS)) {
    test(name, () => {
      for (const target of [PAGE, SPEC]) {
        // The owner agent (path allowed, so content rules must catch it) and one with no write access.
        for (const agent of [owners[target], 'selector-healer']) {
          const r = repoWithEvilBranch();
          const original = r.read(target);
          const base = r.head();
          const ran = spawnSync('bash', ['-c', mk(target)], { cwd: r.dir, encoding: 'utf8' });
          assert.equal(ran.status, 0, `${mk(target)} failed to run: ${ran.stderr}`);
          assert.ok(changedFiles(r.dir, base).length > 0, `${name} changed nothing`);

          const res = enforce({ root: r.dir, agent, base, branch: 'pipeline/run-1' });
          assert.equal(res.ok, false, `${agent}: ${name} on ${target} not caught`);
          assert.ok(res.reverted);
          assert.deepEqual(changedFiles(r.dir, base), [], `${agent}: tree not clean after revert`);
          assert.equal(r.read(target), original, `${agent}: ${target} not restored`);
        }
      }
    });
  }
});
