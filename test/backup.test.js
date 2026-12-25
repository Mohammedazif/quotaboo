'use strict';
// Scheduled backups: when they are due, that each one opens again, and that only QuotaBoo's own old ones are deleted.
const { SOURCE, root, linux, put, lines, readJson, envOf, sent } = require('./helpers.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { due } = require('../backup.js');
const { newLock } = require('../lock.js');
const { display } = require('../display.js');

const PASSWORD = 'correct horse battery';
const lock = newLock(PASSWORD);
const names = dir => fs.readdirSync(dir).sort();
const at = (day, hour = 12) => new Date(2026, 11, day, hour).getTime();

// A home with a project, a chat in it, and backups set up. The project holds the backup folder too.
function home(name, settings = {}, how = {}) {
  const dir = path.join(root, name);
  const project = path.join(dir, 'zebra-shop');
  const folder = path.join(project, 'copies');
  put(`${project}/stripes.txt`, 'zebra stripes');
  fs.mkdirSync(folder, { recursive: true });
  put(`${dir}/claude/projects/p/aaaaaaaa-1111-4222-8333-444444444444.jsonl`, lines([
    { type: 'user', timestamp: '2026-12-01T10:00:00.000Z', cwd: project, message: { role: 'user', content: 'Paint the zebra' } },
    { type: 'assistant', timestamp: '2026-12-01T10:01:00.000Z', cwd: project, message: { id: 'm1', content: [{ type: 'text', text: 'Done.' }] } }]));
  put(`${dir}/data/config.json`, JSON.stringify({ backups: 'daily', backupsKeep: 2, backup: { folder, lock: null }, ...settings }));
  // `before` runs in the same process first, to change what the system answers.
  const code = (now, force, before = '') => `${before};require(${JSON.stringify(path.join(SOURCE, 'backup.js'))}).run({ now: ${now}, force: ${force} }).then(r => process.stdout.write(JSON.stringify(r)), e => { console.error(e.message); process.exitCode = 1; })`;
  const run = (now, { force = false, before } = {}) => { const p = spawnSync(process.execPath, ['-e', code(now, force, before)], { env: envOf(dir, how), encoding: 'utf8' }); return p.status ? { error: p.stderr.trim() } : JSON.parse(p.stdout); };
  return { dir, project, folder, run, code, list: () => readJson(`${dir}/data/backups.json`, {}), copies: () => names(folder) };
}
const transfer = (dir, request, password = '') => {
  const p = spawnSync(process.execPath, [path.join(SOURCE, 'transfer.js'), JSON.stringify({ ...request, password: Boolean(password) })], { env: envOf(dir), encoding: 'utf8', input: password });
  return p.status ? p.stderr.trim() : JSON.parse(p.stdout);
};

test('backup: due once each day or week, an hour after a failure, and whatever the clock did', () => {
  const last = day => ({ made: [{ at: day }] });
  assert.ok(due('daily', { made: [] }, at(10)));
  assert.ok(!due('off', { made: [] }, at(10)));
  assert.ok(!due('daily', last(at(10, 9)), at(10, 23)));
  assert.ok(due('daily', last(at(10, 18)), at(11, 9)));
  assert.ok(!due('daily', last(at(10, 23)), at(11, 1))); // just past midnight
  assert.ok(!due('weekly', last(at(10)), at(16)));
  assert.ok(due('weekly', last(at(10, 18)), at(17, 9)));
  assert.ok(due('daily', last(at(30)), at(10))); // made while the clock was wrong
  assert.ok(!due('daily', { made: [], failed: { at: at(10, 9) } }, at(10, 9) + 50 * 60e3));
  assert.ok(due('daily', { made: [], failed: { at: at(10, 9) } }, at(10, 10)));
});

test('backup: keeps the newest ones, never deletes anything else, and never holds older backups', () => {
  const h = home('rotate', { backupFiles: 'exact' });
  const others = ['quotaboo-backup-2020-01-01-1200.tar.gz', 'my photos.zip'];
  for (const f of others) put(path.join(h.folder, f), 'mine');
  const first = h.run(at(10));
  assert.deepStrictEqual([first.chats, path.basename(first.file)], [1, 'quotaboo-backup-2026-12-10-1200.tar.gz'], JSON.stringify(first));
  assert.strictEqual(first.files, 2); // stripes.txt and the photos: no backup goes into another
  assert.deepStrictEqual(h.run(at(10, 20)), { skipped: 'early' });
  h.run(at(11));
  h.run(at(12));
  assert.deepStrictEqual(h.copies(), [others[1], others[0], 'quotaboo-backup-2026-12-11-1200.tar.gz', 'quotaboo-backup-2026-12-12-1200.tar.gz'].sort());
  // Something else under the name of an old one stays too, and is no longer counted as a backup.
  put(path.join(h.folder, 'quotaboo-backup-2026-12-11-1200.tar.gz'), 'replaced by me');
  h.run(at(13));
  h.run(at(14));
  assert.deepStrictEqual(h.copies(), [...others, 'quotaboo-backup-2026-12-11-1200.tar.gz', 'quotaboo-backup-2026-12-13-1200.tar.gz', 'quotaboo-backup-2026-12-14-1200.tar.gz'].sort());
  assert.deepStrictEqual(h.list().made.map(b => path.basename(b.file)), ['quotaboo-backup-2026-12-13-1200.tar.gz', 'quotaboo-backup-2026-12-14-1200.tar.gz']);
  // Two in the same minute get their own names.
  assert.match(h.run(at(14), { force: true }).file, /-1200-2\.tar\.gz$/);
});

test('backup: a protected one opens with the password only, and brings the chat and the files back', () => {
  const h = home('protected', { backupFiles: 'clean' });
  put(`${h.dir}/data/config.json`, JSON.stringify({ backups: 'weekly', backupFiles: 'clean', backup: { folder: h.folder, lock } }));
  const made = h.run(at(10));
  assert.match(made.file, /\.quotaboo$/, JSON.stringify(made));
  assert.ok(!fs.readFileSync(made.file).includes('zebra'));
  for (const f of ['config.json', 'backups.json']) assert.ok(!fs.readFileSync(`${h.dir}/data/${f}`, 'utf8').includes(PASSWORD));
  assert.deepStrictEqual(transfer(h.dir, { peek: made.file }), { locked: true });
  const project = transfer(h.dir, { peek: made.file }, PASSWORD).projects.findIndex(p => p.name === 'zebra-shop');
  const back = transfer(h.dir, { import: { file: made.file, into: [{ project, folder: path.join(h.dir, 'back') }], files: true } }, PASSWORD);
  assert.deepStrictEqual([back.chats.length, back.files], [1, 1], JSON.stringify(back));
  assert.strictEqual(fs.readFileSync(path.join(h.dir, 'back', 'stripes.txt'), 'utf8'), 'zebra stripes');
});

test('backup: when the new one fails, the old ones stay, and the alert comes once a day', () => {
  const h = home('fails', { backupsKeep: 1 });
  const good = path.basename(h.run(at(10)).file);
  const hour = 3600e3;
  // The disk is full.
  const full = h.run(at(11), { before: "const fs = require('fs'); fs.statfsSync = () => ({ bavail: 1, bsize: 1 })" });
  assert.match(full.error, /Not enough disk space/);
  assert.deepStrictEqual(h.run(at(11) + hour / 2), { skipped: 'early' });
  // What was written can't be read back: one byte changes on its way to the disk.
  const spoil = "const fs = require('fs'), { Transform } = require('stream'), w = fs.createWriteStream; fs.createWriteStream = (f, o) => { const t = new Transform({ transform(b, _, d) { b = Buffer.from(b); b[b.length - 20] ^= 1; d(null, b); } }); const out = w(f, o); t.pipe(out); t._final = d => { out.on('finish', d); out.end(); }; return t; }";
  assert.ok(h.run(at(11) + hour, { before: spoil }).error);
  assert.deepStrictEqual(h.copies(), [good]);
  // The drive isn't connected: its folder isn't made again.
  fs.renameSync(h.folder, `${h.folder}-away`);
  assert.match(h.run(at(11) + 2 * hour).error, /is missing. Is its drive connected/);
  assert.ok(!fs.existsSync(h.folder));
  fs.renameSync(`${h.folder}-away`, h.folder);
  if (linux) assert.strictEqual(sent(h.dir).filter(l => /^Backup failed/.test(l)).length, 1);
  assert.ok(h.list().failed);
  // The next one works, and only now the old one goes.
  const next = h.run(at(11) + 3 * hour);
  assert.deepStrictEqual(h.copies(), [path.basename(next.file)]);
  assert.strictEqual(h.list().failed, undefined);
});

test('backup: two windows at once make one, and one that was cut short is cleared away', async () => {
  const h = home('twice');
  const runs = await Promise.all([0, 1, 2].map(() => new Promise(done => {
    const p = spawn(process.execPath, ['-e', h.code(at(10), false)], { env: envOf(h.dir) });
    let out = '';
    p.stdout.on('data', b => { out += b; });
    p.on('exit', () => done(JSON.parse(out)));
  })));
  assert.strictEqual(runs.filter(r => r.file).length, 1, JSON.stringify(runs));
  assert.strictEqual(h.copies().length, 1);
  assert.ok(!fs.existsSync(`${h.dir}/data/backup.lock`));
  // It crashed: the lock is still there, and so is half a file.
  const half = path.join(h.folder, 'quotaboo-backup-2026-12-11-1200.tar.gz.part');
  put(half, 'half');
  put(`${h.dir}/data/backups.json`, JSON.stringify({ ...h.list(), partial: half }));
  put(`${h.dir}/data/backup.lock`, '1-gone');
  assert.deepStrictEqual(h.run(at(12)), { skipped: 'running' });
  fs.utimesSync(`${h.dir}/data/backup.lock`, new Date(Date.now() - 600e3), new Date(Date.now() - 600e3));
  assert.ok(h.run(at(12)).file);
  assert.ok(!fs.existsSync(half));
  // One that lost its lock meanwhile, such as after the computer slept, stops before it changes anything.
  const before = h.copies();
  const lost = h.run(at(13), { before: `const fs = require('fs'), w = fs.createWriteStream; fs.createWriteStream = (...a) => { fs.writeFileSync(${JSON.stringify(`${h.dir}/data/backup.lock`)}, 'another'); return w(...a); }` });
  assert.match(lost.error, /taken over/);
  assert.deepStrictEqual(h.copies(), before);
  assert.strictEqual(h.list().failed, undefined);
});

test('backup: Privacy mode shows no folder and no reason', () => {
  const data = { settings: { privacy: true }, folders: [], sessions: [], tools: {}, buddy: {}, analysis: { models: {} }, backup: { folder: '/home/zebra', locked: true, count: 2, last: { at: 1, bytes: 2 }, next: 3, failed: { at: 4, why: 'The folder /home/zebra is missing' } } };
  const shown = display(data, []);
  assert.ok(!JSON.stringify(shown).includes('zebra'));
  assert.deepStrictEqual([shown.backup.count, shown.backup.failed], [2, { at: 4 }]);
});
