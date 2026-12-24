'use strict';
// Reads what Google Antigravity (Gemini) keeps on this computer. Its app, VS Code extension and command-line program
// each have their own folder in ~/.gemini, with the same files in it. Nothing in there is ever changed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileURLToPath } = require('url');

const HOME = process.env.QUOTABOO_GEMINI_DIR || path.join(os.homedir(), '.gemini');
const ROOTS = ['antigravity', 'antigravity-cli', 'antigravity-ide'];
const installed = () => ROOTS.some(r => fs.existsSync(path.join(HOME, r)));

// Every chat has a plain log of its steps, with the tokens of each reply.
function transcripts() {
  return ROOTS.flatMap(root => {
    const dir = path.join(HOME, root, 'brain');
    let ids = [];
    try { ids = fs.readdirSync(dir); } catch { return []; }
    return ids.map(id => ({ id, root, file: path.join(dir, id, '.system_generated', 'logs', 'transcript.jsonl') })).filter(c => fs.existsSync(c.file));
  });
}
const idOf = file => path.basename(path.resolve(file, '..', '..', '..'));

// Names, folders and states are in a small database. Editors with an older Node can't open it, so there chats have no name or folder.
function about() {
  const out = {};
  let DatabaseSync;
  const warn = process.emitWarning;
  process.emitWarning = () => {}; // Node announces that its database reader is new
  try { ({ DatabaseSync } = require('node:sqlite')); } catch { return out; } finally { process.emitWarning = warn; }
  for (const root of ROOTS) {
    const file = path.join(HOME, root, 'conversation_summaries.db');
    if (!fs.existsSync(file)) continue;
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      for (const r of db.prepare('SELECT conversation_id AS id, title, workspace_uris AS folders, status, parent_conversation_id AS parent FROM conversation_summaries').all()) {
        let cwd = '';
        try { cwd = fileURLToPath(JSON.parse(r.folders)[0]); } catch { /* a chat without a folder */ }
        out[r.id] = { name: String(r.title || '').slice(0, 120), cwd, busy: /RUNNING/.test(r.status || ''), sub: Boolean(r.parent) };
      }
    } catch { /* busy or changed: tried again next time */ } finally { if (db) db.close(); }
  }
  return out;
}

const asked = s => { const m = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(s || ''); return m ? m[1] : s || ''; };

// The answer of "agy usage --json". It gives what is left, and other tools give what is used.
function parseLimits(text, at = Date.now()) {
  const d = JSON.parse(text.slice(Math.max(0, text.indexOf('{'))));
  const groups = d.command && d.command.data && d.command.data.groups;
  if (!Array.isArray(groups)) throw new Error('agy could not read limits');
  const windows = [];
  for (const g of groups) {
    const main = /gemini/i.test(g.name || '') || groups.length === 1;
    for (const b of g.buckets || []) {
      const minutes = { weekly: 10080, '5h': 300 }[b.window];
      if (!minutes || b.disabled || typeof b.remaining_fraction !== 'number') continue;
      const resets = Date.parse(b.reset_time);
      windows.push({ name: main ? '' : String(g.name || '').replace(/ models$/i, ''), used_percent: Math.round((1 - b.remaining_fraction) * 1000) / 10, window_minutes: minutes, resets_at: resets ? resets / 1000 : null });
    }
  }
  windows.sort((a, b) => Boolean(a.name) - Boolean(b.name) || a.window_minutes - b.window_minutes);
  if (!windows.length) throw new Error('agy reported no limits');
  return { windows };
}

// Chats that are open: Antigravity holds a lock on each. Only Linux shows locks, so elsewhere recent use has to do.
function held(root, id) {
  try {
    const { ino } = fs.statSync(path.join(HOME, root, 'presence', `${id}.lock`));
    return fs.readFileSync('/proc/locks', 'utf8').split('\n').some(l => (l.trim().split(/\s+/)[5] || '').split(':')[2] === String(ino));
  } catch { return false; }
}

module.exports = { HOME, installed, transcripts, idOf, about, asked, parseLimits, held };
