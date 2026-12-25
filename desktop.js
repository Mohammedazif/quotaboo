'use strict';
// The desktop monitor: one for each data folder, however many editor windows are open. The window that opened it keeps
// it up to date, and it closes together with that window.
// The native programs only get a short text: no paths, chats or logs. Each one runs only while the lock holds its own
// key, so there are never two, whatever happened to the one before.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { randomBytes } = require('crypto');
const { WIN, alive } = require('./platform.js');

const BEAT = 5000; // how often the text is brought up to date and the lock is touched

// Names of AIs and percentages only, so this can stay as it is in Privacy mode.
function snapshot(data, now = Date.now()) {
  if (!data) return 'Waiting for a reading…';
  const rows = [];
  for (const t of Object.values(data.tools)) {
    if (!t.installed || t.dormant || data.settings['show' + t.name] === false) continue;
    const limits = t.limits.filter(l => l.short && !l.expired && (!l.resetsAt || l.resetsAt > now));
    const values = limits.map(l => l.short + ' ' + Math.max(0, Math.round(100 - l.percent)) + '%').join('   ');
    rows.push(t.name + '   ' + (values || 'No reading'));
  }
  if (!rows.length) return 'No AI to show.';
  const stale = now - Date.parse(data.generatedAt) > 180000;
  return ['Quota left', '', ...rows, '', (stale ? 'Last reading ' : 'Updated ') + data.updatedLabel].join('\n');
}

// Each system's own scripting program. On Windows, script files only run when that is allowed for this one start.
function program(system, file, key) {
  const helper = name => path.join(__dirname, 'desktop', name);
  if (system === 'win32') return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-File', helper('monitor.ps1'), file, key]];
  if (system === 'darwin') return ['/usr/bin/osascript', ['-l', 'JavaScript', helper('monitor.js'), file, key]];
  const own = '/usr/bin/python3'; // another Python in the path often has no GTK
  return [fs.existsSync(own) ? own : 'python3', [helper('monitor.py'), file, key]];
}

// VS Code from Snap uses its own GTK, which the system's Python can't. The values from before have a name of their own.
function environment() {
  const env = { ...process.env };
  for (const kept of Object.keys(env).filter(name => name.endsWith('_VSCODE_SNAP_ORIG'))) {
    const name = kept.replace('_VSCODE_SNAP_ORIG', '');
    if (env[kept]) env[name] = env[kept]; else delete env[name];
  }
  return env;
}

// Why a program stopped, from its own words. PowerShell begins with the reason, and the others end with it.
function reason(system, said) {
  const text = system === 'win32' ? said.trim().split(/\r?\n\s*(?:\+|At )/)[0] : said.trim().split('\n').pop();
  return text.replace(/\s+/g, ' ').slice(0, 200);
}

function launch(dir, warn, start = program) {
  const at = name => path.join(dir, 'monitor.' + name);
  const key = process.pid + '-' + randomBytes(6).toString('hex');
  const holder = () => { try { return fs.readFileSync(at('pid'), 'utf8'); } catch { return ''; } };
  const began = Date.now();
  let child, timer, shown, ended = false, said = '';

  // problem: why it isn't there, unless it was closed on purpose.
  function end(problem) {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    if (holder() === key) for (const name of ['pid', 'txt', 'show']) try { fs.rmSync(at(name), { force: true }); } catch { /* in use, and free again soon, see below */ }
    if (problem) warn('The QuotaBoo monitor ' + (Date.now() - began < 10000 ? 'could not open' : 'stopped') + '. ' + problem);
  }
  function update() {
    if (holder() !== key) return; // another window has it now
    try {
      const now = new Date();
      fs.utimesSync(at('pid'), now, now);
      let data = null;
      try { data = JSON.parse(fs.readFileSync(path.join(dir, 'latest-2.json'), 'utf8')); } catch { if (shown) return; }
      const text = snapshot(data);
      if (text !== shown) { fs.writeFileSync(at('txt'), text, { mode: 0o600 }); shown = text; }
    } catch { /* try next time */ }
  }

  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    // It is open already if its window still runs and touches the lock. A number alone isn't enough: after a crash or a
    // restart it can belong to any other program.
    const touched = fs.statSync(at('pid'), { throwIfNoEntry: false })?.mtimeMs;
    if (Math.abs(Date.now() - touched) < 6 * BEAT && alive(parseInt(holder(), 10))) {
      fs.writeFileSync(at('show'), ''); // asks it to come to the front
      return undefined;
    }
    fs.writeFileSync(at('pid'), key, { mode: 0o600 });
    update();
    const [bin, args] = start(process.platform, at('txt'), key);
    child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: environment() });
    child.on('error', e => end(e.code === 'ENOENT' ? path.basename(bin) + ' was not found.' : e.message))
      .on('exit', code => setTimeout(() => end(code ? reason(process.platform, said) || 'It ended with code ' + code + '.' : null), 200)); // its last words can arrive after it
    child.stderr?.setEncoding('utf8').on('data', text => { said = (said + text).slice(-4000); });
    timer = setInterval(update, BEAT);
    return {
      pid: child.pid,
      dispose() {
        end();
        // Without its lock it closes by itself within a second. On Windows it has to, or its tray icon would stay behind.
        if (WIN) setTimeout(() => child.kill(), 3000).unref(); else child.kill();
      },
    };
  } catch (e) { end(e.message); return undefined; }
}
module.exports = { snapshot, program, reason, launch };
