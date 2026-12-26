'use strict';
// Finds old versions and temporary files that Claude, Codex and Grok left behind, says which are in use,
// and deletes the ones that were chosen. Saved chats, settings and projects are never listed.
//   node cleanup.js list
//   node cleanup.js delete '["/path", …]'
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { alive, dayTime, findBin, readJson } = require('./collector.js');
const { TOOLS, versionsOf, FILE: SIZES } = require('./storage.js');
const accounts = require('./accounts.js');

const HOME = os.homedir();
const SMALL = 1024 ** 2; // smaller things aren't worth a line
const RECENT = 60 * 60e3;
const MARGIN = 10 * 60e3;
const NAMES = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity' };
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/;

const list = dir => { try { return fs.readdirSync(dir); } catch { return []; } };
const real = file => { try { return fs.realpathSync(file); } catch { return null; } };
const link = file => { try { return fs.readlinkSync(file).replace(/ \(deleted\)$/, ''); } catch { return ''; } };
const text = file => { try { return fs.readFileSync(file, 'latin1'); } catch { return ''; } };
const inside = (file, dir) => file === dir || file.startsWith(dir + path.sep);
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Size, newest change, what is inside, and whether there is a code repository in it. Links aren't followed.
function look(paths) {
  const out = { bytes: 0, files: 0, newest: 0, repo: false, parts: [] };
  const add = (file, part) => {
    const todo = [file];
    while (todo.length) {
      const f = todo.pop();
      let s;
      try { s = fs.lstatSync(f); } catch { continue; }
      out.bytes += s.blocks * 512;
      part.bytes += s.blocks * 512;
      if (path.basename(f) === '.git') out.repo = true;
      if (s.isDirectory()) { for (const n of list(f)) todo.push(path.join(f, n)); continue; }
      out.files += 1;
      out.newest = Math.max(out.newest, s.mtimeMs);
    }
  };
  for (const p of paths) {
    let top = p;
    for (let names = list(top); names.length === 1 && list(path.join(top, names[0])).length; names = list(top)) top = path.join(top, names[0]);
    const names = list(top);
    if (!names.length) { const part = { name: path.basename(p), bytes: 0 }; add(p, part); out.parts.push(part); continue; }
    for (const n of names) { const part = { name: n, bytes: 0 }; add(path.join(top, n), part); out.parts.push(part); }
  }
  out.parts.sort((a, b) => b.bytes - a.bytes);
  out.more = Math.max(0, out.parts.length - 6);
  out.parts = out.parts.slice(0, 6);
  return out;
}

// Every file and folder that your running programs have open, run from, work in or were started with.
function running() {
  if (!fs.existsSync('/proc/self/stat')) return null;
  const out = [];
  for (const pid of list('/proc').filter(n => /^\d+$/.test(n) && Number(n) !== process.pid)) {
    const dir = `/proc/${pid}`;
    try { if (fs.statSync(dir).uid !== process.getuid()) continue; } catch { continue; }
    const files = new Set([link(`${dir}/exe`), link(`${dir}/cwd`), ...list(`${dir}/fd`).map(n => link(`${dir}/fd/${n}`))]);
    for (const l of text(`${dir}/maps`).split('\n')) { const i = l.indexOf('/'); if (i > 0) files.add(l.slice(i).replace(/ \(deleted\)$/, '')); }
    out.push({ pid, name: text(`${dir}/comm`).trim(), files: [...files].filter(f => f.startsWith('/')), command: text(`${dir}/cmdline`) });
  }
  return out;
}

// When each open VS Code window loaded its extensions, from VS Code's own log. The start times Linux reports
// can be days off after the computer has slept. null: a window whose time isn't known.
function windows(programs) {
  const out = [];
  for (const p of programs.filter(x => x.command.includes('--type='))) { // not the terminals opened inside a window
    const log = p.files.map(f => /^(.*\/logs\/[^/]+\/window\d+)\/exthost\//.exec(f)).find(Boolean);
    if (!log) continue;
    let at = null;
    for (const f of list(log[1]).filter(n => /^renderer.*\.log$/.test(n))) {
      for (const m of text(path.join(log[1], f)).matchAll(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d).*extension host with pid (\d+)/gm)) if (m[3] === p.pid) at = Math.max(at || 0, new Date(`${m[1]}T${m[2]}`).getTime());
    }
    out.push(at);
  }
  // VS Code is open, but none of its windows could be read.
  if (!out.length && programs.some(p => /\/code(-insiders)?$/.test(p.files[0] || '') || /^code$/.test(p.name))) out.push(null);
  return out;
}

