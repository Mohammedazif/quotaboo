'use strict';
// Phone access: a small HTTPS server for phones on the same network, or anywhere with Tailscale. It is off until you turn it on. Turning it off is a
// pause: the phones you allowed connect again by themselves once it is on, until you remove them.
// What it answers is in web/, which is a copy from quotaboo-web. This file adds what the window needs: codes, questions and
// the setup of a new phone.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const { computers, welcome, split } = require('./web/computers.js');
const { guests } = require('./web/guests.js');
const { handler } = require('./web/handler.js');
const { pairing, nicknameProblem } = require('./web/pairing.js');
const push = require('./web/push.js');
const { fair, isTailscale } = require('./web/wifi.js');

const PORT = 4390; // the next two are for the setup of a new phone
const SETUP = 20 * 60e3; // how long a new phone can get the certificate
const REMEMBER = 30 * 24 * 3600; // seconds without use, after which a phone is forgotten
const LIMITS = { requestTimeout: 15000, headersTimeout: 10000, keepAliveTimeout: 5000, handshakeTimeout: 10000 };
const install = (linux, mac, win) => (process.platform === 'darwin' ? `brew install ${mac}` : process.platform === 'win32' ? `winget install ${win}` : `sudo apt install ${linux}`);

const MUX = process.platform === 'win32' ? 'psmux' : 'tmux'; // what shares a terminal

// The dark squares of a QR code, as the outline of one shape.
function squares(text) {
  const code = require('qrcode-generator')(0, 'M');
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  let shape = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (code.isDark(y, x)) shape += `M${x} ${y}h1v1h-1z`;
  return { size, shape };
}

