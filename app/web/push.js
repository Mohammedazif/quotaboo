'use strict';
// Alerts for a phone that isn't looking. A phone only takes these from the service of its maker (Apple, Google, Mozilla or
// Microsoft), so they go over the internet. The text is encrypted for that one phone, and the service can't read it.
// Web Push: RFC 8291 for the text, RFC 8292 for who sends it.
const crypto = require('node:crypto');

const HOSTS = /^(?:web\.push\.apple\.com|[\w-]+\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[\w-]+(?:\.[\w-]+)*\.notify\.windows\.com)$/;
const bytes = s => Buffer.from(String(s), 'base64url');
const text = b => Buffer.from(b).toString('base64url');

// The address comes from the phone, so nothing else than these services is ever called.
function valid(sub) {
  try {
    const { endpoint, keys: { p256dh, auth } } = sub;
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.port || url.username || !HOSTS.test(url.hostname) || endpoint.length > 1024) return null;
    if (bytes(p256dh).length !== 65 || bytes(p256dh)[0] !== 4 || bytes(auth).length !== 16) return null;
    return { endpoint: url.href, keys: { p256dh: String(p256dh), auth: String(auth) } };
  } catch { return null; }
}

// Who sends. The phone only takes alerts from the sender it allowed, so this pair is made once and kept.
function sender() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  return { public: text(Buffer.concat([Buffer.from([4]), bytes(x), bytes(y)])), private: privateKey.export({ format: 'jwk' }) };
}
const isSender = s => Boolean(s && typeof s.public === 'string' && bytes(s.public).length === 65 && s.private?.d);

function encrypt(message, { p256dh, auth }, { salt = crypto.randomBytes(16), own } = {}) {
  const mine = crypto.createECDH('prime256v1');
  if (own) mine.setPrivateKey(own); else mine.generateKeys();
  const from = mine.getPublicKey(), to = bytes(p256dh);
  const derive = (key, seasoning, info, length) => Buffer.from(crypto.hkdfSync('sha256', key, seasoning, info, length));
  const shared = derive(mine.computeSecret(to), bytes(auth), Buffer.concat([Buffer.from('WebPush: info\0'), to, from]), 32);
  const cipher = crypto.createCipheriv('aes-128-gcm', derive(shared, salt, 'Content-Encoding: aes128gcm\0', 16), derive(shared, salt, 'Content-Encoding: nonce\0', 12));
  const size = Buffer.alloc(5);
  size.writeUInt32BE(4096);
  size[4] = from.length;
  return Buffer.concat([salt, size, from, cipher.update(message), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
}

function sign(origin, who, until) {
  const part = o => text(JSON.stringify(o));
  // The services want an address for complaints. This one is nobody's, so it says nothing about you.
  const head = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud: origin, exp: Math.floor(until / 1000), sub: 'mailto:alerts@example.com' });
  const key = crypto.createPrivateKey({ key: who.private, format: 'jwk' });
  return `${head}.${text(crypto.sign('sha256', Buffer.from(head), { key, dsaEncoding: 'ieee-p1363' }))}`;
}
// For another computer that sends alerts while this one is off, see guests.js: passes for the next 30 days instead of the key,
// so it can't go on longer than that. The services take one only in its last 24 hours, so there is one for every 20.
const HOUR = 3600e3, EACH = 20 * HOUR, COUNT = 36;
const slips = (endpoints, who, now = Date.now()) => ({ public: who.public,
  slips: Object.fromEntries([...new Set(endpoints.map(e => new URL(e).origin))].map(o => [o, Array.from({ length: COUNT }, (_, i) => sign(o, who, now + (i + 1) * EACH))])) });
const isSlips = s => Boolean(s && typeof s.public === 'string' && bytes(s.public).length === 65 && s.slips && typeof s.slips === 'object' && Object.keys(s.slips).length <= 8
  && Object.values(s.slips).every(l => Array.isArray(l) && l.length <= 60 && l.every(t => typeof t === 'string' && /^[\w-]{10,100}\.[\w-]{10,400}\.[\w-]{86}$/.test(t))));
// who: the sender, or what another computer got from it.
function pass(endpoint, who, now = Date.now()) {
  const { origin } = new URL(endpoint);
  const good = t => { const left = JSON.parse(bytes(t.split('.')[1])).exp * 1000 - now; return left > 120e3 && left < 23.9 * HOUR; };
  const t = who.slips ? Object.hasOwn(who.slips, origin) && who.slips[origin].find(good) : sign(origin, who, now + 12 * HOUR);
  if (!t) throw new Error('No pass for today');
  return `vapid t=${t}, k=${who.public}`;
}

// 'sent', 'gone' when the phone doesn't want them any more, or 'failed'.
async function send(sub, message, who, ask = fetch) {
  const { title, body, of } = message; // of: which computer, so a tap opens that one
  const cut = (s, n) => Array.from(String(s ?? '')).slice(0, n).join('');
  try {
    const r = await ask(sub.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), body: encrypt(JSON.stringify({ title: cut(title, 120), body: cut(body, 400), ...(typeof of === 'string' ? { of } : {}) }), sub.keys),
      headers: { Authorization: pass(sub.endpoint, who), TTL: '3600', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream' } });
    return r.ok ? 'sent' : r.status === 404 || r.status === 410 ? 'gone' : 'failed';
  } catch { return 'failed'; }
}

module.exports = { valid, sender, isSender, encrypt, pass, slips, isSlips, send };
