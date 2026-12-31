'use strict';
// The programs that come with the app, so nobody has to install them: mkcert makes the certificate for the phone, and psmux
// is tmux for Windows. They are fetched when the installers are made. Each has to be exactly the file that was checked here.
// By hand: node get-tools.js win32 x64
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { inflateRawSync } = require('zlib');
const { PSMUX } = require('../shared-terminals.js');

const MKCERT = 'https://github.com/FiloSottile/mkcert/releases/download/v1.4.4/mkcert-v1.4.4-';
const FILES = {
  'linux-x64': [['mkcert', `${MKCERT}linux-amd64`, '6d31c65b03972c6dc4a14ab429f2928300518b26503f58723e532d1b0a3bbb52']],
  'linux-arm64': [['mkcert', `${MKCERT}linux-arm64`, 'b98f2cc69fd9147fe4d405d859c57504571adec0d3611c3eefd04107c7ac00d0']],
  'darwin-x64': [['mkcert', `${MKCERT}darwin-amd64`, 'a32dfab51f1845d51e810db8e47dcf0e6b51ae3422426514bf5a2b8302e97d4e']],
  'darwin-arm64': [['mkcert', `${MKCERT}darwin-arm64`, 'c8af0df44bce04359794dad8ea28d750437411d632748049d08644ffb66a60c6']],
  'win32-x64': [['mkcert.exe', `${MKCERT}windows-amd64.exe`, 'd2660b50a9ed59eada480750561c96abc2ed4c9a38c6a24d93e30e0977631398'],
    ['psmux.exe', psmux('x64'), 'a66b6be7c13c6fa0dc3660a267b9e34eaa91a4eb7f07fbd55a0468018bd0f721']],
  'win32-arm64': [['mkcert.exe', `${MKCERT}windows-arm64.exe`, '793747256c562622d40127c8080df26add2fb44c50906ce9db63b42a5280582e'],
    ['psmux.exe', psmux('arm64'), 'b123398e3b37408032bc268b4da6e7a6eab5b56461e0c3414914513a57a7a5cf']],
};
function psmux(arch) { return `https://github.com/psmux/psmux/releases/download/v${PSMUX}/psmux-v${PSMUX}-windows-${arch}.zip`; }

// One file out of a zip.
function unzip(zip, name) {
  const end = zip.lastIndexOf('PK\x05\x06');
  for (let i = 0, at = zip.readUInt32LE(end + 16); i < zip.readUInt16LE(end + 10); i++) {
    const [how, size, long, extra, note] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32)];
    if (zip.toString('utf8', at + 46, at + 46 + long) === name) {
      const from = zip.readUInt32LE(at + 42), start = from + 30 + zip.readUInt16LE(from + 26) + zip.readUInt16LE(from + 28);
      const data = zip.subarray(start, start + size);
      return how ? inflateRawSync(data) : data;
    }
    at += 46 + long + extra + note;
  }
  throw new Error(`${name} is not in the zip.`);
}

// Named like electron-builder's ${os} and ${arch}, which package.json uses.
const folderOf = (system, arch, base = path.join(__dirname, 'tools')) => path.join(base, `${{ win32: 'win', darwin: 'mac' }[system] || system}-${arch}`);
async function getTools(system, arch, { base, get = async url => { const r = await fetch(url); if (!r.ok) throw new Error(`${r.status} for ${url}`); return Buffer.from(await r.arrayBuffer()); }, files = FILES } = {}) {
  const list = files[`${system}-${arch}`];
  if (!list) throw new Error(`No programs are known for ${system} ${arch}.`);
  const dir = folderOf(system, arch, base);
  fs.mkdirSync(dir, { recursive: true });
  await Promise.all(list.map(async ([name, url, sha]) => {
    const file = path.join(dir, name), mark = `${file}.sha256`; // what the file was made from
    try { if (fs.readFileSync(mark, 'utf8') === sha && fs.existsSync(file)) return; } catch { /* not there yet */ }
    const data = await get(url);
    const is = crypto.createHash('sha256').update(data).digest('hex');
    if (is !== sha) throw new Error(`${url} is another file than the one that was checked: ${is}`);
    fs.writeFileSync(file, url.endsWith('.zip') ? unzip(data, name) : data, { mode: 0o755 });
    fs.writeFileSync(mark, sha);
  }));
  return dir;
}

// electron-builder calls this before it packs the app for one system.
module.exports = async ({ electronPlatformName, arch }) => { await getTools(electronPlatformName, require('electron-builder').Arch[arch]); };
Object.assign(module.exports, { getTools, unzip, FILES });
if (require.main === module) getTools(process.argv[2] || process.platform, process.argv[3] || process.arch).then(dir => console.log(dir), e => { console.error(e.message); process.exitCode = 1; });
