'use strict';
// Answers the phone's requests. Used by server.js here and by the QuotaBoo app, which has a copy, see into-app.js.
const fs = require('node:fs');
const path = require('node:path');
const { fail } = require('./pairing.js');
const { valid } = require('./push.js');
const { whisper, limit } = require('./whisper.js');

const assets = new Map(Object.entries({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/theme.js': ['theme.js', 'text/javascript; charset=utf-8'],
  '/ghost.js': ['ghost.js', 'text/javascript; charset=utf-8'],
  '/voice.js': ['voice.js', 'text/javascript; charset=utf-8'],
  '/recorder.js': ['recorder.js', 'text/javascript; charset=utf-8'],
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
  'X-Frame-Options': 'DENY', 'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
};
const policy = more => "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src " + ["'self'", ...more].join(' ') + "; img-src 'self' blob:; style-src 'self'; font-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const nameOf = agent => /iPhone|iPod/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android phone' : /Macintosh/.test(agent) ? 'Mac or iPad' : 'Browser';
const MOST = 25e6; // bytes of one file from a phone
async function bytesOf(req, max = MOST) {
  const tooBig = () => fail(413, max === MOST ? 'This file is over 25 MB.' : 'Record up to 45 seconds at a time.');
  if (req.headers['content-type'] !== 'application/octet-stream' || req.headers['x-quotaboo'] !== '1') fail(415, 'Expected an app request.');
  if (Number(req.headers['content-length']) > max) tooBig();
  let size = 0;
  const parts = [];
  for await (const part of req) {
    if ((size += part.length) > max) tooBig();
    parts.push(part);
  }
  if (!size) fail(400, 'This file is empty.');
  return Buffer.concat(parts);
}
async function read(req, most = 32768) {
  if (req.headers['content-type'] !== 'application/json' || req.headers['x-quotaboo'] !== '1') fail(415, 'Expected an app request.');
  let size = 0;
  const parts = [];
  for await (const part of req) {
    if ((size += part.length) > most) fail(413, 'Request too large.');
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
// self, computers: what this one says to another computer, and the ones it passes on to. Both from computers.js.
// ways: every address of this computer that phones can use, so one app on the phone works with all of them, see way() in pairing.js.
// drop: takes another computer away, for all phones.
// guests: takes what a main computer says about its phones. visitors: this is the server for those phones only. Both see guests.js.
function handler({ origin, remote, pair, demo = false, check = null, setup = null, alerts = null, self = null, computers = null, ways = () => [], drop = id => computers.remove(id), guests = null, visitors = false, transcribe = demo ? null : whisper() }) {
  const site = new URL(origin);
  const secure = site.protocol === 'https:';
  const name = secure ? '__Host-quota' : 'qb-local';
  // Keep paired sessions on one build. A demo reload should pick up saved UI edits.
  const files = new Map([...assets].map(([url, [file, type]]) => {
    const filename = path.join(__dirname, 'public', file);
    return [url, { filename, type, bytes: demo ? null : fs.readFileSync(filename) }];
  }));
  return async (req, res) => {
    const others = demo ? [] : [...ways().filter(w => w !== origin), ...(computers?.direct?.() || [])];
    const headers = { ...basic, 'Content-Security-Policy': policy([check, ...others].filter(Boolean)) };
    const send = (status, body) => {
      res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    // The app of this computer's other address. It shows its key itself, and gets no cookie here.
    const app = req.headers.origin, foreign = !demo && app !== origin && app !== undefined && pair.comesFrom(app);
    const cookie = key => foreign || res.setHeader('Set-Cookie', name + '=' + key + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
      (key ? pair.lifetime : 0) + (secure ? '; Secure' : ''));
    try {
      if (req.headers.host !== site.host) fail(403, 'Unexpected host.');
      if (foreign) {
        res.setHeader('Access-Control-Allow-Origin', app);
        res.setHeader('Vary', 'Origin');
        if (req.method === 'OPTIONS' && /^\/api\/[a-z]+$/.test(req.url)) {
          res.writeHead(204, { ...basic, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'authorization, content-type, x-quotaboo, x-computer, x-name', 'Access-Control-Max-Age': '600' });
          return res.end();
        }
      }
      if (visitors && (!foreign || req.method !== 'POST')) fail(404, 'Not found.');
      const shown = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1];
      let key = foreign ? shown : (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(name + '='))?.slice(name.length + 1);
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
      if (!foreign && (app !== origin || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin'))) fail(403, 'Unexpected origin.');
      if (foreign && !pair.fits(shown, app)) fail(401, 'Connect this phone on the computer.');
      if (foreign && ['pair', 'ask', 'resume', 'hello', 'link', 'home', 'setup', 'way'].includes(req.url.slice(5))) fail(403, 'Only at this app\'s own address.');
      // Its cookie has run out, because it came the other way for long.
      if (!demo && !foreign && shown && !pair.knows(key) && !pair.waiting(key) && pair.fits(shown, origin)) cookie(key = shown);
      if (visitors && ['logout', 'alerts', 'computers', 'direct', 'about', 'guests'].includes(req.url.slice(5))) fail(403, 'Only at your main computer.');
      const place = !demo && req.headers['x-computer']; // another computer than this one
      if (place && !computers) fail(410, 'This computer was removed.'); // never done here instead
      if (!demo && req.url === '/api/transcribe') {
        const allowed = () => {
          if (pair.auth(key, true, from).computer && place) fail(403, 'Not from another computer.');
          if (remote.locked()) fail(423, 'Paused. Privacy mode is on.');
        };
        allowed();
        if (!place && !transcribe) fail(404, 'Local transcription is off on this computer.');
        const pcm = await bytesOf(req, limit);
        if (pcm.length % 2) fail(400, 'Invalid recording.');
        allowed();
        const text = place ? (await computers.pass(place, 'transcribe', pcm)).text : await transcribe(pcm);
        allowed();
        return send(200, { text: String(text || '') });
      }
      if (!demo && req.url === '/api/file') {
        const allowed = () => { if (pair.auth(key, true).computer && place) fail(403, 'Not from another computer.'); if (!place && remote.locked()) fail(423, 'Paused. Privacy mode is on.'); };
        allowed(); // before anything is read
        let called = 'file';
        try { called = decodeURIComponent(req.headers['x-name'] || called); } catch { /* another name is fine */ }
        const bytes = await bytesOf(req);
        allowed();
        return send(200, { place: place ? String((await computers.pass(place, 'file', bytes, called)).place || '') : await remote.receive(called, bytes) });
      }
      const route = req.url.slice(5);
      const body = await read(req, route === 'guests' ? 131072 : undefined);
      if (!demo && (route === 'pair' || route === 'ask')) {
        const who = [nameOf(req.headers['user-agent'] || ''), from];
        const pending = route === 'ask' ? pair.ask(...who) : pair.request(body.code, ...who);
        pair.remove(key);
        cookie(pending.key);
        return send(200, { waiting: pending.id });
      }
      if (!demo && self && route === 'hello') return send(200, self.hello());
      if (!demo && self && route === 'link') {
        const r = self.link(body, from);
        if (!r.number) return send(200, r);
        cookie(pair.ask(r.name, from, { computer: true, number: r.number }).key);
        return send(200, {});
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
      const one = demo ? {} : auth(false);
      if (one.computer && (place || ['home', 'alerts', 'setup', 'computers', 'way', 'direct'].includes(route))) fail(403, 'Not from another computer.');
      if (one.computer && self && route === 'about') return send(200, self.about());
      // It lets the phones of this computer use it too, so both directions need only one question.
      if (one.computer && computers && route === 'back') {
        auth(true);
        if (remote.locked()) fail(423, 'Paused. Privacy mode is on.');
        return send(200, await computers.given(one.id, body));
      }
      if (one.computer && guests && route === 'guests') return send(200, guests(one.id, body));
      // Every computer, this one first. The phone names the one it means with each request.
      const list = async (control, mine) => {
        const add = computers && control ? { add: true } : {}; // this phone can add one
        if (!computers?.list().length) return add;
        const now = mine || await remote.state(false);
        const latest = (now.alerts || []).filter(a => !a.muted).sort((a, b) => b.at - a.at)[0];
        return { ...add, computers: [{ id: '', name: remote.name || now.host || 'This computer', on: true, control, needs: Boolean(now.sessions?.some(s => s.waiting)), latest: latest ? { at: latest.at, title: latest.title, body: latest.body } : null },
          ...computers.list().map(({ own, hosts, direct, mate, giving, note, ...c }) => ({ ...c, control: c.control && control, ...(direct?.length ? { direct, pass: pair.passed(key, c.id) } : {}) }))] };
      };
      // Its other addresses, and whether the app has a key for them already.
      const roads = demo || one.computer || !ways().length ? {} : { ways: ways().filter(w => w !== app), way: pair.fits(shown, app) };
      // Adding another computer. That one still asks whoever sits there. Or taking one away.
      if (!demo && route === 'computers' && computers) {
        auth(true);
        if (remote.locked()) fail(423, 'Paused. Privacy mode is on.');
        if (body.do === 'find') { computers.leave(); computers.search(); } // goes on while the phone asks again
        else if (body.do === 'join') computers.join(String(body.at || '').slice(0, 40));
        else if (body.do === 'agree') computers.agree(body.both === true);
        else if (body.do === 'leave') computers.leave();
        else if (body.do === 'remove') drop(String(body.id || ''));
        return send(200, { joining: computers.joining(), looking: computers.looking(), there: computers.list().filter(c => !c.gone && !c.giving).map(({ id, name, note }) => ({ id, name, ...(note ? { note } : {}) })) });
      }
      if (place && route !== 'home' && route !== 'alerts' && route !== 'setup') {
        if (route !== 'state') auth(true);
        const { control } = one;
        if (route === 'state' && pair.renew(key)) cookie(key);
        // It leaves out the chats and terminals itself, for a phone that may only see the dashboard.
        const r = await computers.pass(place, route, route === 'state' ? { view: !control } : body);
        if (auth(route !== 'state').control !== control) fail(409, 'Try again.'); // it changed meanwhile
        if (route !== 'state') return send(200, r);
        const { waiting: _, full: _f, check: _c, alertKey: _k, computers: _l, demo: _d, rang: _r, quiet: _q, ...state } = r;
        return send(200, { ...state, control: control && r.control === true, demo: false, computer: place, ...await list(control), ...roads, ...(check && !foreign ? { check } : {}), ...(alerts ? { alertKey: alerts.key } : {}) });
      }
      if (route === 'state') {
        const full = auth(false).control, control = full && body.view !== true;
        const asked = Date.now();
        if (!demo && pair.renew(key)) cookie(key);
        const state = await remote.state(control);
        auth(false);
        // It has these alerts now, and is told which ones its phones got from here already.
        if (one.computer) pair.heard(one.id, asked);
        const said = one.computer ? { full, rang: pair.rang(one.id), quiet: pair.hush() } : {};
        if (!state.locked && remote.locked()) return send(200, { locked: true, control, demo, ...said, ...roads, ...(one.computer ? {} : await list(control, { locked: true })) });
        return send(200, { ...state, control, demo, ...said, ...(transcribe && control && !state.locked ? { whisper: true } : {}), ...(demo || one.computer ? {} : await list(control, state)), ...roads, ...(check && !foreign ? { check } : {}), ...(alerts ? { alertKey: alerts.key } : {}) });
      }
      if (!demo && route === 'alerts' && alerts) {
        auth(false);
        const push = body.push ? valid(body.push) : null;
        if (body.push && !push) fail(400, 'This browser\'s alerts can\'t be used.');
        pair.subscribe(key, push);
        return send(200, {});
      }
      if (!demo && route === 'home') return send(200, { key: pair.home(key) });
      if (!demo && route === 'way') return send(200, { key: pair.way(key, origin) });
      // A key for one of the others, for when this computer is off.
      if (!demo && route === 'direct' && computers) {
        const id = String(body.id || '');
        if (!computers.has(id)) fail(410, 'This computer was removed.');
        return send(200, { key: pair.pass(key, app, id) });
      }
      if (!demo && route === 'here') return send(200, {}); // only whether this way works
      if (!demo && route === 'setup' && setup) { auth(false); return send(200, { url: await setup() }); }
      if (!['screen', 'files', 'account', 'input', 'scroll', 'create', 'chat', 'search', 'show', 'continue', 'close', 'tidy'].includes(route)) fail(404, 'Not found.');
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
