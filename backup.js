'use strict';
// Scheduled backups: all chats, and the project files if wanted, as one export in a folder you choose. Import opens them.
//
// The password is never saved. What is kept instead can lock a file and not open it, see lock.js. A new backup is read
// back in full before it gets its name, and only then is an old one deleted: one that is in the list below, in the same
// folder, and still has the size it was made with.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { readSettings } = require('./settings.js');

const dir = process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo');
const LIST = path.join(dir, 'backups.json'); // { made: [{ file, at, bytes, chats, files, skipped }], failed, partial }
const BUSY = path.join(dir, 'backup.lock');
const HOUR = 3600e3;
const BEAT = 20e3; // how often a running backup touches its lock

const readJson = (file, other) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || other; } catch { return other; } };
function saveList(list) {
  const temp = `${LIST}.${process.pid}`;
  fs.writeFileSync(temp, JSON.stringify(list, null, 1), { mode: 0o600 });
  fs.renameSync(temp, LIST);
}
const config = () => readJson(path.join(dir, 'config.json'), {});
const listed = () => { const l = readJson(LIST, {}); return { ...l, made: Array.isArray(l.made) ? l.made.filter(b => b && typeof b.file === 'string' && Number.isFinite(b.at)) : [] }; };
const newest = made => made.reduce((a, b) => (!a || b.at > a.at ? b : a), null);

const midnight = (at, days = 0) => { const d = new Date(at); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime(); };
// Counted in calendar days, so a backup made one evening doesn't put off the next one to the evening after. A last backup
// that lies in the future, because the clock was wrong, doesn't stop them either.
function due(how, list, now) {
  if (how !== 'daily' && how !== 'weekly') return false;
  if (list.failed && Math.abs(now - list.failed.at) < HOUR) return false;
  const last = newest(list.made);
  if (!last) return true;
  const days = Math.abs(Math.round((midnight(now) - midnight(last.at)) / 864e5));
  return days >= (how === 'daily' ? 1 : 7) && Math.abs(now - last.at) >= 8 * HOUR;
}

const holder = () => { try { return fs.readFileSync(BUSY, 'utf8'); } catch { return ''; } };
const running = () => { const s = fs.statSync(BUSY, { throwIfNoEntry: false }); return Boolean(s) && Math.abs(Date.now() - s.mtimeMs) < 6 * BEAT; };

// What the dashboard shows. null: never set up.
function info(now = Date.now()) {
  const c = config();
  const b = c.backup;
  if (!b || typeof b.folder !== 'string') return null;
  const how = readSettings(c).backups;
  const list = listed();
  const last = newest(list.made);
  const next = how === 'off' ? null : last && !list.failed ? midnight(last.at, how === 'daily' ? 1 : 7) : now;
  return { folder: b.folder, locked: Boolean(b.lock), count: list.made.filter(x => path.dirname(x.file) === b.folder).length, last: last && { at: last.at, bytes: last.bytes }, next, failed: list.failed ? { at: list.failed.at, why: list.failed.why } : null,
    running: running(), due: !running() && due(how, list, now) };
}

// One backup at a time, whichever window starts it. After a crash or a restart, the lock is taken over once it is no longer
// touched. When two see that at once, the one that wrote last has it.
async function take() {
  const key = `${process.pid}-${crypto.randomUUID()}`;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.writeFileSync(BUSY, key, { flag: 'wx', mode: 0o600 }); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    if (running()) return null;
    fs.writeFileSync(BUSY, key, { mode: 0o600 });
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  const mine = () => holder() === key;
  if (!mine()) return null;
  const timer = setInterval(() => { try { if (mine()) fs.utimesSync(BUSY, new Date(), new Date()); } catch { /* next time */ } }, BEAT);
  return { mine, free() { clearInterval(timer); if (mine()) fs.rmSync(BUSY, { force: true }); } };
}

