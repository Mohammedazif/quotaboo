#!/usr/bin/env node
'use strict';
// Exports the chats of a folder, and its files if wanted, as one .tar.gz, and imports such a file on this or
// another computer. Full Claude and Codex chats go back into those tools, so their resume lists show them.
// Others are kept as notes, which any tool can carry on from.
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { pipeline, Readable } = require('stream');
const { DIRS, STATE, readJson, readLines, chatNames, dayTime } = require('./collector.js');
const { chatOf } = require('./insights.js');
const { allChats, IMPORTED } = require('./search.js');
const { readChat, notes, hide, findLog, TOOLS } = require('./handoff.js');

const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.next', '.gradle', 'DerivedData']);
// Files that usually hold passwords or keys.
const PRIVATE = /^(\.env(\.(?!example$|sample$|template$).*)?|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx|jks|keystore))$/i;
const BIGGEST = 8 * 1024 ** 3 - 1; // what the size field of a tar entry can hold
const CHAT_FILE = /^chats\/((claude|codex|grok)-[\w-]{8,})\.(md|jsonl)$/;
// Windows writes one folder in several ways: either slash, and any case.
const plain = process.platform === 'win32' ? f => path.normalize(f).toLowerCase() : f => f;
const inside = (dir, f) => { const [d, x] = [plain(dir), plain(f)]; return x === d || x.startsWith(d.endsWith(path.sep) ? d : d + path.sep); };

// ---- Which chats and files belong to a folder

// The folder a chat began in, from the first part of its log. '' for chats another chat started.
function folderOf(c) {
  if (c.tool === 'grok') { const { info } = readJson(path.join(path.dirname(c.file), 'summary.json'), {}); return (info && info.cwd) || ''; }
  const fd = fs.openSync(c.file, 'r');
  try {
    const buf = Buffer.alloc(256 << 10);
    let text = '';
    for (let at = 0; at < 4 << 20;) {
      const n = fs.readSync(fd, buf, 0, buf.length, at);
      if (!n) break;
      text += buf.toString('latin1', 0, n);
      at += n;
      if (c.tool === 'codex' && /"source":\s*\{/.test(text)) return '';
      const m = /"cwd":\s*"((?:[^"\\]|\\.)*)"/.exec(text);
      if (m) return JSON.parse(`"${Buffer.from(m[1], 'latin1').toString('utf8')}"`);
    }
  } finally { fs.closeSync(fd); }
  return '';
}
function movedTo(dir) {
  const m = Object.entries(readJson(path.join(DIRS.data, 'config.json'), {}).moved || {}).find(([old]) => inside(old, dir));
  return m ? m[1] + dir.slice(m[0].length) : dir;
}
// Chat id -> every folder it worked in, as the usage counts know them. A chat can begin in one folder and move on.
function workedIn() {
  const out = {};
  for (const [k, st] of Object.entries(readJson(path.join(DIRS.data, STATE), { files: {} }).files)) (out[chatOf(k)] = out[chatOf(k)] || []).push(...Object.keys(st.last || {}).map(movedTo));
  return out;
}
function chatsIn(folder) {
  const names = chatNames();
  const worked = workedIn();
  const out = [];
  for (const c of allChats()) {
    try {
      const began = movedTo(folderOf(c));
      if (!began) continue;
      const cwd = [began, ...(worked[c.id] || [])].find(d => inside(folder, d));
      if (!cwd) continue;
      const bytes = fs.statSync(c.file).size;
      let name = names[c.id];
      if (!name && bytes < 5e6) { // small ones are quick to read, and often hold no messages at all
        const [first] = readChat(c.tool, c.file).turns;
        if (!first) continue;
        name = first.ask.replace(/\s+/g, ' ').slice(0, 80);
      }
      out.push({ ...c, cwd, name: hide(name || ''), bytes, label: dayTime(c.at) });
    } catch { /* unreadable */ }
  }
  return out;
}

