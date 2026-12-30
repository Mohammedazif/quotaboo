'use strict';
const { randomBytes, randomInt, createHash } = require('node:crypto');
const fail = (status, message) => { throw Object.assign(new Error(message), { status, public: true }); };
const token = () => randomBytes(32).toString('base64url');
const digits = n => String(randomInt(10 ** n)).padStart(n, '0');
const hash = key => createHash('sha256').update(String(key)).digest('base64url');
const HOURS = 3600, DAYS = 24 * HOURS;
const lifetime = 8 * HOURS;

// saved, save: the approved phones, to keep them for the next start. They hold no key, only what it is compared with.
// lifetime: in seconds, counted from the last use when it is longer than a day.
function pairing({ control = false, now = Date.now, notify = () => {}, lifetime: life = lifetime, saved = [], save = () => {} } = {}) {
  let invite, pending;
  let devices = (Array.isArray(saved) ? saved : []).filter(d => d && /^\d{4}$/.test(d.id) && Number.isFinite(d.until) && Array.isArray(d.keys))
    .map(d => ({ id: d.id, name: String(d.name || 'Phone').slice(0, 40), control: d.control === true, until: d.until, seen: d.seen || 0, keys: d.keys.map(String) }));
  const keep = () => save(devices.map(({ id, name, control, until, seen, keys }) => ({ id, name, control, until, seen, keys })));
  const active = () => {
    const left = devices.filter(d => d.until > now());
    if (left.length !== devices.length) { devices = left; keep(); }
    if (pending?.until <= now()) pending = null;
    return devices;
  };
  const find = key => key ? active().find(d => d.keys.includes(hash(key))) : undefined;
  function issue() {
    pending = null;
    invite = { qr: token(), pin: digits(6), until: now() + 120000, attempts: 5 };
    return { qr: invite.qr, pin: invite.pin, until: invite.until };
  }
  function request(code, name = 'Phone') {
    if (!invite || invite.until <= now()) fail(403, 'This code has run out. Use the new one on the laptop.');
    // A new code comes with the next two minutes, not with the next wrong guess.
    if (invite.attempts <= 0) fail(403, 'Too many wrong tries. Wait for the next code on the laptop.');
    if (code !== invite.qr && code !== invite.pin) {
      invite.attempts--;
      fail(403, 'That is not the number on the laptop. Try again.');
    }
    invite = null;
    const ids = new Set(active().map(d => d.id));
    let id;
    do { id = digits(4); } while (ids.has(id));
    pending = { key: token(), id, name, until: now() + 120000 };
    notify(pending.id);
    return pending;
  }
  function approve(id, role) {
    active();
    if (!pending || pending.id !== id || !(role === 'view' || (role === 'control' && control))) return false;
    devices.push({ id, name: pending.name, control: role === 'control', until: now() + life * 1000, seen: now(), keys: [hash(pending.key)] });
    pending = null;
    keep();
    return true;
  }
  function access(id, role) {
    const device = active().find(d => d.id === id);
    if (!device || !(role === 'view' || (role === 'control' && control))) return false;
    device.control = role === 'control';
    keep();
    return true;
  }
  function revoke(id) {
    if (id === 'all') { invite = pending = null; devices = []; keep(); return; }
    if (pending?.id === id) pending = null;
    if (devices.some(d => d.id === id)) { devices = devices.filter(d => d.id !== id); keep(); }
  }
  // One browser signs out. The same phone can have another key, for the icon on its home screen.
  function remove(key) {
    if (key && pending?.key === key) pending = null;
    const device = find(key);
    if (!device) return;
    device.keys = device.keys.filter(k => k !== hash(key));
    if (!device.keys.length) devices = devices.filter(d => d !== device);
    keep();
  }
  function auth(key, write = false) {
    const device = find(key);
    if (!device) fail(401, 'Connect this phone on the laptop.');
    if (write && !device.control) fail(403, 'This phone can only see the dashboard.');
    device.seen = now();
    return device;
  }
  // True when the phone's cookie should be renewed too, once a day at most.
  function renew(key) {
    const device = find(key);
    if (!device || life <= DAYS || device.until - now() > (life - DAYS) * 1000) return false;
    device.until = now() + life * 1000;
    keep();
    return true;
  }
  // An icon on the home screen starts without the browser's cookie. It gets a key that works once, within a day.
  function home(key) {
    const device = auth(key), once = token();
    // Each time the page loads it gets another one, and the icon may have been made from an earlier one.
    device.homes = [...(device.homes || []).slice(-4), { hash: hash(once), until: now() + DAYS * 1000 }];
    return once;
  }
  function resume(once) {
    const device = typeof once === 'string' && active().find(d => d.homes?.some(h => h.until > now() && h.hash === hash(once)));
    if (!device) fail(401, 'Connect this phone on the laptop.');
    device.homes = device.homes.filter(h => h.hash !== hash(once));
    const key = token();
    device.keys = [...device.keys, hash(key)].slice(-4);
    keep();
    return key;
  }
  return { issue, request, approve, access, revoke, remove, auth, renew, home, resume, lifetime: life,
    devices: () => active().map(({ id, name, control, until, seen }) => ({ id, name, control, until, seen })),
    open: () => Boolean(invite && invite.until > now()),
    pending() { active(); return pending ? pending.id : null; },
    pendingName() { active(); return pending ? pending.name : null; },
    waiting(key) { active(); return key && key === pending?.key ? pending.id : null; } };
}
module.exports = { pairing, fail, lifetime };
