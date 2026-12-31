'use strict';
const { randomBytes, randomInt, createHash } = require('node:crypto');
const { isTailscale } = require('./wifi.js');
const fail = (status, message) => { throw Object.assign(new Error(message), { status, public: true }); };
const token = () => randomBytes(32).toString('base64url');
const digits = n => String(randomInt(10 ** n)).padStart(n, '0');
const hash = key => createHash('sha256').update(String(key)).digest('base64url');
const KEYS = 8; // of one phone: its browser and its icon, each on the home network and with Tailscale, and some old ones
const HOURS = 3600, DAYS = 24 * HOURS;
const lifetime = 8 * HOURS;

function nicknameProblem(value) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value)) return 'Use a single line of text.';
  if ([...value.trim()].length > 40) return 'Use up to 40 characters.';
  return null;
}

// Two entries that can be one phone: it came over the home network and with Tailscale, or from the same address. For a phone
// those are two apps that know nothing of each other. None of this proves it, so only you can say so, on the computer.
const alike = (a, b) => a !== b && !a.computer && !b.computer && a.name === b.name && (a.from === b.from || isTailscale(a.from) !== isTailscale(b.from));

// saved, save: the approved phones, to keep them for the next start. They hold no key, only what it is compared with.
// lifetime: in seconds, counted from the last use when it is longer than a day.
function pairing({ control = false, now = Date.now, notify = () => {}, lifetime: life = lifetime, saved = [], save = () => {} } = {}) {
  let invite, pending, asks = [], refusedUntil = 0;
  let quiet = 0; // when Privacy mode was last on
  const looked = new Map(); // when a phone was last here by itself, by the hash of its key
  let devices = (Array.isArray(saved) ? saved : []).filter(d => d && /^\d{4}$/.test(d.id) && Number.isFinite(d.until) && Array.isArray(d.keys))
    .map(d => ({ id: d.id, name: String(d.name || 'Phone').slice(0, 40), computer: d.computer === true || undefined, control: d.control === true, until: d.until, seen: d.seen || 0, keys: d.keys.map(String), from: d.from ? String(d.from) : undefined,
      nickname: nicknameProblem(d.nickname) ? undefined : d.nickname.trim() || undefined,
      ways: (Array.isArray(d.ways) ? d.ways : []).filter(w => w && [w.hash, w.of, w.at].every(x => typeof x === 'string')),
      passes: (Array.isArray(d.passes) ? d.passes : []).filter(p => p && [p.hash, p.of, p.at, p.to].every(x => typeof x === 'string')),
      guests: (Array.isArray(d.guests) ? d.guests : []).filter(g => g && [g.hash, g.at].every(x => typeof x === 'string')), slot: Number.isInteger(d.slot) ? d.slot : undefined,
      rings: Array.isArray(d.rings?.listeners) && d.rings.sender ? d.rings : undefined,
      homes: (Array.isArray(d.homes) ? d.homes : []).filter(h => h && Number.isFinite(h.until) && typeof h.hash === 'string'), push: d.push?.endpoint && d.push.keys ? d.push : undefined }));
  function keep() {
    for (const d of devices) for (const what of ['ways', 'passes']) d[what] = (d[what] || []).filter(w => d.keys.includes(w.of));
    save(devices.map(({ id, name, nickname, computer, control, until, seen, keys, ways, passes, guests, slot, rings, from, homes, push }) => ({ id, name, nickname, computer, control, until, seen, keys, ways, passes, guests, slot, rings, from, homes, push })));
  }
  const active = () => {
    const left = devices.filter(d => d.until > now());
    if (left.length !== devices.length) { devices = left; keep(); }
    if (pending?.until <= now()) pending = null;
    return devices;
  };
  const wayOf = (d, key) => d.ways?.find(w => w.hash === hash(key));
  const find = key => key ? active().find(d => d.keys.includes(hash(key)) || wayOf(d, key)) : undefined;
  function issue() {
    pending = null;
    invite = { qr: token(), pin: digits(6), until: now() + 120000, attempts: 5 };
    return { qr: invite.qr, pin: invite.pin, until: invite.until };
  }
  function unused() {
    const ids = new Set(active().map(d => d.id));
    let id;
    do { id = digits(4); } while (ids.has(id));
    return id;
  }
  // from: the address on the network. The same phone can come twice, with its browser and with the icon on its home screen.
  // computer: another computer that passes on what its phones want, with the number that both screens show, see computers.js.
  function wait(name, from, { computer, number } = {}) {
    invite = null;
    pending = { key: token(), id: unused(), name, from, computer, number, until: now() + 120000 };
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
    if (same) admit(same);
    else devices.push({ id, name, computer, from, control: role === 'control', until: now() + life * 1000, seen: now(), keys: [hash(key)] });
    answered();
    return true;
  }
  // Another computer gets a key without asking here, because you chose that yourself, see give() in computers.js. old: its entry,
  // if it has one. What that one can do stays as it is.
  function grant(name, from, control, old) {
    const key = token(), device = active().find(d => d.computer && d.id === old);
    if (device) device.keys = [...device.keys, hash(key)].slice(-KEYS);
    else devices.push({ id: unused(), name, computer: true, from, control: control === true, until: now() + life * 1000, seen: now(), keys: [hash(key)] });
    keep();
    return { id: device?.id || devices.at(-1).id, key };
  }
  const admit = device => Object.assign(device, { until: now() + life * 1000, seen: now(), keys: [...device.keys, hash(pending.key)].slice(-KEYS) });
  function answered() {
    pending = null;
    asks = [];
    keep();
  }
  // You say that the phone that asks is one you allowed before. It keeps its name and what it can do.
  function same(id, as) {
    const device = active().find(d => d.id === as);
    if (!device || pending?.id !== id || !alike(device, pending)) return false;
    admit(device);
    answered();
    return true;
  }
  // You say that two entries are one phone. What only one of them could do ends.
  function combine(id, other) {
    const [a, b] = [id, other].map(x => active().find(d => d.id === x));
    if (!a || !b || !alike(a, b)) return false;
    const [late, early] = a.seen < b.seen ? [b, a] : [a, b];
    Object.assign(a, { nickname: a.nickname || b.nickname, control: a.control && b.control, until: Math.max(a.until, b.until), seen: late.seen, from: late.from,
      keys: [...early.keys, ...late.keys].slice(-KEYS), homes: [...(early.homes || []), ...(late.homes || [])].slice(-10), ways: [...(early.ways || []), ...(late.ways || [])], passes: [...(early.passes || []), ...(late.passes || [])], push: late.push || early.push });
    devices = devices.filter(d => d !== b);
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
    const gone = wayOf(device, key)?.of || hash(key);
    device.keys = device.keys.filter(k => k !== gone);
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
  // This computer has two addresses for a phone: on the home network, and with Tailscale. The app on the phone belongs to the one
  // it was opened from, and a browser gives its cookie to no other. So it gets a key that it can show at the other one. That key
  // counts only for the app that asked for it, and only as long as that one is allowed. at: the address the app came from.
  function way(key, at) {
    const device = auth(key), once = token(), of = wayOf(device, key)?.of || hash(key);
    device.ways = [...(device.ways || []).filter(w => w.of !== of), { hash: hash(once), of, at }];
    keep();
    return once;
  }
  const fits = (key, at) => Boolean(key) && active().some(d => wayOf(d, key)?.at === at);
  const comesFrom = at => active().some(d => d.ways?.some(w => w.at === at));
  // The same for another computer, so the app can go straight there while this one is off, see guests.js. It is another key each
  // time, because that computer sees it. to: which computer.
  const appOf = (device, key) => wayOf(device, key)?.of || hash(key);
  function pass(key, at, to) {
    const device = auth(key), once = token(), of = appOf(device, key);
    device.passes = [...(device.passes || []).filter(p => p.of !== of || p.to !== to), { hash: hash(once), of, at, to }];
    keep();
    return once;
  }
  const passed = (key, to) => { const d = find(key); return Boolean(d?.passes?.some(p => p.to === to && p.of === appOf(d, key))); };
  const passes = to => active().filter(d => !d.computer).flatMap(d => (d.passes || []).filter(p => p.to === to).map(p => ({ hash: p.hash, at: p.at, control: d.control })));
  // Those of them that get alerts, so that computer can send its own while this one is off.
  const listening = to => active().filter(d => !d.computer && d.push && d.passes?.some(p => p.to === to)).map(d => ({ push: d.push, of: d.passes.filter(p => p.to === to).map(p => p.hash) }));
  // And the other side: the phones that a main computer vouches for here. They can never do more than that computer itself.
  // rings: how to send them alerts, see guests.js.
  function host(id, list, most, rings) {
    const device = active().find(d => d.id === id && d.computer);
    if (!device) return null;
    if (device.slot === undefined) {
      const taken = devices.map(d => d.slot), free = Array.from({ length: most }, (_, i) => i).find(i => !taken.includes(i));
      if (free === undefined) return null;
      device.slot = free;
    }
    Object.assign(device, { guests: list, rings });
    keep();
    return device.slot;
  }
  const hosted = () => active().filter(d => d.computer && d.slot !== undefined && d.guests?.length).map(({ id, slot }) => ({ id, slot }));
  // The main computers whose phones get alerts from here. heard: when it last asked for the alerts itself.
  const ringing = () => active().filter(d => d.computer && d.rings?.listeners.length).map(({ id, rings, heard }) => ({ id, heard, ...rings,
    listeners: rings.listeners.map(l => ({ ...l, seen: Math.max(0, ...l.of.map(h => looked.get(h) || 0)) })) }));
  const heard = (id, at) => { const d = devices.find(d => d.id === id); if (d) d.heard = at; };
  // The last alert that went out from here, so the main computer doesn't send it again. Or a phone that doesn't want them any more.
  const rang = (id, at) => { const d = devices.find(d => d.id === id); if (d && at) d.rang = Math.max(d.rang || 0, at); return d?.rang || 0; };
  const hush = at => { if (at) quiet = at; return quiet; }; // alerts from before that are never sent
  function silence(id, endpoint) {
    const d = devices.find(d => d.id === id);
    if (!d?.rings) return;
    d.rings = { ...d.rings, listeners: d.rings.listeners.filter(l => l.push.endpoint !== endpoint) };
    keep();
  }
  // Stands in for all of this at the server for the phones of one main computer.
  function visitors(id) {
    const main = () => active().find(d => d.id === id && d.computer);
    const guest = key => key && main()?.guests?.find(g => g.hash === hash(key));
    return { comesFrom: at => Boolean(main()?.guests?.some(g => g.at === at)), fits: (key, at) => guest(key)?.at === at,
      auth(key, write = false) {
        const g = guest(key);
        if (!g) fail(401, 'This phone isn\'t allowed here any more.');
        const allowed = main().control && g.control;
        if (write && !allowed) fail(403, 'This phone can only see the dashboard.');
        main().visited = now();
        looked.set(g.hash, now());
        return { control: allowed };
      },
      waiting: () => null, knows: () => true, renew: () => false };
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
    device.keys = [...device.keys, hash(key)].slice(-KEYS);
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
  return { issue, ask, subscribe, unsubscribe, listeners: () => active().filter(d => d.push).map(({ push, seen }) => ({ push, seen })), request, approve, grant, same, combine, access, revoke, remove, auth, renew, home, resume, way, fits, pass, passed, passes, listening, host, hosted, ringing, heard, rang, hush, silence, visitors, comesFrom, knows: key => Boolean(find(key)), lifetime: life,
    rename, devices: () => active().map(({ id, name, nickname, computer, control, until, seen, visited, from }) => ({ id, name: nickname || name, own: name, computer: computer === true, control, until, seen, visited, from })),
    // The first two entries that can be one phone, without the ones you said no to.
    twins(apart = []) {
      const list = active();
      for (const a of list) for (const b of list.slice(list.indexOf(a) + 1)) if (alike(a, b) && !apart.includes([a.id, b.id].join())) return [a.id, b.id];
      return null;
    },
    open: () => Boolean(invite && invite.until > now()),
    pending() { active(); return pending ? pending.id : null; },
    pendingName() { active(); return pending ? pending.name : null; },
    question() { active(); return pending && { id: pending.id, name: pending.name, number: pending.number || pending.id, computer: pending.computer === true,
      like: devices.filter(d => alike(d, pending)).sort((a, b) => b.seen - a.seen).slice(0, 2).map(d => ({ id: d.id, name: d.nickname || d.name, control: d.control })) }; },
    waiting(key) { active(); return key && key === pending?.key ? pending.id : null; } };
}
module.exports = { pairing, fail, lifetime, nicknameProblem };
