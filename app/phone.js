'use strict';
// Phone access: a small HTTPS server for phones on the same network. It is off until you turn it on, and ends with the app.
// What it answers is in web/, which is a copy from quotaboo-web. This file adds what the window needs: codes, questions and
// the setup of a new phone.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { handler } = require('./web/handler.js');
const { pairing } = require('./web/pairing.js');

const PORT = 4390;
const SETUP = 10 * 60e3; // how long a new phone can get the certificate
const LIMITS = { requestTimeout: 15000, headersTimeout: 10000, keepAliveTimeout: 5000 };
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
// The one page that comes without HTTPS, because a new phone doesn't trust this computer yet. It holds nothing private.
const setupPage = name => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Set up QuotaBoo</title>
<style>:root{color-scheme:light dark}body{font:17px/1.5 -apple-system,system-ui,sans-serif;max-width:30em;margin:0 auto;padding:24px 20px}h1{font-size:1.5em;margin:0 0 .5em}li{margin:.7em 0}a{display:block;padding:14px;border-radius:12px;background:#0068d6;color:#fff;text-align:center;text-decoration:none;font-weight:600}</style></head>
<body><h1>Set up this iPhone</h1><p>You do this once. Use Safari.</p><a href="QuotaBoo.cer">1. Download the certificate</a>
<ol start="2"><li>Tap <b>Allow</b>, then open the <b>Settings</b> app and tap <b>Profile Downloaded</b>.</li><li>Tap <b>More Details</b> and the certificate. Compare its <b>SHA-256</b> fingerprint with the one in QuotaBoo on your laptop. Stop if they differ.</li><li>Go back and tap <b>Install</b>.</li>
<li>In Settings, open <b>General &gt; About &gt; Certificate Trust Settings</b> and turn on <b>${safe(name)}</b>.</li><li>On your laptop, choose <b>Next</b> and scan the new code.</li></ol></body></html>`;

// changed: something in state() is different. asked: a phone wants to connect. projects(): folders to start a terminal in.
function create({ createRemote, projects, findBin, changed = () => {}, asked = () => {}, known = false, remember = () => {}, wifi = require('./web/wifi.js'), port = PORT, setupPort = port + 1 }) {
  let server = null, pair = null, origin = '', host = '', problem = null, starting = false;
  let step = 'connect'; // or 'prepare' for a phone that doesn't trust this computer yet, or 'done'
  let invite = null, certificate = null, setup = null;
  let choice = null; // the address you picked, if there are several
  let watcher = null, guard = null;

  function closeSetup() {
    if (!setup) return;
    clearTimeout(setup.timer);
    setup.server.close();
    setup.server.closeAllConnections();
    setup = null;
  }
  function openSetup() {
    closeSetup();
    const at = `/${crypto.randomBytes(12).toString('base64url')}/`;
    const mine = { url: null, qr: null };
    const { bytes, name } = certificate;
    mine.server = http.createServer(LIMITS, (req, res) => {
      const send = (type, body, more = {}) => { res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...more }); res.end(body); };
      if (req.method === 'GET' && req.url === at) send('text/html; charset=utf-8', setupPage(name), { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
      else if (req.method === 'GET' && req.url === `${at}QuotaBoo.cer`) send('application/x-x509-ca-cert', bytes);
      else { res.writeHead(404); res.end(); }
    });
    mine.server.maxConnections = 10;
    mine.server.on('error', e => {
      if (setup !== mine) return;
      if (e.code === 'EADDRINUSE' && !mine.any) { mine.any = true; mine.server.listen(0, host); return; } // any free one then
      closeSetup();
      problem = { text: `The setup page could not start: ${e.message}` };
      if (step === 'prepare') step = 'connect';
      look();
      changed();
    });
    mine.server.on('listening', () => {
      if (setup !== mine) return;
      mine.url = `http://${host}:${mine.server.address().port}${at}`;
      mine.qr = squares(mine.url);
      changed();
    });
    mine.server.listen(setupPort, host);
    mine.timer = setTimeout(() => { if (setup === mine) { closeSetup(); if (step === 'prepare') step = 'connect'; look(); changed(); } }, SETUP);
    mine.timer.unref?.();
    setup = mine;
  }

  function newInvite() {
    const { qr, pin, until } = pair.issue();
    invite = { qr: squares(`${origin}/#pair=${qr}`), pin: `${pin.slice(0, 5)} ${pin.slice(5)}`, until };
  }
  // Keeps up with the time: codes run out, phones leave, and the network can change.
  function look() {
    if (!server || starting) return;
    let there = true;
    try { there = wifi.addresses().some(a => a.ip === host); } catch { /* it can't be read now */ }
    if (!there) { stop(); problem = { text: 'Your network changed, so phone access was turned off. Turn it on again for the new network.' }; return; }
    if (step === 'done' && !pair.devices().length) step = 'connect';
    if (step === 'connect' && !pair.pending() && watcher && !(invite && pair.open())) newInvite();
  }

  function start() {
    if (server) return;
    problem = null;
    let cert, key;
    try {
      host = wifi.address(choice || undefined);
      ({ cert, key } = wifi.paths());
      certificate = wifi.prepare({ host, cert, key });
    } catch (e) {
      let all = [];
      try { all = wifi.addresses(); } catch { /* it says so itself */ }
      if (e.missing) problem = { text: 'One program is missing. It makes the certificate for a safe connection. Run this in a terminal, then try again.', command: install('mkcert', 'mkcert', 'FiloSottile.mkcert') };
      else if (!all.length) problem = { text: 'This computer isn\'t on a home network. Connect it to the same Wi-Fi as your phone, then try again.' };
      else if (!host || !all.some(a => a.ip === host)) problem = { text: 'This computer has several networks. Choose the one your phone is on.', choose: all.map(a => ({ ip: a.ip, name: a.name })) };
      else problem = { text: `The certificate could not be made: ${e.message}` };
      choice = null;
      host = '';
      changed();
      return;
    }
    origin = `https://${host}:${port}`;
    pair = pairing({ control: true, notify: () => { invite = null; closeSetup(); step = 'connect'; asked(); changed(); } });
    try {
      const handle = handler({ origin, pair, remote: createRemote({ projects: projects() }) });
      server = https.createServer({ ...LIMITS, cert: fs.readFileSync(cert), key: fs.readFileSync(key), minVersion: 'TLSv1.2' }, handle);
    } catch (e) { server = null; pair = null; problem = { text: `Phone access could not start: ${e.message}` }; changed(); return; }
    const mine = server;
    starting = true;
    mine.maxConnections = 40;
    mine.on('error', e => {
      if (server !== mine) return;
      stop();
      problem = { text: e.code === 'EADDRINUSE' ? `Port ${port} is already in use. If QuotaBoo Remote runs in a terminal, stop it there with "quit" first.` : `Phone access could not start: ${e.message}` };
      changed();
    });
    mine.listen(port, host, () => {
      if (server !== mine) return;
      starting = false;
      step = known ? 'connect' : 'prepare';
      if (step === 'prepare') openSetup();
      look();
      guard = setInterval(() => { look(); if (server !== mine) changed(); }, 15000); // with the window closed too
      guard.unref?.();
      changed();
    });
    changed();
  }
  function stop() {
    closeSetup();
    clearInterval(guard);
    pair?.revoke('all');
    if (server) { server.close(); server.closeAllConnections(); }
    server = pair = invite = null;
    starting = false;
    origin = host = '';
  }

  function allow(id, role) {
    if (!pair || !pair.approve(String(id), role)) return;
    step = 'done';
    if (!known) { known = true; remember(true); }
  }
  const actions = {
    start: ({ ip }) => { if (typeof ip === 'string') choice = ip; start(); },
    stop: () => { stop(); problem = null; },
    prepare: () => { if (server && !starting) { step = 'prepare'; invite = null; openSetup(); } },
    connect: () => { if (server && !starting) { problem = null; closeSetup(); step = 'connect'; invite = null; newInvite(); } },
    done: () => { if (pair?.devices().length) { step = 'done'; invite = null; } },
    control: ({ id }) => allow(id, 'control'),
    view: ({ id }) => allow(id, 'view'),
    remove: ({ id }) => pair?.revoke(String(id)),
  };

  return {
    // m comes from the window, never from a phone.
    act(m) {
      if (!m || typeof m !== 'object' || !Object.hasOwn(actions, m.do)) return;
      actions[m.do](m);
      look();
      changed();
    },
    stop,
    on: () => Boolean(server) && !starting,
    phones: () => (pair ? pair.devices().length : 0),
    // Codes are only made while somebody can see them.
    watch(seen) {
      clearInterval(watcher);
      watcher = null;
      if (seen) { watcher = setInterval(() => { look(); changed(); }, 1000); look(); }
    },
    look,
    state() {
      const on = Boolean(server) && !starting;
      const waiting = on ? pair.pending() : null;
      return {
        on, starting, problem, step, origin, waiting,
        invite: on && step === 'connect' && !waiting ? invite : null,
        setup: on && step === 'prepare' && setup ? { qr: setup.qr, url: setup.url, fingerprint: certificate.fingerprint, name: certificate.name } : null,
        phones: on ? pair.devices().map(({ id, control, until }) => ({ id, control, until })) : [],
        terminals: process.platform === 'win32' ? { no: 'Terminals can\'t be shared on Windows.' } : findBin('tmux') ? {} : { no: 'To use terminals on the phone, install tmux and turn phone access off and on.', command: install('tmux', 'tmux') },
      };
    },
  };
}

