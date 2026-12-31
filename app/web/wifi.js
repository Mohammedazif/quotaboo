'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isIPv4 } = require('node:net');
const dgram = require('node:dgram');
const { execFile, execFileSync } = require('node:child_process');
const { X509Certificate, createHash, createPrivateKey } = require('node:crypto');

const isPrivate = ip => isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

// Every private address of this computer. usual: a Wi-Fi card or cable, not a VPN or a container's bridge.
function addresses() {
  let interfaces;
  try { interfaces = os.networkInterfaces(); }
  catch { throw Error('Cannot read network interfaces. Run this command in a regular terminal with network access.'); }
  return Object.entries(interfaces).flatMap(([name, entries]) =>
    entries.filter(i => !i.internal && isPrivate(i.address)).map(i => ({ name, ip: i.address, usual: /^(wl|en|eth|wi-?fi)/i.test(name) })));
}

const isTailscale = ip => isIPv4(ip) && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip);
// This computer in the user's private Tailscale network, or null. Its addresses are 100.64.0.0/10, but other networks give out
// such addresses too. So it has to be Tailscale's own card, which has no name of its own on macOS, only its IPv6 range there.
function tailscale() {
  let interfaces;
  try { interfaces = os.networkInterfaces(); } catch { return null; }
  for (const [name, entries] of Object.entries(interfaces)) {
    const own = /^tailscale/i.test(name) || (/^utun\d+$/.test(name) && entries.some(i => /^fd7a:115c:a1e0:/i.test(i.address)));
    const card = own && entries.find(i => !i.internal && isTailscale(i.address));
    if (card) return { name, ip: card.address };
  }
  return null;
}

function address(requested) {
  const local = addresses();
  if (requested !== undefined) {
    if (!local.some(i => i.ip === requested)) throw Error('Choose a private IPv4 address assigned to this computer.');
    return requested;
  }
  // Do not guess between adapters or automatically choose a VPN or container bridge.
  const candidates = local.filter(i => i.usual);
  if (candidates.length === 1) return candidates[0].ip;
  const list = local.map(i => i.name + ' ' + i.ip).join(', ');
  throw Error((list ? 'Local addresses: ' + list + '. ' : 'Connect to your home network. ') +
    'Specify this computer with --host followed by its IPv4 address.');
}

const output = (bin, args) => new Promise(done => execFile(bin, args, { timeout: 3000, windowsHide: true }, (err, out) => done(err ? '' : out)));
const text = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const number = hex => hex.match(/../g).reverse().map(b => parseInt(b, 16)).join('.');
const routes = async system => (system === 'linux' ? text('/proc/net/route') : system === 'win32' ? output('route', ['print', '-4', '0.0.0.0']) : output('netstat', ['-rn', '-f', 'inet']));
// This card's way out, from the list that each system has: the router's address, and its cost. The system takes the cheapest.
function routeIn(system, list, { name, ip }) {
  for (const [at, line] of list.split('\n').entries()) {
    const f = line.trim().split(/\s+/);
    if (system === 'linux' ? f[0] === name && f[1] === '00000000' && /^[\dA-F]{8}$/i.test(f[2]) && f[2] !== '00000000' : system === 'win32' ? f[0] === '0.0.0.0' && f[1] === '0.0.0.0' && f[3] === ip : f[0] === 'default' && f[3] === name) {
      const router = system === 'linux' ? number(f[2]) : system === 'win32' ? f[2] : f[1];
      if (isIPv4(router)) return { router, cost: Number(system === 'linux' ? f[6] : system === 'win32' ? f[4] : at) || 0 };
    }
  }
  return null;
}
const routerIn = (...where) => routeIn(...where)?.router ?? null;
// The address for phones on the home network: the card with a router. The ones that VirtualBox, VMware and others add have none,
// although Windows calls them Ethernet too. chosen: the one you picked yourself, as long as this computer has it.
// all: it can't be told, so you have to pick.
async function pick(chosen, system = process.platform) {
  const local = addresses();
  if (local.some(a => a.ip === chosen)) return { ip: chosen };
  const list = await routes(system);
  const out = local.map(a => ({ ...a, way: routeIn(system, list, a) })).filter(a => a.way).sort((a, b) => a.way.cost - b.way.cost);
  const cards = out.filter(a => a.usual);
  if (cards.length) return { ip: cards[0].ip };
  // A card with a name of its own, or a network without a router. Never a VPN, or the bridge of a container.
  for (const some of [out.filter(a => !/^(tun|tap|utun|ppp|wg|zt|ham|docker|br-|veth|virbr|vmnet|vethernet)|vpn/i.test(a.name)), local.filter(a => a.usual)]) if (some.length === 1) return { ip: some[0].ip };
  return { all: local };
}
// The number of its network card, which no other router has.
function cardIn(list, router) {
  const line = list.split('\n').find(l => l.split(/[\s()]+/).includes(router));
  const card = /(?:^|\s)((?:[\da-f]{1,2}[:-]){5}[\da-f]{1,2})(?:\s|$)/i.exec(line || '')?.[1].toLowerCase().split(/[:-]/).map(b => b.padStart(2, '0')).join(':');
  return card && card !== '00:00:00:00:00:00' ? card : null;
}
// Tells this network apart from any other, also from one with the same addresses. Nothing when it can't be told.
async function network(ip, system = process.platform) {
  const card = addresses().find(a => a.ip === ip);
  if (!card) return null;
  const router = routerIn(system, await routes(system), { ...card, ip });
  if (!router) return null;
  // The system only knows the router's card after it sent something there. One empty message is enough.
  await new Promise(done => {
    const s = dgram.createSocket('udp4').on('error', () => done());
    s.send(Buffer.alloc(1), 9, router, () => { s.close(); setTimeout(done, 150); });
  });
  const found = cardIn(system === 'linux' ? text('/proc/net/arp') : await output('arp', system === 'win32' ? ['-a', router] : ['-n', router]), router);
  return found && createHash('sha256').update(found).digest('base64url').slice(0, 22);
}

