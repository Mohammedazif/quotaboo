'use strict';
// Phone access without Electron: a real server on this computer only, and a made-up phone that connects to it.
const { root } = require('../../test/helpers.js');
const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const net = require('net');
const path = require('path');
const { create } = require('../phone.js');

const HOST = '127.0.0.1';
const noOpenssl = spawnSync('openssl', ['version']).error ? 'openssl is missing' : false;
const freePort = () => new Promise(ok => { const s = net.createServer().listen(0, HOST, () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const until = async look => { for (let n = 0; n < 200; n++) { const r = look(); if (r) return r; await new Promise(ok => setTimeout(ok, 20)); } throw new Error('Waited too long'); };

const cert = path.join(root, 'cert.pem'), key = path.join(root, 'key.pem');
function wifi(more = {}) {
  return { here: true, addresses() { return this.here ? [{ ip: HOST, name: 'wlan0', usual: true }] : [{ ip: '10.9.9.9', name: 'wlan0', usual: true }]; }, address: ip => ip || HOST, paths: () => ({ cert, key }),
    prepare() {
      if (!fs.existsSync(cert)) {
        put(path.join(root, 'openssl.cnf'), '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=Test laptop\n[ext]\nsubjectAltName=IP:127.0.0.1\n');
        execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-config', path.join(root, 'openssl.cnf'), '-keyout', key, '-out', cert], { stdio: 'pipe' });
      }
      const x = new crypto.X509Certificate(fs.readFileSync(cert));
      return { bytes: x.raw, fingerprint: x.fingerprint256, name: 'Test <laptop>' };
    }, ...more };
}
const put = (file, text) => fs.writeFileSync(file, text);
const remote = { locked: () => false, state: async () => ({ host: 'laptop', tools: [] }), action: async route => ({ route }) };

async function begin(more = {}) {
  const seen = { asked: 0, remembered: null, projects: null };
  const port = await freePort();
  const phone = create({ port, wifi: wifi(), findBin: () => '/usr/bin/tmux', projects: () => ['/boat'], createRemote: o => { seen.projects = o.projects; return remote; }, asked: () => { seen.asked++; }, remember: v => { seen.remembered = v; }, ...more });
  const call = (route, body = {}, cookie = '') => new Promise((ok, no) => {
    const origin = `https://${HOST}:${port}`;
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
  assert.match(invite.pin, /^\d{5} \d{5}$/);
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
  assert.deepStrictEqual([phone.phones(), phone.state().step, seen.remembered], [1, 'done', true]);
  assert.deepStrictEqual((await call('screen', {}, asked.cookie)).body, { route: 'screen' });
  phone.act({ do: 'remove', id: asked.body.waiting });
  assert.strictEqual((await call('state', {}, asked.cookie)).status, 401);
  assert.ok(phone.state().invite); // ready for the next one
  phone.act({ do: 'stop' });
  assert.strictEqual(phone.on(), false);
  await assert.rejects(call('state'));
});

test('phone: "Only the dashboard" can\'t reach terminals or chats, and a refused phone gets nothing', { skip: noOpenssl }, async t => {
  const { phone, call } = await begin({ known: true });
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
  const { phone } = await begin({ known: true });
  t.after(() => { phone.watch(false); phone.stop(); });
  phone.act({ do: 'start' });
  await until(() => phone.on());
  assert.strictEqual(phone.state().invite, null);
  phone.watch(true);
  assert.ok(phone.state().invite);
});

test('phone: another network turns it off and says why', { skip: noOpenssl }, async t => {
  const card = wifi();
  const { phone } = await begin({ known: true, wifi: card });
  t.after(() => phone.stop());
  phone.act({ do: 'start' });
  await until(() => phone.on());
  card.here = false;
  phone.look();
  assert.strictEqual(phone.on(), false);
  assert.match(phone.state().problem.text, /network changed/);
});

test('phone: what stops it is said in words, with what to do', { skip: noOpenssl }, async t => {
  const missing = await begin({ wifi: wifi({ prepare() { throw Object.assign(new Error('no'), { missing: 'mkcert' }); } }) });
  missing.phone.act({ do: 'start' });
  assert.match(missing.phone.state().problem.command, /mkcert/);
  assert.strictEqual(missing.phone.on(), false);

  const both = [{ ip: '192.168.1.5', name: 'wlan0' }, { ip: '10.0.0.2', name: 'eth0' }];
  const several = await begin({ wifi: wifi({ addresses: () => both, address(ip) { if (!ip) throw new Error('several'); return ip; }, prepare() { throw new Error('chosen'); } }) });
  several.phone.act({ do: 'start' });
  assert.deepStrictEqual(several.phone.state().problem.choose, both);
  several.phone.act({ do: 'start', ip: '10.0.0.2' });
  assert.match(several.phone.state().problem.text, /chosen/);

  const none = await begin({ wifi: wifi({ addresses: () => [], address() { throw new Error('none'); } }) });
  none.phone.act({ do: 'start' });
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
