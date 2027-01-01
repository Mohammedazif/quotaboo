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
  .concat(WIN ? [path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'npm'), ...[['Microsoft', 'WinGet', 'Links'], ['psmux']].map(p => path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), ...p))] : ['/usr/local/bin', ...(MAC ? ['/opt/homebrew/bin'] : [])]);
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

// A program that runs already doesn't notice what was installed after it started. Windows keeps the list of folders in its registry.
function newFolders(read = key => execFileSync('reg.exe', ['query', key, '/v', 'Path'], { encoding: 'utf8', windowsHide: true, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] })) {
  const have = (process.env.PATH || '').split(';').filter(Boolean), seen = new Set(have.map(d => d.toLowerCase()));
  for (const key of ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment']) {
    let text = '';
    try { text = read(key); } catch { /* nothing there */ }
    for (const part of (/^\s*Path\s+REG_\w+\s+(.*?)\s*$/im.exec(text)?.[1] || '').split(';')) {
      const dir = part.replace(/%([^%]+)%/g, (all, name) => process.env[name] ?? all).trim();
      if (dir && !seen.has(dir.toLowerCase())) { seen.add(dir.toLowerCase()); have.push(dir); }
    }
  }
  // The usual places too, for programs that are started by their name alone.
  process.env.PATH = [...have, ...PLACES.filter(d => !seen.has(d.toLowerCase()) && fs.existsSync(d))].join(';');
}

