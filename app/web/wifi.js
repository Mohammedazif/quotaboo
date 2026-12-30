'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isIPv4 } = require('node:net');
const { execFileSync } = require('node:child_process');
const { X509Certificate, createPrivateKey } = require('node:crypto');

const isPrivate = ip => isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

// Every private address of this laptop. usual: a Wi-Fi card or cable, not a VPN or a container's bridge.
function addresses() {
  let interfaces;
  try { interfaces = os.networkInterfaces(); }
  catch { throw Error('Cannot read network interfaces. Run this command in a regular laptop terminal with network access.'); }
  return Object.entries(interfaces).flatMap(([name, entries]) =>
    entries.filter(i => !i.internal && isPrivate(i.address)).map(i => ({ name, ip: i.address, usual: /^(wl|en|eth|wi-?fi)/i.test(name) })));
}

function address(requested) {
  const local = addresses();
  if (requested !== undefined) {
    if (!local.some(i => i.ip === requested)) throw Error('Choose a private IPv4 address assigned to this laptop.');
    return requested;
  }
  // Do not guess between adapters or automatically choose a VPN or container bridge.
  const candidates = local.filter(i => i.usual);
  if (candidates.length === 1) return candidates[0].ip;
  const list = local.map(i => i.name + ' ' + i.ip).join(', ');
  throw Error((list ? 'Local addresses: ' + list + '. ' : 'Connect to your home Wi-Fi. ') +
    'Specify the laptop address with --host followed by its Wi-Fi IPv4 address.');
}

function paths(home = os.homedir()) {
  const dir = path.join(home, '.config', 'quotaboo', 'wifi');
  return { cert: path.join(dir, 'server.pem'), key: path.join(dir, 'server-key.pem'),
    check: { cert: path.join(dir, 'check.pem'), key: path.join(dir, 'check-key.pem') } };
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
function prepare({ host, cert, key, fresh = false }, run = execFileSync) {
  const dir = path.dirname(cert);
  const ca = path.join(dir, 'authority');
  const phone = path.join(dir, 'phone');
  for (const folder of [dir, ca, phone]) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (fresh || !kept({ host, cert, key }, ca)) try {
    run('mkcert', ['-cert-file', cert, '-key-file', key, host], {
      env: { ...process.env, CAROOT: ca }, stdio: 'pipe',
    });
  } catch (e) {
    if (e.code === 'ENOENT') throw Object.assign(Error('Install mkcert first. On Linux Mint run sudo apt install mkcert tmux'), { missing: 'mkcert' });
    throw e;
  }
  const root = new X509Certificate(fs.readFileSync(path.join(ca, 'rootCA.pem')));
  const leaf = new X509Certificate(fs.readFileSync(cert));
  if (!root.ca || !leaf.verify(root.publicKey) || !leaf.checkIP(host)) throw Error('Could not verify the Wi-Fi certificate.');
  const file = path.join(phone, 'QuotaBoo.cer');
  fs.writeFileSync(file, root.raw, { mode: 0o600 });
  return { file, bytes: root.raw, fingerprint: root.fingerprint256, name: /^CN=(.*)$/m.exec(root.subject)?.[1] || 'mkcert' };
}

module.exports = { isPrivate, addresses, address, paths, prepare };
