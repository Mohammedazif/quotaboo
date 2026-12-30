'use strict';
const { randomBytes, randomInt } = require('node:crypto');
const fail = (status, message) => { throw Object.assign(new Error(message), { status, public: true }); };
const token = () => randomBytes(32).toString('base64url');
const digits = n => String(randomInt(10 ** n)).padStart(n, '0');
const lifetime = 8 * 3600;

function pairing({ control = false, now = Date.now, notify = () => {} } = {}) {
  let invite, pending;
  const devices = new Map();
  const active = () => {
    for (const [key, device] of devices) if (device.until <= now()) devices.delete(key);
    if (pending?.until <= now()) pending = null;
    return devices;
  };
  function issue() {
    pending = null;
    invite = { qr: token(), pin: digits(10), until: now() + 120000, attempts: 5 };
    return { qr: invite.qr, pin: invite.pin, until: invite.until };
  }
  function request(code) {
    if (!invite || invite.until <= now() || invite.attempts <= 0) fail(403, 'Ask for a fresh code on the laptop.');
    if (code !== invite.qr && code !== invite.pin) {
      invite.attempts--;
      fail(403, 'Check the pairing code or request a new one.');
    }
    invite = null;
    const ids = new Set([...active().values()].map(d => d.id));
    let id;
    do { id = digits(6); } while (ids.has(id));
    pending = { key: token(), id, until: now() + 120000 };
    notify(pending.id);
    return pending;
  }
  function approve(id, role) {
    active();
    if (!pending || pending.id !== id || !(role === 'view' || (role === 'control' && control))) return false;
    devices.set(pending.key, { id, control: role === 'control', until: now() + lifetime * 1000 });
    pending = null;
    return true;
  }
  function revoke(id) {
    if (id === 'all') { invite = pending = null; devices.clear(); return; }
    if (pending?.id === id) pending = null;
    for (const [key, d] of devices) if (d.id === id) devices.delete(key);
  }
  function remove(key) {
    devices.delete(key);
    if (pending?.key === key) pending = null;
  }
  function auth(key, write = false) {
    const device = active().get(key);
    if (!device) fail(401, 'Pair this device on the laptop.');
    if (write && !device.control) fail(403, 'This device has dashboard access only.');
    return device;
  }
  return { issue, request, approve, revoke, remove, auth, devices: () => [...active().values()],
    open: () => Boolean(invite && invite.until > now() && invite.attempts > 0),
    pending() { active(); return pending ? pending.id : null; },
    waiting(key) { active(); return key && key === pending?.key ? pending.id : null; } };
}
module.exports = { pairing, fail, lifetime };
