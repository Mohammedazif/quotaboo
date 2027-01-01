'use strict';
// The list of chats that were open when a window closed: what gets on it, what leaves it, and who takes it over.
const { SOURCE, root, put, envOf, readJson } = require('./helpers.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const [SEC, MIN, DAY] = [1e3, 60e3, 864e5];
const names = dir => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };
const shop = { app: 'VS Code', workspace: null, folders: ['/shop'] };
const zoo = { ...shop, folders: ['/zoo'] };
const chat = (id, more) => ({ id, tool: 'claude', name: `Chat ${id}`, path: '/shop', pid: Number(id.slice(-2)) + 100, ...more });
const [A, B, C] = ['aaaaaaaa-01', 'bbbbbbbb-02', 'cccccccc-03'].map(id => chat(id));
const key = c => `${c.tool}:${c.id}`;
const open = (...chats) => new Set(chats.map(key));
const ids = list => list.map(c => c.id);

function load(name) {
  const dir = path.join(root, name);
  Object.assign(process.env, envOf(dir));
  for (const f of Object.keys(require.cache)) if (path.dirname(f) === SOURCE) delete require.cache[f]; // it remembers its folder
  return { ...require('../reopen.js'), at: path.join(dir, 'data', 'open-chats') };
}
const gonePid = spawnSync(process.execPath, ['-e', '']).pid;
// What a window that crashed has left behind.
const crashed = (dir, file, chats, more) => put(path.join(dir, file), JSON.stringify({ pid: gonePid, ...shop, at: Date.now() - MIN, chats, closed: [], ...more }));

test('reopen: several chats of one side panel stay apart, and are still known as such in the next window', () => {
  const r = load('panels');
  const [one, two] = ['dddddddd-04', 'eeeeeeee-05'].map(id => chat(id, { tool: 'codex', panel: true, pid: undefined }));
  const first = r.keep(() => shop);
  const t = Date.now();
  first.saw([one, two], open(one, two), t);
  first.saw([one], open(one), t + SEC); // not closed for certain yet
  assert.deepStrictEqual(ids(first.chats()).sort(), [one.id, two.id]);
  first.leave();
  const next = r.keep(() => shop);
  next.takeOver();
  assert.deepStrictEqual(next.closed().map(c => [c.id, c.panel]).sort(), [[one.id, true], [two.id, true]]);
  next.opening(next.closed()[0]);
  assert.strictEqual(next.chats()[0].panel, true);
  next.forget();
});

test('reopen: the next window for the same project gets the chats, once, and others can only see them', () => {
  const r = load('next');
  const first = r.keep(() => shop);
  const t = Date.now();
  first.saw([A, B], open(A, B, C), t);
  assert.deepStrictEqual(r.others(), []); // it is still there
  const saved = fs.readFileSync(path.join(r.at, names(r.at)[0]), 'utf8');
  assert.ok(!('context' in JSON.parse(saved).chats[0]) && !saved.includes(C.id)); // only its own, and only what is needed
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(r.at, names(r.at)[0])).mode & 0o777, 0o600);
  first.leave();
  first.saw([], new Set(), t + MIN); // the last reading arrives when its chats have ended already
  assert.deepStrictEqual(r.others().map(w => ids(w.chats)), [[A.id, B.id]]);

  const other = r.keep(() => zoo);
  const otherApp = r.keep(() => ({ ...shop, app: 'Cursor' }));
  for (const w of [other, otherApp]) { w.takeOver(); assert.deepStrictEqual(w.closed(), []); }
  const second = r.keep(() => shop);
  second.takeOver();
  assert.deepStrictEqual(second.closed().map(c => [c.id, c.name, c.path, c.asked]), [A, B].map(c => [c.id, c.name, c.path, false]));
  const third = r.keep(() => shop);
  third.takeOver();
  assert.deepStrictEqual([third.closed(), r.others()], [[], []]);
  assert.strictEqual(names(r.at).length, 1); // nothing is left lying around
});

test('reopen: of several windows that start together, only one gets a list', async () => {
  const r = load('race');
  for (let i = 0; i < 20; i++) crashed(r.at, `${gonePid}-${String(i).padStart(8, '0')}.json`, [chat(`race-chat-${i}`)]);
  const code = `const r = require(${JSON.stringify(path.join(SOURCE, 'reopen.js'))}); const w = r.keep(() => (${JSON.stringify(shop)}));
    while (Date.now() < ${Date.now() + 1500}); w.takeOver(); console.log(JSON.stringify(w.closed().map(c => c.id))); process.stdin.resume();`;
  // All stay open until the last one is done. A window that has closed leaves its list to the others.
  const windows = [1, 2, 3, 4].map(() => require('child_process').spawn(process.execPath, ['-e', code], { stdio: ['pipe', 'pipe', 'inherit'] }));
  const got = await Promise.all(windows.map(w => new Promise((ok, no) => {
    let out = '';
    w.stdout.on('data', part => { out += part; if (out.endsWith('\n')) ok(JSON.parse(out)); });
    w.on('error', no).on('exit', () => no(new Error('It closed too early')));
  }))).finally(() => { for (const w of windows) w.stdin.end(); });
  assert.deepStrictEqual(got.flat().sort(), Array.from({ length: 20 }, (_, i) => `race-chat-${i}`).sort());
});

test('reopen: a list that another window is taking over stays there, and a crash in between does not keep it', () => {
  const r = load('held');
  const name = `${gonePid}-00000001.json`;
  crashed(r.at, name, [A]);
  const lock = path.join(r.at, `${name}.lock`);
  fs.writeFileSync(lock, '');
  const w = r.keep(() => shop);
  w.takeOver();
  assert.deepStrictEqual([w.closed(), r.others().length], [[], 1]);
  fs.utimesSync(lock, Date.now() / 1000 - 60, Date.now() / 1000 - 60);
  w.takeOver();
  assert.deepStrictEqual([ids(w.closed()), r.others(), names(r.at).length], [[A.id], [], 1]);
});

