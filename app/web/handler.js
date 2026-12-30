'use strict';
// Answers the phone's requests. Used by server.js here and by the QuotaBoo app, which has a copy, see into-app.js.
const fs = require('node:fs');
const path = require('node:path');
const { fail } = require('./pairing.js');

const assets = new Map(Object.entries({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/fonts/DMSans-Latin.woff2': ['fonts/DMSans-Latin.woff2', 'font/woff2'],
  '/fonts/DMSans-OFL.txt': ['fonts/DMSans-OFL.txt', 'text/plain; charset=utf-8'],
  '/providers/claude.svg': ['providers/claude.svg', 'image/svg+xml'],
  '/providers/codex.png': ['providers/codex.png', 'image/png'],
  '/providers/grok.svg': ['providers/grok.svg', 'image/svg+xml'],
  '/providers/antigravity.png': ['providers/antigravity.png', 'image/png'],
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
  'X-Frame-Options': 'DENY', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};
const policy = check => "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'" + (check ? ' ' + check : '') + "; img-src 'self'; style-src 'self'; font-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const nameOf = agent => /iPhone|iPod/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android phone' : /Macintosh/.test(agent) ? 'Mac or iPad' : 'Browser';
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

// check: an address that only answers a phone that trusts this laptop's certificate. setup: starts the steps for that.
function handler({ origin, remote, pair, demo = false, check = null, setup = null }) {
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
      if (req.method === 'GET' && files.has(req.url)) {
        const asset = files.get(req.url);
        const bytes = asset.bytes ?? await fs.promises.readFile(asset.filename);
        res.writeHead(200, { ...headers, 'Content-Type': asset.type });
        return res.end(bytes);
      }
      if (req.method !== 'POST' || !/^\/api\/[a-z]+$/.test(req.url)) fail(404, 'Not found.');
      if (req.headers.origin !== origin || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) fail(403, 'Unexpected origin.');
      const body = await read(req);
      const route = req.url.slice(5);
      const key = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(name + '='))?.slice(name.length + 1);
      if (!demo && route === 'pair') {
        const pending = pair.request(body.code, nameOf(req.headers['user-agent'] || ''));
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
      const auth = control => demo ? { control: true } : pair.auth(key, control);
      if (route === 'state') {
        const { control } = auth(false);
        if (!demo && pair.renew(key)) cookie(key);
        const state = await remote.state(control);
        auth(false);
        if (!state.locked && remote.locked()) return send(200, { locked: true, control, demo });
        return send(200, { ...state, control, demo, ...(check ? { check } : {}) });
      }
      if (!demo && route === 'home') return send(200, { key: pair.home(key) });
      if (!demo && route === 'setup' && setup) { auth(false); return send(200, { url: await setup() }); }
      if (!['screen', 'input', 'create', 'chat', 'search', 'show', 'continue', 'close'].includes(route)) fail(404, 'Not found.');
      const verify = () => {
        auth(true);
        if (remote.locked()) fail(423, 'Privacy mode is on. Remote access paused.');
      };
      verify();
      const result = await remote.action(route, body, verify);
      verify();
      return send(200, result);
    } catch (e) {
      if (!res.headersSent) send(e.public ? e.status || 409 : 500, { error: e.public ? e.message : 'Could not complete the request. Check QuotaBoo on the laptop.' });
    }
  };
}

module.exports = { handler };
