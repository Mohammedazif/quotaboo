'use strict';
// Files locked with a password: opening them, wrong passwords, and every way to tamper with one.
const { root, put } = require('./helpers.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { newLock, lock, lockOf, unlock, HEAD, PART, TAG } = require('../lock.js');

const PASSWORD = 'correct horse battery';
const mine = newLock(PASSWORD); // takes a second, so the tests share it
let n = 0;
const file = data => { const f = path.join(root, `locked-${n++}`); put(f, data); return f; };
// `data` in pieces of an awkward size, as streams give them.
function* pieces(data, size = 10007) { for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size); }
async function locked(data, how = mine) {
  const f = file('');
  await pipeline(Readable.from(pieces(data), { objectMode: false }), lock(how), fs.createWriteStream(f));
  return f;
}
async function opened(f, password = PASSWORD) {
  const out = [];
  await pipeline(...unlock(f, lockOf(f), password), async function* (source) { for await (const b of source) out.push(b); });
  return Buffer.concat(out);
}

test('lock: any size opens again, and nothing in the file can be read or guessed from it', async () => {
  const text = Buffer.from('zebra '.repeat(40000));
  for (const size of [0, 1, PART - 1, PART, PART + 1, 3 * PART, 200001]) {
    const f = await locked(text.subarray(0, size));
    assert.strictEqual(fs.statSync(f).size, HEAD + size + TAG * Math.max(1, Math.ceil(size / PART)), `size ${size}`);
    assert.ok((await opened(f)).equals(text.subarray(0, size)), `size ${size}`);
    assert.ok(!fs.readFileSync(f).includes('zebra'));
  }
  // The same content and password never give the same file.
  const [a, b] = await Promise.all([locked(text), locked(text)]);
  assert.ok(!fs.readFileSync(a).subarray(HEAD).equals(fs.readFileSync(b).subarray(HEAD)));
});

test('lock: only the password opens it, however its letters were typed', async () => {
  const accents = newLock('Cr\u00e8me br\u00fbl\u00e9e 12');
  const f = await locked(Buffer.from('hello'), accents);
  assert.strictEqual(String(await opened(f, 'Cre\u0300me bru\u0302le\u0301e 12')), 'hello');
  for (const wrong of ['', 'Creme brulee 12', 'Cr\u00e8me br\u00fbl\u00e9e 12 ']) await assert.rejects(opened(f, wrong), { message: 'Wrong password.', locked: true });
  // What is saved for backups locks files, and is no help in opening them.
  assert.deepStrictEqual(Object.keys(accents).sort(), ['cost', 'key', 'salt']);
  await assert.rejects(opened(f, accents.key), /Wrong password/);
});

test('lock: whatever is changed in the file is noticed', async () => {
  const data = crypto.randomBytes(2 * PART + 500);
  const whole = fs.readFileSync(await locked(data));
  const refuses = async (bytes, what, why = /Wrong password|damaged/) => assert.rejects(async () => opened(file(bytes)), e => e.locked && why.test(e.message), what);
  const flip = at => { const b = Buffer.from(whole); b[at] ^= 1; return b; };
  // One byte in each field of the header. Without the first line it is no locked file at all.
  assert.strictEqual(lockOf(file(flip(3))), null);
  for (const at of [HEAD - 65, HEAD - 60, HEAD - 40, HEAD - 5]) await refuses(flip(at), `header byte ${at}`);
  // One byte in each part, and in each seal.
  const part = PART + TAG;
  const parts = [0, 1, 2].map(i => whole.subarray(HEAD + i * part, HEAD + (i + 1) * part));
  for (const at of [HEAD, HEAD + part - 1, HEAD + part + 9, whole.length - 1]) await refuses(flip(at), `byte ${at}`, /damaged/);
  const head = whole.subarray(0, HEAD);
  await refuses(Buffer.concat([head, parts[1], parts[0], parts[2]]), 'parts in another order', /damaged/);
  await refuses(Buffer.concat([head, parts[0], parts[2]]), 'a part left out', /damaged/);
  await refuses(Buffer.concat([head, parts[0], parts[1]]), 'the last part left out', /damaged/);
  await refuses(Buffer.concat([whole, parts[2]]), 'a part added', /damaged/);
  await refuses(Buffer.concat([whole, Buffer.alloc(1)]), 'a byte added', /damaged/);
  for (const size of [HEAD - 1, HEAD, HEAD + 5, HEAD + part, whole.length - 1]) await refuses(whole.subarray(0, size), `cut off at ${size}`, /damaged/);
});

