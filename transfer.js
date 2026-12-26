#!/usr/bin/env node
'use strict';
// Exports the chats of one or more projects, and their files if wanted, as one .tar.gz, and imports it on this or
// another computer. Full chats go back into their own tool, so its resume list shows them. Notes are kept too, which any
// tool can carry on from.
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { pipeline, Readable } = require('stream');
const { DIRS, STATE, markOf, projectOf, readJson, readLines, chatNames, dayTime } = require('./collector.js');
const { chatOf } = require('./insights.js');
const antigravity = require('./antigravity.js');
const grokFiles = require('./grok.js');
const accounts = require('./accounts.js');
const { aiOf } = accounts;
const { allChats, IMPORTED } = require('./search.js');
const { readChat, notes, hide, findLog, TOOLS } = require('./handoff.js');
const { newLock, lock, lockOf, unlock } = require('./lock.js');

// Folders that a tool makes again: packages, caches and build output. Some names count only next to the file that proves it.
const AGAIN = new Set(['node_modules', '.venv', '__pycache__', '.next', '.nuxt', '.svelte-kit', '.angular', '.turbo', '.parcel-cache', '.gradle', '.dart_tool', '.tox', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.vs', 'DerivedData']);
const madeAgain = (name, abs, beside) => AGAIN.has(name)
  || (/^v?env$/.test(name) && fs.existsSync(path.join(abs, 'pyvenv.cfg')))
  || (name === 'target' && beside.some(n => n === 'Cargo.toml' || n === 'pom.xml'))
  || (name === 'Pods' && beside.includes('Podfile'))
  || (/^(bin|obj)$/i.test(name) && beside.some(n => /\.(cs|vb|fs)proj$/i.test(n)));
// Files that usually hold passwords or keys.
const PRIVATE = /^(\.env(\.(?!example$|sample$|template$).*)?|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx|jks|keystore))$/i;
const BIGGEST = 8 * 1024 ** 3 - 1; // what the size field of a tar entry can hold
const BACKUP = /^quotaboo-backup-\d{4}-\d\d-\d\d-\d{4}(-\d+)?\.(quotaboo|tar\.gz)(\.part)?$/; // see backup.js: a backup never holds older ones
const CHAT_FILE = /^chats\/((claude|codex|grok|antigravity)-[\w-]{8,})\.(md|jsonl|db)$/;
// Windows writes one folder in several ways: either slash, and any case.
const plain = process.platform === 'win32' ? f => path.normalize(f).toLowerCase() : f => f;
const inside = (dir, f) => { const [d, x] = [plain(dir), plain(f)]; return x === d || x.startsWith(d.endsWith(path.sep) ? d : d + path.sep); };

// ---- Which chats and files belong to a folder

// The folder a chat began in, from the first part of its log. '' for chats another chat started.
function folderOf(c) {
  if (aiOf(c.tool) === 'grok') return grokFiles.of(accounts.homeOf(c.tool)).about(c.id).cwd;
  if (c.tool === 'antigravity') { const a = antigravity.about()[c.id]; return a && !a.sub ? a.cwd : ''; }
  const fd = fs.openSync(c.file, 'r');
  try {
    const buf = Buffer.alloc(256 << 10);
    let text = '';
    for (let at = 0; at < 4 << 20;) {
      const n = fs.readSync(fd, buf, 0, buf.length, at);
      if (!n) break;
      text += buf.toString('latin1', 0, n);
      at += n;
      if (aiOf(c.tool) === 'codex' && /"source":\s*\{/.test(text)) return '';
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
// The home folder, or one above it, is no project: only chats that worked right there belong to it, and never its files.
const isHome = folder => inside(folder, os.homedir());
// The tools' own folders hold sign-ins, so their files are never exported either. That goes for every account, also for one
// that was removed, and for the real place of its folder.
const realOf = d => { try { return fs.realpathSync(d); } catch { return d; } };
const ownFolders = () => [...new Set([...Object.values(DIRS), ...['claude', 'codex', 'grok'].flatMap(ai => accounts.foldersOf(ai))].flatMap(d => [d, realOf(d)]))];
// The same folders as they are called inside this project, which can be opened through a link.
const ownIn = folder => { const at = realOf(folder); return ownFolders().flatMap(d => (inside(at, d) ? [d, path.join(folder, path.relative(at, d))] : [d])); };
const noFiles = folder => isHome(folder) || !fs.existsSync(folder) || ownFolders().some(d => inside(d, folder) || inside(d, realOf(folder)));
const holds = (folder, dir) => (isHome(folder) ? plain(folder) === plain(dir) : inside(folder, dir));
// A folder inside another chosen one goes with that one.
const outermost = folders => [...new Set(folders)].filter(f => !folders.some(o => o !== f && !isHome(o) && inside(o, f)));

// Every project that chats worked in.
function projects() {
  const worked = workedIn();
  const cache = new Map();
  const out = {};
  for (const c of allChats()) {
    try {
      const began = folderOf(c);
      if (!began) continue;
      for (const p of new Set([began, ...(worked[c.id] || [])].map(d => projectOf(movedTo(d), cache)))) {
        if (p === os.tmpdir()) continue;
        const o = out[p] = out[p] || { path: p, name: isHome(p) ? 'Home' : path.basename(p), chats: 0, at: 0, exists: fs.existsSync(p) };
        o.chats++;
        o.at = Math.max(o.at, c.at);
      }
    } catch { /* unreadable */ }
  }
  return Object.values(out).sort((a, b) => b.at - a.at);
}

const rootOfChat = id => (antigravity.transcripts().find(x => x.id === id) || {}).root;
// While a chat is open, its newest part is in a second file.
const databaseSize = c => ['', '-wal'].reduce((n, end) => { try { return n + fs.statSync(antigravity.databaseOf(rootOfChat(c.id), c.id) + end).size; } catch { return n; } }, 0);

// The chats of these folders, each one once. project: which folder it goes with, first of all the one it began in.
function chatsIn(folders) {
  const names = chatNames();
  const worked = workedIn();
  const out = [];
  for (const c of allChats()) {
    try {
      const began = movedTo(folderOf(c));
      if (!began) continue;
      const cwd = [began, ...(worked[c.id] || [])].find(d => folders.some(f => holds(f, d)));
      if (!cwd) continue;
      const project = folders.findIndex(f => holds(f, cwd));
      const bytes = fs.statSync(c.file).size + (c.tool === 'antigravity' ? databaseSize(c) : 0);
      let name = names[c.id];
      if (!name && bytes < 5e6) { // small ones are quick to read, and often hold no messages at all
        const [first] = readChat(c.tool, c.file).turns;
        if (!first) continue;
        name = first.ask.replace(/\s+/g, ' ').slice(0, 80);
      }
      out.push({ ...c, cwd, project, name: hide(name || ''), bytes, label: dayTime(c.at) });
    } catch { /* unreadable */ }
  }
  return out;
}

// exact: everything but what can be made again. Otherwise what Git tracks or would add, or outside a repository
// everything but what can be made again, and in both cases no Git history and no files with passwords or keys.
function projectFiles(root, exact = false) {
  const files = [];
  const own = ownIn(root);
  const without = new Set();
  let left = 0;
  const add = rel => {
    const abs = path.join(root, rel);
    if (BACKUP.test(path.basename(rel)) || (!exact && PRIVATE.test(path.basename(rel))) || own.some(d => inside(d, abs))) { left++; return; } // Git can list files in there too
    const s = fs.lstatSync(abs);
    const at = Math.floor(s.mtimeMs / 1000);
    if (s.isFile() && s.size <= BIGGEST) files.push({ rel, size: s.size, mode: s.mode, at });
    else if (exact && s.isSymbolicLink()) {
      // Only links that stay inside the project still work elsewhere.
      const link = fs.readlinkSync(abs);
      if (!path.isAbsolute(link) && Buffer.byteLength(link) <= 100 && inside(root, path.resolve(path.dirname(abs), link))) files.push({ rel, size: 0, mode: 0o777, at, link: link.split(path.sep).join('/') });
      else left++;
    } else left++;
  };
  const scan = (dir, git = false, tracked = []) => {
    const abs = path.join(root, dir);
    // Files in Git are kept wherever they are, or the copy would show them as deleted.
    if (exact && !git && fs.existsSync(path.join(abs, '.git'))) {
      try { tracked = execFileSync('git', ['-C', abs, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 256 << 20, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean).map(f => path.join(dir, f)); } catch { tracked = []; }
    }
    if (!exact && fs.existsSync(path.join(abs, '.git'))) {
      let list = null;
      try { list = execFileSync('git', ['-C', abs, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 256 << 20, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean); } catch { /* no git here */ }
      if (list) {
        for (const f of new Set(list)) {
          const rel = path.join(dir, f);
          try { if (fs.lstatSync(path.join(root, rel)).isDirectory()) scan(rel); else add(rel); } catch { /* deleted, but still tracked */ }
        }
        return;
      }
    }
    const kids = fs.readdirSync(abs, { withFileTypes: true });
    const names = kids.map(e => e.name);
    if (!kids.length && exact) files.push({ rel: dir, size: 0, mode: 0o755, at: 0, dir: true }); // Git needs some empty folders
    for (const e of kids) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!exact && e.name === '.git') continue;
        // A branch may be called "build" or "bin", so nothing is left out inside .git.
        if (own.some(d => plain(d) === plain(path.join(abs, e.name)))) { left++; continue; }
        if (!git && madeAgain(e.name, path.join(abs, e.name), names)) {
          without.add(e.name);
          for (const f of tracked) if (f.startsWith(rel + path.sep)) try { add(f); } catch { /* deleted, but still tracked */ }
          continue;
        }
        try { scan(rel, git || e.name === '.git', tracked); } catch { left++; }
      } else try { add(rel); } catch { left++; }
    }
  };
  scan('');
  return { files, left, without: [...without] };
}

function plan(chosen) {
  const folders = outermost(chosen);
  const sum = { clean: { files: 0, bytes: 0 }, exact: { files: 0, bytes: 0, without: new Set() } };
  for (const f of folders) {
    if (noFiles(f)) continue;
    for (const how of ['clean', 'exact']) {
      const p = projectFiles(f, how === 'exact');
      sum[how].files += p.files.filter(x => !x.dir).length;
      sum[how].bytes += p.files.reduce((n, x) => n + x.size, 0);
      if (how === 'exact') for (const w of p.without) sum.exact.without.add(w);
    }
  }
  return { folders, chats: chatsIn(folders), clean: sum.clean, exact: { ...sum.exact, without: [...sum.exact.without] } };
}

// ---- The file: an ordinary tar.gz, so it can also be opened without QuotaBoo. With a password it is locked, see lock.js.

function header(name, size, type, mode, at = Math.floor(Date.now() / 1000), link = '') {
  const b = Buffer.alloc(512);
  const octal = (n, at, len) => b.write(n.toString(8).padStart(len - 1, '0'), at, 'latin1');
  Buffer.from(name).copy(b, 0, 0, 100);
  octal(mode & 0o777, 100, 8); octal(0, 108, 8); octal(0, 116, 8); octal(size, 124, 12); octal(at, 136, 12);
  Buffer.from(link).copy(b, 157, 0, 100);
  b.fill(' ', 148, 156);
  b.write(type, 156, 'latin1');
  b.write('ustar  ', 257, 'latin1');
  b.write(`${b.reduce((x, y) => x + y, 0).toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return b;
}
const padding = size => Buffer.alloc((512 - (size % 512)) % 512);
function* head(name, size, mode = 0o600, at, type = '0', link) {
  const long = Buffer.from(`${name}\0`);
  if (long.length > 100) yield Buffer.concat([header('././@LongLink', long.length, 'L', 0o644), long, padding(long.length)]);
  yield header(name, size, type, mode, at, link);
}

// Every file in the archive, one after the other, as { name, size, mode, body }.
async function* entries(file, password = '') {
  const unzip = zlib.createGunzip();
  const head = lockOf(file);
  pipeline(...(head ? unlock(file, head, password) : [fs.createReadStream(file)]), unzip, () => {}); // an error also ends the loop below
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
      if (h.every(x => !x)) {
        // Only zeros follow. Reading them too shows whether the end of the file is there and undamaged.
        for (let n = 0; n < 1 << 20 && await more(); n += buf.length, buf = Buffer.alloc(0));
        return;
      }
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
      yield { name: long || text(0, 100), size, mode: parseInt(text(100, 8), 8) || 0o600, at: parseInt(text(136, 12), 8) || 0, file: type === '0', dir: type === '5', link: type === '2' ? text(157, 100) : '', body };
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

const fileName = (name, or) => String(name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/^\.+|[. ]+$/g, '').slice(0, 80) || or;

// ids: the chosen chats, each by its id or as account:id, or 'all'. full: their whole logs too, not only notes. files: 'none', 'clean' or 'exact'.
// locked: from newLock(), to protect the file with a password. check: read it back before it gets its name. still: whether to go on.
async function exportTo(wanted) {
  const temp = path.join(os.tmpdir(), `quotaboo-${crypto.randomUUID()}`); // for copies of databases, which may be in use
  const clear = () => fs.rmSync(temp, { recursive: true, force: true });
  process.on('exit', clear); // also when it is stopped halfway
  try { return await write({ ...wanted, temp }); } finally { process.off('exit', clear); clear(); }
}
async function write({ target, folders: chosen, ids = [], full = false, files = 'none', size = 'normal', locked, check, still = () => true, temp }) {
  const folders = outermost(chosen);
  const about = { quotaboo: 2, at: Date.now(), full, exact: files === 'exact', projects: [], chats: [], bytes: 0 };
  const taken = new Set();
  for (const f of folders) {
    const name = isHome(f) ? 'Home' : fileName(path.basename(f), 'project');
    let dir = name;
    for (let n = 2; taken.has(dir.toLowerCase()); n++) dir = `${name}-${n}`;
    taken.add(dir.toLowerCase());
    about.projects.push({ name: dir, root: f, files: 0, home: isHome(f) });
  }
  const { chats } = about;
  const parts = []; // [name, { text } or { from }, size, mode]
  const list = chatsIn(folders).filter(x => ids === 'all' || ids.includes(x.id) || ids.includes(`${x.tool}:${x.id}`));
  for (const c of list) {
    let chat;
    try { chat = readChat(c.tool, c.file); } catch { continue; }
    if (!chat.turns.length) continue;
    // A chat goes by its AI, so that it can be imported anywhere, also by the version before. One that two accounts have
    // goes by its account. Only the key of an account is ever written, not its name or folder.
    const ai = aiOf(c.tool);
    const tool = list.some(x => x !== c && x.id === c.id && aiOf(x.tool) === ai) ? c.tool : ai;
    const key = `${tool}-${c.id}`;
    const name = (c.name || chat.turns[0].ask).replace(/\s+/g, ' ').slice(0, 80);
    chat.cwd = c.cwd;
    const text = Buffer.from(notes({ tool: c.tool, name, log: full ? `${key}.jsonl` : null, chat, size }));
    parts.push([`chats/${key}.md`, { text }, text.length]);
    if (full) parts.push([`chats/${key}.jsonl`, { from: c.file }, Math.min(fs.statSync(c.file).size, BIGGEST)]);
    if (full && c.tool === 'antigravity') {
      const db = path.join(temp, `${key}.db`);
      fs.mkdirSync(temp, { recursive: true, mode: 0o700 });
      try { if (antigravity.copyChat({ root: rootOfChat(c.id), id: c.id }, db)) parts.push([`chats/${key}.db`, { from: db }, fs.statSync(db).size]); } catch { /* the notes and the log are still there */ }
    }
    const model = ai === 'grok' ? readJson(path.join(path.dirname(c.file), 'summary.json'), {}).current_model_id : null;
    chats.push({ tool, id: c.id, name, at: c.at, project: c.project, ...(model ? { model } : {}), ...(c.tool !== ai ? { account: c.tool } : {}) });
    if (c.tool !== ai) about.computer = markOf('export'); // an account's key means something only on this computer
  }
  if (files !== 'none') {
    folders.forEach((folder, i) => {
      if (noFiles(folder)) return;
      for (const f of projectFiles(folder, files === 'exact').files) {
        const rel = f.rel.split(path.sep).join('/');
        if (!rel) continue;
        parts.push([`projects/${about.projects[i].name}/${rel}${f.dir ? '/' : ''}`, f.dir || f.link ? { type: f.dir ? '5' : '2', link: f.link } : { from: path.join(folder, f.rel) }, f.size, f.mode, f.at]);
        if (!f.dir) about.projects[i].files++;
      }
    });
  }
  if (!parts.length) throw new Error('There is nothing to export.');
  const count = about.projects.reduce((n, p) => n + p.files, 0);
  const bytes = about.bytes = parts.reduce((n, p) => n + p[2], 0);
  room(path.dirname(target), bytes);
  const first = Buffer.from(JSON.stringify(about, null, 1));
  parts.unshift(['quotaboo.json', { text: first }, first.length]);
  const partial = `${target}.part`;
  let skipped = 0;
  async function* content() {
    for (const [name, { text, from, type, link }, planned, mode, at] of parts) {
      let size = planned;
      if (type) { yield* head(name, 0, mode, at, type, link); continue; }
      if (text) { yield* head(name, size); yield text; yield padding(size); continue; }
      let fd;
      try { fd = await fs.promises.open(from); } catch { skipped++; continue; } // deleted or locked meanwhile
      try {
        size = Math.min(size, (await fd.stat()).size); // it may have become shorter since it was listed
        yield* head(name, size, mode, at);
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
  const seal = locked && lock(locked);
  try {
    await require('stream/promises').pipeline(Readable.from(content(), { objectMode: false }), zlib.createGzip({ level: files === 'exact' ? 1 : 5 }), ...(seal ? [seal] : []), fs.createWriteStream(partial, { mode: 0o600 }));
    if (check) {
      let found = 0;
      for await (const _ of entries(partial, seal && seal.key)) found++;
      if (found !== parts.length - skipped) throw new Error('The new file could not be read back.');
    }
    if (!still()) throw new Error('Another backup has taken over.');
    fs.renameSync(partial, target);
  } catch (e) {
    fs.rmSync(partial, { force: true });
    if (e.code === 'EFBIG') throw new Error('This drive can\'t hold files this large. Use one formatted as exFAT or NTFS, or export fewer projects.');
    if (e.code === 'ENOSPC') throw new Error('Not enough disk space.');
    throw e;
  }
  return { projects: folders.length, chats: chats.length, files: count - skipped, skipped, bytes: fs.statSync(target).size };
}

// What an export holds, without unpacking it. Of a locked one, only that it is locked until there is a password.
// tool: the AI. account: the chat's own account, if that is on this computer. away: it was in another account than the
// first on another computer, or in one that is gone.
async function peek(file, password) {
  const about = await open(file, password);
  return about.locked ? about : { ...about, chats: about.chats.map(({ entry, ...c }) => c) };
}
async function open(file, password) {
  let about = null;
  try {
    if (!password && lockOf(file)) return { locked: true };
    for await (const e of entries(file, password)) {
      if (e.name === 'quotaboo.json' && e.size < 16 << 20) { const all = []; for await (const b of e.body()) all.push(Buffer.from(b)); about = JSON.parse(Buffer.concat(all).toString('utf8')); }
      break;
    }
  } catch (e) { if (e.locked) throw e; /* otherwise it is not a tar.gz */ }
  if (!about || ![1, 2].includes(about.quotaboo) || !Array.isArray(about.chats)) throw new Error('This is not a QuotaBoo export.');
  // Version 1 held one project, in a folder called "project".
  const here = typeof about.computer === 'string' && about.computer === markOf('export');
  const accountOf = c => {
    if (!accounts.EXTRA.test(c.account) || aiOf(c.account) !== aiOf(c.tool)) return {};
    return here && accounts.find(c.account) ? { account: c.account } : { away: true };
  };
  const list = about.quotaboo === 1 ? [about] : Array.isArray(about.projects) ? about.projects : [];
  const projects = list.map((p, i) => ({ name: fileName(p && p.name, `project-${i + 1}`), dir: about.quotaboo === 1 ? 'project/' : `projects/${p && p.name}/`, root: String((p && p.root) || ''), files: Number(p && p.files) || 0, home: Boolean(p && p.home) }));
  return { projects, label: dayTime(Number(about.at) || 0), full: Boolean(about.full), exact: Boolean(about.exact), files: projects.reduce((n, p) => n + p.files, 0), bytes: Number(about.bytes) || 0,
    chats: about.chats.filter(c => c && TOOLS[aiOf(c.tool)] && /^[\w-]{8,}$/.test(c.id) && projects[c.project || 0]).map(c => ({ entry: `${c.tool}-${c.id}`, tool: aiOf(c.tool), ...accountOf(c), id: c.id, name: String(c.name || '').slice(0, 80), at: Number(c.at) || 0, project: c.project || 0, ...(/^[\w.:/-]{1,80}$/.test(c.model || '') ? { model: c.model } : {}) })) };
}

// ---- Putting a full chat back into its own tool, so its resume list shows it

// Not worth carrying over: records of single requests, undo copies that stayed behind, costs, and the permissions
// chosen elsewhere. The account a chat belongs to is left as it is, so the tool can still refuse another one.
const LEAVE_OUT = /^(api-request|file-history-snapshot|cost-state|permission-mode)/;
// tool: the account it goes into.
function restore({ tool, id, log, db, folder, map, name, at, model }) {
  const ai = aiOf(tool);
  const home = accounts.homeOf(tool);
  if (ai === 'antigravity') {
    const back = antigravity.restoreChat({ db, log, id, folder: fs.realpathSync(folder), map });
    if (back && name) back.counted.name = name;
    return back;
  }
  // An AI that was never used here has nothing to open it with. An account that you added may just be new.
  if (!fs.existsSync(tool === ai ? path.join(home, ai === 'claude' ? 'projects' : 'sessions') : home)) return null;
  const real = fs.realpathSync(folder);
  const to = accounts.accountsOf(ai).some(a => findLog(a.key, id)) || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ? crypto.randomUUID() : id;
  let target;
  if (ai === 'claude') {
    const dir = real.replace(/[^a-zA-Z0-9]/g, '-');
    if (dir.length > 200) return null; // Claude Code shortens these in its own way
    target = path.join(home, 'projects', dir, `${to}.jsonl`);
  } else if (ai === 'grok') {
    // A chat of 2.x is in a database that only Grok can write, so its notes have to do.
    let first = null;
    try { readLines(log, 0, l => { first = JSON.parse(l.toString('utf8')); throw new Error('first line only'); }); } catch { /* read */ }
    if (!first || first.role) return null;
    const dir = encodeURIComponent(real).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    if (dir.length > 200) return null; // Grok names long folders in its own way
    target = path.join(home, 'sessions', dir, to, 'chat_history.jsonl');
  } else {
    let began = new Date();
    try { readLines(log, 0, l => { began = new Date(JSON.parse(l.toString('utf8')).timestamp); throw new Error('first line only'); }); } catch { /* read */ }
    if (Number.isNaN(+began)) began = new Date();
    const two = n => String(n).padStart(2, '0');
    const [y, m, d] = [began.getFullYear(), two(began.getMonth() + 1), two(began.getDate())];
    target = path.join(home, 'sessions', String(y), m, d, `rollout-${y}-${m}-${d}T${two(began.getHours())}-${two(began.getMinutes())}-${two(began.getSeconds())}-${to}.jsonl`);
  }
  // Only ids and the folder fields change. What was said stays exactly as it was.
  const swap = (o, depth = 0) => {
    if (!o || typeof o !== 'object' || depth > 4) return;
    for (const k of Object.keys(o)) {
      if (/^(session_?id|thread_id|id)$/i.test(k) && o[k] === id) o[k] = to;
      else if (k === 'cwd' && typeof o[k] === 'string') o[k] = map(o[k], real);
      else if (k === 'runtime_workspace_roots' && Array.isArray(o[k])) o[k] = [real];
      else if (ai === 'codex' && k !== 'item') swap(o[k], depth + 1);
    }
  };
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(target, 'wx', 0o600);
  let offset = 0;
  let started = false;
  let count = 0;
  try {
    readLines(log, 0, l => {
      let d;
      try { d = JSON.parse(l.toString('utf8')); } catch { return; }
      if (!d || typeof d !== 'object' || (ai === 'claude' && LEAVE_OUT.test(d.type))) return;
      count++;
      if (ai !== 'codex' ? d.type === 'assistant' || d.type === 'user' : d.type === 'session_meta') started = true;
      if (ai !== 'grok') swap(d);
      offset += fs.writeSync(fd, `${JSON.stringify(d)}\n`);
    });
  } catch (e) { fs.closeSync(fd); fs.rmSync(target); throw e; }
  fs.closeSync(fd);
  if (!started) { fs.rmSync(target); return null; }
  if (ai === 'grok') {
    // Grok finds a chat by this file, and writes the rest of the folder itself.
    const when = new Date(at || Date.now()).toISOString();
    fs.writeFileSync(path.join(path.dirname(target), 'summary.json'), JSON.stringify({ info: { id: to, cwd: real }, session_summary: name || '', generated_title: name || '', created_at: when, updated_at: when, num_messages: count, num_chat_messages: count, current_model_id: model || 'grok-4.5', chat_format_version: 1 }, null, 2), { mode: 0o600 });
    // What Grok shows on screen comes from a second file. Without it the chat would look empty, though Grok knows it.
    const shown = readChat(tool, target).turns.flatMap((t, n) => [['user_message_chunk', t.ask, { _meta: { promptIndex: n } }], ['agent_message_chunk', t.reply, {}]]).filter(([, text]) => text);
    const ms = Date.parse(when);
    fs.writeFileSync(path.join(path.dirname(target), 'updates.jsonl'), shown.map(([kind, text, more], n) => `${JSON.stringify({ timestamp: Math.floor(ms / 1e3), timestamp_us: ms * 1e3, method: 'session/update', params: { sessionId: to, update: { sessionUpdate: kind, content: { type: 'text', text }, ...more }, _meta: { eventId: `${to}-${n + 1}`, agentTimestampMs: ms } } })}\n`).join(''), { mode: 0o600 });
    return { id: to, file: target, counted: null };
  }
  return { id: to, file: target, counted: { offset, ...(name ? { name } : {}), ...(ai === 'codex' ? { cwd: real } : {}) } };
}

// into: [{ project, folder }], where each chosen project goes. files: its files too, which needs a folder that doesn't exist yet.
// accounts: which account an AI's chats go into, like { claude: 'claude-2' }. Without it each goes back into its own, or
// into the first one when that isn't on this computer.
async function importFrom({ file, into, files: unpack = false, password, accounts: chosen = {} }) {
  const about = await open(file, password);
  if (about.locked) throw new Error('This file needs its password.');
  for (const [ai, key] of Object.entries(chosen)) if (aiOf(key) !== ai || !accounts.find(key)) throw new Error('This account is gone.');
  const places = into.filter(p => about.projects[p.project]).map(p => ({ ...about.projects[p.project], ...p }));
  if (!places.length) throw new Error('There is nothing to import.');
  if (unpack) for (const p of places) if (p.files && fs.existsSync(p.folder)) throw new Error(`${p.folder} already exists.`);
  fs.mkdirSync(IMPORTED, { recursive: true, mode: 0o700 });
  room(IMPORTED, about.bytes);
  for (const p of places) room(path.dirname(p.folder), about.bytes);
  const chatsDir = fs.mkdtempSync(path.join(IMPORTED, `${new Date().toISOString().slice(0, 10)}-`));
  const allowed = about.bytes * 1.1 + 64e6; // more than it says means it is damaged or a trap
  let written = 0;
  let files = 0;
  let skipped = 0;
  const texts = {};
  const restored = [];
  const made = [];
  const links = [];
  const save = async (e, to, mode) => {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const fd = await fs.promises.open(to, 'wx', mode);
    try { for await (const b of e.body()) { if ((written += b.length) > allowed) throw new Error('The file is larger than it says, so the import was stopped.'); await fd.writeFile(b); } }
    finally { await fd.close(); }
  };
  try {
    for (const p of places) if (!fs.existsSync(p.folder)) { fs.mkdirSync(p.folder); made.push(p.folder); }
    for await (const e of entries(file, password)) {
      const chat = e.file && CHAT_FILE.exec(e.name);
      if (chat) {
        const known = about.chats.find(c => c.entry === chat[1]);
        if (!known || !places.some(p => p.project === known.project)) continue;
        const to = path.join(chatsDir, path.basename(e.name));
        await save(e, to, 0o600);
        if (chat[3] === 'md') texts[chat[1]] = to;
        continue;
      }
      const place = unpack && places.find(p => p.files && e.name.startsWith(p.dir));
      if (!place || !(e.file || e.dir || e.link)) continue;
      const parts = e.name.slice(place.dir.length).replace(e.dir ? /\/$/ : /$^/, '').split('/');
      // Nothing may land outside the new folder.
      if (parts.some(p => !p || p === '.' || p === '..' || /[\\\0]/.test(p) || (process.platform === 'win32' && /[<>:"|?*]|[. ]$/.test(p)))) { skipped++; continue; }
      const to = path.join(place.folder, ...parts);
      try {
        if (e.dir) fs.mkdirSync(to, { recursive: true });
        else if (e.link) links.push([to, e.link, place.folder]);
        else {
          await save(e, to, e.mode & 0o777 | 0o600);
          if (e.at) fs.utimesSync(to, e.at, e.at);
          files++;
        }
      } catch (err) { if (err.code !== 'EEXIST') throw err; skipped++; }
    }
    // Links come last, so no file is ever written through one.
    for (const [to] of links) fs.mkdirSync(path.dirname(to), { recursive: true });
    for (const [to, link, folder] of links) {
      try {
        if (path.isAbsolute(link) || /^[\\/]|^[a-z]:/i.test(link) || !inside(folder, path.resolve(path.dirname(to), link))) throw new Error('outside');
        fs.symlinkSync(link, to);
        files++;
      } catch { skipped++; }
    }
    // A folder of the old computer as it is called here; anything outside the project becomes the project.
    const rootOf = p => p.root && new RegExp(`${p.root.split(/[\\/]/).map(x => x.replace(/[.*+?^${}()|[\]]/g, '\\$&')).join('[\\\\/]')}(?![\\w-])`, /^[a-z]:/i.test(p.root) ? 'gi' : 'g');
    const mapper = root => (old, base) => {
      const at = root ? old.replace(root, () => '\0') : old;
      const dir = at.startsWith('\0') ? base + at.slice(1).replace(/[\\/]+/g, path.sep) : base;
      return fs.existsSync(dir) ? dir : base;
    };
    const chats = [];
    const logs = path.join(IMPORTED, 'logs.json');
    // Those that go by their account come last, so the other copy keeps its id.
    const plainName = c => c.entry === `${c.tool}-${c.id}`;
    for (const { entry, account, ...c } of [...about.chats].sort((a, b) => plainName(b) - plainName(a))) {
      let f = texts[entry];
      if (!f) continue;
      const ai = c.tool;
      c.tool = chosen[ai] || account || ai;
      if (chosen[ai]) delete c.away; // you said where it goes
      // Search finds notes by the account in their name.
      if (entry !== `${c.tool}-${c.id}`) {
        let to;
        for (let n = 1; !to || fs.existsSync(to); n++) to = path.join(chatsDir, `${c.tool}-${c.id}${n > 1 ? `-${n}` : ''}.md`);
        for (const end of ['md', 'jsonl', 'db']) if (fs.existsSync(f.replace(/md$/, end))) fs.renameSync(f.replace(/md$/, end), to.replace(/md$/, end));
        f = to;
      }
      const place = places.find(p => p.project === c.project);
      const { folder } = place;
      const root = rootOf(place);
      const log = f.replace(/md$/, 'jsonl');
      let dir = folder;
      const tidy = old => {
        const text = root ? old.replace(root, () => folder) : old;
        const line = (/^- Folder: (.*)$/m.exec(text) || [])[1] || folder;
        const at = line.startsWith(folder) ? folder + line.slice(folder.length).replace(/[\\/]+/g, path.sep) : folder;
        if (inside(folder, at) && fs.existsSync(at)) dir = at;
        return text.replace(/^- Folder: .*$/m, () => `- Folder: ${dir}`);
      };
      const db = f.replace(/md$/, 'db');
      const back = fs.existsSync(log) && restore({ ...c, log, db, folder, map: mapper(root) });
      fs.rmSync(db, { force: true });
      if (back) {
        restored.push(...(back.made || [ai === 'grok' ? path.dirname(back.file) : back.file]));
        if (c.at) fs.utimesSync(back.file, new Date(c.at), new Date(c.at));
        if (back.counted) fs.writeFileSync(logs, JSON.stringify({ ...readJson(logs, {}), [back.file]: back.counted }), { mode: 0o600 });
        fs.rmSync(log); // the tool has the chat itself now
        // The notes stay, for a new chat that doesn't build on the old one.
        const kept = path.join(chatsDir, `${c.tool}-${back.id}.md`);
        fs.writeFileSync(f, tidy(fs.readFileSync(f, 'utf8')).replace(/^- Full log: .*\n/m, '').replace(/ If something essential is missing, [^\n]*/, ''));
        fs.renameSync(f, kept);
        if (c.at) fs.utimesSync(kept, new Date(c.at), new Date(c.at));
        chats.push({ ...c, id: back.id, native: true, file: back.file, notesFile: kept, path: folder, folder: path.basename(folder), label: dayTime(c.at) });
        continue;
      }
      const text = tidy(fs.readFileSync(f, 'utf8')).replace(/^- Full log: .*$/m, () => `- Full log: ${log}`);
      fs.writeFileSync(f, text);
      if (c.at) fs.utimesSync(f, new Date(c.at), new Date(c.at));
      chats.push({ ...c, notes: true, file: f, path: dir, folder: path.basename(dir), label: dayTime(c.at) });
    }
    if (!chats.length) fs.rmSync(chatsDir, { recursive: true, force: true });
    return { folders: places.map(p => p.folder), files, skipped, chats: chats.sort((a, b) => b.at - a.at) };
  } catch (e) {
    // All of these are new, so only what this import wrote is removed.
    for (const f of restored) fs.rmSync(f, { recursive: true, force: true });
    for (const f of [chatsDir, ...made]) fs.rmSync(f, { recursive: true, force: true });
    throw e;
  }
}

module.exports = { projects, plan, projectFiles, exportTo, peek, importFrom, entries, head, padding };
if (require.main === module) {
  // The request is the argument, or with "-" the input: that has room for any number of chats. A password only ever comes
  // in through the input, because any program can see the arguments of another one.
  const typed = async () => { let text = ''; for await (const part of process.stdin.setEncoding('utf8')) text += part; return text; };
  let a = process.argv[2] === '-' ? null : JSON.parse(process.argv[2] || '{}');
  const work = password => (a.projects ? projects() : a.plan ? plan(a.plan) : a.peek ? peek(a.peek, password) : a.export ? exportTo({ ...a.export, ...(password ? { locked: newLock(password) } : {}) }) : importFrom({ ...a.import, password }));
  const start = async () => { if (!a) { a = JSON.parse(await typed()); return work(a.password); } return work(a.password ? await typed() : undefined); };
  start()
    .then(r => fs.writeSync(1, JSON.stringify(r)), e => { console.error(e.message); process.exitCode = 1; });
}
