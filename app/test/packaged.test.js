'use strict';
// Starts the packaged app from dist/ with a made-up home, and looks at its window through the debugging port.
const { root, linux, put, lines, envOf } = require('../../test/helpers.js');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const WIN = process.platform === 'win32';
const dist = path.join(__dirname, '..', 'dist');
const places = linux ? ['linux-unpacked/quotaboo-app'] : WIN ? ['win-unpacked/QuotaBoo.exe'] : [`mac${process.arch === 'arm64' ? '-arm64' : ''}/QuotaBoo.app/Contents/MacOS/QuotaBoo`];
const wait = ms => new Promise(ok => setTimeout(ok, ms));
const freePort = () => new Promise(ok => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

test('the packaged app shows the dashboard, and starts only once', { timeout: 100e3 }, async () => {
  const bin = places.map(p => path.join(dist, p)).find(p => fs.existsSync(p));
  assert.ok(bin, `Not built: ${fs.existsSync(dist) ? fs.readdirSync(dist).join(', ') : 'no dist folder'}`);
  // The programs that come with it are there, and run.
  const tools = path.join(path.dirname(bin), ...(process.platform === 'darwin' ? ['..', 'Resources'] : ['resources']), 'tools');
  assert.match(execFileSync(path.join(tools, WIN ? 'mkcert.exe' : 'mkcert'), ['-version'], { encoding: 'utf8' }), /1\.4\.4/);
  if (WIN) assert.match(execFileSync(path.join(tools, 'psmux.exe'), ['-V'], { encoding: 'utf8' }), /3\.4\.0/);
  assert.match(fs.readFileSync(path.join(tools, 'LICENSES.txt'), 'utf8'), /mkcert[^]*psmux/);
  assert.ok(!fs.readdirSync(tools).some(f => f.endsWith('.sha256')));
  const at = new Date().toISOString();
  const project = path.join(root, 'boat');
  put(path.join(project, 'readme.txt'), 'A blue boat');
  put(`${root}/claude/projects/p/0f5c1a52-7d11-4c3e-9b7a-5a1d3c9e2b10.jsonl`, lines([
    { type: 'user', timestamp: at, cwd: project, message: { role: 'user', content: 'Paint the boat' } },
    { type: 'assistant', timestamp: at, cwd: project, message: { id: 'm1', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: 1000, output_tokens: 500 } } }]));
  for (const id of ['claude', 'codex', 'antigravity', 'grok']) put(`${root}/data/${id}-limits.json`, JSON.stringify({ tried: Date.now() + 36e5, ...(id === 'claude' ? { at, plan: 'max', limits: [{ label: 'session', percent: 30, resetText: null }] } : {}) }));
  put(`${root}/data/config.json`, JSON.stringify({ setupDone: true }));
  const env = envOf(root, { QUOTABOO_SILENT: '1', QUOTABOO_APP_DIR: path.join(root, 'app'), TERM: 'dumb', XDG_CONFIG_HOME: path.join(root, 'config') });
  delete env.ELECTRON_RUN_AS_NODE;
  const port = await freePort();
  const child = spawn(bin, [`--remote-debugging-port=${port}`], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '', ended = false;
  child.stderr.on('data', d => { said += d; });
  const end = new Promise(ok => child.on('close', code => { ended = true; ok(code); }));
  try {
    let page;
    for (const until = Date.now() + 45e3; !page && !ended && Date.now() < until; await wait(200)) page = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json()).then(all => all.find(p => p.url.startsWith('quotaboo://app/page/'))).catch(() => null);
    assert.ok(page, `No window\n${said.slice(-1500)}`);
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('No connection')); });
    let n = 0;
    const waiting = new Map();
    ws.onmessage = m => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result); };
    const text = () => new Promise(ok => { waiting.set(++n, r => ok(r.result.value)); ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression: 'document.body.innerText', returnByValue: true } })); });
    let shown = '';
    for (const until = Date.now() + 30e3; !/70%/.test(shown) && Date.now() < until; await wait(200)) shown = await text();
    assert.match(shown, /Claude[\s\S]*70%/);
    assert.match(shown, /boat/);
    ws.close();
    const second = spawn(bin, [], { env, stdio: 'ignore' });
    const code = await Promise.race([new Promise(ok => second.on('close', ok)), wait(15e3).then(() => 'still running')]);
    if (code === 'still running') second.kill();
    assert.strictEqual(code, 0);
    assert.strictEqual(ended, false);
  } finally {
    child.kill();
    if (await Promise.race([end, wait(8000).then(() => 'late')]) === 'late') child.kill('SIGKILL');
    await end;
    await wait(500); // its programs end with it
  }
});