function oldVersions(items, programs, hosts) {
  const commands = ['.local/bin', '.grok/bin', '.codex/bin', 'bin'].map(d => path.join(HOME, d)).concat('/usr/local/bin')
    .flatMap(d => list(d).map(n => real(path.join(d, n)))).filter(Boolean);
  for (const tool of Object.keys(TOOLS)) {
    const bin = findBin(tool);
    const current = bin && real(bin);
    for (const dir of versionsOf(tool)) {
      const names = list(dir).filter(n => { try { return !fs.lstatSync(path.join(dir, n)).isSymbolicLink(); } catch { return false; } });
      const mine = n => { const p = real(path.join(dir, n)); return p && current && inside(current, p); };
      if (!names.some(mine)) continue; // the version in use isn't known, so nothing can be called old
      for (const n of names.filter(x => !mine(x))) items.push({ tool, kind: 'old', name: `${NAMES[tool]} command-line program ${(/\d+(\.\d+)+/.exec(n) || ['(older copy)'])[0]}`, paths: [path.join(dir, n)], busy: commands.some(c => inside(c, real(path.join(dir, n)) || dir)) ? 'Yes, used by a command' : null });
    }
  }
  const dir = path.join(HOME, '.vscode', 'extensions');
  const removed = readJson(path.join(dir, '.obsolete'), {});
  const id = n => n.replace(/-\d+\.\d+.*$/, '');
  const made = n => { try { return fs.statSync(path.join(dir, n)).birthtimeMs; } catch { return 0; } };
  const all = list(dir);
  for (const [tool, t] of Object.entries(TOOLS)) {
    for (const n of all.filter(x => t.extension.test(x) && removed[x])) {
      const newer = all.filter(x => x !== n && id(x) === id(n) && made(x) > made(n)).map(made);
      if (!newer.length) continue;
      const replaced = Math.min(...newer);
      // A window keeps the version it started with until it is reloaded.
      const late = hosts.filter(at => at === null || at < replaced + MARGIN).length;
      items.push({
        tool, kind: 'old', name: `${/audio/.test(n) ? 'Codex audio' : NAMES[tool]} extension for VS Code ${(/-(\d+(\.\d+)+)/.exec(n) || ['', ''])[1]}`, paths: [path.join(dir, n)], replaced,
        busy: late ? `Maybe. Reload ${count(late, 'VS Code window')}` : null,
      });
    }
  }
}