test('lock: a made-up file can\'t use up the memory or open with any password', async () => {
  const whole = fs.readFileSync(await locked(Buffer.from('hello')));
  const cost = HEAD - 65;
  for (const c of [0, 13, 19, 31, 255]) {
    const b = Buffer.from(whole);
    b[cost] = c;
    const began = Date.now();
    await assert.rejects(async () => opened(file(b)), /damaged/);
    assert.ok(Date.now() - began < 200, `cost ${c} was tried`);
  }
  // With this public key, the secret would be the same for every password.
  const b = Buffer.from(whole);
  b.fill(0, HEAD - 48, HEAD - 16);
  await assert.rejects(async () => opened(file(b)), /damaged/);
});

test('export: with a password, its content and names can\'t be read, and it imports like any other', async () => {
  const { spawnSync } = require('child_process');
  const { envOf, lines } = require('./helpers.js');
  const dir = path.join(root, 'move');
  const project = path.join(dir, 'zebra-shop');
  const id = 'aaaaaaaa-1111-4222-8333-444444444444';
  put(`${project}/stripes.txt`, 'zebra stripes');
  put(`${dir}/claude/projects/p/${id}.jsonl`, lines([
    { type: 'user', timestamp: '2026-12-01T10:00:00.000Z', cwd: project, message: { role: 'user', content: 'Paint the zebra' } },
    { type: 'assistant', timestamp: '2026-12-01T10:01:00.000Z', cwd: project, message: { id: 'm1', content: [{ type: 'text', text: 'Done.' }] } }]));
  const target = path.join(dir, 'out.quotaboo');
  const ask = (request, password) => {
    const p = spawnSync(process.execPath, [path.join(__dirname, '../transfer.js'), JSON.stringify({ ...request, password: Boolean(password) })], { env: envOf(dir), encoding: 'utf8', input: password || '' });
    return p.status ? p.stderr.trim() : JSON.parse(p.stdout);
  };
  const made = ask({ export: { target, folders: [project], ids: [id], full: true, files: 'exact' } }, PASSWORD);
  assert.deepStrictEqual([made.chats, made.files], [1, 1], JSON.stringify(made));
  assert.deepStrictEqual(ask({ peek: target }), { locked: true });
  assert.strictEqual(ask({ peek: target }, 'something else'), 'Wrong password.');
  assert.deepStrictEqual(ask({ peek: target }, PASSWORD).chats.map(c => c.name), ['Paint the zebra']);
  const into = [{ project: 0, folder: path.join(dir, 'copy') }];
  assert.strictEqual(ask({ import: { file: target, into, files: true } }), 'This file needs its password.');
  // Damaged at the end: nothing of it stays behind.
  const cut = path.join(dir, 'cut.quotaboo');
  put(cut, fs.readFileSync(target).subarray(0, -5));
  assert.match(ask({ import: { file: cut, into, files: true } }, PASSWORD), /damaged/);
  assert.ok(!fs.existsSync(into[0].folder));
  const back = ask({ import: { file: target, into, files: true } }, PASSWORD);
  assert.deepStrictEqual([back.files, back.chats.length], [1, 1], JSON.stringify(back));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'copy', 'stripes.txt'), 'utf8'), 'zebra stripes');
});
