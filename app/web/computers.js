'use strict';
// Several computers in one phone app. The phone talks to one of them, the main one, and that passes on what is meant for
// another. For the other one, the main one is like a phone: it was allowed there, has its own rights there, and can be removed
// there. Each computer is known by the certificate it signs with, so its address can change and nobody else can take its place.
const { createHash, randomBytes, X509Certificate } = require('node:crypto');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const { fail } = require('./pairing.js');
const { isOrigin } = require('./guests.js');

const PORT = 4390;
const LIMIT = 8; // computers
const LARGEST = 8e6; // bytes of one answer
// What is passed on, and how long an answer may take. Pairing, alerts and signing out stay with the main computer.
const PASSED = { state: 8000, screen: 8000, input: 8000, scroll: 8000, show: 8000, close: 8000, tidy: 40000, create: 20000, account: 10000, chat: 10000, continue: 23000, search: 33000, files: 20000, file: 80000, transcribe: 55000 };

const hash = data => createHash('sha256').update(data).digest();
const random = () => randomBytes(32).toString('base64url');
const isRandom = s => typeof s === 'string' && /^[\w-]{43}$/.test(s);
const clean = (s, most = 40) => [...String(s ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim()].slice(0, most).join('');
const pause = ms => new Promise(done => setTimeout(done, ms).unref?.());
// An address, with a port when it isn't the usual one.
function split(at) {
  const m = /^([\d.]+)(?::(\d{1,5}))?$/.exec(at);
  const port = Number(m?.[2] || PORT);
  return m && net.isIPv4(m[1]) && port > 0 && port < 65536 ? { host: m[1], port } : null;
}
// The number that both computers show. It comes from the certificate that the main one saw and from one secret of each side.
// The first one promises its secret before it learns the other, so somebody in between can't make both numbers the same.
const numberOf = (leaf, first, second) => String(hash(['quotaboo computers 1', leaf.toString('base64url'), first, second].join('\n')).readUIntBE(0, 6) % 1e6).padStart(6, '0');

// ---- What a computer answers when another one wants to connect.
// leaf: the SHA-256 of its certificate. root: the certificate that signed it. hosts(): its addresses.
function welcome({ name, leaf, root, hosts, now = () => Date.now() }) {
  const open = new Map();
  return {
    hello: () => ({ name: clean(name), version: 1 }),
    about: () => ({ name: clean(name), root: root.toString('base64'), hosts: hosts() }),
    // Two steps: the promise, then the secret. The second one gives the number and the name to ask about.
    link(body, from) {
      for (const [ticket, t] of open) if (t.until <= now() || body.commit && t.from === from) open.delete(ticket);
      if (body.commit !== undefined) {
        if (!isRandom(body.commit) || open.size >= 8) fail(429, 'Try again in a moment.');
        const ticket = random(), nonce = random();
        open.set(ticket, { from, nonce, commit: body.commit, until: now() + 30000 });
        return { name: clean(name), nonce, ticket };
      }
      const t = open.get(body.ticket);
      open.delete(body.ticket);
      if (!t || t.from !== from || !isRandom(body.nonce) || hash(body.nonce).toString('base64url') !== t.commit) fail(403, 'That didn\'t work. Try again.');
      return { number: numberOf(leaf, body.nonce, t.nonce), name: clean(body.name) || 'Computer' };
    },
  };
}

// ---- Asking another computer.
// A connection to one that isn't known yet. Its certificate is read before anything is sent, and has to stay the same.
function meet(at, seen) {
  return new Promise((ok, no) => {
    const socket = tls.connect({ ...split(at), rejectUnauthorized: false, minVersion: 'TLSv1.2' });
    const give = e => { socket.destroy(); no(e); };
    socket.setTimeout(4000, () => give(new Error('No answer')));
    socket.once('error', give);
    socket.once('secureConnect', () => {
      const { raw } = socket.getPeerCertificate();
      if (!raw || seen.raw && !raw.equals(seen.raw)) { seen.other = true; give(new Error('Another certificate')); return; }
      seen.raw = raw;
      socket.setTimeout(0);
      socket.off('error', give);
      ok(socket);
    });
  });
}
// body: an object, or the bytes of a file. An error says whether the request had gone out already, because typing something
// into a terminal must not happen twice.
function send({ at, key = '', agent, socket }, route, body, { ms = 8000, called = 'file' } = {}) {
  const { host, port } = split(at), origin = new URL(`https://${host}:${port}`).origin;
  const file = Buffer.isBuffer(body), bytes = file ? body : Buffer.from(JSON.stringify(body));
  return new Promise((ok, no) => {
    let out = false;
    const req = https.request({ host, port, path: '/api/' + route, method: 'POST', ...(socket ? { createConnection: () => socket } : { agent }),
      headers: { Host: new URL(origin).host, Origin: origin, 'X-QuotaBoo': '1', 'Content-Type': file ? 'application/octet-stream' : 'application/json', 'Content-Length': bytes.length,
        ...(key ? { Cookie: '__Host-quota=' + key } : {}), ...(file ? { 'X-Name': encodeURIComponent(called) } : {}) } });
    const stop = why => req.destroy(new Error(why));
    const whole = setTimeout(stop, ms, 'No answer'), start = setTimeout(() => { if (!out) stop('Not reachable'); }, 2500);
    const end = () => { clearTimeout(whole); clearTimeout(start); };
    req.on('socket', s => { if (socket || s.authorized) out = true; else s.once('secureConnect', () => { out = true; }); });
    req.on('error', e => { end(); no(Object.assign(e, { out })); });
    req.on('response', res => {
      const parts = [];
      let size = 0;
      res.on('data', part => { if ((size += part.length) > LARGEST) stop('Too large'); else parts.push(part); });
      res.on('error', e => { end(); no(Object.assign(e, { out })); });
      res.on('end', () => {
        end();
        let value;
        try { value = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { /* not QuotaBoo */ }
        if (!value || typeof value !== 'object') { no(Object.assign(new Error('Not QuotaBoo'), { out })); return; }
        const cookie = /^__Host-quota=([\w-]{20,100});/.exec(res.headers['set-cookie']?.[0] || '')?.[1];
        ok({ status: res.statusCode, body: value, cookie, at: Date.parse(res.headers.date) || Date.now() });
      });
    });
    req.end(bytes);
  });
}
const knock = at => new Promise(done => {
  const s = net.connect(split(at));
  const say = yes => { s.destroy(); done(yes); };
  s.setTimeout(900, () => say(false)).once('error', () => say(false)).once('connect', () => say(true));
});
async function each(list, look, atOnce = 48) {
  const left = [...list];
  await Promise.all(Array.from({ length: Math.min(atOnce, left.length) }, async () => { while (left.length) await look(left.shift()).catch(() => {}); }));
}

// ---- The computers that this one passes on to.
// saved, save: what is kept for the next start. It has a key for each of them, so it belongs in a file only you can read.
// vouch: { phones(id), rings(id), sender(rings), root(), make(hosts) }, so phones can go straight to the others while this one is
// off, and get their alerts, see guests.js. nearby(): addresses to look at on the home network. own(): the addresses of this
// computer. alert(name, a, straight): a new alert there. straight: the phones in rings(a.of) got it from there already.
// back: { of(name, host, mate), make(name, host, control, old), access(id, control), undo(key), root() }, for the other direction:
// the phones of that computer here. It is a permission of its own, and only given by whoever sits here.
function computers({ name, saved = [], save = () => {}, changed = () => {}, nearby = () => [], own = () => [], alert = () => {}, vouch = null, back = null, now = () => Date.now() }) {
  const fits = c => c && typeof c.id === 'string' && typeof c.key === 'string' && typeof c.root === 'string' && Array.isArray(c.hosts) && c.hosts.length && c.hosts.every(split);
  // on: undefined until the first answer.
  const live = c => ({ id: c.id, name: clean(c.name) || 'Computer', nickname: clean(c.nickname) || undefined, hosts: c.hosts.slice(0, 5), root: c.root, key: c.key, control: c.control === true,
    direct: (Array.isArray(c.direct) ? c.direct : []).filter(isOrigin).slice(0, 4), mate: typeof c.mate === 'string' ? c.mate : undefined, giving: null, note: '', sent: null, shared: 0, sharing: false,
    on: undefined, gone: c.gone === true, needs: false, latest: null, heard: undefined, last: 0, asked: 0, sought: 0, wait: 30000, busy: false,
    agent: new https.Agent({ keepAlive: true, maxSockets: 8, minVersion: 'TLSv1.2', ca: `-----BEGIN CERTIFICATE-----\n${c.root.match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n` }) });
  let all = (Array.isArray(saved) ? saved : []).filter(fits).slice(0, LIMIT).map(live);
  let joining = null, looking = null;
  const keep = () => save(all.map(({ id, name, nickname, hosts, root, key, control, gone, direct, mate }) => ({ id, name, nickname, hosts, root, key, control, gone, direct, mate })));
  // Two with the same name get their address.
  const title = c => { const own = c.nickname || c.name; return all.some(o => o !== c && (o.nickname || o.name) === own) ? `${own} (${split(c.hosts[0]).host})` : own; };
  const find = id => all.find(c => c.id === id);
  const lasting = c => [c.gone, c.control, c.name].join(), status = c => [c.on, c.needs, lasting(c)].join();

  // The address that worked last comes first. If nobody answers there, the others are tried at the same time, and what was
  // asked goes to one of them only.
  async function reach(c, route, body, options) {
    const [first, ...rest] = c.hosts;
    let last;
    for (let list = [first], at; (at = list.shift());) {
      try {
        const r = await send({ at, key: c.key, agent: c.agent }, route, body, options);
        if (at !== c.hosts[0]) { c.hosts = [at, ...c.hosts.filter(h => h !== at)]; keep(); }
        return r;
      } catch (e) {
        last = e;
        if (e.out) break;
        if (at === first) list = (await Promise.all(rest.map(async h => await knock(h) && h))).filter(Boolean);
      }
    }
    throw last;
  }
  function learn(c, r) {
    const before = status(c), kept = lasting(c);
    c.on = true;
    c.wait = 30000;
    c.last = now();
    c.gone = r.status === 401;
    if (r.status === 200) {
      const b = r.body;
      if (typeof b.full === 'boolean') c.control = b.full;
      if (b.host) c.name = clean(b.host) || c.name;
      c.needs = Array.isArray(b.sessions) && b.sessions.some(s => s?.waiting);
      const loud = (Array.isArray(b.alerts) ? b.alerts : []).filter(a => a && !a.muted && Number.isFinite(a.at) && a.title).sort((a, z) => a.at - z.at);
      const newest = loud.at(-1);
      // Its own clock says how old an alert is.
      if (c.heard !== undefined) for (const a of loud.filter(a => a.at > Math.max(c.heard, b.quiet || 0) && r.at - a.at < 600000).slice(-3)) alert(title(c), { title: clean(a.title, 120), body: clean(a.body, 400), of: c.id }, a.at <= b.rang);
      if (!b.locked) c.heard = Math.max(c.heard ?? 0, newest?.at || 0);
      c.latest = newest ? { at: newest.at, title: clean(newest.title, 120), body: clean(newest.body, 400) } : null;
    }
    if (lasting(c) !== kept) keep();
    if (status(c) !== before) changed();
  }
  function off(c) {
    c.last = now();
    if (c.on === false) return;
    Object.assign(c, { on: false, needs: false });
    changed();
  }
  // Its other addresses, such as the one with Tailscale.
  async function about(c) {
    c.asked = now();
    const r = await reach(c, 'about', {});
    if (r.status !== 200 || !Array.isArray(r.body.hosts)) return;
    const hosts = [...new Set([c.hosts[0], ...r.body.hosts.filter(h => typeof h === 'string' && split(h)), ...c.hosts])].slice(0, 5);
    if (hosts.join() !== c.hosts.join()) { c.hosts = hosts; keep(); }
  }
  // Tells it which phones may come by themselves, after each change and every ten minutes. The certificate is only made for
  // addresses where it really answers, so it can't get one for somebody else's.
  async function share(c) {
    if (!vouch || c.gone || c.on === false || c.sharing) return;
    const wishes = () => [vouch.phones(c.id), vouch.rings?.(c.id) || [], title(c)];
    const [phones, listeners] = wishes(), want = JSON.stringify(wishes()), by = vouch.root();
    if (!by || c.sent === want && now() - c.shared < 600000) return;
    c.sharing = true;
    try {
      const said = { phones, by, ...(listeners.length ? { rings: { name: title(c), of: c.id, listeners, sender: vouch.sender(listeners) } } : {}) };
      let r = await reach(c, 'guests', said);
      const list = l => (Array.isArray(l) ? l : []).filter(h => typeof h === 'string' && net.isIPv4(h) && !own().some(o => split(o).host === h)).slice(0, 4);
      if (r.status === 200 && list(r.body.need).length) {
        const { port } = split(c.hosts[0]), there = [];
        for (const h of list(r.body.all)) if (await send({ at: port === PORT ? h : `${h}:${port}`, key: c.key, agent: c.agent }, 'about', {}, { ms: 4000 }).then(a => a.status === 200, () => false)) there.push(h);
        if (there.some(h => r.body.need.includes(h))) r = await reach(c, 'guests', { ...said, ...await vouch.make(there) });
      }
      const direct = (r.status === 200 && Array.isArray(r.body.at) ? r.body.at : []).filter(at => isOrigin(at) && list([new URL(at).hostname]).length).slice(0, 4);
      Object.assign(c, { sent: want, shared: now() }); // an older version doesn't know this, and isn't asked again soon
      if (direct.join() !== c.direct.join()) { c.direct = direct; keep(); changed(); }
    } finally { c.sharing = false; }
    if (JSON.stringify(wishes()) !== want) await share(c); // changed meanwhile
  }
  const shareAll = () => { for (const c of all) if (c.on) share(c).catch(() => {}); };
  // It can have a new address. Only the one with its certificate counts, and nothing is sent to any other.
  async function seek(c) {
    if (now() - c.sought < c.wait) return;
    c.sought = now();
    c.wait = Math.min(c.wait * 2, 30 * 60000);
    let there = null;
    await each(nearby().filter(at => !c.hosts.includes(at)), async at => {
      if (there || !await knock(at)) return;
      const r = await send({ at, key: c.key, agent: c.agent }, 'state', { view: true });
      there ??= at;
      if (there === at) { c.hosts = [at, ...c.hosts].slice(0, 5); keep(); learn(c, r); }
    });
  }
  async function look(c) {
    if (c.busy) return;
    c.busy = true;
    try {
      learn(c, await reach(c, 'state', { view: true }));
      if (!c.gone && now() - c.asked > 600000) await about(c);
      await share(c).catch(() => {}); // the rest works without it
    } catch { off(c); await seek(c).catch(() => {}); } finally { c.busy = false; }
  }
  // Called every few seconds. soon: somebody is looking.
  const check = soon => Promise.all(all.filter(c => !c.gone && now() - c.last >= (soon ? 9000 : 19000)).map(look));

  // ---- Adding one
  async function search() {
    const mine = looking = { busy: true, found: [] };
    changed();
    const known = new Set([...own(), ...all.flatMap(c => c.gone ? [] : c.hosts)]);
    await each(nearby().filter(at => !known.has(at)), async at => {
      if (looking !== mine || !await knock(at)) return;
      const r = await send({ at, socket: await meet(at, {}) }, 'hello', {}, { ms: 4000 });
      const old = r.status === 404 && r.body.error === 'Not found.';
      if (looking !== mine || r.status !== 200 && !old) return;
      mine.found.push({ at, name: old ? '' : clean(r.body.name) || 'Computer', old });
      changed();
    });
    mine.busy = false;
    changed();
  }
  async function join(at) {
    leave();
    looking = null;
    const mine = joining = { at, name: '', number: null, agreed: false, allowed: false, problem: null, key: '', seen: {} };
    const ask = async (route, body) => {
      const r = await send({ at, key: mine.key, socket: await meet(at, mine.seen) }, route, body);
      if (joining !== mine) throw new Error('Canceled');
      return r;
    };
    const wrong = text => { throw Object.assign(new Error(text), { say: text }); };
    changed();
    try {
      if (!split(at)) wrong('That isn\'t an address. It looks like 192.168.1.20.');
      if (own().includes(at)) wrong('That is this computer.');
      if (all.length >= LIMIT) wrong(`Up to ${LIMIT} computers fit. Remove one first.`);
      const secret = random();
      const first = await ask('link', { commit: hash(secret).toString('base64url') });
      if (first.status === 404) wrong('QuotaBoo is too old there. Update it first.');
      if (first.status !== 200 || !isRandom(first.body.nonce)) wrong(clean(first.body.error, 200) || 'That didn\'t work. Try again.');
      const second = await ask('link', { ticket: first.body.ticket, nonce: secret, name });
      if (second.status !== 200 || !second.cookie) wrong(clean(second.body.error, 200) || 'That didn\'t work. Try again.');
      Object.assign(mine, { key: second.cookie, name: clean(first.body.name) || 'Computer', number: numberOf(hash(mine.seen.raw), secret, first.body.nonce), until: now() + 150000 });
      changed();
      for (;;) {
        await pause(1000);
        // The network can be away for a moment while somebody walks over to the other computer.
        const r = await ask('state', { view: true }).catch(e => { if (joining !== mine || mine.seen.other || now() > mine.until) throw e; });
        if (!r) continue;
        if (r.status === 401) wrong('It wasn\'t allowed there.');
        if (r.status !== 200) wrong('That didn\'t work. Try again.');
        if (!r.body.waiting) { mine.control = r.body.full === true; break; }
      }
      const { status: ok, body: its } = await ask('about', {});
      const root = Buffer.from(String(its.root || ''), 'base64');
      if (ok !== 200 || !new X509Certificate(mine.seen.raw).verify(new X509Certificate(root).publicKey)) wrong('Its certificate doesn\'t fit. Try again.');
      Object.assign(mine, { root: root.toString('base64'), hosts: [...new Set([at, ...(Array.isArray(its.hosts) ? its.hosts : []).filter(h => typeof h === 'string' && split(h))])], allowed: true });
      finish(mine);
    } catch (e) {
      if (joining !== mine) return;
      mine.problem = e.say || 'No answer there. Is Phone turned on there, and QuotaBoo allowed in its firewall?';
      changed();
    }
  }
  // Both have to agree: the other computer by allowing this one, and you here that the numbers are the same.
  function finish(mine) {
    if (joining !== mine || !mine.allowed || !mine.agreed) { changed(); return; }
    const c = put(mine);
    mine.key = ''; // it belongs to that computer now
    look(c);
    const done = () => { if (joining === mine) { joining = null; changed(); } };
    if (mine.both && back) give(c.id, 'control').then(done); else done();
  }
  // Each computer is there once, also when it is added again.
  function put({ name, hosts, root, key, control, mate }) {
    const earlier = all.find(c => c.root === root);
    const c = live({ id: earlier?.id || randomBytes(6).toString('hex'), nickname: earlier?.nickname, mate: mate || earlier?.mate, name, hosts, root, key, control });
    if (earlier) earlier.agent.destroy();
    all = earlier ? all.map(x => (x === earlier ? c : x)) : [...all, c];
    keep();
    changed();
    return c;
  }
  // both: its phones can use this computer too.
  const agree = both => { if (joining?.number && !joining.problem) { Object.assign(joining, { agreed: true, both: both === true }); finish(joining); } };

  // ---- The other direction
  // That computer gets a key for this one. It goes over the connection that you compared the number for, so nobody else sees it.
  async function give(id, role) {
    const c = find(id);
    if (!c || c.gone || c.giving || !back || !['control', 'view'].includes(role)) return;
    const { host } = split(c.hosts[0]), old = back.of(c.name, host, c.mate), made = back.make(c.name, host, role === 'control', old);
    Object.assign(c, { giving: role, note: '' });
    changed();
    const r = await reach(c, 'back', { key: made.key, name, root: back.root(), hosts: own() }, { ms: 15000 }).catch(() => null);
    if (r?.status === 200) { c.mate = made.id; back.access(made.id, role); } else {
      back.undo(made.key);
      c.note = r?.status === 404 ? `Its phones can't use this computer yet. Update QuotaBoo on ${title(c)} first.`
        : r?.status === 403 ? `Its phones can't use this computer yet. ${title(c)} has to allow this one full access first.`
          : r?.status === 423 ? `Its phones can't use this computer yet. Privacy mode is on there.`
            : `Its phones can't use this computer yet. ${title(c)} doesn't reach it. Is QuotaBoo allowed in this computer's firewall?`;
    }
    c.giving = null;
    keep();
    changed();
  }
  // And there: a computer that may do everything here gives this one a key. It has to work before it counts. mate: its entry here.
  async function given(mate, b) {
    const wrong = () => fail(400, 'That didn\'t work. Try again.');
    const hosts = (Array.isArray(b.hosts) ? b.hosts : []).filter(h => typeof h === 'string' && split(h) && !own().includes(h)).slice(0, 5);
    if (!isRandom(b.key) || typeof b.root !== 'string' || !hosts.length || b.root === back?.root()) wrong();
    const root = Buffer.from(b.root, 'base64').toString('base64');
    try { new X509Certificate(Buffer.from(root, 'base64')); } catch { wrong(); }
    if (all.length >= LIMIT && !all.some(c => c.root === root)) fail(409, `Up to ${LIMIT} computers fit.`);
    const its = { name: clean(b.name) || 'Computer', hosts, root, key: b.key, control: false, mate }, test = live({ id: 'new', ...its });
    try {
      let r = null;
      for (const at of hosts) if ((r = await send({ at, key: test.key, agent: test.agent }, 'state', { view: true }, { ms: 4000 }).catch(() => null))) { its.hosts = [at, ...hosts.filter(h => h !== at)]; break; }
      if (r?.status !== 200 || r.body.waiting) fail(409, 'No answer from that computer.');
      its.control = r.body.full === true;
    } finally { test.agent.destroy(); }
    look(put(its));
    return {};
  }
  // Takes the question away there too.
  function leave() {
    const mine = joining;
    joining = looking = null;
    if (mine?.key) meet(mine.at, mine.seen).then(socket => send({ at: mine.at, key: mine.key, socket }, 'logout', {})).catch(() => {});
    changed();
  }
  function remove(id) {
    const c = find(id);
    if (!c) return;
    all = all.filter(x => x !== c);
    keep();
    changed();
    reach(c, 'logout', {}).catch(() => {}).then(() => c.agent.destroy());
  }
  function rename(id, value) {
    const c = find(id);
    if (!c) return;
    const own = clean(value);
    c.nickname = own && own !== c.name ? own : undefined;
    keep();
    changed();
    shareAll();
  }

  // ---- What a phone wants from one of them
  async function pass(id, route, body, called) {
    const c = find(id);
    if (!c || c.gone) fail(410, c ? `${title(c)} doesn't allow this any more. Add it again on your main computer.` : 'This computer was removed.');
    if (!Object.hasOwn(PASSED, route)) fail(404, 'Not found.');
    if (c.on === false) {
      if (now() - c.sought > 60000) c.wait = 0; // somebody is waiting for it
      if (now() - c.last > 2500) look(c);
      fail(503, `${title(c)} doesn't answer.`);
    }
    let r;
    try { r = await reach(c, route, body, { ms: PASSED[route], called }); } catch (e) {
      if (!e.out) off(c);
      fail(503, `No answer from ${title(c)}. Try again.`);
    }
    if (r.status === 401) { learn(c, r); fail(410, `${title(c)} doesn't allow this any more. Add it again on your main computer.`); }
    if (r.status !== 200) fail(r.status >= 400 && r.status < 500 ? r.status : 502, clean(r.body.error, 300) || 'That didn\'t work.');
    if (route === 'state') learn(c, r);
    return r.body;
  }

  return { pass, check, search, join, agree, give, given, leave, remove, rename, share: shareAll,
    direct: () => all.flatMap(c => (c.gone ? [] : c.direct)),
    has: id => Boolean(find(id)),
    // For the phone, and for the window.
    list: () => all.map(c => ({ id: c.id, name: title(c), own: c.name, hosts: c.hosts, direct: c.gone ? [] : c.direct, on: c.on !== false, gone: c.gone, control: c.control, needs: c.needs && c.on !== false, latest: c.latest, mate: c.mate, giving: c.giving, note: c.note })),
    joining: () => joining && { at: joining.at, name: joining.name, number: joining.number, agreed: joining.agreed, problem: joining.problem, known: Boolean(joining.name && split(joining.at) && back?.of(joining.name, split(joining.at).host)) },
    looking: () => looking && { busy: looking.busy, found: looking.found.filter(f => !own().includes(f.at)).map(f => ({ ...f, known: Boolean(back?.of(f.name, split(f.at).host)) })) },
    stop() { leave(); for (const c of all) { c.agent.destroy(); c.on = undefined; } } };
}

module.exports = { computers, welcome, split, numberOf, PASSED };
