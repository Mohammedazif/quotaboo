'use strict';
// Locks an export with a password and opens it again. All of it is encrypted while it is written, names included.
//
// The password makes a key pair (scrypt, then X25519). Locking a file takes only the public half, so a scheduled backup
// never needs the password; opening one does. Every file gets a key of its own, from a second key pair that is used once.
// After the header come parts of up to 64 KB, each encrypted with AES-256-GCM. The nonce of a part is its number and
// whether it is the last, so a part that was changed, moved, added or left out is noticed.
// VS Code's own Node has fewer ciphers than the usual one. It has all of these.
const crypto = require('crypto');
const fs = require('fs');
const { Transform } = require('stream');

const MAGIC = Buffer.from('QuotaBoo locked file 1\n');
const PART = 64 << 10;
const TAG = 16;
const COST = 17; // scrypt takes 128 MB and about a second with this
const HIGHEST = 18; // a file can't ask for more memory than that
const OPEN = MAGIC.length + 1 + 16 + 32; // the start of the header: the line above, the cost, the salt and the one-time public key
const HEAD = OPEN + 16; // and a check, which tells a wrong password from a damaged file

const problem = text => Object.assign(new Error(text), { locked: true });
const WRONG = 'Wrong password.';
const DAMAGED = 'This file is damaged or incomplete.';

// Node takes keys in a standard wrapping. For this kind it is always the same bytes before the key.
const secretKey = raw => crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), raw]), format: 'der', type: 'pkcs8' });
const publicKey = raw => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' });
const rawOf = key => key.export({ format: 'der', type: 'spki' }).subarray(-32);

function pairOf(password, salt, cost) {
  // One letter can be typed as one character or as two, depending on the system.
  const secret = secretKey(crypto.scryptSync(password.normalize('NFC'), salt, 32, { N: 2 ** cost, r: 8, p: 1, maxmem: 2 ** (cost + 11) }));
  return { secret, open: rawOf(crypto.createPublicKey(secret)) };
}
// The key of one file, and the check in its header. The start of the header is part of both, so it can't be changed either.
function keyOf(secret, theirs, start, owner) {
  const out = Buffer.from(crypto.hkdfSync('sha256', crypto.diffieHellman({ privateKey: secret, publicKey: publicKey(theirs) }), owner, start, 48));
  return { key: out.subarray(0, 32), check: out.subarray(32) };
}
function nonce(n, last) {
  const b = Buffer.alloc(12);
  b.writeUIntBE(n, 5, 6);
  b[11] = last ? 1 : 0;
  return b;
}

// Passes on what comes in as parts of `size`. The last one can be shorter, and is known as such because nothing follows it.
function inParts(size, change) {
  let kept = [];
  let length = 0;
  let n = 0;
  const attempt = (done, fn) => { try { fn(); } catch (e) { done(e); return; } done(); };
  return new Transform({
    transform(data, _, done) {
      attempt(done, () => {
        kept.push(data);
        length += data.length;
        if (length <= size) return;
        const all = Buffer.concat(kept);
        let at = 0;
        for (; all.length - at > size; at += size) this.push(change(all.subarray(at, at + size), n++, false));
        kept = [all.subarray(at)];
        length = all.length - at;
      });
    },
    flush(done) { attempt(done, () => this.push(change(Buffer.concat(kept), n, true))); },
  });
}

// What is needed to lock files for this password. It can't open them, so it may be saved.
function newLock(password) {
  const salt = crypto.randomBytes(16);
  return { cost: COST, salt: salt.toString('base64'), key: pairOf(password, salt, COST).open.toString('base64') };
}

// A stream that locks what goes through it.
function lock({ cost, salt, key: owner }) {
  const once = crypto.generateKeyPairSync('x25519');
  const start = Buffer.concat([MAGIC, Buffer.from([cost]), Buffer.from(salt, 'base64'), rawOf(once.publicKey)]);
  const to = Buffer.from(owner, 'base64');
  if (start.length !== OPEN || to.length !== 32) throw new Error('The saved lock is damaged.');
  const { key, check } = keyOf(once.privateKey, to, start, to);
  const stream = Object.assign(inParts(PART, (data, n, last) => {
    const c = crypto.createCipheriv('aes-256-gcm', key, nonce(n, last));
    return Buffer.concat([c.update(data), c.final(), c.getAuthTag()]);
  }), { key }); // to read the file back without the password, as long as this stream is there
  stream.push(Buffer.concat([start, check]));
  return stream;
}

// The header of a locked file, or null for any other file.
function lockOf(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(HEAD);
    const size = fs.readSync(fd, head, 0, HEAD, 0);
    if (!head.subarray(0, MAGIC.length).equals(MAGIC)) return null;
    if (size < HEAD) throw problem(DAMAGED);
    return head;
  } finally { fs.closeSync(fd); }
}

// The streams that open a locked file, first the file itself. head: see lockOf().
let last = null; // the last key made, because it takes a second and an import needs it twice
function unlock(file, head, password) {
  if (Buffer.isBuffer(password)) return open(file, password); // the key of a file that was just written
  const start = head.subarray(0, OPEN);
  const cost = head[MAGIC.length];
  if (cost < 14 || cost > HIGHEST) throw problem(DAMAGED);
  const id = crypto.createHash('sha256').update(start).update(password.normalize('NFC')).digest('hex');
  if (!last || last.id !== id) {
    const { secret, open } = pairOf(password, start.subarray(MAGIC.length + 1, MAGIC.length + 17), cost);
    try { last = { id, ...keyOf(secret, start.subarray(-32), start, open) }; } catch { throw problem(DAMAGED); } // not a real public key
  }
  if (!crypto.timingSafeEqual(last.check, head.subarray(OPEN))) throw problem(WRONG);
  return open(file, last.key);
}
function open(file, key) {
  return [fs.createReadStream(file, { start: HEAD }), inParts(PART + TAG, (data, n, end) => {
    if (data.length < TAG) throw problem(DAMAGED);
    const d = crypto.createDecipheriv('aes-256-gcm', key, nonce(n, end), { authTagLength: TAG });
    d.setAuthTag(data.subarray(-TAG));
    try { return Buffer.concat([d.update(data.subarray(0, -TAG)), d.final()]); } catch { throw problem(DAMAGED); }
  })];
}

module.exports = { newLock, lock, lockOf, unlock, HEAD, PART, TAG };