// The other addresses of a home network, the closest first. Home networks have up to 254 devices.
const near = (host, port) => {
  const parts = host.split('.'), own = Number(parts.pop());
  return Array.from({ length: 254 }, (_, i) => i + 1).filter(n => n !== own).sort((a, b) => Math.abs(a - own) - Math.abs(b - own)).map(n => [...parts, n].join('.') + (port === PORT ? '' : `:${port}`));
};
const safe = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const kindOf = agent => (/Android/.test(agent) ? 'android' : 'apple');
// The one page that comes without HTTPS, because a new phone doesn't trust this computer yet. It holds nothing private.
// It asks `check` again and again. Only a phone that trusts the certificate gets an answer there: where to go on. So one scan
// is enough, and the code that connects the phone never travels unprotected. Without the certificate, `connect` goes on too:
// the browser warns then, and the number has to be typed.
const SETUP_STEPS = {
  apple: name => ({ stay: 'Stay in Safari.', last: 'Not trusted yet. Check step 2, then do step 3: Settings, General, About, Certificate Trust Settings.', pass: 'Safari then warns you. Tap <b>Show Details</b>, then <b>visit this website</b>.',
    list: [['Get the certificate', 'With it, this phone knows your computer. Tap <b>Allow</b> when Safari asks.'],
      ['Install it', 'Do this within 8 minutes, or the iPhone deletes the download. Open <b>Settings</b>, <b>General</b>, <b>VPN &amp; Device Management</b>, tap the profile, then <b>Install</b>.'],
      ['Turn on trust', `“Profile Installed” isn\'t the end: the iPhone doesn\'t tell you about this step. In <b>Settings</b>, open <b>General</b>, <b>About</b>, and at the very bottom <b>Certificate Trust Settings</b>. Turn on <b>${safe(name)}</b>.`]] }),
  android: () => ({ stay: 'Chrome works best.', last: 'Not trusted yet. Do step 2: search the settings for CA certificate.', pass: 'Chrome then warns you. Tap <b>Advanced</b>, then <b>Proceed</b>.',
    list: [['Get the certificate', 'With it, this phone knows your computer. If Chrome asks, choose to keep the file.'],
      ['Install it', 'Open <b>Settings</b> and search for <b>CA certificate</b>. Tap it, choose <b>Install anyway</b>, then pick <b>QuotaBoo.cer</b> in your downloads.']] }),
};
const setupPage = ({ name, check, nonce, kind }) => {
  const { stay, last, pass, list } = SETUP_STEPS[kind](name);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Set up QuotaBoo</title>
<style>:root{color-scheme:light dark;--bg:#f5f6fa;--card:#fff;--ink:#141922;--muted:#626c7f;--edge:#e5e8f0;--blue:#2859ec}@media(prefers-color-scheme:dark){:root{--bg:#101114;--card:#1c1e24;--ink:#f6f7fb;--muted:#a6aec0;--edge:#30343e}}
*{box-sizing:border-box}body{font:16px/1.45 -apple-system,system-ui,sans-serif;max-width:30em;margin:0 auto;padding:26px 18px 120px;background:var(--bg);color:var(--ink)}h1{font-size:28px;letter-spacing:-.6px;margin:0 0 4px}p{margin:0;color:var(--muted)}
ol{list-style:none;margin:20px 0 0;padding:0;display:grid;gap:12px;counter-reset:n}li{counter-increment:n;background:var(--card);border:1px solid var(--edge);border-radius:20px;padding:16px 16px 16px 58px;position:relative}li::before{content:counter(n);position:absolute;left:16px;top:15px;width:28px;height:28px;border-radius:50%;background:var(--blue);color:#fff;font-weight:700;font-size:15px;display:grid;place-items:center}
h2{font-size:17px;margin:2px 0 4px}li b{color:var(--ink)}a.go{display:block;margin-top:12px;padding:13px;border-radius:14px;background:var(--blue);color:#fff;text-align:center;text-decoration:none;font-weight:650}
.skip{margin-top:18px;font-size:15px}.skip a{color:var(--blue);font-weight:600}#state{position:fixed;left:0;right:0;bottom:0;padding:16px 18px calc(16px + env(safe-area-inset-bottom));background:var(--card);border-top:1px solid var(--edge);text-align:center;font-weight:600}#state.miss{background:#b45309;color:#fff}#state.done{background:#0b8a5e;color:#fff}#state a{color:#fff;display:block;margin-top:10px;padding:12px;border-radius:14px;background:#fff3;text-decoration:none}</style></head>
<body><h1>Set up this phone</h1><p>${list.length === 2 ? 'Two' : 'Three'} steps, only once. ${stay}</p><ol>
${list.map(([title, text], i) => `<li><h2>${title}</h2><p>${text}</p>${i ? '' : '<a class="go" href="QuotaBoo.cer">Download</a>'}</li>`).join('\n')}</ol>
<p class="skip"><a href="connect">Connect without the certificate</a><br>${pass} Only do this on your own network.</p>
<div id="state" role="status">Come back here after step ${list.length}. This page checks by itself.</div>
<script nonce="${nonce}">const state=document.getElementById('state');let done=false,left=false;
async function look(){if(done||document.hidden)return;try{const to=await(await fetch(${JSON.stringify(check)},{cache:'no-store'})).text();if(!to||done)return;done=true;state.className='done';state.textContent='All set. Opening QuotaBoo…';
const a=document.createElement('a');a.href=to;a.textContent='Open QuotaBoo';state.append(a);location.href=to;}catch{if(left&&!done&&state.className!=='miss'){state.className='miss';state.textContent=${JSON.stringify(last)};const a=document.createElement('a');a.href='connect';a.textContent='Connect without it';state.append(a);}}}
setInterval(look,2000);document.addEventListener('visibilitychange',()=>{if(document.hidden)left=true;else look();});look();</script></body></html>`;
};

// store: what is kept for the next start. changed: something in state() is different. asked: a phone wants to connect.
// alerts(at): the ones after that moment. send: how one goes out, for tests.
// projects(): folders to start a terminal in. shared: the shared terminals, to show them in the window. show(session): opens one here.
// refresh(): before Phone goes on, so a program that was just installed is found. mkcert(): where that program is.
function create({ createRemote, projects, findBin, shared = null, refresh = () => {}, mkcert = () => undefined, show = () => {}, changed = () => {}, asked = () => {}, ask, store = { get: () => undefined, set() {} }, wifi = require('./web/wifi.js'), port = PORT, alerts = () => [], send = push.send }) {
  let wanted = false; // the switch. The server can be away for a while, when the network is.
  // The ways to this computer: over the home network, and with Tailscale from anywhere. Each has its own address, certificate
  // and server. The phones, and what they may do, are the same for both.
  const doors = { home: null, away: null };
  let way = 'home'; // the one for a new phone, when both are open
  let greet = false; // Tailscale was turned on just now, so a phone comes next
  let pair = null, remote = null, problem = null, awayProblem = null;
  let agreed = false, checking = false, checked = 0, misses = 0; // whether this is a network you turned it on in
  let step = 'connect'; // or 'prepare' for a phone that doesn't trust this computer yet, or 'done'
  let calm = false; // you cancelled, so the page stays with the list although nothing is connected yet
  let invite = null, setup = null;
  let choice = store.get('phoneAddress') || null; // the address you picked, if there are several
  let watcher = null, guard = null;
  let open = []; // the shared terminals, read while the window is open

  async function count() {
    if (!shared?.available) return;
    let now = [];
    try { now = (await shared.list()).map(({ id, program, folder, session }) => ({ id, program, folder, session })); } catch { /* shown as none */ }
    if (JSON.stringify(now) !== JSON.stringify(open)) { open = now; changed(); }
  }

  // Alerts for phones that asked for them. One that is looking at QuotaBoo now shows them itself.
  let told = Date.now();
  const sender = () => {
    let who = store.get('phoneSender');
    if (!push.isSender(who)) store.set('phoneSender', who = push.sender());
    return who;
  };
  const deliver = async (to, message) => { if (await send(to, message, sender()) === 'gone') pair?.unsubscribe(to.endpoint); };
  function pass() {
    if (running()) others.check(Boolean(watcher) || pair.devices().some(d => !d.computer && Date.now() - d.seen < 20000)); // sooner while somebody looks
    let fresh = [];
    try { fresh = alerts(told).filter(a => a.at > told); } catch { /* next time */ }
    if (fresh.length) told = Math.max(...fresh.map(a => a.at));
    if (!remote || remote.locked()) { pair?.hush(Date.now()); visits?.ring(null); return; } // Privacy mode, and they don't come later either
    const loud = fresh.filter(a => !a.muted && Date.now() - a.at < 10 * 60e3).slice(-3).map(({ title, body, at }) => ({ title, body, at }));
    tell(loud.map(a => ({ ...a, of: '' })));
    visits?.ring(loud);
  }
  // had: the phones that got it already.
  function tell(loud, had = []) { for (const { push: to, seen } of pair?.listeners() || []) if (Date.now() - seen > 12000 && !had.includes(to.endpoint)) for (const a of loud) deliver(to, a); }

  const opened = () => [doors.home, doors.away].filter(d => d?.ready);
  const running = () => opened().length > 0;
  const door = () => (doors[way]?.ready ? doors[way] : opened()[0] || null);
  const tailscale = () => wifi.tailscale?.() || null;

  const rings = id => (pair ? pair.listening(id) : []); // the phones that get alerts straight from that computer
  // Other computers, for the same app on the phone, see web/computers.js. This one passes on what the phones want from them.
  const named = ip => (port === PORT ? ip : `${ip}:${port}`);
  const name = os.hostname();
  const others = computers({ name, saved: store.get('computers'), save: list => store.set('computers', list), changed: () => changed(),
    own: () => opened().map(d => named(d.host)),
    // Only on a network you turned Phone on in.
    nearby: () => { const host = doors.home?.ready && doors.home.host; return host ? near(host, port) : []; },
    // The other direction: the phones of that computer here. Its entry is found by its id, or by its name and address.
    back: { of: (own, host, mate) => pair?.devices().find(d => d.computer && (d.id === mate || d.own === own && (!d.from || d.from === host)))?.id,
      make: (...it) => pair.grant(...it), access: (id, role) => pair?.access(id, role), undo: key => pair?.remove(key), root: () => door()?.certificate.bytes.toString('base64') },
    alert: (from, a, straight) => tell([{ ...a, title: `${from}: ${a.title}` }], straight ? rings(a.of).map(l => l.push.endpoint) : []),
    // Phones go straight to the others while this one is off. They trust what this one signs.
    vouch: wifi.certify && { phones: id => (pair ? pair.passes(id) : []), rings, sender: list => push.slips(list.map(l => l.push.endpoint), sender()), root: () => door()?.certificate.bytes.toString('base64') || null, make: hosts => wifi.certify({ hosts, bin: mkcert(), dir: path.dirname(wifi.paths().cert) }) } });
  // And the phones of a main computer here, see web/guests.js.
  let visits = null;
  const cardOf = id => { const dir = path.dirname(wifi.paths().cert); return { cert: path.join(dir, `main-${id}.pem`), key: path.join(dir, `main-${id}-key.pem`) }; };
  let mains = new Set((store.get('phones') || []).filter(d => d?.computer).map(d => d.id));
  function saved(list) {
    store.set('phones', list);
    const now = new Set(list.filter(d => d.computer).map(d => d.id));
    visits?.clean([...mains].filter(id => !now.has(id)));
    mains = now;
    setImmediate(() => { visits?.sync(); others.share(); }); // after what is going on now
  }
  // Every address a phone can use, for the app it has already, also the one at home while this computer is elsewhere.
  const homes = () => [...new Set([doors.home?.host, ...(store.get('phoneHomes') || [])])].filter(Boolean).slice(0, 3);
  const ways = () => [...homes(), store.get('phoneAway')].filter(Boolean).map(host => `https://${host}:${port}`);
  // Away in both directions: what this one may do there, and what that one may do here.
  function drop(id) {
    const c = pair && list(pair.devices()).find(c => c.id === id);
    if (!c) return;
    others.remove(id);
    if (c.here) pair.revoke(c.here.id);
  }
  const first = () => (pair.devices().length ? 'done' : store.get('phoneTrusted') ? 'connect' : 'prepare');

  function closeSetup() {
    if (!setup) return;
    clearTimeout(setup.timer);
    setup.server.close();
    setup.server.closeAllConnections();
    setup = null;
  }
  // back: where the page leads when it is done, for a phone that is connected already.
  function openSetup(back = null, to = door()) {
    closeSetup();
    const secret = crypto.randomBytes(12).toString('base64url');
    const at = `/${secret}/`;
    const mine = { door: to, url: null, qr: null, secret, back, from: null, kind: null, trusted: false, seen: false, loaded: false, refused: null }; // how far the phone is
    const { bytes, name } = to.certificate;
    mine.server = http.createServer(LIMITS, (req, res) => {
      const send = (type, body, more = {}) => { res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...more }); res.end(body); };
      const reached = what => { if (!mine[what]) { mine[what] = true; changed(); } };
      // The code is for the first phone that opens this page. Its address isn't secret, because it comes without HTTPS, so
      // somebody else who saw it gets on without the code.
      const { remoteAddress } = req.socket;
      if (req.method === 'GET' && req.url === at) mine.from ??= remoteAddress;
      const first = remoteAddress === mine.from;
      if (req.method === 'GET' && req.url === at) {
        if (first) mine.kind = kindOf(req.headers['user-agent']);
        if (first) reached('seen');
        const nonce = crypto.randomBytes(16).toString('base64');
        send('text/html; charset=utf-8', setupPage({ name, check: `${to.checkAt}/${secret}`, nonce, kind: kindOf(req.headers['user-agent']) }), { 'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src ${to.checkAt}` });
      } else if (req.method === 'GET' && req.url === `${at}QuotaBoo.cer`) { if (first) reached('loaded'); send('application/x-x509-ca-cert', bytes); }
      else if (req.method === 'GET' && req.url === `${at}connect`) {
        res.writeHead(302, { Location: mine.back || `${to.origin}/`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        res.end();
        if (first && step === 'prepare') { step = mine.back ? 'done' : 'connect'; look(); changed(); }
      }
      else { res.writeHead(404); res.end(); }
    });
    fair(mine.server, { all: 20, each: 8 });
    mine.ready = new Promise(ok => { mine.told = ok; });
    mine.server.on('error', e => {
      if (setup !== mine) return;
      if (e.code === 'EADDRINUSE' && !mine.any) { mine.any = true; mine.server.listen(0, to.host); return; } // any free one then
      closeSetup();
      problem = { text: `The setup page could not start: ${e.message}` };
      if (step === 'prepare') step = 'connect';
      mine.told(null);
      look();
      changed();
    });
    mine.server.on('listening', () => {
      if (setup !== mine) return;
      mine.url = `http://${to.host}:${mine.server.address().port}${at}`;
      mine.qr = squares(mine.url);
      mine.told(mine.url);
      changed();
    });
    mine.server.listen(port + 1, to.host);
    mine.timer = setTimeout(() => { if (setup === mine) { closeSetup(); if (step === 'prepare') step = pair?.devices().length ? 'done' : 'connect'; look(); changed(); } }, SETUP);
    mine.timer.unref?.();
    setup = mine;
    return mine.ready;
  }

  // Has a certificate of its own, new at every start. You can wave Safari's warning away for the one of the app, but not here,
  // so an answer means that the phone really trusts this computer.
  function openChecker(to, files) {
    const mine = https.createServer({ ...LIMITS, cert: fs.readFileSync(files.cert), key: fs.readFileSync(files.key), minVersion: 'TLSv1.2' }, (req, res) => {
      const asks = setup?.url && setup.door === to && req.url === `/${setup.secret}` ? setup : null;
      res.writeHead(200, { ...(asks ? { 'Access-Control-Allow-Origin': new URL(asks.url).origin } : {}), 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' });
      if (!asks) { res.end('ok'); return; }
      if (asks.from !== req.socket.remoteAddress) { res.end(`${to.origin}/`); return; } // not the phone that is being set up
      asks.trusted = true;
      store.set('phoneTrusted', true);
      if (asks.back) step = 'done';
      else if (!pair.pending()) { step = 'connect'; if (!(invite?.door === to && pair.open())) newInvite(to); }
      res.end(asks.back || invite?.url || '');
      look();
      changed();
    });
    fair(mine, { all: 20, each: 8 });
    // A phone that has the certificate and still hangs up here doesn't trust it yet. That is the step people miss.
    mine.on('tlsClientError', e => {
      if (setup?.door !== to || !setup.loaded) return;
      const why = /ALERT_(\w+)/.exec(e.code)?.[1].replace(/_/g, ' ').toLowerCase() || 'hung up';
      if (setup.refused !== why) { setup.refused = why; changed(); }
    });
    mine.on('error', () => { if (to.checker === mine) to.checker = null; }); // the setup works without it, with a button
    mine.listen(port + 2, to.host);
    to.checker = mine;
  }

  function newInvite(to = door()) {
    const { qr, pin, until } = pair.issue();
    const url = `${to.origin}/#pair=${qr}`;
    invite = { door: to, url, qr: squares(url), pin: `${pin.slice(0, 3)} ${pin.slice(3)}`, until };
  }
  const here = ({ which, host }) => { try { return which === 'away' ? tailscale()?.ip === host : wifi.addresses().some(a => a.ip === host); } catch { return true; /* it can't be read now */ } };
  // Keeps up with the time: codes run out, and the network comes and goes, like when the computer sleeps.
  function look() {
    if (doors.away?.ready && !here(doors.away)) shut('away');
    if (doors.home?.ready && !here(doors.home)) { shut('home'); startHome(); }
    const to = door();
    if (!to) return;
    if (step === 'done' && !calm && !pair.devices().length) step = 'connect';
    if (step === 'prepare' && !setup?.back && setup?.door !== to) openSetup(null, to);
    if (step === 'connect' && !pair.pending() && watcher && !(invite?.door === to && pair.open())) newInvite(to);
  }

  // Gives up when only you can change it. Without a network it stays on and tries again. Phones with Tailscale keep theirs.
  function fail(what) {
    if (doors.away) problem = { ...what, again: true };
    else { wanted = false; store.set('phoneOn', false); problem = what; }
    changed();
  }
  // Each network has to be allowed once, by turning Phone on there. So it doesn't go on by itself in a café.
  const allowedHere = id => Boolean(id) && (store.get('phoneNetworks') || []).includes(id);
  function pause() {
    shut('home');
    if (!problem?.elsewhere) { problem = { elsewhere: true, text: 'This is another network, so Phone is paused. Turn it on here only if you trust this network.' }; changed(); }
  }
  function startHome() {
    if (doors.home || !wanted || checking || problem?.again) return;
    checking = true;
    const picked = choice;
    wifi.pick(choice || undefined).catch(() => ({ all: [] })).then(async at => ({ at, id: at.ip && wifi.network ? await wifi.network(at.ip).catch(() => null) : null })).then(({ at, id }) => {
      checking = false;
      if (doors.home || !wanted) return;
      if (choice !== picked) { startHome(); return; } // you picked another one meanwhile
      if (!at.ip || !wifi.network) { openHome(at); return; } // it says what is wrong
      if (agreed || !store.get('phoneNetworks')) { if (id) store.set('phoneNetworks', [...new Set([...(store.get('phoneNetworks') || []), id])].slice(-20)); }
      else if (!allowedHere(id)) { pause(); return; }
      agreed = false;
      misses = id ? 0 : -1; // -1: it can't be told apart here, and you turned it on all the same
      openHome(at);
    });
  }
  // Tailscale's network is private wherever this computer is, so no other network pauses it. You turn it on for one address of
  // this computer. With another account that is another one, and then you are asked again.
  function startAway() {
    const card = tailscale();
    if (doors.away || !wanted || awayProblem || !card || store.get('phoneAway') !== card.ip) return;
    unlock('away', card.ip, what => { if (what.command) { fail(what); return; } awayProblem = what.text; changed(); });
  }
  const start = () => { startAway(); startHome(); };
  // The network can change while the address stays the same.
  function recheck() {
    if (!doors.home?.ready || !wifi.network || checking || Date.now() - checked < (process.platform === 'linux' ? 4000 : 30000)) return;
    checked = Date.now();
    checking = true;
    const mine = doors.home;
    wifi.network(mine.host).catch(() => null).then(id => {
      checking = false;
      if (doors.home !== mine) return;
      if (id ? allowedHere(id) : misses < 0 || ++misses < 3) { if (id) misses = 0; return; } // a router can be away for a moment
      pause();
    });
  }
  function openHome({ ip, all = [] }) {
    if (ip) unlock('home', ip, fail);
    else if (!all.length) { problem = { waiting: true, text: 'This computer isn\'t on a home network. Phone goes on by itself once it is.' }; changed(); }
    else fail({ text: 'This computer has several networks. Choose the one your phone is on.', choose: all.map(a => ({ ip: a.ip, name: a.name })) });
  }
  function unlock(which, host, failed) {
    const all = wifi.paths(), files = which === 'away' ? all.away : all;
    const mine = { which, host, origin: `https://${host}:${port}`, checkAt: `https://${host}:${port + 2}`, server: null, checker: null, certificate: null, ready: false };
    try {
      const bin = mkcert();
      mine.certificate = wifi.prepare({ host, cert: files.cert, key: files.key, bin });
      if (files.check) wifi.prepare({ host, ...files.check, fresh: true, bin });
    } catch (e) {
      failed(e.missing ? { text: 'One program is missing, for a safe connection. Run this in a terminal, then turn Phone on again.', command: install('mkcert', 'mkcert', 'FiloSottile.mkcert') }
        : { text: `The certificate could not be made: ${e.message}` });
      return;
    }
    if (which === 'home') problem = null;
    try {
      pair ??= pairing({ control: true, lifetime: REMEMBER, saved: store.get('phones'), save: saved,
        notify: () => { invite = null; if (step !== 'done') step = 'connect'; closeSetup(); asked(); changed(); } });
      remote ??= createRemote({ projects: projects() });
      visits ??= guests({ pair, remote, port, files: cardOf, hosts: () => opened().map(d => d.host), options: { ...LIMITS, requestTimeout: 90000 }, guard: s => fair(s, { all: 40, each: 16 }), send });
      const setupFor = async () => { step = 'prepare'; const url = await openSetup(`${mine.origin}/`, mine); asked(); changed(); if (!url) throw new Error('No setup'); return url; };
      const self = welcome({ name, leaf: crypto.createHash('sha256').update(new crypto.X509Certificate(fs.readFileSync(files.cert)).raw).digest(), root: mine.certificate.bytes, hosts: () => opened().map(d => named(d.host)) });
      const handle = handler({ origin: mine.origin, pair, remote, self, computers: others, guests: (id, body) => visits.tell(id, body), ways, drop, check: files.check ? mine.checkAt : null, setup: setupFor, alerts: { key: sender().public } });
      mine.server = https.createServer({ ...LIMITS, requestTimeout: 90000, cert: fs.readFileSync(files.cert), key: fs.readFileSync(files.key), minVersion: 'TLSv1.2' }, handle);
    } catch (e) { forget(); failed({ text: `Phone access could not start: ${e.message}` }); return; }
    doors[which] = mine;
    fair(mine.server, { all: 40, each: 16 });
    mine.server.on('error', e => {
      if (doors[which] !== mine) return;
      shut(which);
      failed({ text: e.code === 'EADDRINUSE' ? `Port ${port} is already in use. If QuotaBoo Remote runs in a terminal, stop it there with "quit" first.` : `Phone access could not start: ${e.message}` });
    });
    mine.server.listen(port, host, () => {
      if (doors[which] !== mine) return;
      const alone = !running();
      mine.ready = true;
      if (files.check) openChecker(mine, files.check);
      if (which === 'home') store.set('phoneHomes', homes());
      visits.sync();
      if (which === 'away' && greet) { greet = false; closeSetup(); step = store.get('phoneTrusted') ? 'connect' : 'prepare'; }
      else if (alone) step = first();
      look();
      changed();
    });
    changed();
  }
  const forget = () => { if (!doors.home && !doors.away) { visits?.stop(); pair = remote = invite = visits = null; } else visits?.sync(); };
  function shut(which) {
    const mine = doors[which];
    if (!mine) return;
    doors[which] = null;
    if (setup?.door === mine) { if (setup.back && step === 'prepare') step = 'done'; closeSetup(); }
    if (invite?.door === mine) invite = null;
    for (const s of [mine.server, mine.checker]) if (s) { s.close(); s.closeAllConnections(); }
    forget();
  }
  function close() { shut('home'); shut('away'); }
  // For now only: the phones, and that it was on, stay known for the next start.
  function stop() { clearInterval(guard); guard = null; others.stop(); close(); }
  function begin() {
    refresh();
    wanted = true;
    problem = awayProblem = null;
    if (!guard) { guard = setInterval(() => { const { home, away } = doors; start(); look(); recheck(); if (doors.home !== home || doors.away !== away) changed(); pass(); }, 5000); guard.unref?.(); } // with the window closed too
    start();
  }

  const entry = d => ({ id: d.id, name: d.name, control: d.control, away: isTailscale(d.from), active: Date.now() - d.seen < 20000, visited: Date.now() - (d.visited || 0) < 20000, seen: Math.floor(d.seen / 60000) * 60000 });
  const cards = () => { try { return wifi.addresses().map(({ ip, name }) => ({ ip, name })); } catch { return []; } };
  // Each computer once. This one can use it, or it can use this one, or both. here: what it may do here. They are two
  // permissions, and only shown together when its address and its name both fit.
  function list(devices) {
    const left = devices.filter(d => d.computer), all = others.list(), mates = all.map(c => c.mate);
    return [...all.map(({ id, name, own, hosts, on: there, gone, control, mate, giving, note }) => {
      const known = left.findIndex(d => d.id === mate);
      const at = known >= 0 ? known : left.findIndex(d => !mates.includes(d.id) && d.own === own && (!d.from || hosts.some(h => split(h).host === d.from)));
      return { id, name, on: there, gone, control, giving, note, here: at < 0 ? null : entry(left.splice(at, 1)[0]) };
    }), ...left.map(d => ({ id: null, name: d.name, here: entry(d) }))];
  }
  const allow = (id, role) => { if (pair?.approve(String(id), role)) { step = 'done'; calm = false; invite = null; } };
  const actions = {
    start: ({ ip }) => { if (typeof ip === 'string') { choice = ip; store.set('phoneAddress', ip); if (doors.home && doors.home.host !== ip) shut('home'); } store.set('phoneOn', true); agreed = true; begin(); },
    stop: () => { wanted = false; store.set('phoneOn', false); stop(); problem = awayProblem = null; },
    prepare: () => { if (running()) { step = 'prepare'; invite = null; openSetup(); } },
    connect: ({ to }) => { if (running()) { if (Object.hasOwn(doors, to)) way = to; if (doors.home?.ready) problem = null; closeSetup(); step = 'connect'; invite = null; newInvite(); } },
    way: ({ to }) => { if (Object.hasOwn(doors, to)) way = to; }, // look() then makes the code for that one
    away: ({ on }) => {
      const card = tailscale();
      if (on === true && !card) return;
      shut('away');
      store.set('phoneAway', on === true ? card.ip : null);
      awayProblem = null;
      // A phone that is connected already learns this address by itself, see web/public/app.js.
      greet = on === true && !pair?.devices().some(d => !d.computer);
      way = greet ? 'away' : 'home';
      if (on === true) startAway();
      if (!greet && step !== 'done' && pair?.devices().length && !pair.pending()) { closeSetup(); step = 'done'; }
    },
    done: () => { if (running()) { closeSetup(); step = 'done'; calm = !pair.devices().length; invite = null; } },
    control: ({ id }) => allow(id, 'control'),
    view: ({ id }) => allow(id, 'view'),
    same: ({ id, as }) => { if (pair?.same(String(id), String(as))) { step = 'done'; invite = null; } }, // the phone that asks was allowed before
    combine: ({ id, other }) => pair?.combine(String(id), String(other)),
    apart: ({ id, other }) => store.set('phonesApart', [...(store.get('phonesApart') || []), [id, other].join()].slice(-50)),
    access: ({ id, role }) => pair?.access(String(id), role),
    rename: async ({ id }) => {
      const current = pair;
      const device = current?.devices().find(d => d.id === id);
      if (!device || !ask) return;
      const value = await ask({ kind: 'input', title: device.computer ? 'Rename computer' : 'Rename phone', value: device.name,
        text: 'This name appears only in QuotaBoo. Clear the field to restore the original name.' }, nicknameProblem);
      if (pair === current && value !== undefined && current.rename(id, value)) changed();
    },
    remove: ({ id }) => pair?.revoke(String(id)),
    // Another computer for the same app on the phone.
    find: () => { if (running()) others.search(); },
    join: ({ at }) => { if (running()) others.join(String(at)); },
    address: async () => {
      if (!running() || !ask) return;
      const at = await ask({ kind: 'input', title: 'Address of the other computer', hint: '192.168.1.20', text: 'Open Phone there. Its address is at the bottom of that page.' }, v => (split(v.trim()) ? null : 'It looks like 192.168.1.20.'));
      if (at !== undefined && running()) others.join(at.trim());
    },
    agree: ({ both }) => others.agree(both === true),
    // What the phones of a computer in the list can do here, without adding it again from there.
    give: ({ id, device, role }) => { if (role === 'none') pair?.revoke(String(device)); else others.give(String(id), role); },
    leave: () => others.leave(),
    drop: ({ id, device }) => { if (id) others.remove(String(id)); if (device) pair?.revoke(String(device)); }, // in both directions
    call: async ({ id }) => {
      const c = others.list().find(c => c.id === id);
      if (!c || !ask) return;
      const value = await ask({ kind: 'input', title: 'Rename computer', value: c.name, text: 'This name appears here and on your phone. Clear the field to restore the original name.' }, nicknameProblem);
      if (value !== undefined) others.rename(id, value);
    },
    show: ({ id }) => { const t = open.find(x => x.id === id); if (t) show(t.session); },
    close: ({ id }) => { const t = open.find(x => x.id === id); if (t) shared.close(t, () => {}).catch(() => {}).then(count); },
  };

  return {
    // m comes from the window, never from a phone.
    act(m) {
      if (!m || typeof m !== 'object' || !Object.hasOwn(actions, m.do)) return;
      actions[m.do](m);
      look();
      changed();
    },
    // At the start of the app: on again, if you left it on.
    restore() { if (store.get('phoneOn') === true) begin(); },
    stop,
    on: () => wanted && (running() || !problem?.elsewhere),
    phones: () => (pair ? pair.devices().filter(d => !d.computer).length : 0),
    // Codes are only made while somebody can see them.
    watch(seen) {
      clearInterval(watcher);
      watcher = null;
      if (seen) { let n = 0; watcher = setInterval(() => { look(); if (++n % 3 === 0) count(); changed(); }, 1000); look(); count(); }
    },
    look,
    recheck, // like this one
    pass, // every few seconds by itself
    state() {
      const on = running();
      const waiting = on ? pair.pending() : null;
      const card = tailscale(), agreedTo = store.get('phoneAway') || null, devices = on ? pair.devices() : [];
      return {
        wanted, on, starting: !on && Boolean(doors.home || doors.away), step, origin: door()?.origin || '', waiting,
        // While phones with Tailscale can connect, the rest is only about the ones on the home network.
        problem: on && !doors.home && (problem?.elsewhere || problem?.waiting) ? { ...problem, text: problem.elsewhere ? 'This is another network, so phones can only connect with Tailscale. Turn Phone on here only if you trust this network.' : 'This computer isn\'t on a home network, so phones can only connect with Tailscale now.' } : problem,
        way: door()?.which || null, both: opened().length === 2,
        away: { found: Boolean(card), on: Boolean(doors.away?.ready), wanted: Boolean(agreedTo) && (!card || card.ip === agreedTo), moved: Boolean(card && agreedTo && card.ip !== agreedTo), problem: awayProblem }, waitingName: on ? pair.pendingName() : null, question: on ? pair.question() : null, trusted: store.get('phoneTrusted') === true,
        invite: on && step === 'connect' && !waiting && invite ? { qr: invite.qr, pin: invite.pin, until: invite.until } : null,
        opening: Boolean(setup?.trusted), // the phone goes on by itself
        setup: on && step === 'prepare' && setup ? { qr: setup.qr, url: setup.url, fingerprint: setup.door.certificate.fingerprint, name: setup.door.certificate.name, kind: setup.kind, seen: setup.seen, loaded: setup.loaded, refused: setup.refused } : null,
        phones: on ? devices.filter(d => !d.computer).map(entry) : [],
        twins: on && pair.twins(store.get('phonesApart') || []) || null, // two entries that can be one phone
        others: { list: list(devices), joining: others.joining(), looking: others.looking() },
        addresses: opened().map(d => ({ at: named(d.host), away: d.which === 'away' })),
        networks: doors.home?.ready ? cards() : [], // to pick another one
        terminals: shared?.available ?? findBin(MUX) ? { open: open.map(({ id, program, folder }) => ({ id, program, folder })) } : { no: `To use terminals on the phone, install ${MUX}. Then turn Phone off and on.`, command: install('tmux', 'tmux', 'marlocarlo.psmux') },
      };
    },
  };
}

const html = origin => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${origin}; img-src ${origin}; script-src ${origin}">
<link rel="stylesheet" href="${origin}/phone.css"></head><body><header></header><main></main><script src="${origin}/phone.js"></script></body></html>`;

module.exports = { create, html, squares };
