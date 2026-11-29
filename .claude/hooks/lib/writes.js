'use strict';
// Detects shell segments that may write to a given set of project paths.
// Used to stop Bash/PowerShell from side-stepping the Edit/Write hooks.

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

module.exports = { segmentMayWrite };