// Windows can't start a .cmd file directly. Every argument passed here is our own fixed text.
function launch(bin, args, options = {}) {
  if (!WIN || !/\.cmd$/i.test(bin)) return [bin, args, { windowsHide: true, ...options }];
  const q = s => `"${String(s).replace(/"/g, '""')}"`;
  return [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${[bin, ...args].map(q).join(' ')}"`], { windowsHide: true, windowsVerbatimArguments: true, ...options }];
}

// The program that shows a notification. Texts travel as arguments or variables, never as part of a script.
const SENDER = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';
// tag: a new one replaces the one with the same tag. hours: after them it leaves the notification centre.
const TOAST = `$t=[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
$x=$t::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$n=$x.GetElementsByTagName('text');[void]$n.Item(0).AppendChild($x.CreateTextNode($env:QUOTABOO_TITLE));[void]$n.Item(1).AppendChild($x.CreateTextNode($env:QUOTABOO_BODY))
$o=[Windows.UI.Notifications.ToastNotification]::new($x)
try{if($env:QUOTABOO_TAG){$o.Group='QuotaBoo';$o.Tag=$env:QUOTABOO_TAG};if($env:QUOTABOO_HOURS){$o.ExpirationTime=[DateTimeOffset]::Now.AddHours([int]$env:QUOTABOO_HOURS)}}catch{}
$t::CreateToastNotifier('${SENDER}').Show($o)`;
const UNTOAST = `$t=[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
foreach($g in $env:QUOTABOO_TAGS.Split(',')){$t::History.Remove($g,'QuotaBoo','${SENDER}')}`;
const encoded = script => Buffer.from(script, 'utf16le').toString('base64');
function notifyCommand(title, body, { urgency = 'normal', logo, system = process.platform, buttons = {}, tag, hours } = {}) {
  if (system === 'darwin') return ['osascript', ['-e', 'on run a', '-e', 'display notification (item 2 of a) with title "QuotaBoo" subtitle (item 1 of a)', '-e', 'end run', title, body], {}];
  if (system === 'win32') return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(TOAST)], { QUOTABOO_TITLE: title, QUOTABOO_BODY: body, QUOTABOO_TAG: tag || '', QUOTABOO_HOURS: hours ? String(hours) : '' }];
  const actions = Object.entries(buttons).map(([key, label]) => `--action=${key}=${label}`);
  const end = actions.length || title.startsWith('-') || body.startsWith('-') ? ['--'] : [];
  return ['notify-send', [`--urgency=${urgency}`, '--app-name=QuotaBoo', `--icon=${logo || 'appointment-soon'}`, ...actions, ...end, title, body], {}];
}
const removeCommand = tags => ['powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(UNTOAST)], { QUOTABOO_TAGS: tags.join(',') }];
function notify(title, body, options = {}, done = () => {}) {
  notifyBatch([{ title, body, id: options.id, meta: options.meta }], options, done);
}

function notifyBatch(messages, options, done) {
  const notices = require('./notifications.js');
  const group = (messages.length > 1 || messages[0].meta?.kind) && require('crypto').randomUUID();
  const entries = messages.map(({ title, body, id, meta }, order) =>
    notices.record(title, body, id, group ? { ...meta, group, order } : meta)).filter(e => !e.muted);
  if (!entries.length) { done(null); return; }
  if (process.env.QUOTABOO_SILENT) { done(null); return; } // for tests
  const event = notices.present(notices.grouped(entries)[0]);
  // An action keeps notify-send alive until the user responds. Only a long-lived
  // window can wait for it. The hook and the collector must be able to exit.
  const fallback = () => sendPlain(event, entries, options, done);
  if (process.platform === 'linux' && event.group && fs.existsSync(path.join(process.env.QUOTABOO_DATA_DIR || path.join(HOME, '.local', 'share', 'quotaboo'), 'windows'))) {
    try {
      require('./handoff.js').openInWindow({ alertGroup: event.group, pids: [] }).then(ok => ok ? done(null) : fallback(), fallback);
      return;
    } catch { /* no window available */ }
  }
  fallback();
}

function sendPlain(event, entries, options, done) {
  const urgency = options.urgency || (event.severity === 'critical' ? 'critical' : 'normal');
  const notices = require('./notifications.js'), tag = WIN ? notices.tagOf(event) : undefined;
  const [file, args, more] = notifyCommand(event.title, event.body, { ...options, urgency, tag, hours: event.kind === 'input' ? 0 : 1 }); // a question stays
  if (tag) notices.showing({ tag, at: Date.now(), tool: event.tool, chat: event.chat, kind: event.kind });
  const child = spawn(file, args, { detached: !WIN, windowsHide: true, stdio: 'ignore', env: { ...process.env, ...more } });
  const end = err => { if (err && !options.leave) for (const entry of entries) entry.failed(); done(err); }; // a hook leaves at once and never tries again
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

// Whether the program of a saved note still runs. Its number starts over with the computer.
const stillRuns = n => alive(n.pid, n.start) && (process.platform === 'linux' || n.at > Date.now() - os.uptime() * 1e3);

// Every program on systems without /proc: its number -> the one that started it, and its command line.
const LIST = WIN ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine -replace \'\\s+\', \' \')" }']]
  : ['ps', ['-axww', '-o', 'pid=,ppid=,command=']];
