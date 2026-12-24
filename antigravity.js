'use strict';
// Reads what Google Antigravity (Gemini) keeps on this computer. Its app, VS Code extension and command-line program
// each have their own folder in ~/.gemini, with the same files in it. Nothing in there is ever changed; only an import
// of chats adds new ones.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { fileURLToPath, pathToFileURL } = require('url');
const { execFile } = require('child_process');
const { findBin, launch } = require('./platform.js');

const HOME = path.resolve(process.env.QUOTABOO_GEMINI_DIR || path.join(os.homedir(), '.gemini'));
const DATA = process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo');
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

// Node's database reader, or null in editors with an older Node.
function sqlite() {
  const warn = process.emitWarning;
  process.emitWarning = () => {}; // Node announces that it is new
  try { return require('node:sqlite').DatabaseSync; } catch { return null; } finally { process.emitWarning = warn; }
}

// Chats that came with an import: id -> { name, cwd }. Antigravity lists them once it has run, but without their title.
function imported() {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(path.join(DATA, 'imported', 'logs.json'), 'utf8'))).filter(([f]) => f.startsWith(HOME + path.sep) && fs.existsSync(f)).map(([f, l]) => [idOf(f), l]));
  } catch { return {}; }
}

// Names, folders and states are in a small database. Where it can't be read, chats have no name or folder.
function about() {
  const came = imported();
  const out = Object.fromEntries(Object.entries(came).map(([id, l]) => [id, { name: l.name || '', cwd: l.cwd || '', busy: false, waiting: 0, sub: false }]));
  const DatabaseSync = sqlite();
  if (!DatabaseSync) return out;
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
        const first = String(r.preview || '').replace(/\s+/g, ' ').trim();
        const name = String(r.title || '').slice(0, 120) || (came[r.conversation_id] || {}).name || (forQuotaBoo(first) ? '' : first.slice(0, 60));
        // waiting: since when it needs an answer or an approval from you.
        out[r.conversation_id] = { name, cwd, busy: /RUNNING/.test(r.status || ''), waiting: r.has_waiting_steps ? Date.parse(r.last_modified_time) || 1 : 0, sub: Boolean(r.parent_conversation_id) };
      }
    } catch { /* busy or changed: tried again next time */ } finally { if (db) db.close(); }
  }
  return out;
}

// Messages that QuotaBoo's add-on answered. Antigravity keeps them in the chat.
const forQuotaBoo = s => /^\s*\/?continue-in(\s+\S+){0,4}\s*$/i.test(s || '');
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
      windows.push({ name: main ? '' : String(g.name || '').replace(/ models$/i, ''), used_percent: Math.round((1 - b.remaining_fraction) * 1000) / 10, exact: Math.round((1 - b.remaining_fraction) * 1e6) / 1e4, window_minutes: minutes, resets_at: resets ? resets / 1000 : null });
    }
  }
  windows.sort((a, b) => Boolean(a.name) - Boolean(b.name) || a.window_minutes - b.window_minutes);
  if (!windows.length) throw new Error('agy reported no limits');
  return { windows };
}

// Listing the models takes about 6 seconds, and Antigravity waits at most 10 for an add-on. So the list is saved, and
// renewed once a day together with the limits.
const MODELS = path.join(DATA, 'antigravity-models.json');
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

// Chats that are open: Antigravity holds a lock on each. Gives the program that holds it, or 0. Only Linux shows locks,
// so elsewhere recent use has to do.
function held(root, id) {
  try {
    const { ino } = fs.statSync(path.join(HOME, root, 'presence', `${id}.lock`));
    const lock = fs.readFileSync('/proc/locks', 'utf8').split('\n').map(l => l.trim().split(/\s+/)).find(l => (l[5] || '').split(':')[2] === String(ino));
    return lock ? Number(lock[4]) : 0;
  } catch { return 0; }
}
// The app and the editor panel run without a terminal, so nothing can be typed there.
function inTerminal(pid) {
  try { const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return s.slice(s.lastIndexOf(')') + 2).split(' ')[4] !== '0'; } catch { return false; }
}

// ---- A whole chat, for export and import. Antigravity keeps each in a database of its own, and finds a new one by itself.

const databaseOf = (root, id) => path.join(HOME, root, 'conversations', `${id}.db`);
const taken = id => ROOTS.some(r => fs.existsSync(databaseOf(r, id)) || fs.existsSync(path.join(HOME, r, 'brain', id)));

// A copy that is complete even while the chat is open. False where databases can't be read.
function copyChat({ root, id }, to) {
  const DatabaseSync = sqlite();
  const file = databaseOf(root, id);
  if (!DatabaseSync || !fs.existsSync(file)) return false;
  const db = new DatabaseSync(file, { readOnly: true });
  try { db.prepare('VACUUM INTO ?').run(to); } finally { db.close(); }
  return true;
}