// In a Git repository: what Git tracks or would add. Elsewhere: everything but downloaded packages and caches.
function projectFiles(root) {
  const out = [];
  let left = 0;
  const add = rel => {
    if (PRIVATE.test(path.basename(rel))) { left++; return; }
    const s = fs.lstatSync(path.join(root, rel));
    if (s.isFile() && s.size <= BIGGEST) out.push({ rel, size: s.size, mode: s.mode });
    else left++;
  };
  const scan = dir => {
    const abs = path.join(root, dir);
    if (fs.existsSync(path.join(abs, '.git'))) {
      let list = null;
      try { list = execFileSync('git', ['-C', abs, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean); } catch { /* no git here */ }
      if (list) {
        for (const f of new Set(list)) {
          const rel = path.join(dir, f);
          try { if (fs.lstatSync(path.join(root, rel)).isDirectory()) scan(rel); else add(rel); } catch { /* deleted, but still tracked */ }
        }
        return;
      }
    }
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) try { scan(rel); } catch { left++; } }
      else try { add(rel); } catch { left++; }
    }
  };
  scan('');
  return { files: out, left };
}

function plan(folder) {
  // The home folder, or one above it, is no project: its chats can be exported, but not everything in it.
  if (!fs.existsSync(folder) || inside(folder, os.homedir())) return { chats: chatsIn(folder), files: 0, bytes: 0, left: 0 };
  const p = projectFiles(folder);
  return { chats: chatsIn(folder), files: p.files.length, bytes: p.files.reduce((n, f) => n + f.size, 0), left: p.left };
}

// ---- The file: an ordinary tar.gz, so it can also be opened without QuotaBoo

