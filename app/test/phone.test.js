'use strict';
// Phone access without Electron: a real server on this computer only, and a made-up phone that connects to it.
const { root } = require('../../test/helpers.js');
const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const path = require('path');
const { create } = require('../phone.js');

const HOST = '127.0.0.1';
const noOpenssl = spawnSync('openssl', ['version']).error ? 'openssl is missing' : false;
const noTmux = process.platform === 'win32' || spawnSync('tmux', ['-V']).error ? 'tmux is missing' : false;
const freePort = () => new Promise(ok => { const s = net.createServer().listen(0, HOST, () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const until = async look => { for (let n = 0; n < 200; n++) { const r = look(); if (r) return r; await new Promise(ok => setTimeout(ok, 20)); } throw new Error('Waited too long'); };

const cert = path.join(root, 'cert.pem'), key = path.join(root, 'key.pem');
function wifi(more = {}) {
  return { here: true, addresses() { return this.here ? [{ ip: HOST, name: 'wlan0', usual: true }] : [{ ip: '10.9.9.9', name: 'wlan0', usual: true }]; }, async pick(ip) { return this.here ? { ip: ip || HOST } : { ip: '10.9.9.9' }; }, paths: () => ({ cert, key }),
    prepare() {
      if (!fs.existsSync(cert)) {
        put(path.join(root, 'openssl.cnf'), '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=Test laptop\n[ext]\nsubjectAltName=IP:127.0.0.1,IP:127.0.0.2\n');
        execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-config', path.join(root, 'openssl.cnf'), '-keyout', key, '-out', cert], { stdio: 'pipe' });
      }
      const x = new crypto.X509Certificate(fs.readFileSync(cert));
      return { bytes: x.raw, fingerprint: x.fingerprint256, name: 'Test <laptop>' };
    }, ...more };
}
const put = (file, text) => fs.writeFileSync(file, text);
const remote = { locked: () => false, state: async () => ({ host: 'laptop', tools: [] }), action: async route => ({ route }) };

async function begin(more = {}) {
  const seen = { asked: 0, projects: null, kept: { ...more.kept }, shown: [] };
  const port = more.port || await freePort();
  const phone = create({ port, wifi: wifi(), findBin: () => '/usr/bin/tmux', projects: () => ['/boat'], createRemote: o => { seen.projects = o.projects; return remote; }, asked: () => { seen.asked++; }, show: s => seen.shown.push(s),
    store: { get: k => seen.kept[k] && JSON.parse(seen.kept[k]), set: (k, v) => { seen.kept[k] = JSON.stringify(v); } }, ...more });
  const call = (route, body = {}, cookie = '', host = HOST) => new Promise((ok, no) => {
    const origin = `https://${host}:${port}`;
    const req = https.request(`${origin}/api/${route}`, { method: 'POST', ca: fs.readFileSync(cert), agent: false, headers: { origin, cookie, 'content-type': 'application/json', 'x-quotaboo': '1' } }, res => {
      let text = '';
      res.on('data', d => { text += d; }).on('end', () => ok({ status: res.statusCode, body: JSON.parse(text), cookie: (res.headers['set-cookie'] || [''])[0].split(';')[0] }));
    });
    req.on('error', no).end(JSON.stringify(body));
  });
  return { phone, seen, call, port };
}

test('phone: a new phone gets the certificate, connects with the number, and leaves when you say so', { skip: noOpenssl }, async t => {
  const { phone, seen, call, port } = await begin();
  t.after(() => phone.stop());
  const taken = net.createServer().listen(port + 1, HOST);
  await new Promise(ok => taken.on('listening', ok).on('error', ok));
  t.after(() => taken.close());
  assert.deepStrictEqual([phone.on(), phone.state().invite, phone.state().phones], [false, null, []]);
  phone.watch(true);
  t.after(() => phone.watch(false));
  phone.act({ do: 'start' });
  await until(() => phone.state().setup?.qr);
  assert.deepStrictEqual(seen.projects, ['/boat']);

  assert.ok(phone.state().setup.url.startsWith(`http://${HOST}:`));
  assert.notStrictEqual(new URL(phone.state().setup.url).port, String(port + 1)); // that one was taken

  // The setup page has the certificate and nothing else, and only at its own address.
  const { url, fingerprint } = phone.state().setup;
  const page = await fetch(url);
  assert.strictEqual(page.status, 200);
  const text = await page.text();
  assert.match(text, /Test &#60;laptop&#62;/);
  assert.ok(!text.includes(fingerprint)); // it must be compared with the one on the laptop
  const file = await fetch(new URL('QuotaBoo.cer', url));
  assert.strictEqual(file.headers.get('content-type'), 'application/x-x509-ca-cert');
  assert.strictEqual(new crypto.X509Certificate(Buffer.from(await file.arrayBuffer())).fingerprint256, fingerprint);
  for (const wrong of ['/', '/QuotaBoo.cer', '/api/state']) assert.strictEqual((await fetch(new URL(wrong, url))).status, 404);

  phone.act({ do: 'connect' });
  await assert.rejects(fetch(url)); // the setup page is gone
  const { invite } = phone.state();
  assert.match(invite.pin, /^\d{3} \d{3}$/);
  assert.ok(invite.qr.size > 20 && invite.qr.shape.startsWith('M'));
  const asked = await call('pair', { code: invite.pin.replace(' ', '') });
  assert.strictEqual(seen.asked, 1);
  assert.strictEqual(phone.state().waiting, asked.body.waiting);
  assert.strictEqual(phone.state().invite, null);
  assert.deepStrictEqual((await call('state', {}, asked.cookie)).body, asked.body); // still waiting
  assert.strictEqual((await call('screen', {}, asked.cookie)).status, 401);

  phone.act({ do: 'control', id: '000' }); // another number changes nothing
  assert.strictEqual(phone.phones(), 0);
  phone.act({ do: 'control', id: asked.body.waiting });
  assert.deepStrictEqual([phone.phones(), phone.state().step, phone.state().phones[0].control], [1, 'done', true]);
  assert.deepStrictEqual((await call('screen', {}, asked.cookie)).body, { route: 'screen' });
  phone.act({ do: 'access', id: asked.body.waiting, role: 'view' });
  assert.strictEqual((await call('screen', {}, asked.cookie)).status, 403);

  // Off is a pause: the phone is let in again, without a code, also after a restart.
  phone.act({ do: 'stop' });
  assert.deepStrictEqual([phone.on(), phone.state().on], [false, false]);
  await assert.rejects(call('state', {}, asked.cookie));
  phone.act({ do: 'start' });
  await until(() => phone.state().on);
  assert.strictEqual(phone.state().step, 'done');
  assert.strictEqual((await call('state', {}, asked.cookie)).status, 200);
  phone.stop();
  const next = await begin({ kept: seen.kept, port });
  t.after(() => next.phone.stop());
  next.phone.restore();
  await until(() => next.phone.state().on);
  assert.strictEqual((await call('state', {}, asked.cookie)).body.control, false);
  next.phone.stop();
  phone.act({ do: 'start' });
  await until(() => phone.state().on);

  phone.act({ do: 'remove', id: asked.body.waiting });
  assert.strictEqual((await call('state', {}, asked.cookie)).status, 401);
  assert.ok(phone.state().invite); // ready for the next one
  phone.act({ do: 'stop' });
  assert.strictEqual(phone.on(), false);
  await assert.rejects(call('state'));
});

test('phone: "Only the dashboard" can\'t reach terminals or chats, and a refused phone gets nothing', { skip: noOpenssl }, async t => {
  const { phone, call } = await begin({ kept: { phoneTrusted: 'true' } });
  t.after(() => { phone.watch(false); phone.stop(); });
  phone.watch(true);
  phone.act({ do: 'start' });
  await until(() => phone.state().invite); // a computer that is set up already goes straight to the code
  const pair = async () => call('pair', { code: phone.state().invite.pin.replace(' ', '') });
  const a = await pair();
  phone.act({ do: 'remove', id: a.body.waiting });
  assert.strictEqual((await call('state', {}, a.cookie)).status, 401);
  const b = await pair();
  phone.act({ do: 'view', id: b.body.waiting });
  assert.strictEqual((await call('state', {}, b.cookie)).body.control, false);
  for (const route of ['screen', 'input', 'create', 'chat', 'search']) assert.strictEqual((await call(route, {}, b.cookie)).status, 403);
});

test('phone: no code is made while nobody looks', { skip: noOpenssl }, async t => {
  const { phone } = await begin({ kept: { phoneTrusted: 'true' } });
  t.after(() => { phone.watch(false); phone.stop(); });
  phone.act({ do: 'start' });
  await until(() => phone.state().on);
  assert.strictEqual(phone.state().invite, null);
  phone.watch(true);
  assert.ok(phone.state().invite);
});

test('phone: without its network it waits, and goes on by itself', { skip: noOpenssl }, async t => {
  const card = wifi();
  const { phone } = await begin({ kept: { phoneTrusted: 'true' }, wifi: card });
  t.after(() => phone.stop());
  phone.act({ do: 'start' });
  await until(() => phone.state().on);
  Object.assign(card, { addresses: () => [], pick: async () => ({ all: [] }) });
  phone.look();
  await until(() => phone.state().problem);
  assert.deepStrictEqual([phone.on(), phone.state().on, phone.state().problem.waiting], [true, false, true]);
  Object.assign(card, { addresses: () => [{ ip: HOST, name: 'wlan0', usual: true }], pick: async () => ({ ip: HOST }) });
  phone.act({ do: 'start' }); // or five seconds later by itself
  await until(() => phone.state().on);
  assert.strictEqual(phone.state().problem, null);
});

test('phone: what stops it is said in words, with what to do', { skip: noOpenssl }, async t => {
  const missing = await begin({ wifi: wifi({ prepare() { throw Object.assign(new Error('no'), { missing: 'mkcert' }); } }) });
  missing.phone.act({ do: 'start' });
  await until(() => missing.phone.state().problem);
  assert.match(missing.phone.state().problem.command, /mkcert/);
  assert.strictEqual(missing.phone.on(), false);

  const both = [{ ip: '192.168.1.5', name: 'wlan0' }, { ip: '10.0.0.2', name: 'eth0' }];
  const several = await begin({ wifi: wifi({ addresses: () => both, pick: async ip => (ip ? { ip } : { all: both }), prepare() { throw new Error('chosen'); } }) });
  several.phone.act({ do: 'start' });
  await until(() => several.phone.state().problem);
  assert.deepStrictEqual(several.phone.state().problem.choose, both);
  several.phone.act({ do: 'start', ip: '10.0.0.2' });
  await until(() => several.phone.state().problem);
  assert.match(several.phone.state().problem.text, /chosen/);

  const none = await begin({ wifi: wifi({ addresses: () => [], pick: async () => ({ all: [] }) }) });
  t.after(() => none.phone.stop());
  none.phone.act({ do: 'start' });
  await until(() => none.phone.state().problem);
  assert.match(none.phone.state().problem.text, /home network/);

  const busy = await begin();
  const other = net.createServer().listen(busy.port, HOST);
  await new Promise(ok => other.on('listening', ok));
  t.after(() => other.close());
  busy.phone.act({ do: 'start' });
  await until(() => busy.phone.state().problem);
  assert.match(busy.phone.state().problem.text, /already in use/);
  assert.strictEqual(busy.phone.on(), false);
});

test('phone: the window can only ask for what it has buttons for', async () => {
  const { phone } = await begin();
  for (const m of [null, 'start', { do: 'constructor' }, { do: '__proto__' }, { do: 'control', id: '1' }, { do: 'prepare' }, { do: 'connect' }, { do: 'done' }]) phone.act(m);
  assert.strictEqual(phone.on(), false);
});

test('phone: only a phone that trusts the certificate gets on from the setup', { skip: noOpenssl }, async t => {
  const card = wifi({ paths: () => ({ cert, key, check: { cert, key } }) });
  const { phone, call, port } = await begin({ wifi: card });
  t.after(() => { phone.watch(false); phone.stop(); });
  phone.watch(true);
  phone.act({ do: 'start' });
  const { url } = await until(() => phone.state().setup);
  const page = await (await fetch(url)).text();
  const check = /fetch\("(https:[^"]+)"/.exec(page)[1];
  assert.strictEqual(new URL(check).port, String(port + 2));
  const ask = (to, options) => new Promise((ok, no) => https.get(to, { agent: false, ...options }, res => { let text = ''; res.on('data', d => { text += d; }).on('end', () => ok(text)); }).on('error', no));
  const steps = () => { const { seen, loaded, refused } = phone.state().setup; return [seen, loaded, Boolean(refused)]; };
  await assert.rejects(ask(check, {})); // it doesn't trust this computer
  assert.deepStrictEqual(steps(), [true, false, false]); // it can't yet
  await (await fetch(new URL('QuotaBoo.cer', url))).arrayBuffer();
  await assert.rejects(ask(check, {}));
  await until(() => steps()[2]); // the window says which step is missing
  assert.strictEqual(phone.state().step, 'prepare');
  await ask(new URL('/other', check).href, { ca: fs.readFileSync(cert) });
  assert.strictEqual(phone.state().step, 'prepare');
  if (process.platform === 'linux') { // somebody else on the network saw the address, which comes without HTTPS
    const other = { localAddress: '127.0.0.2', rejectUnauthorized: false };
    assert.strictEqual(await ask(check, other), `https://${HOST}:${port}/`); // no code
    await new Promise(ok => http.get(new URL('connect', url), { localAddress: '127.0.0.2', agent: false }, res => res.resume().on('end', ok)));
    assert.deepStrictEqual([phone.state().step, phone.state().trusted], ['prepare', false]);
  }
  const link = await ask(check, { ca: fs.readFileSync(cert) }); // where the phone goes on, so one scan is enough
  assert.ok(link.startsWith(`https://${HOST}:${port}/#pair=`) && !page.includes('#pair='));
  assert.strictEqual(await ask(check, { ca: fs.readFileSync(cert) }), link); // asking again doesn't use up a code
  assert.deepStrictEqual([phone.state().step, Boolean(phone.state().invite)], ['connect', true]);
  assert.strictEqual((await fetch(url)).status, 200); // the phone may still look at the page

  // A phone that got in past Safari's warning is led back to the setup, and stays connected.
  const { cookie, body } = await call('pair', { code: link.split('=')[1] });
  assert.strictEqual(phone.state().waiting, body.waiting);
  phone.act({ do: 'control', id: body.waiting });
  const again = (await call('setup', {}, cookie)).body.url;
  assert.strictEqual(phone.state().step, 'prepare');
  assert.strictEqual(await ask(/fetch\("(https:[^"]+)"/.exec(await (await fetch(again)).text())[1], { ca: fs.readFileSync(cert) }), `https://${HOST}:${port}/`);
  assert.strictEqual(phone.state().step, 'done');
});

test('phone: the certificate is optional, and each kind of phone gets its own steps', { skip: noOpenssl }, async t => {
  const { phone, call, port } = await begin({ wifi: wifi({ paths: () => ({ cert, key, check: { cert, key } }) }) });
  t.after(() => { phone.watch(false); phone.stop(); });
  phone.watch(true);
  phone.act({ do: 'start' });
  const { url } = await until(() => phone.state().setup);
  assert.strictEqual(phone.state().setup.kind, null);
  const as = async agent => (await fetch(url, { headers: { 'user-agent': agent } })).text();
  const android = await as('Mozilla/5.0 (Linux; Android 16; Pixel 10) Chrome/143.0 Mobile Safari/537.36');
  assert.ok(/Install anyway/.test(android) && !/Certificate Trust Settings|Safari/.test(android));
  assert.strictEqual(phone.state().setup.kind, 'android');
  const apple = await as('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Safari/604.1');
  assert.ok(/Certificate Trust Settings/.test(apple) && !/Install anyway|Chrome/.test(apple));
  assert.strictEqual(phone.state().setup.kind, 'apple');
  // Without it, the phone goes to the app itself, and no code is in that address. The window shows the number to type.
  const on = await fetch(new URL('connect', url), { redirect: 'manual' });
  assert.deepStrictEqual([on.status, on.headers.get('location')], [302, `https://${HOST}:${port}/`]);
  const now = phone.state();
  assert.deepStrictEqual([now.step, now.trusted, now.setup], ['connect', false, null]);
  const { body } = await call('pair', { code: now.invite.pin.replace(' ', '') });
  assert.strictEqual(phone.state().waiting, body.waiting);
});

test('phone: a phone gets the name you give it, also after a new start, and keeps its access', { skip: noOpenssl }, async t => {
  let answer;
  const questions = [];
  const ask = async (q, check) => { questions.push([q.value, check('two\nlines'), check('x'.repeat(41)), check('')]); return answer; };
  const { phone, seen, call, port } = await begin({ ask });
  t.after(() => phone.stop());
  t.after(() => phone.watch(false));
  phone.watch(true);
  phone.act({ do: 'start' });
  await until(() => phone.state().on);
  phone.act({ do: 'connect' });
  const { body: { waiting: id }, cookie } = await call('pair', { code: phone.state().invite.pin.replace(' ', '') });
  phone.act({ do: 'control', id });
  const name = p => p.state().phones[0].name;
  const own = name(phone);
  const rename = async (p, to, expected) => { answer = to; const n = questions.length; p.act({ do: 'rename', id }); await until(() => questions.length > n); await until(() => name(p) === expected); };
  await rename(phone, '  Work phone ', 'Work phone');
  assert.deepStrictEqual(questions[0], [own, 'Use a single line of text.', 'Use up to 40 characters.', null]);
  await rename(phone, undefined, 'Work phone'); // closed without an answer
  phone.act({ do: 'rename', id: '0000' });
  assert.strictEqual(questions.length, 2);
  phone.stop();

  const next = await begin({ kept: seen.kept, port, ask });
  t.after(() => next.phone.stop());
  next.phone.restore();
  await until(() => next.phone.state().on);
  assert.strictEqual((await call('screen', {}, cookie)).status, 200);
  assert.deepStrictEqual([name(next.phone), next.phone.state().phones[0].control], ['Work phone', true]);
  await rename(next.phone, '', own); // empty: its own name again
});

test('phone: the window lists the shared terminals, opens one here and closes one', { skip: noOpenssl || noTmux }, async t => {
  let list = [{ id: 'a', program: 'claude', folder: 'boat', session: '4', pid: 1, tty: '/dev/pts/9' }];
  const closed = [];
  const { phone, seen } = await begin({ shared: { available: true, list: async () => list, close: async x => { closed.push(x.id); list = []; } } });
  t.after(() => phone.watch(false));
  phone.watch(true);
  await until(() => phone.state().terminals.open.length);
  assert.deepStrictEqual(phone.state().terminals.open, [{ id: 'a', program: 'claude', folder: 'boat' }]);
  phone.act({ do: 'show', id: 'b' });
  phone.act({ do: 'show', id: 'a' });
  assert.deepStrictEqual(seen.shown, ['4']);
  phone.act({ do: 'close', id: 'a' });
  await until(() => !phone.state().terminals.open.length);
  assert.deepStrictEqual(closed, ['a']);
});

test('phone: on another network it is paused, until you turn it on there', { skip: noOpenssl }, async t => {
  let place = 'home', late = 0;
  const real = Date.now;
  t.after(() => { Date.now = real; });
  Date.now = () => real() + late;
  const { phone, seen, call } = await begin({ wifi: wifi({ network: async () => place }) });
  t.after(() => phone.stop());
  const on = () => until(() => phone.state().on), networks = () => JSON.parse(seen.kept.phoneNetworks);
  const moved = to => { place = to; late += 60e3; phone.recheck(); };
  phone.act({ do: 'start' });
  await on();
  assert.deepStrictEqual(networks(), ['home']);
  moved('cafe'); // with the same address
  await until(() => phone.state().problem);
  assert.deepStrictEqual([phone.on(), phone.state().wanted, phone.state().on, phone.state().problem.elsewhere], [false, true, false, true]);
  await assert.rejects(call('ask'));
  place = 'home';
  phone.restore(); // or five seconds later by itself
  await on();
  assert.strictEqual(phone.state().problem, null);
  moved(null); // the router is away for a moment
  await new Promise(ok => setTimeout(ok, 20));
  assert.ok(phone.state().on);
  for (let i = 0; i < 2; i++) { moved(null); await new Promise(ok => setTimeout(ok, 20)); }
  assert.ok(phone.state().problem.elsewhere);
  place = 'cafe';
  phone.act({ do: 'start' }); // "Turn on here"
  await on();
  assert.deepStrictEqual(networks(), ['home', 'cafe']);
  phone.stop();

  place = 'train'; // and after a new start
  const next = await begin({ kept: seen.kept, wifi: wifi({ network: async () => place }) });
  t.after(() => next.phone.stop());
  next.phone.restore();
  await until(() => next.phone.state().problem?.elsewhere);
  assert.strictEqual(next.phone.state().on, false);
});

// Tailscale as a second address of this computer. macOS only has the first one.
const AWAY = '127.0.0.2', noSecond = noOpenssl || (process.platform === 'darwin' ? 'no second address' : false);
const withTailscale = more => { const card = wifi({ ts: { name: 'tailscale0', ip: AWAY }, tailscale() { return this.ts; }, ...more }); card.paths = () => ({ cert, key, away: { cert, key } }); return card; };

test('phone: with Tailscale it can be reached from anywhere, once you turn that on', { skip: noSecond }, async t => {
  const card = withTailscale();
  const { phone, seen, call, port } = await begin({ kept: { phoneTrusted: 'true' }, wifi: card });
  t.after(() => { phone.watch(false); phone.stop(); });
  phone.watch(true);
  phone.act({ do: 'start' });
  await until(() => phone.state().invite);
  assert.deepStrictEqual(phone.state().away, { found: true, on: false, wanted: false, moved: false, problem: null });
  await assert.rejects(call('state', {}, '', AWAY)); // not by itself

  const home = await call('pair', { code: phone.state().invite.pin.replace(' ', '') });
  phone.act({ do: 'view', id: home.body.waiting });
  phone.act({ do: 'away', on: true });
  await until(() => phone.state().both);
  // The phone that is connected learns the other address by itself. No code is needed for it.
  assert.deepStrictEqual([phone.state().step, phone.state().way], ['done', 'home']);
  assert.deepStrictEqual((await call('state', {}, home.cookie)).body.ways, [`https://${AWAY}:${port}`]);
  phone.act({ do: 'connect', to: 'away' }); // another phone
  await until(() => phone.state().invite);
  assert.deepStrictEqual([phone.state().step, phone.state().way, phone.state().origin], ['connect', 'away', `https://${AWAY}:${port}`]);
  const first = phone.state().invite.pin;
  phone.act({ do: 'way', to: 'home' });
  assert.strictEqual(phone.state().origin, `https://${HOST}:${port}`);
  phone.act({ do: 'way', to: 'constructor' });
  phone.act({ do: 'way', to: 'away' });
  assert.strictEqual((await call('pair', { code: first.replace(' ', '') }, '', AWAY)).status, 403); // the code of before
  const away = await call('pair', { code: phone.state().invite.pin.replace(' ', '') }, '', AWAY);
  phone.act({ do: 'control', id: away.body.waiting });

  // Both reach the same computer, each with its own rights and at any of the two addresses.
  assert.deepStrictEqual(phone.state().phones.map(p => p.control), [false, true]);
  for (const host of [HOST, AWAY]) assert.deepStrictEqual([(await call('screen', {}, home.cookie, host)).status, (await call('screen', {}, away.cookie, host)).status], [403, 200]);
  const foreign = await new Promise((ok, no) => https.get({ host: AWAY, port, path: '/', ca: fs.readFileSync(cert), agent: false, headers: { host: `${HOST}:${port}` } }, res => { res.resume(); ok(res.statusCode); }).on('error', no));
  assert.strictEqual(foreign, 403); // each one answers only for its own address

  // After a new start it is on again. Tailscale off and on again on this computer is a pause.
  phone.stop();
  const next = await begin({ kept: seen.kept, port, wifi: card });
  t.after(() => next.phone.stop());
  next.phone.restore();
  await until(() => next.phone.state().both);
  assert.deepStrictEqual([next.phone.state().step, next.phone.state().way], ['done', 'home']);
  card.ts = null;
  next.phone.look();
  assert.deepStrictEqual([next.phone.state().both, next.phone.state().on, next.phone.state().away], [false, true, { found: false, on: false, wanted: true, moved: false, problem: null }]);
  await assert.rejects(call('state', {}, away.cookie, AWAY));
  card.ts = { name: 'tailscale0', ip: '127.0.0.3' }; // another account
  next.phone.restore();
  assert.deepStrictEqual(next.phone.state().away, { found: true, on: false, wanted: false, moved: true, problem: null });
  card.ts = { name: 'tailscale0', ip: AWAY };
  next.phone.restore(); // or five seconds later by itself
  await until(() => next.phone.state().both);
  assert.strictEqual((await call('state', {}, away.cookie, AWAY)).status, 200);

  next.phone.act({ do: 'away', on: false });
  assert.deepStrictEqual([next.phone.state().away.wanted, next.phone.state().on, next.phone.state().step], [false, true, 'done']);
  await assert.rejects(call('state', {}, away.cookie, AWAY));
  assert.strictEqual((await call('state', {}, home.cookie)).status, 200);
});

test('phone: with Tailscale it stays on in another network, and only that way', { skip: noSecond }, async t => {
  let place = 'cafe', late = 0;
  const real = Date.now;
  t.after(() => { Date.now = real; });
  Date.now = () => real() + late;
  const card = withTailscale({ network: async () => place });
  const { phone, seen, call } = await begin({ kept: { phoneTrusted: 'true', phoneNetworks: '["home"]', phoneAway: `"${AWAY}"`, phoneOn: 'true' }, wifi: card });
  t.after(() => phone.stop());
  phone.restore();
  await until(() => phone.state().on && phone.state().problem);
  assert.deepStrictEqual([phone.on(), phone.state().both, phone.state().way, phone.state().problem.elsewhere], [true, false, 'away', true]);
  assert.match(phone.state().problem.text, /phones can only connect with Tailscale/);
  await assert.rejects(call('ask'));
  const { body: { waiting }, cookie } = await call('ask', {}, '', AWAY);
  phone.act({ do: 'control', id: waiting });
  assert.strictEqual((await call('state', {}, cookie, AWAY)).status, 200);
  place = 'home'; // both again, and the phone notices nothing
  phone.restore();
  await until(() => phone.state().both);
  assert.deepStrictEqual([phone.state().problem, phone.state().step], [null, 'done']);
  late += 60e3;
  place = 'cafe';
  phone.recheck();
  await until(() => phone.state().problem?.elsewhere);
  assert.deepStrictEqual([phone.state().on, (await call('state', {}, cookie, AWAY)).status], [true, 200]);
  phone.act({ do: 'start' }); // "Turn on here"
  await until(() => phone.state().both);
  assert.deepStrictEqual(JSON.parse(seen.kept.phoneNetworks), ['home', 'cafe']);
  Object.assign(card, { addresses: () => [], pick: async () => ({ all: [] }) }); // only a mobile network
  phone.look();
  await until(() => phone.state().problem);
  assert.deepStrictEqual([phone.state().on, phone.state().problem.waiting], [true, true]);
  assert.strictEqual((await call('state', {}, cookie, AWAY)).status, 200);
});

test('phone: a problem with one way leaves the other one on', { skip: noSecond }, async t => {
  const port = await freePort();
  const taken = net.createServer().listen(port, AWAY);
  await new Promise(ok => taken.on('listening', ok));
  t.after(() => taken.close());
  const kept = { phoneTrusted: 'true', phoneAway: `"${AWAY}"` };
  const one = await begin({ kept, port, wifi: withTailscale() });
  t.after(() => one.phone.stop());
  one.phone.act({ do: 'start' });
  await until(() => one.phone.state().on && one.phone.state().away.problem);
  assert.deepStrictEqual([one.phone.state().way, one.phone.state().problem], ['home', null]);
  assert.match(one.phone.state().away.problem, /already in use/);

  const both = [{ ip: '192.168.1.5', name: 'wlan0' }, { ip: '10.0.0.2', name: 'eth0' }];
  const two = await begin({ kept, wifi: withTailscale({ addresses: () => both, pick: async () => ({ all: both }) }) });
  t.after(() => two.phone.stop());
  two.phone.act({ do: 'start' });
  await until(() => two.phone.state().on && two.phone.state().problem);
  assert.deepStrictEqual([two.phone.state().way, two.phone.state().problem.choose], ['away', both]);

  const none = await begin({ kept, wifi: withTailscale({ prepare() { throw Object.assign(new Error('no'), { missing: 'mkcert' }); } }) });
  none.phone.act({ do: 'start' });
  await until(() => none.phone.state().problem);
  assert.deepStrictEqual([none.phone.on(), Boolean(none.phone.state().problem.command)], [false, true]);
});

test('phone: the first phone gets the code for Tailscale when you turn that on', { skip: noSecond }, async t => {
  const { phone, port } = await begin({ kept: { phoneTrusted: 'true' }, wifi: withTailscale() });
  t.after(() => { phone.watch(false); phone.stop(); });
  phone.watch(true);
  phone.act({ do: 'start' });
  await until(() => phone.state().invite);
  phone.act({ do: 'away', on: true });
  await until(() => phone.state().both);
  assert.deepStrictEqual([phone.state().step, phone.state().way, phone.state().origin], ['connect', 'away', `https://${AWAY}:${port}`]);
});

test('phone: the setup of a new phone goes over the way you choose', { skip: noSecond }, async t => {
  const { phone } = await begin({ wifi: withTailscale() });
  t.after(() => { phone.watch(false); phone.stop(); });
  phone.watch(true);
  phone.act({ do: 'start' });
  const at = () => phone.state().setup?.url && new URL(phone.state().setup.url).hostname;
  await until(() => at() === HOST);
  phone.act({ do: 'away', on: true });
  await until(() => at() === AWAY);
  const { url } = phone.state().setup;
  assert.match(await (await fetch(url)).text(), new RegExp(`fetch\\("https://${AWAY}:`)); // checked over the same way
  phone.act({ do: 'way', to: 'home' });
  await until(() => at() === HOST);
  await assert.rejects(fetch(url));
  assert.strictEqual(phone.state().step, 'prepare');
});

test('phone: one device can\'t take all the connections', { skip: noOpenssl || process.platform !== 'linux' }, async t => {
  const { phone, port } = await begin();
  t.after(() => phone.stop());
  phone.act({ do: 'start' });
  await until(() => phone.state().on);
  const many = Array.from({ length: 60 }, () => net.connect({ port, host: HOST, localAddress: '127.0.0.2' }).on('error', () => {}));
  t.after(() => many.forEach(s => s.destroy()));
  await until(() => many.filter(s => s.destroyed).length >= 44);
  const status = await new Promise((ok, no) => https.get(`https://${HOST}:${port}/`, { ca: fs.readFileSync(cert), agent: false }, res => { res.resume(); ok(res.statusCode); }).on('error', no));
  assert.strictEqual(status, 200);
});

test('phone: an alert goes to the phones that want it and aren\'t looking, once', { skip: noOpenssl }, async t => {
  const now = Date.now();
  const all = [{ at: now - 60e3, title: 'Before QuotaBoo started' }];
  const sent = [];
  let answer = 'sent', late = 0;
  const real = Date.now;
  t.after(() => { Date.now = real; });
  Date.now = () => real() + late;
  let locked = false;
  const { phone, seen, call } = await begin({ createRemote: () => ({ ...remote, locked: () => locked }), alerts: at => all.filter(a => a.at > at), send: async (to, message, who) => { sent.push([to.endpoint, message.title, who.public]); return answer; } });
  t.after(() => phone.stop());
  phone.act({ do: 'start' });
  await until(() => phone.state().on);
  const { body: { waiting }, cookie } = await call('ask');
  assert.strictEqual(seen.asked, 1); // the window comes with the question, without a button on the laptop
  assert.strictEqual(phone.state().waiting, waiting);
  phone.act({ do: 'view', id: waiting });
  const { alertKey } = (await call('state', {}, cookie)).body;
  const endpoint = 'https://web.push.apple.com/abc';
  const keys = { p256dh: Buffer.from([4, ...Array(64).fill(1)]).toString('base64url'), auth: Buffer.alloc(16).toString('base64url') };
  assert.strictEqual((await call('alerts', { push: { endpoint, keys } }, cookie)).status, 200);
  assert.deepStrictEqual(sent, []); // nothing only to say that they are on
  phone.pass();
  all.push({ at: Date.now() + 1, title: 'While it looks' });
  phone.pass();
  assert.deepStrictEqual(sent, []); // the page shows that one itself
  late = 60e3;
  all.push({ at: Date.now(), title: 'Claude is done' }, { at: Date.now() + 1, title: 'In quiet hours', muted: true });
  phone.pass();
  phone.pass();
  assert.deepStrictEqual(sent.splice(0), [[endpoint, 'Claude is done', alertKey]]);
  locked = true; // Privacy mode
  all.push({ at: Date.now() + 2, title: 'Secret' });
  phone.pass();
  locked = false;
  phone.pass();
  assert.deepStrictEqual(sent, []);
  answer = 'gone'; // the icon was deleted from the phone
  all.push({ at: Date.now() + 12, title: 'Again' });
  phone.pass();
  await new Promise(ok => setTimeout(ok, 20));
  all.push({ at: Date.now() + 23, title: 'And again' });
  phone.pass();
  assert.deepStrictEqual(sent.map(s => s[1]), ['Again']);
  assert.strictEqual(JSON.parse(seen.kept.phoneSender).public, alertKey); // the same one at the next start
});

test('phone: another computer is added with the same number on both, and its alerts reach the phone', { skip: noOpenssl }, async t => {
  const sent = [];
  let there = [];
  const named = (host, get = () => []) => ({ locked: () => false, state: async () => ({ host, tools: [], sessions: [], alerts: get() }), action: async route => ({ route, host }) });
  const office = await begin({ createRemote: () => named('office', () => there) });
  const main = await begin({ createRemote: () => named('main'), send: async (to, a) => { sent.push(a.title); } });
  t.after(() => { main.phone.stop(); office.phone.stop(); });
  const both = [main, office];
  for (const { phone } of both) phone.act({ do: 'start' });
  await until(() => both.every(b => b.phone.state().on));
  const at = `${HOST}:${office.port}`;
  assert.deepStrictEqual(office.phone.state().addresses, [{ at, away: false }]);
  main.phone.act({ do: 'join', at });
  const { question, waiting } = await until(() => office.phone.state().waiting && office.phone.state());
  const joining = await until(() => main.phone.state().others.joining?.number && main.phone.state().others.joining);
  assert.deepStrictEqual([question.number, question.computer, office.seen.asked], [joining.number, true, 1]);
  main.phone.act({ do: 'agree' });
  office.phone.act({ do: 'control', id: waiting });
  const [one] = await until(() => { const { list } = main.phone.state().others; return list[0]?.name === 'office' && list; }); // what it calls itself
  assert.deepStrictEqual([one.on, one.gone, one.control], [true, false, true]);
  // There it is among the computers, not the phones.
  const computers = b => b.phone.state().others.list.map(c => [c.name, Boolean(c.id), c.here?.control]);
  assert.deepStrictEqual([office.phone.phones(), office.phone.state().step, office.phone.state().phones, computers(office).map(c => c.slice(1))], [0, 'done', [], [[false, true]]]);
  assert.deepStrictEqual(computers(main), [['office', true, undefined]]);
  assert.ok(!JSON.stringify(main.phone.state()).includes(JSON.parse(main.seen.kept.computers)[0].key)); // never in the window

  // A phone that isn't looking gets the alerts of both, with the name of the other computer.
  main.phone.act({ do: 'connect' });
  main.phone.watch(true);
  const { invite } = await until(() => main.phone.state().invite && main.phone.state());
  main.phone.watch(false);
  const { cookie, body } = await main.call('pair', { code: invite.pin.replace(' ', '') });
  main.phone.act({ do: 'control', id: body.waiting });
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  assert.strictEqual((await main.call('alerts', { push: { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: ecdh.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') } } }, cookie)).status, 200);
  const real = Date.now;
  t.after(() => { Date.now = real; });
  there = [{ at: real() + 5, title: 'Codex is done', body: 'Boat' }];
  let ahead = 0;
  Date.now = () => real() + ahead;
  ahead = 25000; // the phone looked long ago, and it is time to ask the other one again
  main.phone.pass();
  await until(() => sent.length);
  assert.deepStrictEqual(sent, ['office: Codex is done']);

  // Known again after a restart, and gone on both sides once it is removed.
  const { kept } = main.seen;
  main.phone.stop();
  const next = await begin({ port: main.port, kept, createRemote: () => named('main') });
  t.after(() => next.phone.stop());
  next.phone.restore();
  await until(() => next.phone.state().on);
  assert.deepStrictEqual(next.phone.state().others.list.map(c => c.id), [one.id]);
  next.phone.act({ do: 'drop', id: one.id });
  await until(() => !office.phone.state().others.list.length);
  assert.deepStrictEqual(next.phone.state().others.list, []);
});

test('phone: one that comes another way is the same phone, when you say so', { skip: noOpenssl }, async t => {
  const { phone, seen, call } = await begin({ kept: { phoneTrusted: 'true' } });
  t.after(() => phone.stop());
  phone.act({ do: 'start' });
  await until(() => phone.state().on);
  const ask = async () => { const r = await call('ask'); return { id: r.body.waiting, cookie: r.cookie }; };
  const first = await ask();
  assert.deepStrictEqual(phone.state().question.like, []);
  phone.act({ do: 'control', id: first.id });
  phone.act({ do: 'access', id: first.id, role: 'view' }); // so the next one can't be taken for its icon by itself
  const second = await ask();
  assert.deepStrictEqual(phone.state().question.like, [{ id: first.id, name: 'Browser', control: false }]);
  phone.act({ do: 'same', id: second.id, as: 'nobody' });
  assert.strictEqual(phone.state().waiting, second.id);
  phone.act({ do: 'same', id: second.id, as: first.id });
  assert.deepStrictEqual([phone.phones(), phone.state().waiting, phone.state().twins], [1, null, null]);
  assert.deepStrictEqual((await call('state', {}, second.cookie)).body.control, false);
  assert.strictEqual((await call('state', {}, first.cookie)).status, 200);

  // Allowed as another one. It asks once, until you answer.
  const third = await ask();
  phone.act({ do: 'control', id: third.id });
  assert.deepStrictEqual(phone.state().twins, [first.id, third.id]);
  phone.act({ do: 'apart', id: first.id, other: third.id });
  assert.deepStrictEqual([phone.state().twins, phone.phones(), JSON.parse(seen.kept.phonesApart)], [null, 2, [`${first.id},${third.id}`]]);
  phone.act({ do: 'combine', id: first.id, other: third.id });
  assert.deepStrictEqual([phone.phones(), (await call('state', {}, third.cookie)).body.control], [1, false]);
  phone.act({ do: 'remove', id: first.id });
  for (const { cookie } of [first, second, third]) assert.strictEqual((await call('state', {}, cookie)).status, 401);
});

test('phone: another network can be picked while it is on, and one that is gone is found anew', { skip: noSecond }, async t => {
  const both = [{ ip: HOST, name: 'wlan0' }, { ip: AWAY, name: 'eth0' }];
  let now = both;
  const { phone } = await begin({ kept: { phoneTrusted: 'true' }, wifi: wifi({ addresses: () => now, pick: async ip => ({ ip: now.some(a => a.ip === ip) ? ip : now[0].ip }) }) });
  t.after(() => phone.stop());
  phone.act({ do: 'start' });
  await until(() => phone.state().on);
  assert.deepStrictEqual(phone.state().networks, both);
  phone.act({ do: 'start', ip: AWAY });
  await until(() => phone.state().on && phone.state().addresses[0].at.startsWith(AWAY));
  now = both.slice(0, 1);
  phone.look();
  await until(() => phone.state().on && phone.state().addresses[0].at.startsWith(HOST));
  assert.strictEqual(phone.state().problem, null);
});

test('phone: two computers that use each other are one line each', { skip: noOpenssl }, async t => {
  const named = host => ({ locked: () => false, state: async () => ({ host, tools: [], sessions: [], alerts: [] }), action: async () => ({}) });
  const name = require('os').hostname().slice(0, 40); // both are this computer here, and longer names are cut
  const [a, b] = [await begin({ createRemote: () => named(name) }), await begin({ createRemote: () => named(name) })];
  t.after(() => { a.phone.stop(); b.phone.stop(); });
  for (const { phone } of [a, b]) phone.act({ do: 'start' });
  await until(() => [a, b].every(x => x.phone.state().on));
  for (const [one, two] of [[a, b], [b, a]]) {
    one.phone.act({ do: 'join', at: `${HOST}:${two.port}` });
    const id = await until(() => two.phone.state().waiting);
    await until(() => one.phone.state().others.joining?.number);
    one.phone.act({ do: 'agree' });
    two.phone.act({ do: 'control', id });
    await until(() => one.phone.state().others.list.some(c => c.id && c.on));
  }
  for (const { phone } of [a, b]) assert.deepStrictEqual([phone.phones(), phone.state().others.list.map(c => [c.name, Boolean(c.id), c.here?.control])], [0, [[name, true, true]]]);
  const [{ id, here }] = a.phone.state().others.list;
  a.phone.act({ do: 'drop', id, device: here.id });
  assert.deepStrictEqual(a.phone.state().others.list, []);
  await until(() => !b.phone.state().others.list[0]?.here); // gone there as well
});