const listed = text => new Map(text.split(/\r?\n/).map(l => /^\s*(\d+)\s+(\d+)\s*(.*)$/.exec(l)).filter(Boolean).map(([, pid, parent, command]) => [Number(pid), { parent: Number(parent), command: command.trim() }]));
const listing = timeout => ({ encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 32 * 1024 ** 2 });
function programs(timeout = WIN ? 15e3 : 5e3) {
  try { return listed(execFileSync(...LIST, { ...listing(timeout), stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return new Map(); /* nothing is known */ }
}
// The same, while everything else goes on. On Windows this takes about a second.
const programsSoon = (timeout = 10e3) => new Promise(done => execFile(...LIST, listing(timeout), (err, text) => done(err ? new Map() : listed(text))));

// Those of these shells that run nothing. One that can't be looked at doesn't count as idle.
function idle(pids) {
  if (process.platform === 'linux') return pids.filter(p => { try { return !fs.readFileSync(`/proc/${p}/task/${p}/children`, 'utf8').trim(); } catch { return false; } });
  const all = pids.length ? programs() : new Map();
  const busy = new Set([...all.values()].map(p => p.parent));
  return pids.filter(p => all.has(p) && !busy.has(p));
}

// The programs this one was started from, closest first.
function ancestors(from = process.ppid, all = process.platform === 'linux' ? null : programs()) {
  const parent = p => (all ? all.get(p)?.parent || 0 : Number(/^PPid:\s*(\d+)/m.exec(fs.readFileSync(`/proc/${p}/status`, 'utf8'))[1]));
  const out = [];
  for (let p = from; p > 1 && out.length < 40 && !out.includes(p);) {
    out.push(p);
    try { p = parent(p); } catch { break; }
  }
  return out;
}

// For a hook: the AI's program that runs it. The shell in between is passed over, because it ends together with the hook.
// server: the program has no terminal. It serves a side panel, an app or other programs, and can have many chats open.
const SHELL = /^(?:-?(?:ba|z|da|fi|k)?sh|cmd|powershell|pwsh)$/i;
const programName = command => path.win32.basename((/^"([^"]+)"|^(.+?\.exe)(?=\s|$)|^(\S+)/i.exec(command) || []).slice(1).find(Boolean) || '').replace(/\.exe$/i, '');
function programOf(from = process.ppid) {
  const all = process.platform === 'linux' ? null : programs(WIN ? 5e3 : 1e3); // a hook has 10 seconds
  const commandOf = p => { try { return all ? all.get(p)?.command || '' : fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0').join(' '); } catch { return ''; } };
  if (all && !all.has(from)) return null;
  const pid = ancestors(from, all).find(p => !SHELL.test(programName(commandOf(p))));
  return pid ? { pid, start: startOf(pid), server: all ? /\s"?(?:app-server|--hub)(?=["\s=]|$)/.test(commandOf(pid)) : !inTerminal(pid) } : null;
}
// A side panel and an app run without a terminal, so nothing can be typed there. Only for Linux.
function inTerminal(pid) {
  try { const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return s.slice(s.lastIndexOf(')') + 2).split(' ')[4] !== '0'; } catch { return false; }
}

// Codex chats run in a shared background program, which doesn't say in which terminal a chat is. How Codex was started there
// does: with the chat's id, or moments before the chat began, which its id tells. When none fits, it can be any in the folder.
const CHAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const beganAt = id => (/^[0-9a-f]{8}-[0-9a-f]{4}-7/i.test(id) ? parseInt(id.slice(0, 8) + id.slice(9, 13), 16) : NaN);
function codexRunning() {
  const all = [];
  for (const p of fs.existsSync('/proc') ? fs.readdirSync('/proc') : []) {
    try {
      if (!/^\d+$/.test(p) || fs.readFileSync(`/proc/${p}/comm`, 'utf8').trim() !== 'codex' || !fs.readlinkSync(`/proc/${p}/fd/0`).startsWith('/dev/pts/')) continue;
      const args = fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0');
      all.push({ pid: Number(p), folder: fs.readlinkSync(`/proc/${p}/cwd`), chat: args.includes('resume') ? args.find(a => CHAT.test(a)) : undefined,
        start: Date.now() - (os.uptime() - Number(startOf(p)) / 100) * 1000 });
    } catch { /* not ours, or gone */ }
  }
  return all;
}
// sure: whether these really show the chat.
function codexPrograms(cwd, id, all = codexRunning()) {
  const here = all.filter(p => p.folder === cwd);
  const after = p => beganAt(id) - p.start;
  const [fresh] = here.filter(p => !p.chat && after(p) > -2000 && after(p) < 60e3).sort((a, b) => Math.abs(after(a)) - Math.abs(after(b)));
  const found = [...all.filter(p => id && p.chat === id), ...(fresh ? [fresh] : [])]; // one chat can be on several screens
  return { pids: (found.length ? found : here).map(p => p.pid), sure: found.length > 0 || !here.length || (here.length === 1 && !here[0].chat) };
}

// The programs that can be ended together with an open chat, and with nothing else. None when it has no terminal, and none
// when another Codex chat may be in that terminal by now, as after /new: one of the same background program (host) that was
// used since the one in the terminal began.
function programsOnlyFor(s, sessions, running) {
  if (s.pid) return s.inTerminal ? [s.pid] : [];
  if (!/^codex(-|$)/.test(s.tool) || !s.path) return [];
  const all = running || codexRunning();
  const { pids, sure } = codexPrograms(s.path, s.id, all);
  if (!sure) return [];
  const others = sessions.filter(o => o.id !== s.id && !o.pid && o.host === s.host && /^codex(-|$)/.test(o.tool)).map(o => ({ last: o.last, pids: codexPrograms(o.path, o.id, all).pids }));
  return pids.filter(pid => !others.some(o => o.pids.includes(pid) && o.last > all.find(p => p.pid === pid).start));
}

const childrenOf = (pid, all) => (all ? [...all].filter(([, p]) => p.parent === pid).map(([p]) => p)
  : fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(' ').filter(Boolean).map(Number));
// Whether an AI has a command going that it started itself, such as a server. Only Linux tells.
function hasCommand(pid) {
  try { return childrenOf(pid).some(p => SHELL.test(fs.readFileSync(`/proc/${p}/comm`, 'utf8').trim())); } catch { return false; }
}
// An AI and what it was started from in its own terminal, closest first: most often that is only a shell. What comes before
// that is left out, because VS Code itself can have been started in another terminal. all: as from programsSoon().
function inSameTerminal(pid, all = null) {
  const line = ancestors(pid, all);
  if (all) {
    const end = line.findIndex((p, i) => i && !SHELL.test(programName(all.get(p)?.command || '')) && !/^(?:claude|codex|grok|agy|node|bun)/i.test(programName(all.get(p)?.command || '')));
    return end < 0 ? line : line.slice(0, end);
  }
  const tty = p => { try { const stat = fs.readFileSync(`/proc/${p}/stat`, 'utf8'); return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[4]; } catch { return '0'; } };
  const own = tty(pid);
  return line.filter((p, i) => !i || (own !== '0' && tty(p) === own));
}
// Whether a terminal's shell runs nothing but these. When that can't be seen, something else may be in it.
function runsOnly(shell, pids, all = null) {
  try { return pids[0] === shell || (!all || all.has(shell)) && childrenOf(shell, all).every(p => pids.includes(p)); } catch { return false; }
}

// Where a VS Code window listens. Windows has no socket files, so there the file only marks a named pipe.
const socketOf = file => (WIN ? `\\\\.\\pipe\\quotaboo-${path.basename(file, '.sock')}` : file);

// Quotes one word for the shell that new chats open in: PowerShell on Windows, otherwise bash or zsh.
const quote = (s, system = process.platform) => (system === 'win32' ? `'${String(s).replace(/'/g, "''")}'` : `'${String(s).replace(/'/g, `'\\''`)}'`);
const callOf = (bin, system = process.platform) => (system === 'win32' ? `& ${quote(bin, system)}` : quote(bin, system));

// The environment for a new terminal. A chat there must not think it is running inside the one that asked for it.
const outside = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PID$|CLAUDE_EFFORT$|AI_AGENT$|ELECTRON_RUN_AS_NODE$)/.test(k)));

const TERMINALS = [['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['konsole', '-e'], ['xfce4-terminal', '-x'], ['xterm', '-e']];
// failed: told later, when the system doesn't allow it.
function openTerminal(cwd, line, failed = () => {}) {
  const env = outside();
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

module.exports = { WIN, MAC, findBin, newFolders, launch, codexRunning, codexPrograms, programsOnlyFor, hasCommand, inSameTerminal, runsOnly, programsSoon, programName, notify, notifyBatch, notifyCommand, removeCommand, alive, startOf, stillRuns, idle, ancestors, programOf, inTerminal, socketOf, quote, callOf, outside, openTerminal, execFile };
