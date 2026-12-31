'use strict';
// Phone access: a small HTTPS server for phones on the same network. It is off until you turn it on. Turning it off is a
// pause: the phones you allowed connect again by themselves once it is on, until you remove them.
// What it answers is in web/, which is a copy from quotaboo-web. This file adds what the window needs: codes, questions and
// the setup of a new phone.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { handler } = require('./web/handler.js');
const { pairing, nicknameProblem } = require('./web/pairing.js');
const push = require('./web/push.js');
const { fair } = require('./web/wifi.js');

const PORT = 4390; // the next two are for the setup of a new phone
const SETUP = 20 * 60e3; // how long a new phone can get the certificate
const REMEMBER = 30 * 24 * 3600; // seconds without use, after which a phone is forgotten
const LIMITS = { requestTimeout: 15000, headersTimeout: 10000, keepAliveTimeout: 5000, handshakeTimeout: 10000 };
const install = (linux, mac, win) => (process.platform === 'darwin' ? `brew install ${mac}` : process.platform === 'win32' ? win && `winget install ${win}` : `sudo apt install ${linux}`);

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
function create({ createRemote, projects, findBin, shared = null, show = () => {}, changed = () => {}, asked = () => {}, ask, store = { get: () => undefined, set() {} }, wifi = require('./web/wifi.js'), port = PORT, alerts = () => [], send = push.send }) {
  let wanted = false; // the switch. The server can be away for a while, when the network is.
  let server = null, checker = null, pair = null, remote = null, origin = '', host = '', problem = null, starting = false;
  let agreed = false, checking = false, checked = 0, misses = 0; // whether this is a network you turned it on in
  let step = 'connect'; // or 'prepare' for a phone that doesn't trust this computer yet, or 'done'
  let invite = null, certificate = null, setup = null;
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
    let fresh = [];
    try { fresh = alerts(told).filter(a => a.at > told); } catch { /* next time */ }
    if (!fresh.length) return;
    told = Math.max(...fresh.map(a => a.at));
    if (!remote || remote.locked()) return; // Privacy mode, and they don't come later either
    const loud = fresh.filter(a => !a.muted && Date.now() - a.at < 10 * 60e3).slice(-3);
    for (const { push: to, seen } of pair?.listeners() || []) if (Date.now() - seen > 12000) for (const a of loud) deliver(to, a);
  }

  const checkAt = () => `https://${host}:${port + 2}`;
  const first = () => (pair.devices().length ? 'done' : store.get('phoneTrusted') ? 'connect' : 'prepare');

  function closeSetup() {
    if (!setup) return;
    clearTimeout(setup.timer);
    setup.server.close();
    setup.server.closeAllConnections();
    setup = null;
  }
  // back: where the page leads when it is done, for a phone that is connected already.
  function openSetup(back = null) {
    closeSetup();
    const secret = crypto.randomBytes(12).toString('base64url');
    const at = `/${secret}/`;
    const mine = { url: null, qr: null, secret, back, from: null, kind: null, trusted: false, seen: false, loaded: false, refused: null }; // how far the phone is
    const { bytes, name } = certificate;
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
        send('text/html; charset=utf-8', setupPage({ name, check: `${checkAt()}/${secret}`, nonce, kind: kindOf(req.headers['user-agent']) }), { 'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src ${checkAt()}` });
      } else if (req.method === 'GET' && req.url === `${at}QuotaBoo.cer`) { if (first) reached('loaded'); send('application/x-x509-ca-cert', bytes); }
      else if (req.method === 'GET' && req.url === `${at}connect`) {
        res.writeHead(302, { Location: mine.back || `${origin}/`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        res.end();
        if (first && step === 'prepare') { step = mine.back ? 'done' : 'connect'; look(); changed(); }
      }
      else { res.writeHead(404); res.end(); }
    });
    fair(mine.server, { all: 20, each: 8 });
    mine.ready = new Promise(ok => { mine.told = ok; });
    mine.server.on('error', e => {
      if (setup !== mine) return;
      if (e.code === 'EADDRINUSE' && !mine.any) { mine.any = true; mine.server.listen(0, host); return; } // any free one then
      closeSetup();
      problem = { text: `The setup page could not start: ${e.message}` };
      if (step === 'prepare') step = 'connect';
      mine.told(null);
      look();
      changed();
    });
    mine.server.on('listening', () => {
      if (setup !== mine) return;
      mine.url = `http://${host}:${mine.server.address().port}${at}`;
      mine.qr = squares(mine.url);
      mine.told(mine.url);
      changed();
    });
    mine.server.listen(port + 1, host);
    mine.timer = setTimeout(() => { if (setup === mine) { closeSetup(); if (step === 'prepare') step = pair?.devices().length ? 'done' : 'connect'; look(); changed(); } }, SETUP);
    mine.timer.unref?.();
    setup = mine;
    return mine.ready;
  }

  // Has a certificate of its own, new at every start. You can wave Safari's warning away for the one of the app, but not here,
  // so an answer means that the phone really trusts this computer.
  function openChecker(files) {
    const mine = https.createServer({ ...LIMITS, cert: fs.readFileSync(files.cert), key: fs.readFileSync(files.key), minVersion: 'TLSv1.2' }, (req, res) => {
      const asks = setup?.url && req.url === `/${setup.secret}` ? setup : null;
      res.writeHead(200, { ...(asks ? { 'Access-Control-Allow-Origin': new URL(asks.url).origin } : {}), 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' });
      if (!asks) { res.end('ok'); return; }
      if (asks.from !== req.socket.remoteAddress) { res.end(`${origin}/`); return; } // not the phone that is being set up
      asks.trusted = true;
      store.set('phoneTrusted', true);
      if (asks.back) step = 'done';
      else if (!pair.pending()) { step = 'connect'; if (!(invite && pair.open())) newInvite(); }
      res.end(asks.back || invite?.url || '');
      look();
      changed();
    });
    fair(mine, { all: 20, each: 8 });
    // A phone that has the certificate and still hangs up here doesn't trust it yet. That is the step people miss.
    mine.on('tlsClientError', e => {
      if (!setup?.loaded) return;
      const why = /ALERT_(\w+)/.exec(e.code)?.[1].replace(/_/g, ' ').toLowerCase() || 'hung up';
      if (setup.refused !== why) { setup.refused = why; changed(); }
    });
    mine.on('error', () => { if (checker === mine) checker = null; }); // the setup works without it, with a button
    mine.listen(port + 2, host);
    checker = mine;
  }

  function newInvite() {
    const { qr, pin, until } = pair.issue();
    const url = `${origin}/#pair=${qr}`;
    invite = { url, qr: squares(url), pin: `${pin.slice(0, 3)} ${pin.slice(3)}`, until };
  }
  const here = () => { try { return wifi.addresses().some(a => a.ip === host); } catch { return true; /* it can't be read now */ } };
  // Keeps up with the time: codes run out, and the network comes and goes, like when the computer sleeps.
  function look() {
    if (starting) return;
    if (server && !here()) { close(); start(); return; }
    if (!server) return;
    if (step === 'done' && !pair.devices().length) step = 'connect';
    if (step === 'connect' && !pair.pending() && watcher && !(invite && pair.open())) newInvite();
  }

  // Gives up when only you can change it. Without a network it stays on and tries again.
  function fail(what) { wanted = false; store.set('phoneOn', false); problem = what; changed(); }
  // Each network has to be allowed once, by turning Phone on there. So it doesn't go on by itself in a café.
  const allowedHere = id => Boolean(id) && (store.get('phoneNetworks') || []).includes(id);
  function pause() {
    close();
    if (!problem?.elsewhere) { problem = { elsewhere: true, text: 'This is another network, so Phone is paused. Turn it on here only if you trust this network.' }; changed(); }
  }
  function start() {
    if (server || !wanted || checking) return;
    if (!wifi.network) { serve(); return; }
    let at;
    try { at = wifi.address(choice || undefined); } catch { serve(); return; /* it says what is wrong */ }
    checking = true;
    wifi.network(at).catch(() => null).then(id => {
      checking = false;
      if (server || !wanted) return;
      if (agreed || !store.get('phoneNetworks')) { if (id) store.set('phoneNetworks', [...new Set([...(store.get('phoneNetworks') || []), id])].slice(-20)); }
      else if (!allowedHere(id)) { pause(); return; }
      agreed = false;
      misses = id ? 0 : -1; // -1: it can't be told apart here, and you turned it on all the same
      serve();
    });
  }
  // The network can change while the address stays the same.
  function recheck() {
    if (!server || !wifi.network || checking || Date.now() - checked < (process.platform === 'linux' ? 4000 : 30000)) return;
    checked = Date.now();
    checking = true;
    const mine = server;
    wifi.network(host).catch(() => null).then(id => {
      checking = false;
      if (server !== mine) return;
      if (id ? allowedHere(id) : misses < 0 || ++misses < 3) { if (id) misses = 0; return; } // a router can be away for a moment
      pause();
    });
  }
  function serve() {
    let files;
    try {
      host = wifi.address(choice || undefined);
      files = wifi.paths();
      certificate = wifi.prepare({ host, cert: files.cert, key: files.key });
      if (files.check) wifi.prepare({ host, ...files.check, fresh: true });
    } catch (e) {
      let all = [];
      try { all = wifi.addresses(); } catch { /* it says so itself */ }
      const picked = host;
      host = '';
      if (e.missing) fail({ text: 'One program is missing, for a safe connection. Run this in a terminal, then turn Phone on again.', command: install('mkcert', 'mkcert', 'FiloSottile.mkcert') });
      else if (!all.length) { problem = { waiting: true, text: 'This computer isn\'t on a home network. Phone goes on by itself once it is.' }; changed(); }
      else if (!all.some(a => a.ip === picked)) { choice = null; fail({ text: 'This computer has several networks. Choose the one your phone is on.', choose: all.map(a => ({ ip: a.ip, name: a.name })) }); }
      else fail({ text: `The certificate could not be made: ${e.message}` });
      return;
    }
    problem = null;
    origin = `https://${host}:${port}`;
    pair = pairing({ control: true, lifetime: REMEMBER, saved: store.get('phones'), save: list => store.set('phones', list),
      notify: () => { invite = null; if (step !== 'done') step = 'connect'; closeSetup(); asked(); changed(); } });
    try {
      const setupFor = async () => { step = 'prepare'; const url = await openSetup(`${origin}/`); asked(); changed(); if (!url) throw new Error('No setup'); return url; };
      remote = createRemote({ projects: projects() });
      const handle = handler({ origin, pair, remote, check: files.check ? checkAt() : null, setup: setupFor, alerts: { key: sender().public } });
      server = https.createServer({ ...LIMITS, requestTimeout: 90000, cert: fs.readFileSync(files.cert), key: fs.readFileSync(files.key), minVersion: 'TLSv1.2' }, handle);
    } catch (e) { server = null; pair = null; fail({ text: `Phone access could not start: ${e.message}` }); return; }
    const mine = server;
    starting = true;
    fair(mine, { all: 40, each: 16 });
    mine.on('error', e => {
      if (server !== mine) return;
      close();
      fail({ text: e.code === 'EADDRINUSE' ? `Port ${port} is already in use. If QuotaBoo Remote runs in a terminal, stop it there with "quit" first.` : `Phone access could not start: ${e.message}` });
    });
    mine.listen(port, host, () => {
      if (server !== mine) return;
      starting = false;
      if (files.check) openChecker(files.check);
      step = first();
      if (step === 'prepare') openSetup();
      look();
      changed();
    });
    changed();
  }
  function close() {
    closeSetup();
    for (const s of [server, checker]) if (s) { s.close(); s.closeAllConnections(); }
    server = checker = pair = remote = invite = null;
    starting = false;
    origin = host = '';
  }
  // For now only: the phones, and that it was on, stay known for the next start.
  function stop() { clearInterval(guard); guard = null; close(); }
  function begin() {
    wanted = true;
    problem = null;
    if (!guard) { guard = setInterval(() => { const was = server; if (!server) start(); else { look(); recheck(); } if (server !== was) changed(); pass(); }, 5000); guard.unref?.(); } // with the window closed too
    start();
  }

  const running = () => Boolean(server) && !starting;
  const allow = (id, role) => { if (pair?.approve(String(id), role)) { step = 'done'; invite = null; } };
  const actions = {
    start: ({ ip }) => { if (typeof ip === 'string') { choice = ip; store.set('phoneAddress', ip); } store.set('phoneOn', true); agreed = true; begin(); },
    stop: () => { wanted = false; store.set('phoneOn', false); stop(); problem = null; },
    prepare: () => { if (running()) { step = 'prepare'; invite = null; openSetup(); } },
    connect: () => { if (running()) { problem = null; closeSetup(); step = 'connect'; invite = null; newInvite(); } },
    done: () => { if (pair?.devices().length) { closeSetup(); step = 'done'; invite = null; } },
    control: ({ id }) => allow(id, 'control'),
    view: ({ id }) => allow(id, 'view'),
    access: ({ id, role }) => pair?.access(String(id), role),
    rename: async ({ id }) => {
      const current = pair;
      const device = current?.devices().find(d => d.id === id);
      if (!device || !ask) return;
      const value = await ask({ kind: 'input', title: 'Rename phone', value: device.name,
        text: 'This name appears only in QuotaBoo. Clear the field to restore the original name.' }, nicknameProblem);
      if (pair === current && value !== undefined && current.rename(id, value)) changed();
    },
    remove: ({ id }) => pair?.revoke(String(id)),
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
    on: () => wanted && !problem?.elsewhere,
    phones: () => (pair ? pair.devices().length : 0),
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
      return {
        wanted, on, starting, problem, step, origin, waiting, waitingName: on ? pair.pendingName() : null, trusted: store.get('phoneTrusted') === true,
        invite: on && step === 'connect' && !waiting && invite ? { qr: invite.qr, pin: invite.pin, until: invite.until } : null,
        opening: Boolean(setup?.trusted), // the phone goes on by itself
        setup: on && step === 'prepare' && setup ? { qr: setup.qr, url: setup.url, fingerprint: certificate.fingerprint, name: certificate.name, kind: setup.kind, seen: setup.seen, loaded: setup.loaded, refused: setup.refused } : null,
        phones: on ? pair.devices().map(d => ({ id: d.id, name: d.name, control: d.control, active: Date.now() - d.seen < 20000, seen: Math.floor(d.seen / 60000) * 60000 })) : [],
        terminals: process.platform === 'win32' ? { no: 'Terminals can\'t be shared on Windows.' } : findBin('tmux') ? { open: open.map(({ id, program, folder }) => ({ id, program, folder })) } : { no: 'To use terminals on the phone, install tmux, then turn phone access off and on.', command: install('tmux', 'tmux') },
      };
    },
  };
}

const html = origin => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${origin}; img-src ${origin}; script-src ${origin}">
<link rel="stylesheet" href="${origin}/phone.css"></head><body><header></header><main></main><script src="${origin}/phone.js"></script></body></html>`;

module.exports = { create, html, squares };