function nameFor(folder, now, end) {
  const d = new Date(now);
  const two = n => String(n).padStart(2, '0');
  const name = `quotaboo-backup-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
  for (let n = 1; ; n++) {
    const file = path.join(folder, `${name}${n > 1 ? `-${n}` : ''}.${end}`);
    if (!fs.existsSync(file) && !fs.existsSync(`${file}.part`)) return file;
  }
}

// Deletes the oldest backups of this folder above the number to keep, and forgets those that are gone.
function tidy(list, folder, keep) {
  const own = list.made.filter(b => path.dirname(b.file) === folder).sort((a, b) => b.at - a.at);
  const gone = new Set();
  own.forEach((b, i) => {
    const s = fs.lstatSync(b.file, { throwIfNoEntry: false });
    // Something else is there under that name now: not ours to delete.
    if (!s || !s.isFile() || s.size !== b.bytes) { gone.add(b); return; }
    if (i < keep) return;
    try { fs.rmSync(b.file); gone.add(b); } catch { /* in use: next time */ }
  });
  list.made = list.made.filter(b => !gone.has(b));
}

// force: now, whatever the schedule says. Returns what was made, or { skipped } when there was nothing to do.
async function run({ force = false, now = Date.now() } = {}) {
  const own = await take();
  if (!own) return { skipped: 'running' };
  try {
    const c = config();
    const s = readSettings(c);
    const list = listed();
    if (!c.backup || typeof c.backup.folder !== 'string') return { skipped: 'off' };
    if (!force && !due(s.backups, list, now)) return { skipped: 'early' };
    const { folder, lock } = c.backup;
    // The unfinished file of a backup that was cut short, by its exact name.
    if (list.partial) { fs.rmSync(list.partial, { force: true }); delete list.partial; }
    try {
      // Not made again when it is missing: on a drive that isn't connected, the backup would land on this one.
      if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`The folder ${folder} is missing. Is its drive connected?`);
      const { projects, exportTo } = require('./transfer.js');
      const target = nameFor(folder, now, lock ? 'quotaboo' : 'tar.gz');
      list.partial = `${target}.part`;
      saveList(list);
      const made = await exportTo({ target, folders: projects().map(p => p.path), ids: 'all', full: true, files: s.backupFiles, size: s.notesSize, locked: lock || undefined, check: true, still: own.mine });
      delete list.partial;
      delete list.failed;
      list.made.push({ file: target, at: now, bytes: made.bytes, chats: made.chats, files: made.files, skipped: made.skipped });
      saveList(list); // before anything is deleted, so the new one is never forgotten
      tidy(list, folder, s.backupsKeep);
      saveList(list);
      return { ...made, file: target };
    } catch (e) {
      if (!own.mine()) throw e; // another one has taken over, and the list is its own now
      const before = list.failed || {};
      delete list.partial;
      // Tried again every hour, but told only once a day.
      const tell = !force && !(Math.abs(now - before.told) < 24 * HOUR);
      list.failed = { at: now, why: e.message, told: tell ? now : before.told };
      saveList(list);
      if (tell) require('./platform.js').notify('Backup failed', e.message, { id: 'backup-failed', meta: { kind: 'backup', severity: 'critical' }, logo: path.join(__dirname, 'media', 'logo.png') });
      throw e;
    }
  } finally { own.free(); }
}

module.exports = { info, due, run, take };
if (require.main === module) {
  // The editor and your chats go first.
  try { os.setPriority(10); } catch { /* not allowed here */ }
  process.on('SIGTERM', () => process.exit(1));
  const [what] = process.argv.slice(2);
  const typed = async () => { let text = ''; for await (const part of process.stdin.setEncoding('utf8')) text += part; return text; };
  Promise.resolve(what === 'lock' ? typed().then(password => require('./lock.js').newLock(password)) : run({ force: what === 'now' }))
    .then(r => process.stdout.write(JSON.stringify(r)), e => { console.error(e.message); process.exitCode = 1; });
}