// The folders a chat belongs to are two fields of a protobuf message, 1.1 and 7. All others are copied as they are.
function withFolder(buf, place, within = '') {
  const out = [];
  let i = 0;
  const number = () => { for (let [n, by] = [0, 1]; ; by *= 128) { const c = buf[i++]; if (c === undefined) throw new Error('cut off'); n += (c & 127) * by; if (c < 128) return n; } };
  const bytes = n => { const b = []; for (; n > 127; n = Math.floor(n / 128)) b.push((n % 128) | 128); return Buffer.from([...b, n]); };
  while (i < buf.length) {
    const start = i;
    const tag = number();
    const field = within + Math.floor(tag / 8);
    if (tag % 8 === 2) {
      const size = number();
      const value = buf.subarray(i, i += size);
      if (value.length < size) throw new Error('cut off');
      if (/^(1|1\.1|7)$/.test(field)) {
        const now = field === '1' ? withFolder(value, place, '1.') : Buffer.from(place(value.toString('utf8')));
        out.push(bytes(tag), bytes(now.length), now);
        continue;
      }
    } else if (tag % 8 === 0) number(); else if (tag % 8 === 5) i += 4; else if (tag % 8 === 1) i += 8; else throw new Error('unknown field');
    out.push(buf.subarray(start, i));
  }
  return Buffer.concat(out);
}

// Puts an exported chat back, for the command-line program. Only its folder changes, and its id when that one is taken.
// What was said, and anything about its account, stays as it was. map: an old folder -> where it is now, under `folder`.
function restoreChat({ db: from, log, id, folder, map }) {
  const DatabaseSync = sqlite();
  if (!DatabaseSync || !installed() || !fs.existsSync(from) || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return null;
  const to = taken(id) ? crypto.randomUUID() : id;
  const file = databaseOf('antigravity-cli', to);
  const own = path.join(HOME, 'antigravity-cli', 'brain', to);
  const transcript = path.join(own, '.system_generated', 'logs', 'transcript.jsonl');
  const place = uri => {
    if (!uri.startsWith('file://')) return uri;
    const old = decodeURIComponent(new URL(uri).pathname);
    return pathToFileURL(map(/^\/[a-z]:/i.test(old) ? old.slice(1) : old, folder)).href;
  };
  let db;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.copyFileSync(from, file, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(file, 0o600);
    db = new DatabaseSync(file);
    const parts = db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all();
    if (parts.some(p => !/^(table|index)$/.test(p.type))) throw new Error('not a chat');
    const quoted = n => `"${n.replace(/"/g, '""')}"`;
    db.exec('BEGIN');
    if (to !== id) {
      for (const { name } of parts.filter(p => p.type === 'table')) {
        for (const column of db.prepare(`PRAGMA table_info(${quoted(name)})`).all().map(c => quoted(c.name))) {
          const change = db.prepare(`UPDATE ${quoted(name)} SET ${column} = ? WHERE rowid = ?`);
          for (const r of db.prepare(`SELECT rowid AS n, ${column} AS v FROM ${quoted(name)}`).all()) {
            if (typeof r.v === 'string' ? r.v.includes(id) : r.v instanceof Uint8Array && Buffer.from(r.v).includes(id)) {
              change.run(typeof r.v === 'string' ? r.v.split(id).join(to) : Buffer.from(Buffer.from(r.v).toString('latin1').split(id).join(to), 'latin1'), r.n);
            }
          }
        }
      }
    }
    const about = db.prepare('SELECT rowid AS n, data FROM trajectory_metadata_blob').all();
    if (!about.length) throw new Error('not a chat');
    for (const r of about) db.prepare('UPDATE trajectory_metadata_blob SET data = ? WHERE rowid = ?').run(withFolder(Buffer.from(r.data), place), r.n);
    db.exec('COMMIT');
    db.close();
    db = null;
    fs.mkdirSync(path.dirname(transcript), { recursive: true, mode: 0o700 });
    fs.copyFileSync(log, transcript);
    fs.chmodSync(transcript, 0o600);
  } catch {
    try { if (db) db.close(); } catch { /* never opened */ }
    for (const f of [file, own]) fs.rmSync(f, { recursive: true, force: true });
    return null;
  }
  return { id: to, file: transcript, made: [file, own], counted: { offset: fs.statSync(transcript).size, cwd: folder } };
}

module.exports = { copyChat, restoreChat, databaseOf, HOME, installed, transcripts, idOf, about, asked, forQuotaBoo, parseLimits, models, held, inTerminal };