test('reopen: a chat you closed yourself leaves the list, one that ended with its window stays', () => {
  const r = load('closed');
  const w = r.keep(() => shop);
  const saved = () => ids(readJson(path.join(r.at, names(r.at)[0]), { chats: [] }).chats);
  const t = Date.now();
  w.saw([A, B, C], open(A, B, C), t);
  w.ended(open(A)); // its terminal was closed
  assert.deepStrictEqual(saved(), [B.id, C.id]);
  w.saw([C], open(C), t + 10 * SEC); // B has ended, but the window may be closing
  assert.deepStrictEqual(saved().sort(), [B.id, C.id]);
  w.saw([C], open(C), t + 10 * SEC); // the same reading again says nothing new
  w.saw([C], open(C), t + 39 * SEC);
  assert.deepStrictEqual(saved().sort(), [B.id, C.id]);
  w.saw([C], open(C), t + 41 * SEC);
  assert.deepStrictEqual(saved(), [C.id]);
  const next = { ...C, id: 'dddddddd-04' };
  w.saw([next], open(next), t + 60 * SEC); // the same program with another chat, as after /clear
  assert.deepStrictEqual(saved(), [next.id]);
  w.saw([], open(next), t + 70 * SEC); // it went on somewhere else
  assert.deepStrictEqual(names(r.at), []);
});

test('reopen: only the saved shared pane is offered again when its viewer is gone', () => {
  const r = load('detached'), now = Date.now();
  const a = { ...A, pane: 'pane-a' }, b = { ...B, pane: 'pane-b' };
  const first = r.keep(() => shop);
  first.saw([a, b, C], open(A, B, C), now);
  first.saw([], open(A, B, C), now + SEC, new Map([[key(a), 'pane-a'], [key(b), 'different'], [key(C), 'pane-c']]));
  first.leave(); // the final reading was after the client detached
  const next = r.keep(() => shop);
  next.takeOver();
  next.saw([], open(a), now + 2 * SEC, new Map([[key(a), null]])); // a failed reading
  assert.deepStrictEqual(next.closed().map(c => c.pane), ['pane-a']);
  next.asked();
  next.saw([], open(a), now + 3 * SEC, new Map([[key(a), 'pane-a']]));
  assert.equal(next.closed()[0].asked, true);
  next.saw([a], open(a), now + 4 * SEC, new Map()); // reattached manually
  assert.equal(next.closed().length, 0);
  next.ended(open(a));
  next.leave();
  assert.deepStrictEqual(r.others(), []);
});

test('reopen: a chat that is opened again counts as open, and comes back when it never started', () => {
  const r = load('again');
  crashed(r.at, `${gonePid}-00000001.json`, [A, B, C]);
  const w = r.keep(() => shop);
  w.takeOver();
  const t = Date.now();
  w.saw([], open(C), t - 5 * SEC); // you opened C yourself
  assert.deepStrictEqual(ids(w.closed()).sort(), [A.id, B.id]);
  w.asked();
  for (const c of w.closed()) w.opening(c);
  assert.deepStrictEqual(w.closed(), []);
  w.saw([A], open(A), t + 20 * SEC); // B takes longer
  assert.deepStrictEqual(w.closed(), []);
  w.saw([A], open(A), t + 80 * SEC);
  assert.deepStrictEqual(w.closed().map(c => [c.id, c.asked]), [[B.id, true]]);
  // If the window closes now, A is offered and B is only in the list.
  w.leave();
  const next = r.keep(() => shop);
  next.takeOver();
  assert.deepStrictEqual(next.closed().map(c => [c.id, c.asked]).sort(), [[A.id, false], [B.id, true]]);
});

test('reopen: old lists, broken files and ones from before a restart', () => {
  const r = load('old');
  const old = Date.now() - 8 * DAY;
  crashed(r.at, `${gonePid}-00000001.json`, [A], { at: old });
  crashed(r.at, `${gonePid}-00000002.json`, [B], { closed: [{ ...C, at: old }, { ...A, at: Date.now() - DAY }] });
  put(path.join(r.at, `${gonePid}-00000003.json`), '{"pid":');
  put(path.join(r.at, `${gonePid}-00000004.json`), '{"pid":1,"chats":5}');
  put(path.join(r.at, `${gonePid}-00000005.json.99`), '{}');
  fs.utimesSync(path.join(r.at, `${gonePid}-00000003.json`), old / 1e3, old / 1e3);
  // On Linux another program with the same number is noticed. Elsewhere a restart of the computer is.
  crashed(r.at, `${process.pid}-00000006.json`, [C], { pid: process.pid, start: '1', ...(process.platform === 'linux' ? {} : { at: Date.now() - require('os').uptime() * 1e3 - MIN }), folders: ['/zoo'] });
  assert.deepStrictEqual(r.others().map(w => ids(w.chats).sort()).sort(), process.platform === 'linux' || require('os').uptime() < 6 * 86400 ? [[A.id, B.id], [C.id]] : [[A.id, B.id]]);
  assert.deepStrictEqual(names(r.at).filter(n => /0000000[13]/.test(n)), []);
  const w = r.keep(() => shop);
  w.takeOver();
  assert.deepStrictEqual(ids(w.closed()).sort(), [A.id, B.id]);
  w.forget();
  r.forgetAll();
  assert.deepStrictEqual(r.others(), []);
  assert.deepStrictEqual(names(r.at).filter(n => !/0000000[45]/.test(n)), []);
});
