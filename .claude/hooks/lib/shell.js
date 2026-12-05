'use strict';
// =====================================================================================
// lib/shell.js — SPLITTER: "a forbidden command can't hide inside another one"
// =====================================================================================
// THE IDEA IN ONE SENTENCE
//   One line of shell can contain several commands; this splits them so pre-bash.js checks
//   EACH one, and a forbidden command can't slip through behind an innocent one.
//
// NO RULES OF ITS OWN — it only splits. Examples:
//   npm test && git push origin main     → "npm test" + "git push origin main"  (2nd is blocked)
//   echo ok; git push --force            → "echo ok" + "git push --force"       (2nd is blocked)
//   bash -c "git push --force"           → the command inside the quotes is checked too
//   echo $(git push --force)             → the command inside $( ) is checked too
//   cd src && rm -rf pages               → "cd src" + "rm -rf pages"
//
// It removes quotes the way a real shell would, and when in doubt it splits MORE, so the rules
// see more. Exception: quoted search patterns (grep, findstr, Select-String) and commit messages
// (git -m "...") are plain text and are not split, so `git commit -m "fix; push"` is one command.
// =====================================================================================

const MAX_DEPTH = 3;

/** Split a command line into segments (arrays of tokens) on ; & | && || newlines ( ) $( ` */
function splitSegments(cmd) {
  const segments = [];
  let cur = [];
  let tok = '';
  let has = false;
  const endTok = () => {
    if (has) cur.push(tok);
    tok = '';
    has = false;
  };
  const endSeg = () => {
    endTok();
    if (cur.length) segments.push(cur);
    cur = [];
  };

  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "'") {
      const j = cmd.indexOf("'", i + 1);
      const end = j < 0 ? cmd.length : j;
      tok += cmd.slice(i + 1, end);
      has = true;
      i = end;
    } else if (c === '"') {
      let j = i + 1;
      while (j < cmd.length && cmd[j] !== '"') {
        if (cmd[j] === '\\' && j + 1 < cmd.length && '"\\$`'.includes(cmd[j + 1])) {
          tok += cmd[j + 1];
          j += 2;
        } else {
          tok += cmd[j++];
        }
      }
      has = true;
      i = j;
    } else if (c === '\\' && cmd[i + 1] === '\n') {
      i++; // line continuation
    } else if (c === ' ' || c === '\t' || c === '\r') {
      endTok();
    } else if ('\n;&|()`'.includes(c)) {
      endSeg();
    } else if (c === '$' && cmd[i + 1] === '(') {
      endSeg();
      i++;
    } else if (c === '>' || c === '<') {
      endTok();
      let op = c;
      while (cmd[i + 1] === '>' || cmd[i + 1] === '&') op += cmd[++i];
      cur.push(op);
    } else {
      tok += c;
      has = true;
    }
  }
  endSeg();
  return segments;
}

// Commands whose quoted arguments are only ever text to search for, never run. (rg, ag and ack are
// left out on purpose: --pre / --pager run a program.)
const SEARCH_COMMANDS = /^(grep|egrep|fgrep|findstr|select-string|sls)(\.exe)?$/;
// git options whose value is a message or a search pattern, never run.
const GIT_TEXT_OPTS = new Set(['-m', '--message', '--grep', '-S', '-G', '--author', '--committer', '--format', '--pretty']);

/**
 * True if seg[idx] is plain text that cannot run: a grep/rg pattern, or a git commit message /
 * log search value (`-m "..."`, `-am "..."`, `--message=...`). Such tokens are not re-split, so
 * `grep "git push"` or `git commit -m "block git push"` is not mistaken for a push.
 */
function isTextToken(seg, idx) {
  // "$(...)", `...`, <(...) and >(...) run even inside double quotes: always re-split those.
  if (/\$\(|`|[<>]\(/.test(seg[idx])) return false;
  const cmd = baseName(seg[0] || '');
  if (SEARCH_COMMANDS.test(cmd)) return true;
  if (!/^git(\.exe)?$/.test(cmd)) return false;
  const prev = seg[idx - 1] || '';
  return GIT_TEXT_OPTS.has(prev) || /^-[A-Za-z]*m$/.test(prev) || /^--(message|grep|format|pretty)=/.test(seg[idx]);
}

/**
 * All segments of a command, including commands nested in quoted strings
 * (e.g. bash -c "git push", powershell -Command "..."). Quoted search patterns and commit
 * messages are left alone (see isTextToken).
 */
function allSegments(cmd, depth = 0) {
  const out = [];
  for (const seg of splitSegments(String(cmd || ''))) {
    out.push(seg);
    if (depth >= MAX_DEPTH) continue;
    seg.forEach((t, idx) => {
      if (/\s/.test(t) && !isTextToken(seg, idx)) out.push(...allSegments(t, depth + 1));
    });
  }
  return out;
}

const SHELL_WRAPPERS = /^(bash|sh|zsh|dash|ksh|fish|wsl|cmd|powershell|pwsh|eval|iex|invoke-expression)(\.exe)?$/;

/**
 * Like allSegments, but only re-splits quoted tokens of segments that hand them to a shell
 * (bash -c "...", powershell -Command "...", eval). Prose such as a commit message stays one token.
 */
function executedSegments(cmd, depth = 0) {
  const out = [];
  for (const seg of splitSegments(String(cmd || ''))) {
    out.push(seg);
    if (depth >= MAX_DEPTH || !seg.some((t) => SHELL_WRAPPERS.test(baseName(t)))) continue;
    for (const t of seg) {
      if (/\s/.test(t)) out.push(...executedSegments(t, depth + 1));
    }
  }
  return out;
}

function baseName(token) {
  return String(token).replace(/^.*[\\/]/, '').toLowerCase();
}

function isRedirect(token) {
  return /^[<>][<>&]*$/.test(token);
}

module.exports = { splitSegments, allSegments, executedSegments, baseName, isRedirect };
