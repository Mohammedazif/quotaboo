'use strict';
// A phone's own way to this computer, for when its main computer is off. Usually the main one passes everything on, see
// computers.js. It also vouches for its phones here: it says which ones may come, by the hash of a key that each of them has for
// this computer only, and it gives this one a certificate that they trust already, because the main one signed it.
// So there is one more server for each main computer. It has no pages, and only answers the apps of those phones.
// Alerts come from the main one too. While it doesn't fetch them, this one sends its own, with passes it got for that.
const fs = require('node:fs');
const https = require('node:https');
const { X509Certificate, createPrivateKey, createHash } = require('node:crypto');
const { fail } = require('./pairing.js');
const { handler } = require('./handler.js');
const push = require('./push.js');

const SLOTS = 4; // main computers, each with a port of its own
const FIRST = 3; // after the usual port. The next two are for the setup of a phone.
const isOrigin = at => typeof at === 'string' && /^https:\/\/\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?$/.test(at);
const WAIT = 45000; // without a visit of the main computer, which comes every 20 to 25 seconds
const isPhone = p => p && typeof p.hash === 'string' && /^[\w-]{43}$/.test(p.hash) && isOrigin(p.at);

// pair: from pairing.js. files(id): where the certificate for the phones of that main computer is kept.
// hosts(): the addresses where this computer can be reached now. options: for the server. guard(server): limits its connections.
// send: from push.js, or another one for tests.
function guests({ pair, remote, files, hosts, port, options = {}, guard = s => s, log = () => {}, send = push.send, now = Date.now }) {
  const open = new Map(); // by computer and address
  let again = null, held = [];
  const born = now();
  function card(id) {
    try {
      const { cert, key } = files(id), pem = fs.readFileSync(cert), secret = fs.readFileSync(key);
      const leaf = new X509Certificate(pem);
      return leaf.checkPrivateKey(createPrivateKey(secret)) && Date.parse(leaf.validTo) - Date.now() > 30 * 864e5 ? { pem, secret, leaf } : null;
    } catch { return null; }
  }
  const portOf = slot => port + FIRST + slot;

  // What the main computer says, every time something about its phones changes. by: the certificate it signs with.
  // The answer is where its phones find this one, and the addresses that its certificate is missing.
  function alertsFor(r) {
    if (!r) return undefined;
    const { name, of, listeners, sender } = r;
    const list = (Array.isArray(listeners) ? listeners.slice(0, 60) : []).map(l => ({ push: push.valid(l?.push), of: (Array.isArray(l?.of) ? l.of : []).map(String).slice(0, 20) }));
    if (!push.isSlips(sender) || list.some(l => !l.push) || typeof name !== 'string' || typeof of !== 'string') fail(400, 'Invalid request.');
    return { name: name.slice(0, 80), of: of.slice(0, 40), listeners: list, sender: { public: sender.public, slips: sender.slips } };
  }
  function tell(id, { phones, by, cert, key, rings }) {
    if (!Array.isArray(phones) || phones.length > 60 || !phones.every(isPhone)) fail(400, 'Invalid request.');
    let root;
    try { root = new X509Certificate(Buffer.from(String(by || ''), 'base64')); } catch { fail(400, 'Invalid request.'); }
    const slot = pair.host(id, phones.map(p => ({ hash: p.hash, at: p.at, control: p.control === true })), SLOTS, alertsFor(rings));
    if (slot === null) fail(409, 'Too many main computers.');
    if (typeof cert === 'string' && typeof key === 'string') {
      let fits = false;
      try { const leaf = new X509Certificate(cert); fits = !leaf.ca && leaf.verify(root.publicKey) && leaf.checkPrivateKey(createPrivateKey(key)); } catch { /* not one */ }
      if (!fits) fail(400, 'Invalid certificate.');
      const to = files(id);
      for (const [file, text] of [[to.cert, cert], [to.key, key]]) { fs.writeFileSync(file, text, { mode: 0o600 }); fs.chmodSync(file, 0o600); }
    }
    const kept = card(id), known = kept?.leaf.verify(root.publicKey) ? kept.leaf : null, all = hosts();
    sync();
    return { at: all.filter(h => known?.checkIP(h)).map(h => `https://${h}:${portOf(slot)}`), all, need: all.filter(h => !known?.checkIP(h)) };
  }

  // Opens and closes the servers, so there is one exactly where a phone may come.
  function sync(end = false) {
    clearTimeout(again);
    again = null;
    const wanted = new Map();
    if (!end) for (const { id, slot } of pair.hosted()) {
      const c = card(id);
      if (c) for (const host of hosts()) if (c.leaf.checkIP(host)) wanted.set(`${id} ${host}`, { id, host, slot, ...c, mark: createHash('sha256').update(c.leaf.raw).digest('hex') });
    }
    for (const [at, one] of open) if (wanted.get(at)?.mark !== one.mark) { open.delete(at); one.server.close(); one.server.closeAllConnections(); }
    for (const [at, w] of wanted) {
      if (open.has(at)) continue;
      const server = https.createServer({ ...options, cert: w.pem, key: w.secret, minVersion: 'TLSv1.2' },
        handler({ origin: `https://${w.host}:${portOf(w.slot)}`, pair: pair.visitors(w.id), remote, visitors: true }));
      guard(server);
      server.on('error', e => { log(e); if (open.get(at)?.server !== server) return; open.delete(at); again ??= setTimeout(() => sync(), 5000).unref(); }); // the port can be taken for a moment
      open.set(at, { server, mark: w.mark });
      server.listen(portOf(w.slot), w.host);
    }
  }
  // Called every few seconds, with the new alerts. null: Privacy mode is on, so none go out and none come later.
  function ring(fresh = []) {
    const at = now();
    held = fresh ? [...held.filter(a => at - a.since < 600000), ...fresh.map(a => ({ title: a.title, body: a.body, at: a.at, since: at, done: new Set() }))] : [];
    if (!held.length) return;
    for (const { id, name, of, listeners, sender, heard = born } of pair.ringing()) for (const a of held) {
      if (a.done.has(id) || heard < a.since && at - heard < WAIT) continue;
      a.done.add(id);
      if (heard >= a.since) continue; // the main one has it
      pair.rang(id, a.at);
      for (const l of listeners) if (at - l.seen > 12000) // one that is looking shows it itself
        Promise.resolve(send(l.push, { title: `${name}: ${a.title}`, body: a.body, of }, sender)).then(r => { if (r === 'gone') pair.silence(id, l.push.endpoint); }, log);
    }
  }
  // The computer was removed: its certificate goes too.
  function clean(ids) { for (const id of ids) for (const file of Object.values(files(id))) fs.rmSync(file, { force: true }); }
  return { tell, sync, ring, clean, stop: () => sync(true), open: () => open.size };
}
module.exports = { guests, isOrigin };
