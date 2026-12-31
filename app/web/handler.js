'use strict';
// Answers the phone's requests. Used by server.js here and by the QuotaBoo app, which has a copy, see into-app.js.
const fs = require('node:fs');
const path = require('node:path');
const { fail } = require('./pairing.js');
const { valid } = require('./push.js');

const assets = new Map(Object.entries({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/theme.js': ['theme.js', 'text/javascript; charset=utf-8'],
  '/ghost.js': ['ghost.js', 'text/javascript; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/fonts/DMSans-Latin.woff2': ['fonts/DMSans-Latin.woff2', 'font/woff2'],
  '/fonts/DMSans-OFL.txt': ['fonts/DMSans-OFL.txt', 'text/plain; charset=utf-8'],
  '/providers/claude.svg': ['providers/claude.svg', 'image/svg+xml'],
  '/providers/codex.png': ['providers/codex.png', 'image/png'],
  '/providers/grok.svg': ['providers/grok.svg', 'image/svg+xml'],
  '/providers/antigravity.png': ['providers/antigravity.png', 'image/png'],
  '/jsqr.js': ['jsqr.js', 'text/javascript; charset=utf-8'], // reads codes, by Cosmo Wolfe
  '/jsqr-license.txt': ['jsqr-license.txt', 'text/plain; charset=utf-8'],
  '/logo.png': ['logo.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
  // iOS looks for these two names by itself as well.
  '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'],
  '/apple-touch-icon-precomposed.png': ['apple-touch-icon.png', 'image/png'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
}));
const basic = {
  'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY', 'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
};
const policy = check => "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'" + (check ? ' ' + check : '') + "; img-src 'self'; style-src 'self'; font-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const nameOf = agent => /iPhone|iPod/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android phone' : /Macintosh/.test(agent) ? 'Mac or iPad' : 'Browser';
const MOST = 25e6; // bytes of one file from a phone
async function bytesOf(req) {
  if (req.headers['content-type'] !== 'application/octet-stream' || req.headers['x-quotaboo'] !== '1') fail(415, 'Expected an app request.');
  if (Number(req.headers['content-length']) > MOST) fail(413, 'This file is over 25 MB.');
  let size = 0;
  const parts = [];
  for await (const part of req) {
    if ((size += part.length) > MOST) fail(413, 'This file is over 25 MB.');
    parts.push(part);
  }
  if (!size) fail(400, 'This file is empty.');
  return Buffer.concat(parts);
}
async function read(req) {
  if (req.headers['content-type'] !== 'application/json' || req.headers['x-quotaboo'] !== '1') fail(415, 'Expected an app request.');
  let size = 0;
  const parts = [];
  for await (const part of req) {
    if ((size += part.length) > 32768) fail(413, 'Request too large.');
    parts.push(part);
  }
  try {
    const obj = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch { /* invalid JSON */ }
  fail(400, 'Invalid request.');
}

// check: an address that only answers a phone that trusts this computer's certificate. setup: starts the steps for that.
// alerts: { key }, when phones can get alerts while they aren't looking.
function handler({ origin, remote, pair, demo = false, check = null, setup = null, alerts = null }) {
  const site = new URL(origin);
  const secure = site.protocol === 'https:';
  const name = secure ? '__Host-quota' : 'qb-local';
  // Keep paired sessions on one build. A demo reload should pick up saved UI edits.
  const headers = { ...basic, 'Content-Security-Policy': policy(check) };
  const files = new Map([...assets].map(([url, [file, type]]) => {
    const filename = path.join(__dirname, 'public', file);
    return [url, { filename, type, bytes: demo ? null : fs.readFileSync(filename) }];
  }));
  return async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    const cookie = key => res.setHeader('Set-Cookie', name + '=' + key + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
      (key ? pair.lifetime : 0) + (secure ? '; Secure' : ''));
    try {
      if (req.headers.host !== site.host) fail(403, 'Unexpected host.');
      const key = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(name + '='))?.slice(name.length + 1);
      const address = /^(\/|\/manifest\.webmanifest)\?app=([\w-]{1,64})$/.exec(req.url); // see below
      const page = address ? address[1] : req.url;
      const from = /^(?:::ffff:)?(?:127\.|::1$)/.test(req.socket?.remoteAddress || '') ? undefined : req.socket?.remoteAddress; // not behind a proxy
      if (req.method === 'GET' && files.has(page)) {
        const asset = files.get(page);
        let bytes = asset.bytes ?? await fs.promises.readFile(asset.filename);
        // iOS keeps nothing of the browser for the icon on the home screen, only this address to start at. So a phone that is
        // connected gets one with a key, and its icon is connected too. The page asks for that key itself, because browsers
        // differ in whether they send the cookie along here.
        if (page === '/manifest.webmanifest') {
          let start = '/';
          if (address) start += '?app=' + address[2];
          else if (!demo) try { start += '?app=' + pair.home(key); } catch { /* not connected */ }
          bytes = JSON.stringify({ ...JSON.parse(bytes), start_url: start });
        }
        res.writeHead(200, { ...headers, 'Content-Type': asset.type });
        return res.end(bytes);
      }
      if (req.method !== 'POST' || !/^\/api\/[a-z]+$/.test(req.url)) fail(404, 'Not found.');
      if (req.headers.origin !== origin || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) fail(403, 'Unexpected origin.');
      if (!demo && req.url === '/api/file') {
        const allowed = () => { pair.auth(key, true); if (remote.locked()) fail(423, 'Paused. Privacy mode is on.'); };
        allowed(); // before anything is read
        let called = 'file';
        try { called = decodeURIComponent(req.headers['x-name'] || called); } catch { /* another name is fine */ }
        const bytes = await bytesOf(req);
        allowed();
        return send(200, { place: await remote.receive(called, bytes) });
      }
      const body = await read(req);
      const route = req.url.slice(5);
      if (!demo && (route === 'pair' || route === 'ask')) {
        const who = [nameOf(req.headers['user-agent'] || ''), from];
        const pending = route === 'ask' ? pair.ask(...who) : pair.request(body.code, ...who);
        pair.remove(key);
        cookie(pending.key);
        return send(200, { waiting: pending.id });
      }
      if (route === 'logout') {
        if (!demo) { pair.remove(key); cookie(''); }
        return send(200, {});
      }
      if (!demo && route === 'resume') {
        cookie(pair.resume(body.key));
        return send(200, {});
      }
      if (!demo && route === 'state' && pair.waiting(key)) return send(200, { waiting: pair.waiting(key) });
      const auth = control => demo ? { control: true } : pair.auth(key, control, from);
      if (route === 'state') {
        const { control } = auth(false);
        if (!demo && pair.renew(key)) cookie(key);
        const state = await remote.state(control);
        auth(false);
        if (!state.locked && remote.locked()) return send(200, { locked: true, control, demo });
        return send(200, { ...state, control, demo, ...(check ? { check } : {}), ...(alerts ? { alertKey: alerts.key } : {}) });
      }
      if (!demo && route === 'alerts' && alerts) {
        auth(false);
        const push = body.push ? valid(body.push) : null;
        if (body.push && !push) fail(400, 'This browser\'s alerts can\'t be used.');
        pair.subscribe(key, push);
        return send(200, {});
      }
      if (!demo && route === 'home') return send(200, { key: pair.home(key) });
      if (!demo && route === 'setup' && setup) { auth(false); return send(200, { url: await setup() }); }
      if (!['screen', 'input', 'scroll', 'create', 'chat', 'search', 'show', 'continue', 'close'].includes(route)) fail(404, 'Not found.');
      const verify = () => {
        auth(true);
        if (remote.locked()) fail(423, 'Paused. Privacy mode is on.');
      };
      verify();
      const result = await remote.action(route, body, verify);
      verify();
      return send(200, result);
    } catch (e) {
      if (!res.headersSent) send(e.public ? e.status || 409 : 500, { error: e.public ? e.message : 'That didn\'t work. Look at QuotaBoo on your computer.' });
    }
  };
}

module.exports = { handler };