// The title Claude gave a chat, from the end of its log.
function chatTitle(file) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(size, 1 << 19));
      fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      const m = [...buf.toString('utf8').matchAll(/"aiTitle":("(?:[^"\\]|\\.)*")/g)].pop();
      return m ? JSON.parse(m[1]) : null;
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

function claudeTemp(items) {
  // Of every account, also a removed one: its chats can still be open.
  const homes = accounts.foldersOf('claude');
  const projects = homes.map(h => path.join(h, 'projects'));
  const logs = new Map();
  for (const dir of projects) for (const p of list(dir)) for (const f of list(path.join(dir, p))) if (f.endsWith('.jsonl') && !logs.has(f.slice(0, -6))) logs.set(f.slice(0, -6), path.join(dir, p, f));
  const open = new Map();
  for (const h of homes) for (const f of list(path.join(h, 'sessions'))) {
    const s = /^\d+\.json$/.test(f) && readJson(path.join(h, 'sessions', f), null);
    if (s && alive(s.pid, s.procStart)) open.set(s.sessionId, s);
  }
  // Claude doesn't record whose scratch folder is whose. The chat that mentions a folder most is its owner.
  const mentions = new Map();
  let found = '';
  try { found = execFileSync('grep', ['-raoE', '--include=*.jsonl', 'claude-[0-9]+/s/[0-9]{6,}', ...projects], { encoding: 'latin1', maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { found = String(e.stdout || ''); }
  for (const l of found.split('\n')) {
    const i = l.lastIndexOf(':');
    const dir = projects.find(d => l.startsWith(d + path.sep));
    const chat = dir && UUID.exec(l.slice(dir.length, i));
    if (!chat) continue;
    const key = l.slice(i + 1);
    if (!mentions.has(key)) mentions.set(key, new Map());
    const m = mentions.get(key);
    m.set(chat[0], (m.get(chat[0]) || 0) + 1);
  }
  const byChat = new Map();
  const give = (chat, file, users) => {
    const key = chat || file;
    if (!byChat.has(key)) byChat.set(key, { chat, paths: [], users: new Set() });
    byChat.get(key).paths.push(file);
    for (const u of users) byChat.get(key).users.add(u);
  };
  for (const root of list(os.tmpdir()).filter(n => /^claude-\d+$/.test(n))) {
    const base = path.join(os.tmpdir(), root);
    for (const n of list(path.join(base, 's'))) {
      const m = [...(mentions.get(`${root}/s/${n}`) || [])].sort((a, b) => b[1] - a[1]);
      give(m.length ? m[0][0] : null, path.join(base, 's', n), m.filter(x => x[1] >= m[0][1] / 10).map(x => x[0]));
    }
    for (const p of list(base).filter(x => x.startsWith('-'))) for (const n of list(path.join(base, p))) if (UUID.test(n)) give(n, path.join(base, p, n), [n]);
  }
  for (const { chat, paths, users } of byChat.values()) {
    const using = [...users].filter(u => open.has(u));
    const title = chat && ((open.get(chat) || {}).name || (logs.has(chat) && chatTitle(logs.get(chat))));
    items.push({
      tool: 'claude', kind: 'temp', paths, name: title ? `Files from the chat “${title}”` : 'Files from an unknown chat',
      busy: using.length ? (using.includes(chat) ? 'Yes, chat is open' : 'Yes, another chat is open') : null,
    });
  }
}

function find({ programs = running(), hosts } = {}) {
  const items = [];
  oldVersions(items, programs || [], hosts || windows(programs || []));
  claudeTemp(items);
  const pasted = list(os.tmpdir()).filter(n => /^codex-clipboard-.*\.(png|jpe?g|gif|webp)$/i.test(n)).map(n => path.join(os.tmpdir(), n));
  if (pasted.length) items.push({ tool: 'codex', kind: 'temp', name: 'Images pasted into Codex chats', paths: pasted });
  return items.map(({ busy, replaced, ...item }) => {
    const seen = look(item.paths);
    const places = item.paths.flatMap(d => [d, real(d) || d]); // the system tells the real one when a folder is reached through a link
    const users = (programs || []).filter(p => places.some(d => p.files.some(f => inside(f, d)) || p.command.includes(d)));
    const names = [...new Set(users.map(p => p.name))];
    let inUse = null;
    if (!programs) inUse = 'Can\'t check on this system';
    else if (busy && item.kind === 'temp') inUse = busy;
    else if (users.length) inUse = `Yes, by ${count(users.length, 'running program')} (${names.slice(0, 3).join(', ')})`;
    else if (busy) inUse = busy;
    else if (item.kind === 'temp' && Date.now() - seen.newest < RECENT) inUse = 'Maybe. Changed in the last hour';
    return {
      ...item, id: item.paths[0], inUse, bytes: seen.bytes, files: seen.files, parts: seen.parts, more: seen.more, repo: item.kind === 'temp' && seen.repo,
      when: replaced ? `Replaced ${dayTime(replaced)}` : seen.newest ? `${item.kind === 'old' ? 'From' : 'Last changed'} ${dayTime(seen.newest)}` : '',
    };
  }).filter(i => i.bytes >= SMALL).sort((a, b) => Boolean(a.inUse) - Boolean(b.inUse) || b.bytes - a.bytes);
}

// A second guard, apart from the search above: only things directly inside these folders can ever be deleted.
function allowed(file) {
  const parent = path.dirname(file);
  const name = path.basename(file);
  if (path.resolve(file) !== file || real(parent) !== real(path.resolve(parent)) || fs.lstatSync(file).isSymbolicLink()) return false;
  // Never an account's folder, or one with an account in it.
  if (Object.keys(TOOLS).some(ai => accounts.foldersOf(ai).some(d => inside(d, file) || inside(real(d) || d, file)))) return false;
  if (Object.keys(TOOLS).some(ai => versionsOf(ai).includes(parent))) return /\d|^grok-/.test(name);
  if (parent === path.join(HOME, '.vscode', 'extensions')) return Object.values(TOOLS).some(t => t.extension.test(name));
  if (parent === os.tmpdir()) return /^codex-clipboard-.*\.\w+$/.test(name);
  const inTemp = path.relative(os.tmpdir(), file).split(path.sep);
  return inTemp.length === 3 && /^claude-\d+$/.test(inTemp[0]) && (inTemp[1] === 's' ? /^\d{6,}$/.test(name) : inTemp[1].startsWith('-') && UUID.test(name));
}

const erase = file => fs.rmSync(file, { recursive: true, force: true });

// Looks again right before deleting, so something that came into use in the meantime is kept.
function remove(ids, options = {}) {
  const now = find(options);
  const del = options.erase || erase; // tests only record what would go
  const out = { deleted: [], kept: [], freed: 0 };
  for (const id of new Set(ids)) {
    const item = now.find(i => i.id === id);
    if (!item) { out.kept.push({ name: path.basename(String(id)), why: 'already deleted' }); continue; }
    if (item.inUse) { out.kept.push({ name: item.name, why: `in use? ${item.inUse}` }); continue; }
    try {
      if (!item.paths.every(allowed)) throw new Error('it is not in a place QuotaBoo cleans up');
      for (const p of item.paths) del(p);
      out.deleted.push(item.name);
      out.freed += item.bytes;
    } catch (e) { out.kept.push({ name: item.name, why: e.message }); }
  }
  del(SIZES); // so the sizes are measured again
  return out;
}

module.exports = { allowed, find, remove, windows };
if (require.main === module) {
  const [what, ids] = process.argv.slice(2);
  try { process.stdout.write(JSON.stringify(what === 'delete' ? remove(JSON.parse(ids)) : find())); } catch (e) { process.stderr.write(e.message); process.exitCode = 1; }
}
