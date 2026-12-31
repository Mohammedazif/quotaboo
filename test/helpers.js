'use strict';
// A made-up home for one test file: nothing here reads your own chats or settings, and no alert reaches your desktop.
// Require this before any of QuotaBoo's scripts, because they look up their folders when they load.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const SOURCE = path.resolve(__dirname, '..');
const linux = process.platform === 'linux';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotaboo-'));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const lines = rows => rows.map(r => JSON.stringify(r) + '\n').join('');
const readJson = (file, other) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return other; } };

// The folders of a home at `dir`. Its notify-send writes each alert to a file, see sent().
function envOf(dir, more = {}) {
  put(`${dir}/bin/notify-send`, `#!/bin/sh\nwhile [ "$#" -gt 2 ]; do shift; done\nprintf '%s\\n' "$1 $2" >> "${dir}/sent"\n`);
  fs.chmodSync(`${dir}/bin/notify-send`, 0o755);
  const temp = path.join(dir, 'tmp');
  fs.mkdirSync(temp, { recursive: true });
  return { ...process.env, PATH: `${dir}/bin${path.delimiter}${process.env.PATH}`, HOME: dir, USERPROFILE: dir, TMPDIR: temp, TEMP: temp, TMP: temp, TMUX_TMPDIR: temp, ...(linux ? {} : { QUOTABOO_SILENT: '1' }), QUOTABOO_OFFLINE: '1',
    CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_GEMINI_DIR: `${dir}/gemini`, QUOTABOO_DATA_DIR: `${dir}/data`, ...more };
}
const sent = dir => { try { return fs.readFileSync(`${dir}/sent`, 'utf8').trim().split('\n'); } catch { return []; } };

// Reads the logs in `dir` as if it were `now`, and returns what the displays get. limits: what each AI last answered,
// like { codex: { at, plan, windows } }. The real commands are never asked.
function collectIn(dir, { now = Date.now(), limits = {}, env = {} } = {}) {
  for (const id of ['claude', 'codex', 'antigravity']) {
    const file = `${dir}/data/${id}-limits.json`;
    put(file, JSON.stringify({ ...readJson(file, {}), ...limits[id], tried: now }));
  }
  const code = `const n=${now},D=Date;globalThis.Date=class extends D{constructor(...a){if(a.length)super(...a);else super(n)}static now(){return n}};
    require(${JSON.stringify(path.join(SOURCE, 'collector.js'))}).collect().then(r => process.stdout.write(JSON.stringify(r)), e => { console.error(e); process.exitCode = 1; });`;
  return JSON.parse(execFileSync(process.execPath, ['-e', code], { encoding: 'utf8', maxBuffer: 16 << 20, env: envOf(dir, env) }));
}

Object.assign(process.env, envOf(root));
module.exports = { SOURCE, root, linux, put, lines, readJson, envOf, sent, collectIn };
