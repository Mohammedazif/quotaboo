'use strict';
// The desktop monitor: one for each data folder, however many editor windows are open. The window that opened it keeps
// it up to date, and it closes together with that window.
// The native programs only get a short text: no paths, chats or logs. Each one runs only while the lock holds its own
// key, so there are never two, whatever happened to the one before.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { randomBytes } = require('crypto');
const { displayLimits } = require('./accounts.js');
const { WIN, alive } = require('./platform.js');

const BEAT = 5000; // how often the text is brought up to date and the lock is touched

// The same colours as in the panel icon's popup.
const COLORS = { claude: '#e76624', codex: '#338ced', grok: '#00a888', antigravity: '#9b6cf0' };
const LEVELS = { high: '#fbb315', urgent: '#dc3c3d' };

// What is left of each limit. Names of AIs, percentages and times only. The names that you gave your accounts are left out
// in Privacy mode: "Claude 2" instead of "Claude · Work". Two folders with one sign-in share their limits, so those are there once.
function cards(data, now = Date.now(), privacy = Boolean(data && data.settings && data.settings.privacy)) {
  const shown = [];
  const visible = Object.entries(data?.tools || {}).filter(([, t]) =>
    t.installed && !t.dormant && data.settings['show' + (t.own || t.name)] !== false);
  for (const [id, t] of displayLimits(visible)) {
    const [ai, own] = [t.ai || id, t.own || t.name];
    if (t.sameAs) continue;
    const limits = t.limits.filter(l => l.short && !l.expired && (!l.resetsAt || l.resetsAt > now)).map(l => ({
      short: l.short, label: l.label, left: Math.min(100, Math.max(0, Math.round(100 - l.percent))), level: l.level || null,
      color: l.level ? LEVELS[l.level] || LEVELS.high : COLORS[ai], reset: l.idle ? 'Not started' : l.resetLabel ? 'Resets ' + l.resetLabel : '' }));
    shown.push({ id, name: privacy ? own.replace('-', ' ') : t.name, color: COLORS[ai], limits, ...(t.signedOut && ai !== id ? { out: true } : {}) });
  }
  return shown;
}

// The same with a line that says how old it is. Without anything to show, that line says why.
function reading(data, now = Date.now(), privacy = undefined) {
  const shown = cards(data, now, privacy);
  const stale = Boolean(data) && now - Date.parse(data.generatedAt) > 180000;
  return { cards: shown, stale, updated: !data ? 'Waiting for a reading…' : !shown.length ? 'No AI to show.' : (stale ? 'Last reading ' : 'Updated ') + data.updatedLabel };
}

const ROOM = 7; // the native windows don't grow, and this many lines fit in the smallest
function snapshot(data, now = Date.now(), privacy = undefined) {
  const r = reading(data, now, privacy);
  if (!r.cards.length) return r.updated;
  const rows = r.cards.map(t => (t.name.length > 26 ? t.name.slice(0, 25).trimEnd() + '…' : t.name) + '   ' + (t.limits.map(l => l.short + ' ' + l.left + '%').join('   ') || (t.out ? 'Signed out' : 'No reading')));
  if (rows.length > ROOM) rows.splice(ROOM - 1, rows.length, `and ${rows.length - ROOM + 1} more`);
  return ['Quota left', '', ...rows, '', r.updated].join('\n');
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
      try { data = JSON.parse(fs.readFileSync(path.join(dir, 'latest-3.json'), 'utf8')); } catch { if (shown) return; }
      let privacy; // as it is now, or else as it was in the reading
      try { privacy = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).privacy === true; } catch { /* no settings yet */ }
      const text = snapshot(data, Date.now(), privacy);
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
module.exports = { snapshot, cards, reading, program, reason, launch };
