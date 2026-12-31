'use strict';
const { randomBytes, randomInt, createHash } = require('node:crypto');
const fail = (status, message) => { throw Object.assign(new Error(message), { status, public: true }); };
const token = () => randomBytes(32).toString('base64url');
const digits = n => String(randomInt(10 ** n)).padStart(n, '0');
const hash = key => createHash('sha256').update(String(key)).digest('base64url');
const HOURS = 3600, DAYS = 24 * HOURS;
const lifetime = 8 * HOURS;

function nicknameProblem(value) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value)) return 'Use a single line of text.';
  if ([...value.trim()].length > 40) return 'Use up to 40 characters.';
  return null;
}

// saved, save: the approved phones, to keep them for the next start. They hold no key, only what it is compared with.
// lifetime: in seconds, counted from the last use when it is longer than a day.
function pairing({ control = false, now = Date.now, notify = () => {}, lifetime: life = lifetime, saved = [], save = () => {} } = {}) {
  let invite, pending, asks = [], refusedUntil = 0;
  let devices = (Array.isArray(saved) ? saved : []).filter(d => d && /^\d{4}$/.test(d.id) && Number.isFinite(d.until) && Array.isArray(d.keys))
    .map(d => ({ id: d.id, name: String(d.name || 'Phone').slice(0, 40), computer: d.computer === true || undefined, control: d.control === true, until: d.until, seen: d.seen || 0, keys: d.keys.map(String), from: d.from ? String(d.from) : undefined,
      nickname: nicknameProblem(d.nickname) ? undefined : d.nickname.trim() || undefined,
      homes: (Array.isArray(d.homes) ? d.homes : []).filter(h => h && Number.isFinite(h.until) && typeof h.hash === 'string'), push: d.push?.endpoint && d.push.keys ? d.push : undefined }));
  const keep = () => save(devices.map(({ id, name, nickname, computer, control, until, seen, keys, from, homes, push }) => ({ id, name, nickname, computer, control, until, seen, keys, from, homes, push })));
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
  // from: the address on the network. The same phone can come twice, with its browser and with the icon on its home screen.
  // computer: another computer that passes on what its phones want, with the number that both screens show, see computers.js.
  function wait(name, from, { computer, number } = {}) {
    invite = null;
    const ids = new Set(active().map(d => d.id));
    let id;
    do { id = digits(4); } while (ids.has(id));
    pending = { key: token(), id, name, from, computer, number, until: now() + 120000 };
    notify(pending.id);
    return pending;
  }
  // Without a code. The computer asks, and only the answer there lets the phone in. Not more often than a person would, so
  // nobody on the network can keep the computer busy with it.
  function ask(name = 'Phone', from, more = {}) {
    active();
    if (pending) fail(429, more.computer ? 'Another question is open there. Answer it first.' : 'Your computer is asking about a phone already. Answer there first.');
    asks = asks.filter(t => t > now() - 600000);
    if (asks.length >= 3 || refusedUntil > now()) fail(403, more.computer ? 'It was asked too often there. Try again later.' : 'Type the number from your computer this time.');
    asks.push(now());
    return wait(name, from, more);
  }
  function request(code, name = 'Phone', from) {
    if (!invite || invite.until <= now()) fail(403, 'This code has run out. Use the new one.');
    // A new code comes with the next two minutes, not with the next wrong guess.
    if (invite.attempts <= 0) fail(403, 'Too many tries. Wait for the next number.');
    if (code !== invite.qr && code !== invite.pin) {
      invite.attempts--;
      fail(403, 'That is not the number. Try again.');
    }
    return wait(name, from);
  }
  function approve(id, role) {
    active();
    if (!pending || pending.id !== id || !(role === 'view' || (role === 'control' && control))) return false;
    const { name, from, key, computer } = pending;
    // The browser and the icon of one phone: the same address at the same time. An address goes on to another phone later, and
    // that one must not share the rights of the first.
    const same = from && devices.find(d => d.from === from && d.name === name && Boolean(d.computer) === Boolean(computer) && d.control === (role === 'control') && now() - d.seen < 600000);
    if (same) Object.assign(same, { until: now() + life * 1000, seen: now(), keys: [...same.keys, hash(key)].slice(-4) });
    else devices.push({ id, name, computer, from, control: role === 'control', until: now() + life * 1000, seen: now(), keys: [hash(key)] });
    pending = null;
    asks = [];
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
  // Keep the browser's name for matching the home screen icon. A nickname is only for display.
  function rename(id, value) {
    const device = active().find(d => d.id === id);
    if (!device || nicknameProblem(value)) return false;
    const name = value.trim();
    device.nickname = name && name !== device.name ? name : undefined;
    keep();
    return true;
  }
  function revoke(id) {
    if (id === 'all') { invite = pending = null; devices = []; keep(); return; }
    if (pending?.id === id) { pending = null; refusedUntil = now() + HOURS * 1000; }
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
  // from: where the phone is now.
  function auth(key, write = false, from) {
    const device = find(key);
    if (!device) fail(401, 'Connect this phone on the computer.');
    if (write && !device.control) fail(403, 'This phone can only see the dashboard.');
    device.seen = now();
    if (from) device.from = from;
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
  // An icon on the home screen starts without the browser's cookie. It gets a key that works once, within a week.
  function home(key) {
    const device = auth(key), once = token();
    // Each time the page loads it gets another one, and the icon may have been made from an earlier one.
    device.homes = [...(device.homes || []).slice(-9), { hash: hash(once), until: now() + 7 * DAYS * 1000 }];
    keep(); // the computer can start again before the icon is opened
    return once;
  }
  function resume(once) {
    const device = typeof once === 'string' && active().find(d => d.homes?.some(h => h.until > now() && h.hash === hash(once)));
    if (!device) fail(401, 'Connect this phone on the computer.');
    device.homes = device.homes.filter(h => h.hash !== hash(once));
    const key = token();
    device.keys = [...device.keys, hash(key)].slice(-4);
    keep();
    return key;
  }
  // Where this phone gets alerts while it isn't looking, or nothing.
  function subscribe(key, push) {
    auth(key).push = push || undefined;
    keep();
  }
  function unsubscribe(endpoint) {
    for (const d of devices) if (d.push?.endpoint === endpoint) d.push = undefined;
    keep();
  }
  return { issue, ask, subscribe, unsubscribe, listeners: () => active().filter(d => d.push).map(({ push, seen }) => ({ push, seen })), request, approve, access, revoke, remove, auth, renew, home, resume, lifetime: life,
    rename, devices: () => active().map(({ id, name, nickname, computer, control, until, seen }) => ({ id, name: nickname || name, computer: computer === true, control, until, seen })),
    open: () => Boolean(invite && invite.until > now()),
    pending() { active(); return pending ? pending.id : null; },
    pendingName() { active(); return pending ? pending.name : null; },
    question() { active(); return pending && { id: pending.id, name: pending.name, number: pending.number || pending.id, computer: pending.computer === true }; },
    waiting(key) { active(); return key && key === pending?.key ? pending.id : null; } };
}
module.exports = { pairing, fail, lifetime, nicknameProblem };
