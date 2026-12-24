'use strict';
// Reads what Google Antigravity (Gemini) keeps on this computer. Its app, VS Code extension and command-line program
// each have their own folder in ~/.gemini, with the same files in it. Nothing in there is ever changed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileURLToPath } = require('url');
const { execFile } = require('child_process');
const { findBin, launch } = require('./platform.js');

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
      for (const r of db.prepare('SELECT * FROM conversation_summaries').all()) {
        let cwd = '';
        try { cwd = fileURLToPath(JSON.parse(r.workspace_uris)[0]); } catch { /* a chat without a folder */ }
        // A new chat has no title yet, so its first message stands in for it.
        const name = String(r.title || '').slice(0, 120) || String(r.preview || '').replace(/\s+/g, ' ').trim().slice(0, 60);
        out[r.conversation_id] = { name, cwd, busy: /RUNNING/.test(r.status || ''), sub: Boolean(r.parent_conversation_id) };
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

// Listing the models takes about 6 seconds, and Antigravity waits at most 10 for an add-on. So the list is saved, and
// renewed once a day together with the limits.
const MODELS = path.join(process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo'), 'antigravity-models.json');
async function models({ renew = false } = {}) {
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(MODELS, 'utf8')); } catch { /* none yet */ }
  if (saved && (!renew || Date.now() - saved.at < 864e5)) return { signedOut: false, models: saved.models };
  const bin = findBin('antigravity');
  if (!bin) return { models: [] };
  const out = await new Promise(resolve => { execFile(...launch(bin, ['models'], { timeout: 15e3 }), (e, stdout, stderr) => resolve(`${stdout}\n${stderr}`)).stdin.end(); });
  const list = [...out.matchAll(/^([\w.-]+)\t(.+)$/gm)].map(m => ({ id: m[1], label: m[2].trim() }));
  const signedOut = /please sign in/i.test(out);
  if (list.length) {
    fs.mkdirSync(path.dirname(MODELS), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${MODELS}.${process.pid}`, JSON.stringify({ at: Date.now(), models: list }), { mode: 0o600 });
    fs.renameSync(`${MODELS}.${process.pid}`, MODELS);
  } else if (signedOut) fs.rmSync(MODELS, { force: true });
  return { signedOut, models: list };
}

// Chats that are open: Antigravity holds a lock on each. Only Linux shows locks, so elsewhere recent use has to do.
function held(root, id) {
  try {
    const { ino } = fs.statSync(path.join(HOME, root, 'presence', `${id}.lock`));
    return fs.readFileSync('/proc/locks', 'utf8').split('\n').some(l => (l.trim().split(/\s+/)[5] || '').split(':')[2] === String(ino));
  } catch { return false; }
}

module.exports = { HOME, installed, transcripts, idOf, about, asked, parseLimits, models, held };