const html = origin => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src ${origin}">
<style>
body { margin:0; } main { max-width:470px; margin:0 auto; padding:26px 24px 30px; display:grid; gap:16px; }
h1,h2,p,ol { margin:0; } h1 { font-size:1.45em; font-weight:600; } h2 { font-size:1.08em; font-weight:600; } ol { padding-left:1.3em; display:grid; gap:7px; }
.muted { color:var(--vscode-descriptionForeground); } .small { font-size:.92em; }
section { display:grid; gap:12px; } .card { padding:16px 18px; border:1px solid var(--vscode-widget-border); border-radius:10px; } .center { display:grid; gap:12px; justify-items:center; text-align:center; } .center .row { justify-content:center; }
.warn { border-color:var(--vscode-editorWarning-foreground); }
svg { width:232px; height:232px; padding:26px; background:#fff; border-radius:12px; border:1px solid var(--vscode-widget-border); } svg path { fill:#000; }
.number { font-size:2.3em; font-weight:600; letter-spacing:.14em; font-variant-numeric:tabular-nums; margin-right:-.14em; } .pin { font-size:1.25em; font-weight:600; letter-spacing:.05em; font-variant-numeric:tabular-nums; }
code { font:.92em/1.5 var(--vscode-editor-font-family); overflow-wrap:anywhere; user-select:all; } .print { display:block; padding:9px 11px; border-radius:6px; background:var(--vscode-toolbar-hoverBackground); text-align:left; }
.row { display:flex; flex-wrap:wrap; gap:9px; align-items:center; } .row .grow { flex:1; min-width:150px; } .between { justify-content:space-between; }
button { font:inherit; padding:7px 14px; border:0; border-radius:5px; cursor:pointer; color:var(--vscode-button-secondaryForeground); background:var(--vscode-button-secondaryBackground); }
button.first { color:var(--vscode-button-foreground); background:var(--vscode-button-background); } button.link { padding:0; background:none; color:var(--vscode-textLink-foreground); } button.link:hover { text-decoration:underline; }
:focus-visible { outline:2px solid var(--vscode-focusBorder); outline-offset:2px; }
</style></head><body><main></main><script src="${origin}/phone.js"></script></body></html>`;

module.exports = { create, html, squares };
