'use strict';
// =====================================================================================
// lib/edits.js — "what will the file look like after this edit?"
// =====================================================================================
// A PreToolUse hook runs BEFORE the edit, so the new file doesn't exist yet. This helper replays
// the Edit / Write / MultiEdit on the current file text in memory and returns { before, after },
// so pre-edit.js can compare them (anti-cheat, add-only, ...) before anything is written.
// If the edit can't be applied (old_string not found), it throws and the hook fails closed —
// the real tool would have failed anyway.
// =====================================================================================

const fs = require('fs');

function applyOne(text, { old_string: oldStr, new_string: newStr, replace_all: all }) {
  if (typeof oldStr !== 'string' || typeof newStr !== 'string') throw new Error('edit without old_string/new_string');
  if (oldStr === '') return newStr + text;
  if (!text.includes(oldStr) && text.includes('\r\n')) {
    // Windows checkouts: the tool matches LF strings against CRLF files.
    const crlf = (s) => s.replace(/\r?\n/g, '\r\n');
    if (text.includes(crlf(oldStr))) return applyOne(text, { old_string: crlf(oldStr), new_string: crlf(newStr), replace_all: all });
  }
  if (!text.includes(oldStr)) throw new Error('old_string not found in file');
  return all ? text.split(oldStr).join(newStr) : text.replace(oldStr, () => newStr);
}

/** { before, after } for the tool call; before is '' for a new file. */
function proposedContent(toolName, toolInput, absPath) {
  const before = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '';
  if (toolName === 'Write') return { before, after: String(toolInput.content ?? '') };
  if (toolName === 'Edit') return { before, after: applyOne(before, toolInput) };
  if (toolName === 'MultiEdit') {
    return { before, after: (toolInput.edits || []).reduce((t, e) => applyOne(t, e), before) };
  }
  return { before, after: null }; // NotebookEdit etc.: content unknown
}

module.exports = { proposedContent };