function header(name, size, type, mode) {
  const b = Buffer.alloc(512);
  const octal = (n, at, len) => b.write(n.toString(8).padStart(len - 1, '0'), at, 'latin1');
  Buffer.from(name).copy(b, 0, 0, 100);
  octal(mode & 0o777, 100, 8); octal(0, 108, 8); octal(0, 116, 8); octal(size, 124, 12); octal(Math.floor(Date.now() / 1000), 136, 12);
  b.fill(' ', 148, 156);
  b.write(type, 156, 'latin1');
  b.write('ustar  ', 257, 'latin1');
  b.write(`${b.reduce((x, y) => x + y, 0).toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return b;
}
const padding = size => Buffer.alloc((512 - (size % 512)) % 512);
function* head(name, size, mode = 0o600) {
  const long = Buffer.from(`${name}\0`);
  if (long.length > 100) yield Buffer.concat([header('././@LongLink', long.length, 'L', 0o644), long, padding(long.length)]);
  yield header(name, size, '0', mode);
}

// Every file in the archive, one after the other, as { name, size, mode, body }.
async function* entries(file) {
  const unzip = zlib.createGunzip();
  pipeline(fs.createReadStream(file), unzip, () => {}); // an error also ends the loop below
  const source = unzip[Symbol.asyncIterator]();
  let buf = Buffer.alloc(0);
  const more = async () => { const r = await source.next(); if (r.done) return false; buf = buf.length ? Buffer.concat([buf, r.value]) : r.value; return true; };
  const take = async n => {
    while (buf.length < n) if (!await more()) throw new Error('The file is incomplete.');
    const out = buf.subarray(0, n);
    buf = buf.subarray(n);
    return out;
  };
  try {
    for (let long = null; ;) {
      const h = await take(512);
      if (h.every(x => !x)) return;
      const text = (at, len) => h.toString('utf8', at, at + len).replace(/\0[\s\S]*$/, '');
      const size = parseInt(text(124, 12), 8);
      if (!Number.isFinite(size) || size < 0) throw new Error('This is not a QuotaBoo export.');
      const type = text(156, 1);
      if (type === 'L') { if (size > 1 << 16) throw new Error('This is not a QuotaBoo export.'); long = (await take(size)).toString('utf8').replace(/\0[\s\S]*$/, ''); await take(padding(size).length); continue; }
      let left = size;
      const body = async function* () {
        while (left) {
          if (!buf.length && !await more()) throw new Error('The file is incomplete.');
          const part = buf.subarray(0, Math.min(left, buf.length));
          buf = buf.subarray(part.length);
          left -= part.length;
          yield part;
        }
      };
      yield { name: long || text(0, 100), size, mode: parseInt(text(100, 8), 8) || 0o600, file: type === '0', body };
      for await (const _ of body()); // whatever was not read
      await take(padding(size).length);
      long = null;
    }
  } finally { unzip.destroy(); }
}

function room(dir, bytes) {
  const { bavail, bsize } = fs.statfsSync(dir);
  if (bavail * bsize < bytes + 50e6) throw new Error(`Not enough disk space. This needs up to ${Math.ceil(bytes / 1e6)} MB.`);
}

// ids: the chosen chats. full: their whole logs too, not only notes. project: the folder's files too.
async function exportTo({ target, folder, ids = [], full = false, project = false, size = 'normal' }) {
  const chats = [];
  const parts = []; // [name, { text } or { from }, size, mode]
  for (const c of chatsIn(folder).filter(x => ids.includes(x.id))) {
    let chat;
    try { chat = readChat(c.tool, c.file); } catch { continue; }
    if (!chat.turns.length) continue;
    const key = `${c.tool}-${c.id}`;
    const name = (c.name || chat.turns[0].ask).replace(/\s+/g, ' ').slice(0, 80);
    chat.cwd = c.cwd;
    const text = Buffer.from(notes({ tool: c.tool, name, log: full ? `${key}.jsonl` : null, chat, size }));
    parts.push([`chats/${key}.md`, { text }, text.length]);
    if (full) parts.push([`chats/${key}.jsonl`, { from: c.file }, Math.min(fs.statSync(c.file).size, BIGGEST)]);
    chats.push({ tool: c.tool, id: c.id, name, at: c.at });
  }
  const files = project && !inside(folder, os.homedir()) ? projectFiles(folder).files : [];
  for (const f of files) parts.push([`project/${f.rel.split(path.sep).join('/')}`, { from: path.join(folder, f.rel) }, f.size, f.mode]);
  if (!parts.length) throw new Error('There is nothing to export.');
  const bytes = parts.reduce((n, p) => n + p[2], 0);
  room(path.dirname(target), bytes);
  const about = Buffer.from(JSON.stringify({ quotaboo: 1, name: path.basename(folder), root: folder, at: Date.now(), full, chats, files: files.length, bytes }, null, 1));
  parts.unshift(['quotaboo.json', { text: about }, about.length]);
  const partial = `${target}.part`;
  let skipped = 0;
  async function* write() {
    for (const [name, { text, from }, size, mode] of parts) {
      if (text) { yield* head(name, size); yield text; yield padding(size); continue; }
      let fd;
      try { fd = await fs.promises.open(from); } catch { skipped++; continue; } // deleted or locked meanwhile
      try {
        yield* head(name, size, mode);
        let left = size;
        // A log can grow while it is read, so exactly the size in the header is taken.
        while (left) {
          const { bytesRead, buffer } = await fd.read(Buffer.allocUnsafe(Math.min(left, 1 << 18)), 0, Math.min(left, 1 << 18));
          if (!bytesRead) throw new Error(`${path.basename(from)} changed during the export. Try again.`);
          left -= bytesRead;
          yield buffer.subarray(0, bytesRead);
        }
        yield padding(size);
      } finally { await fd.close(); }
    }
    yield Buffer.alloc(1024);
  }
  try {
    await require('stream/promises').pipeline(Readable.from(write(), { objectMode: false }), zlib.createGzip({ level: 5 }), fs.createWriteStream(partial, { mode: 0o600 }));
    fs.renameSync(partial, target);
  } catch (e) { fs.rmSync(partial, { force: true }); throw e; }
  return { chats: chats.length, files: files.length - skipped, skipped, bytes: fs.statSync(target).size };
}

// What an export holds, without unpacking it.
async function peek(file) {
  let about = null;
  try {
    for await (const e of entries(file)) {
      if (e.name === 'quotaboo.json' && e.size < 16 << 20) { const all = []; for await (const b of e.body()) all.push(Buffer.from(b)); about = JSON.parse(Buffer.concat(all).toString('utf8')); }
      break;
    }
  } catch { /* not a tar.gz */ }
  if (!about || about.quotaboo !== 1 || !Array.isArray(about.chats)) throw new Error('This is not a QuotaBoo export.');
  const name = String(about.name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/^\.+|[. ]+$/g, '').slice(0, 80) || 'project';
  return { name, root: String(about.root || ''), label: dayTime(Number(about.at) || 0), full: Boolean(about.full), files: Number(about.files) || 0, bytes: Number(about.bytes) || 0,
    chats: about.chats.filter(c => c && TOOLS[c.tool] && /^[\w-]{8,}$/.test(c.id)).map(c => ({ tool: c.tool, id: c.id, name: String(c.name || '').slice(0, 80), at: Number(c.at) || 0 })) };
}

// ---- Putting a full chat back into its own tool, so its resume list shows it

// Not worth carrying over: records of single requests, undo copies that stayed behind, costs, and the permissions
// chosen elsewhere. The account a chat belongs to is left as it is, so the tool can still refuse another one.
const LEAVE_OUT = /^(api-request|file-history-snapshot|cost-state|permission-mode)/;
function restore({ tool, id, log, folder, map, name }) {
  if ((tool !== 'claude' && tool !== 'codex') || !fs.existsSync(tool === 'claude' ? path.join(DIRS.claude, 'projects') : path.join(DIRS.codex, 'sessions'))) return null;
  const real = fs.realpathSync(folder);
  const to = findLog(tool, id) || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ? crypto.randomUUID() : id;
  let target;
  if (tool === 'claude') {
    const dir = real.replace(/[^a-zA-Z0-9]/g, '-');
    if (dir.length > 200) return null; // Claude Code shortens these in its own way
    target = path.join(DIRS.claude, 'projects', dir, `${to}.jsonl`);
  } else {
    let began = new Date();
    try { readLines(log, 0, l => { began = new Date(JSON.parse(l.toString('utf8')).timestamp); throw new Error('first line only'); }); } catch { /* read */ }
    if (Number.isNaN(+began)) began = new Date();
    const two = n => String(n).padStart(2, '0');
    const [y, m, d] = [began.getFullYear(), two(began.getMonth() + 1), two(began.getDate())];
    target = path.join(DIRS.codex, 'sessions', String(y), m, d, `rollout-${y}-${m}-${d}T${two(began.getHours())}-${two(began.getMinutes())}-${two(began.getSeconds())}-${to}.jsonl`);
  }
  // Only ids and the folder fields change. What was said stays exactly as it was.
  const swap = (o, depth = 0) => {
    if (!o || typeof o !== 'object' || depth > 4) return;
    for (const k of Object.keys(o)) {
      if (/^(session_?id|thread_id|id)$/i.test(k) && o[k] === id) o[k] = to;
      else if (k === 'cwd' && typeof o[k] === 'string') o[k] = map(o[k], real);
      else if (k === 'runtime_workspace_roots' && Array.isArray(o[k])) o[k] = [real];
      else if (tool === 'codex' && k !== 'item') swap(o[k], depth + 1);
    }
  };
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(target, 'wx', 0o600);
  let offset = 0;
  let started = false;
  try {
    readLines(log, 0, l => {
      let d;
      try { d = JSON.parse(l.toString('utf8')); } catch { return; }
      if (!d || typeof d !== 'object' || (tool === 'claude' && LEAVE_OUT.test(d.type))) return;
      if (tool === 'claude' ? d.type === 'assistant' || d.type === 'user' : d.type === 'session_meta') started = true;
      swap(d);
      offset += fs.writeSync(fd, `${JSON.stringify(d)}\n`);
    });
  } catch (e) { fs.closeSync(fd); fs.rmSync(target); throw e; }
  fs.closeSync(fd);
  if (!started) { fs.rmSync(target); return null; }
  return { id: to, file: target, counted: { offset, ...(name ? { name } : {}), ...(tool === 'codex' ? { cwd: real } : {}) } };
}

// folder: where the chats continue. create: it is a new folder, which gets the project's files.
async function importFrom({ file, folder, create = false }) {
  const about = await peek(file);
  if (create && fs.existsSync(folder)) throw new Error(`${folder} already exists.`);
  if (!create && !fs.existsSync(folder)) throw new Error(`Folder not found: ${folder}`);
  fs.mkdirSync(IMPORTED, { recursive: true, mode: 0o700 });
  room(IMPORTED, about.bytes);
  room(path.dirname(folder), about.bytes);
  const chatsDir = fs.mkdtempSync(path.join(IMPORTED, `${new Date().toISOString().slice(0, 10)}-`));
  const allowed = about.bytes * 1.1 + 64e6; // more than it says means it is damaged or a trap
  let written = 0;
  let files = 0;
  let skipped = 0;
  const texts = {};
  const restored = [];
  const save = async (e, to, mode) => {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const fd = await fs.promises.open(to, 'wx', mode);
    try { for await (const b of e.body()) { if ((written += b.length) > allowed) throw new Error('The file is larger than it says, so the import was stopped.'); await fd.writeFile(b); } }
    finally { await fd.close(); }
  };
  try {
    if (create) fs.mkdirSync(folder);
    for await (const e of entries(file)) {
      if (!e.file) continue;
      const chat = CHAT_FILE.exec(e.name);
      if (chat) {
        const to = path.join(chatsDir, path.basename(e.name));
        await save(e, to, 0o600);
        if (chat[3] === 'md') texts[chat[1]] = to;
      } else if (create && e.name.startsWith('project/')) {
        const parts = e.name.slice(8).split('/');
        // Nothing may land outside the new folder.
        if (parts.some(p => !p || p === '.' || p === '..' || /[\\\0]/.test(p) || (process.platform === 'win32' && /[<>:"|?*]|[. ]$/.test(p)))) { skipped++; continue; }
        try { await save(e, path.join(folder, ...parts), e.mode & 0o777 | 0o600); files++; } catch (err) { if (err.code !== 'EEXIST') throw err; skipped++; }
      }
    }
    // The old folder, with either slash, because the file may come from another system.
    const root = about.root && new RegExp(`${about.root.split(/[\\/]/).map(x => x.replace(/[.*+?^${}()|[\]]/g, '\\$&')).join('[\\\\/]')}(?![\\w-])`, /^[a-z]:/i.test(about.root) ? 'gi' : 'g');
    // A folder of the old computer as it is called here; anything outside the project becomes the project.
    const here = (old, base) => {
      const at = root ? old.replace(root, () => '\0') : old;
      const dir = at.startsWith('\0') ? base + at.slice(1).replace(/[\\/]+/g, path.sep) : base;
      return fs.existsSync(dir) ? dir : base;
    };
    const chats = [];
    const logs = path.join(IMPORTED, 'logs.json');
    for (const c of about.chats) {
      const f = texts[`${c.tool}-${c.id}`];
      if (!f) continue;
      const log = f.replace(/md$/, 'jsonl');
      const back = fs.existsSync(log) && restore({ ...c, log, folder, map: here });
      if (back) {
        restored.push(back.file);
        if (c.at) fs.utimesSync(back.file, new Date(c.at), new Date(c.at));
        fs.writeFileSync(logs, JSON.stringify({ ...readJson(logs, {}), [back.file]: back.counted }), { mode: 0o600 });
        fs.rmSync(f); fs.rmSync(log); // the tool has the chat itself now
        chats.push({ ...c, id: back.id, native: true, file: back.file, path: folder, folder: path.basename(folder), label: dayTime(c.at) });
        continue;
      }
      let text = fs.readFileSync(f, 'utf8');
      if (root) text = text.replace(root, () => folder);
      const line = (/^- Folder: (.*)$/m.exec(text) || [])[1] || folder;
      const at = line.startsWith(folder) ? folder + line.slice(folder.length).replace(/[\\/]+/g, path.sep) : folder;
      const dir = inside(folder, at) && fs.existsSync(at) ? at : folder;
      text = text.replace(/^- Folder: .*$/m, () => `- Folder: ${dir}`).replace(/^- Full log: .*$/m, () => `- Full log: ${log}`);
      fs.writeFileSync(f, text);
      if (c.at) fs.utimesSync(f, new Date(c.at), new Date(c.at));
      chats.push({ ...c, notes: true, file: f, path: dir, folder: path.basename(dir), label: dayTime(c.at) });
    }
    if (chats.every(c => c.native)) fs.rmSync(chatsDir, { recursive: true, force: true });
    return { folder, files, skipped, chats: chats.sort((a, b) => b.at - a.at) };
  } catch (e) {
    // Both folders are new, so only what this import wrote is removed.
    for (const f of [...restored]) fs.rmSync(f, { force: true });
    fs.rmSync(chatsDir, { recursive: true, force: true });
    if (create && e.code !== 'EEXIST') fs.rmSync(folder, { recursive: true, force: true });
    throw e;
  }
}

module.exports = { plan, projectFiles, exportTo, peek, importFrom, entries, head, padding };
if (require.main === module) {
  const a = JSON.parse(process.argv[2] || '{}');
  Promise.resolve().then(() => (a.plan ? plan(a.plan) : a.peek ? peek(a.peek) : a.export ? exportTo(a.export) : importFrom(a.import)))
    .then(r => fs.writeSync(1, JSON.stringify(r)), e => { console.error(e.message); process.exitCode = 1; });
}