// all: how many connections a server takes. each: how many of them one device can have, so it can't keep the others out.
function fair(server, { all, each }) {
  const open = new Map();
  server.maxConnections = all;
  server.prependListener('connection', socket => {
    const from = socket.remoteAddress, n = (open.get(from) || 0) + 1;
    if (n > each) { socket.destroy(); return; }
    open.set(from, n);
    socket.once('close', () => { if (open.get(from) > 1) open.set(from, open.get(from) - 1); else open.delete(from); });
  });
  return server;
}

function paths(home = os.homedir()) {
  const dir = path.join(home, '.config', 'quotaboo', 'wifi');
  return { cert: path.join(dir, 'server.pem'), key: path.join(dir, 'server-key.pem'),
    check: { cert: path.join(dir, 'check.pem'), key: path.join(dir, 'check-key.pem') },
    // For Tailscale. Others on the home network don't have to see that address in the certificate.
    away: { cert: path.join(dir, 'away.pem'), key: path.join(dir, 'away-key.pem'),
      check: { cert: path.join(dir, 'away-check.pem'), key: path.join(dir, 'away-check-key.pem') } } };
}

// The certificate from last time, if it still fits. A phone that knows it would be warned about another one.
function kept({ host, cert, key }, ca) {
  try {
    const root = new X509Certificate(fs.readFileSync(path.join(ca, 'rootCA.pem')));
    const leaf = new X509Certificate(fs.readFileSync(cert));
    return leaf.verify(root.publicKey) && Boolean(leaf.checkIP(host)) && leaf.checkPrivateKey(createPrivateKey(fs.readFileSync(key))) &&
      Date.parse(leaf.validTo) - Date.now() > 30 * 864e5;
  } catch { return false; }
}

// Keep this CA separate from any existing developer CA. No system trust changes.
// fresh: always a new certificate, which no phone has accepted by hand before.
function prepare({ host, cert, key, fresh = false, bin = 'mkcert' }, run = execFileSync) {
  const dir = path.dirname(cert);
  const ca = path.join(dir, 'authority');
  const phone = path.join(dir, 'phone');
  for (const folder of [dir, ca, phone]) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (fresh || !kept({ host, cert, key }, ca)) try {
    run(bin, ['-cert-file', cert, '-key-file', key, host], {
      env: { ...process.env, CAROOT: ca }, stdio: 'pipe', windowsHide: true,
    });
  } catch (e) {
    if (e.code === 'ENOENT') throw Object.assign(Error('Install mkcert first. On Linux Mint run sudo apt install mkcert tmux'), { missing: 'mkcert' });
    throw e;
  }
  const root = new X509Certificate(fs.readFileSync(path.join(ca, 'rootCA.pem')));
  const leaf = new X509Certificate(fs.readFileSync(cert));
  if (!root.ca || !leaf.verify(root.publicKey) || !leaf.checkIP(host)) throw Error('Could not verify the certificate.');
  const file = path.join(phone, 'QuotaBoo.cer');
  fs.writeFileSync(file, root.raw, { mode: 0o600 });
  return { file, bytes: root.raw, fingerprint: root.fingerprint256, name: /^CN=(.*)$/m.exec(root.subject)?.[1] || 'mkcert' };
}

// A certificate for another computer, from the authority that this one's phones trust. Nothing of it stays here.
async function certify({ hosts, bin = 'mkcert', dir = path.dirname(paths().cert) }) {
  if (!hosts.length || !hosts.every(isIPv4)) throw Error('Invalid address.');
  const to = fs.mkdtempSync(path.join(dir, 'for-'));
  try {
    const cert = path.join(to, 'cert.pem'), key = path.join(to, 'key.pem');
    await new Promise((ok, no) => execFile(bin, ['-cert-file', cert, '-key-file', key, ...hosts], { env: { ...process.env, CAROOT: path.join(dir, 'authority') }, timeout: 20000, windowsHide: true }, e => (e ? no(e) : ok())));
    return { cert: fs.readFileSync(cert, 'utf8'), key: fs.readFileSync(key, 'utf8') };
  } finally { fs.rmSync(to, { recursive: true, force: true }); }
}

module.exports = { certify, isPrivate, isTailscale, addresses, tailscale, address, pick, network, routerIn, cardIn, fair, paths, prepare };
