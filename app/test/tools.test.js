'use strict';
// The programs that come with the installers. Nothing is fetched here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { deflateRawSync } = require('zlib');
const { getTools, FILES } = require('../get-tools.js');
const { PSMUX } = require('../../shared-terminals.js');

const sha = data => crypto.createHash('sha256').update(data).digest('hex');
function zip(files) {
  const parts = [], list = [];
  let at = 0;
  for (const [name, text, how] of files) {
    const data = how ? deflateRawSync(text) : Buffer.from(text), n = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(how, 8); head.writeUInt32LE(data.length, 18); head.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(how, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt16LE(n.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(head, n, data);
    list.push(entry, n);
    at += 30 + n.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...list, end]);
}

test('tools: only the exact files that were checked get into the installers', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'quotaboo-tools-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const pack = zip([['LICENSE', 'free', 0], ['psmux.exe', 'the program', 8], ['tmux.exe', 'another', 0]]), plain = Buffer.from('certificates');
  const files = { 'win32-x64': [['mkcert.exe', 'https://a/mkcert.exe', sha(plain)], ['psmux.exe', 'https://a/psmux.zip', sha(pack)]] };
  let asked = [];
  const get = async url => { asked.push(url); return url.endsWith('.zip') ? pack : plain; };
  const dir = await getTools('win32', 'x64', { base, get, files });
  assert.equal(dir, path.join(base, 'win-x64'));
  assert.deepEqual(['mkcert.exe', 'psmux.exe'].map(f => fs.readFileSync(path.join(dir, f), 'utf8')), ['certificates', 'the program']);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'mkcert.exe')).mode & 0o111, 0o111);
  asked = [];
  await getTools('win32', 'x64', { base, get, files });
  assert.deepEqual(asked, []); // it has them already
  await assert.rejects(getTools('win32', 'x64', { base: path.join(base, 'b'), get: async () => Buffer.from('something else'), files }), /another file/);
  assert.ok(!fs.existsSync(path.join(base, 'b', 'win-x64', 'psmux.exe')));
  await assert.rejects(getTools('win32', 'ia32', { base, get }), /No programs are known/);
});

test('tools: every system that gets an installer has its programs', () => {
  assert.deepEqual(Object.keys(FILES).sort(), ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']);
  for (const [system, list] of Object.entries(FILES)) {
    assert.deepEqual(list.map(([name]) => name), system.startsWith('win') ? ['mkcert.exe', 'psmux.exe'] : ['mkcert']);
    for (const [, url, hash] of list) { assert.match(url, /^https:\/\/github\.com\/(?:FiloSottile\/mkcert|psmux\/psmux)\/releases\/download\/v[\d.]+\//); assert.match(hash, /^[0-9a-f]{64}$/); }
  }
  const { build } = require('../package.json');
  assert.equal(build.beforePack, './get-tools.js');
  assert.ok(build.deb.depends.includes('tmux')); // the Linux package has its own way to bring it along
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'LICENSES.txt'), 'utf8'), new RegExp(`mkcert 1\\.4\\.4[^]*The mkcert Authors[^]*psmux ${PSMUX.replace(/\./g, '\\.')}[^]*MIT License`));
});

test('tools: psmux gets a place of its own, once, and an older one goes', async t => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'quotaboo-tools-'));
  t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  const { execFileSync } = require('child_process');
  const from = path.join(data, 'installer.exe'), at = path.join(data, 'tools', `psmux-${PSMUX}`, 'psmux.exe');
  fs.writeFileSync(from, 'new');
  fs.mkdirSync(path.join(data, 'tools', 'psmux-1.0.0'), { recursive: true });
  const run = () => execFileSync(process.execPath, ['-e', `const s = require(${JSON.stringify(path.join(__dirname, '..', '..', 'shared-terminals.js'))}); s.bringPsmux(${JSON.stringify(from)}).then(() => console.log(s.findTmux('win32')));`],
    { encoding: 'utf8', env: { ...process.env, QUOTABOO_DATA_DIR: data, ELECTRON_RUN_AS_NODE: '1' } }).trim();
  assert.equal(run(), at);
  assert.equal(fs.readFileSync(at, 'utf8'), 'new');
  assert.deepEqual(fs.readdirSync(path.join(data, 'tools')), [`psmux-${PSMUX}`]);
  fs.writeFileSync(from, 'newer'); // the same version is there already, and may be running
  run();
  assert.equal(fs.readFileSync(at, 'utf8'), 'new');
});
