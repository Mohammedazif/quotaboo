'use strict';
// Starts the real app with a made-up home. On Linux without a screen, run it with xvfb-run.
const { root, linux, put, lines, envOf } = require('../../test/helpers.js');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// The phone also binds neighboring setup and trust ports. Windows can reserve them independently.
async function freePortBlock(offsets) {
  const bind = port => new Promise((resolve, reject) => {
    const server = require('node:net').createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
  for (let tries = 0; tries < 20; tries++) {
    const first = await bind(0), port = first.address().port, servers = [first];
    try {
      if (port + Math.max(...offsets) > 65535) continue;
      for (const offset of offsets) servers.push(await bind(port + offset));
      return port;
    } catch (e) {
      if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') throw e;
    } finally {
      await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    }
  }
  throw Error('Could not find a free block of ports for the phone test.');
}

test('the app opens the dashboard, asks its questions, and stays in the tray', { timeout: 100e3 }, async () => {
  const at = new Date().toISOString();
  const project = path.join(root, 'boat');
  put(path.join(project, 'readme.txt'), 'A blue boat');
  put(`${root}/claude/projects/p/0f5c1a52-7d11-4c3e-9b7a-5a1d3c9e2b10.jsonl`, lines([
    { type: 'user', timestamp: at, cwd: project, message: { role: 'user', content: 'Paint the boat' } },
    { type: 'assistant', timestamp: at, cwd: project, message: { id: 'm1', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: 1000, output_tokens: 500 } } }]));
  const reset = new Date(Date.now() + 3 * 864e5);
  const resetText = `${reset.toLocaleString('en-US', { month: 'short' })} ${reset.getDate()}, 6am`;
  for (const id of ['claude', 'codex', 'antigravity', 'grok']) put(`${root}/data/${id}-limits.json`, JSON.stringify({ tried: Date.now() + 36e5, ...(id === 'claude' ? { at, plan: 'max', limits: [{ label: 'session', percent: 30, resetText: null }, { label: 'week (all models)', percent: 40, resetText }] } : {}) }));
  put(`${root}/data/config.json`, JSON.stringify({ setupDone: true }));
  // Eight past weeks, which are the widest part of the Usage tab.
  const end = reset.setHours(6, 0, 0, 0);
  put(`${root}/data/state-9.json`, JSON.stringify({ version: 9, files: {}, peaks: { claude: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map(n => [end - n * 7 * 864e5, 30 + n])) } }));
  put(`${root}/claude/sessions/1.json`, JSON.stringify({ pid: process.pid, sessionId: '0f5c1a52-7d11-4c3e-9b7a-5a1d3c9e2b10', cwd: project, name: 'Boat', status: 'idle', updatedAt: Date.now() }));
  if (linux) for (const [name, does] of [['claude', 'exit 0'], ['x-terminal-emulator', `echo "$@" > "${root}/opened"`]]) { put(`${root}/bin/${name}`, `#!/bin/sh\n${does}\n`); fs.chmodSync(`${root}/bin/${name}`, 0o755); }
  const env = envOf(root, { QUOTABOO_SILENT: '1', QUOTABOO_APP_DIR: path.join(root, 'app'), TERM: 'dumb', XDG_CONFIG_HOME: path.join(root, 'config'), QUOTABOO_PHONE_PORT: String(await freePortBlock([1, 2, 7, 8, 9])), TMUX_TMPDIR: root }); // never the shared terminals of this computer
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [path.join(__dirname, 'inside.js'), ...(process.env.QUOTABOO_APP_ARGS || '').split(' ').filter(Boolean)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', said = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { said += d; });
  const code = await new Promise(done => child.on('close', done));
  const steps = Object.assign({}, ...out.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)));
  assert.ok(!steps.failed && steps.done, `${steps.failed || 'It ended early'}\nafter: ${Object.keys(steps).filter(k => k !== 'failed').pop()}\n${said.slice(-1500)}`);
  assert.strictEqual(code, 0);
  assert.ok(steps.dashboard.tabs.length > 3 && steps.dashboard.background);
  assert.deepStrictEqual(steps.page, { node: 'undefined,undefined,undefined', root: null });
  assert.deepStrictEqual(steps.stays, { at: 'quotaboo:', opened: ['https://example.com/away', 'https://example.com/tab'], windows: 1 });
  assert.deepStrictEqual(steps.files, [200, 404, 404, 404]);
  assert.deepStrictEqual([steps.input, steps.cancelled, steps.confirmed], ['Boat laptop', true, true]);
  assert.deepStrictEqual(steps.export, { wrong: 'Use at least 10 characters', toast: 'Exported 1 chat', opened: ['out.tar.gz'] });
  assert.deepStrictEqual(steps.monitor, { left: true, top: true });
  if (process.platform !== 'darwin') assert.deepStrictEqual(steps.popup, { left: true, fits: true, closed: true, listed: false });
  assert.deepStrictEqual(steps.phone, { left: 30, control: true, chat: { ask: 'Paint the boat', reply: 'Done.' }, alive: true, stayed: true, next: false, passed: [true, true], windows: 1, fits: [true, true], gone: true, wide: [], errors: [] });
  if (linux) assert.deepStrictEqual(steps.continued, [true, true]);
  assert.deepStrictEqual(steps.escape, [1, 0]);
  assert.strictEqual(steps['not saved'], true);
  assert.deepStrictEqual(steps.privacy, { notes: linux, windows: 1 });
  assert.ok(steps.saving.length && steps.saving.every(p => p.includes('showOverwriteConfirmation')));
  assert.deepStrictEqual(steps.tabs, []);
  assert.deepStrictEqual(steps.empty, []);
  assert.strictEqual(steps['after a crash'], true);
  assert.strictEqual(steps['comes back'], true);
  assert.deepStrictEqual(steps.errors, []);
  assert.deepStrictEqual(fs.readdirSync(path.join(root, 'data')).filter(n => /^monitor/.test(n)), []);
});

test('started with the computer, it is only in the tray until somebody opens it', { timeout: 70e3 }, async () => {
  const env = envOf(root, { QUOTABOO_SILENT: '1', QUOTABOO_APP_DIR: path.join(root, 'app-tray'), TERM: 'dumb', XDG_CONFIG_HOME: path.join(root, 'config-tray'), QUOTABOO_PHONE_PORT: String(await freePortBlock([1, 2])), TMUX_TMPDIR: root });
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [path.join(__dirname, 'tray.js'), '--in-tray', ...(process.env.QUOTABOO_APP_ARGS || '').split(' ').filter(Boolean)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', said = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { said += d; });
  await new Promise(done => child.on('close', done));
  const steps = Object.assign({}, ...out.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)));
  assert.deepStrictEqual(steps, { hidden: true, done: true }, said.slice(-1500));
});
