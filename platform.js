'use strict';
// Everything that works differently on Linux, macOS and Windows.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync, spawn } = require('child_process');

const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const HOME = os.homedir();

// Programs started from the desktop often miss the folders that a terminal knows, so the usual ones are added.
const PLACES = [['.local', 'bin'], ['.grok', 'bin'], ['.codex', 'bin'], ['.gemini', 'bin'], ['.claude', 'local'], ['.bun', 'bin'], ['.volta', 'bin']].map(p => path.join(HOME, ...p))
  .concat(WIN ? [path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'npm')] : ['/usr/local/bin', ...(MAC ? ['/opt/homebrew/bin'] : [])]);
function findBin(tool) {
  const name = tool === 'antigravity' ? 'agy' : tool; // its command has another name
  const names = WIN ? [`${name}.exe`, `${name}.cmd`] : [name];
  for (const d of [...(process.env.PATH || '').split(path.delimiter).filter(Boolean), ...PLACES]) {
    for (const n of names) {
      const p = path.join(d, n);
      try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch { /* not here */ }
    }
  }
  return undefined;
}

// Windows can't start a .cmd file directly. Every argument passed here is our own fixed text.
function launch(bin, args, options = {}) {
  if (!WIN || !/\.cmd$/i.test(bin)) return [bin, args, { windowsHide: true, ...options }];
  const q = s => `"${String(s).replace(/"/g, '""')}"`;
  return [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${[bin, ...args].map(q).join(' ')}"`], { windowsHide: true, windowsVerbatimArguments: true, ...options }];
}

// The program that shows a notification. Texts travel as arguments or variables, never as part of a script.
const TOAST = `$t=[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
$x=$t::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$n=$x.GetElementsByTagName('text');[void]$n.Item(0).AppendChild($x.CreateTextNode($env:QUOTABOO_TITLE));[void]$n.Item(1).AppendChild($x.CreateTextNode($env:QUOTABOO_BODY))
$t::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))`;
const encoded = script => Buffer.from(script, 'utf16le').toString('base64');
function notifyCommand(title, body, { urgency = 'normal', logo, system = process.platform } = {}) {
  if (system === 'darwin') return ['osascript', ['-e', 'on run a', '-e', 'display notification (item 2 of a) with title "QuotaBoo" subtitle (item 1 of a)', '-e', 'end run', title, body], {}];
  if (system === 'win32') return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(TOAST)], { QUOTABOO_TITLE: title, QUOTABOO_BODY: body }];
  return ['notify-send', [`--urgency=${urgency}`, '--app-name=QuotaBoo', `--icon=${logo || 'appointment-soon'}`, title, body], {}];
}
function notify(title, body, options = {}, done = () => {}) {
  const event = require('./notifications.js').record(title, body, options.id);
  if (event.muted) { done(null); return; }
  ({ title, body } = event);
  if (process.env.QUOTABOO_SILENT) { done(null); return; } // for tests
  const [file, args, more] = notifyCommand(title, body, options);
  const child = spawn(file, args, { detached: !WIN, windowsHide: true, stdio: 'ignore', env: { ...process.env, ...more } });
  const end = err => { if (err && !options.leave) event.failed(); done(err); }; // a hook leaves at once and never tries again
  child.on('error', end).on('exit', code => end(code ? new Error(`${file} failed`) : null));
  if (options.leave && !WIN) child.unref(); // Windows would end the alert together with the hook, so there it waits
}

// True while the program that wrote this entry is still running. On Linux a reused id is noticed too.
function alive(pid, start) {
  if (process.platform !== 'linux') {
    try { return Number(pid) > 0 && process.kill(Number(pid), 0); } catch (e) { return e.code === 'EPERM'; }
  }
  const now = startOf(pid);
  return Boolean(now) && (!start || now === String(start));
}
// When a program began, in Linux's own count. Nothing for one that has ended, and on other systems.
function startOf(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${Number(pid)}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  } catch { return undefined; }
}

// Every program and the one that started it, on systems without /proc.
function parents() {
  let text = '';
  try {
    text = WIN ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'], { encoding: 'utf8', windowsHide: true, timeout: 15e3 })
      : execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout: 5e3 });
  } catch { /* nothing is known */ }
  return new Map(text.split('\n').map(l => l.trim().split(/\s+/).map(Number)));
}

// Those of these shells that run nothing. One that can't be looked at doesn't count as idle.
function idle(pids) {
  if (process.platform === 'linux') return pids.filter(p => { try { return !fs.readFileSync(`/proc/${p}/task/${p}/children`, 'utf8').trim(); } catch { return false; } });
  const all = pids.length ? parents() : new Map();
  const busy = new Set(all.values());
  return pids.filter(p => all.has(p) && !busy.has(p));
}

// The programs this one was started from, closest first.
function ancestors(from = process.ppid) {
  let parent = p => Number(/^PPid:\s*(\d+)/m.exec(fs.readFileSync(`/proc/${p}/status`, 'utf8'))[1]);
  if (process.platform !== 'linux') {
    const all = parents();
    parent = p => all.get(p) || 0;
  }
  const out = [];
  for (let p = from; p > 1 && out.length < 40 && !out.includes(p);) {
    out.push(p);
    try { p = parent(p); } catch { break; }
  }
  return out;
}

// Where a VS Code window listens. Windows has no socket files, so there the file only marks a named pipe.
const socketOf = file => (WIN ? `\\\\.\\pipe\\quotaboo-${path.basename(file, '.sock')}` : file);

// Quotes one word for the shell that new chats open in: PowerShell on Windows, otherwise bash or zsh.
const quote = (s, system = process.platform) => (system === 'win32' ? `'${String(s).replace(/'/g, "''")}'` : `'${String(s).replace(/'/g, `'\\''`)}'`);
const callOf = (bin, system = process.platform) => (system === 'win32' ? `& ${quote(bin, system)}` : quote(bin, system));

const TERMINALS = [['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['konsole', '-e'], ['xfce4-terminal', '-x'], ['xterm', '-e']];
// failed: told later, when the system doesn't allow it.
function openTerminal(cwd, line, failed = () => {}) {
  // The new chat must not think it is running inside the old one.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PID$|CLAUDE_EFFORT$|AI_AGENT$|ELECTRON_RUN_AS_NODE$)/.test(k)));
  let run;
  if (MAC) run = ['osascript', ['-e', 'on run a', '-e', 'tell application "Terminal"', '-e', 'activate', '-e', 'do script (item 1 of a)', '-e', 'end tell', '-e', 'end run', `cd ${quote(cwd)} && ${line}`]];
  else if (WIN) run = [process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'start', 'powershell.exe', '-NoExit', '-EncodedCommand', encoded(`Set-Location -LiteralPath ${quote(cwd)}; ${line}`)]]; // cmd.exe can't start in a network folder
  else {
    const [program, flag] = TERMINALS.map(([n, f]) => [findBin(n), f]).find(([p]) => p) || [];
    if (!program) throw new Error('No terminal program was found.');
    run = [program, [flag, 'bash', '-lic', `cd ${quote(cwd)} && ${line}; exec bash`]];
  }
  spawn(run[0], run[1], { cwd: WIN ? HOME : cwd, env, detached: true, stdio: 'ignore' }).on('error', failed)
    .on('exit', code => { if (MAC && code) failed(new Error('macOS did not let QuotaBoo open Terminal. Allow it in System Settings > Privacy & Security > Automation.')); }).unref();
}

module.exports = { WIN, MAC, findBin, launch, notify, notifyCommand, alive, startOf, idle, ancestors, socketOf, quote, callOf, openTerminal, execFile };
