'use strict';
// The desktop monitor. Its text, lock and messages are tried everywhere, with small stand-ins for the native programs.
// A real one opens only where that disturbs nobody: in a virtual display on Linux, and in CI on Windows and macOS.
const { SOURCE, root, linux, put, lines, collectIn } = require('./helpers.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { once } = require('events');
const { spawn, spawnSync } = require('child_process');
const { snapshot, program, reason, launch } = require(`${SOURCE}/desktop.js`);

// So that no window can ever reach a real desktop.
delete process.env.DISPLAY;
process.env.GDK_BACKEND = 'x11';

const now = Date.now(), h = 3600e3;
const limit = (short, percent, hours = 2) => ({ short, percent, resetsAt: now + hours * h, expired: false });
const ai = (name, limits, more) => ({ name, installed: true, dormant: false, limits, ...more });
const reading = (tools, settings = {}) => ({ generatedAt: new Date(now).toISOString(), updatedLabel: '25 Dec, 3:49 am', settings, tools });

const folder = () => fs.mkdtempSync(path.join(root, 'monitor-'));
const wait = ms => new Promise(done => setTimeout(done, ms));
async function until(check, ms = 15000) {
  for (const end = Date.now() + ms; !check(); await wait(25)) if (Date.now() > end) return false;
  return true;
}
const runs = pid => { try { return process.kill(pid, 0); } catch { return false; } };

// A native program that is really Node running `code`. Like the real ones, STAYS ends when the lock no longer holds its key.
const standIn = code => (system, file, key) => [process.execPath, ['-e', code, file, key]];
const STAYS = `const [, file, key] = process.argv;
  setInterval(() => { let held; try { held = require('fs').readFileSync(file.replace(/txt$/, 'pid'), 'utf8'); } catch {} if (held !== key) process.exit(); }, 50);`;

test('the monitor lists what is left for each AI in use', () => {
  const data = reading({
    claude: ai('Claude', [limit('5h', 48.4), limit('wk', 104), limit(null, 10)]),
    codex: ai('Codex', [limit('5h', 90, -1), limit('wk', 40)]), // the 5 hours ended after this reading
    grok: ai('Grok', [{ ...limit('wk', 12), expired: true }]),
    antigravity: ai('Antigravity', [limit('wk', 5)]),
  }, { showAntigravity: false });
  assert.strictEqual(snapshot(data, now), 'Quota left\n\nClaude   5h 52%   wk 0%\nCodex   wk 60%\nGrok   No reading\n\nUpdated 25 Dec, 3:49 am');
  assert.match(snapshot(data, now + 4 * 60e3), /\n\nLast reading 25 Dec, 3:49 am$/);
});

test('the monitor says so when it has nothing to list', () => {
  assert.strictEqual(snapshot(null), 'Waiting for a reading…');
  const tools = { claude: ai('Claude', [limit('5h', 1)]), codex: ai('Codex', [limit('5h', 1)], { dormant: true }), grok: ai('Grok', [], { installed: false }) };
  assert.strictEqual(snapshot(reading(tools, { showClaude: false })), 'No AI to show.');
});

test('the monitor shows names and percentages only, from a real reading in Privacy mode', () => {
  const dir = folder(), at = new Date(now - 60e3).toISOString(), use = { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10 };
  put(`${dir}/codex/sessions/2026/12/24/rollout-a.jsonl`, lines([
    { timestamp: at, type: 'session_meta', payload: { id: 'a', cwd: '/tmp/secret-client' } },
    { timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: use, last_token_usage: use } } }]));
  put(`${dir}/data/config.json`, JSON.stringify({ privacy: true }));
  const window = (minutes, percent, hours) => ({ name: '', window_minutes: minutes, used_percent: percent, resets_at: (now + hours * h) / 1000 });
  const data = collectIn(dir, { now, limits: { codex: { at, plan: 'plus', windows: [window(300, 48, 2), window(10080, 30, 90)] } } });
  assert.strictEqual(data.settings.privacy, true);
  assert.strictEqual(snapshot(data, now), `Quota left\n\nCodex   5h 52%   wk 70%\n\nUpdated ${data.updatedLabel}`);
});

test('each system starts its own script, also where Windows allows none', () => {
  for (const [system, script] of Object.entries({ linux: 'monitor.py', darwin: 'monitor.js', win32: 'monitor.ps1' })) {
    const [, args] = program(system, '/data/monitor.txt', '1-a');
    assert.deepStrictEqual(args.slice(-3), [path.join(SOURCE, 'desktop', script), '/data/monitor.txt', '1-a']);
    assert.ok(fs.existsSync(args.at(-3)));
  }
  assert.match(program('win32', 'file', 'key')[1].join(' '), /-ExecutionPolicy Bypass .*-File /); // after -File it would go to the script
});

test('the scripts for macOS and Windows can be read', () => {
  new vm.Script(fs.readFileSync(`${SOURCE}/desktop/monitor.js`, 'utf8'));
  assert.match(fs.readFileSync(`${SOURCE}/desktop/monitor.ps1`, 'utf8'), /^[\x00-\x7f]*$/); // PowerShell reads it in the local code page
});

test('the reason is taken from what a program said last, and in PowerShell first', () => {
  assert.strictEqual(reason('linux', 'Gtk-WARNING: no theme\nTraceback:\nRuntimeError: no  screen\n'), 'RuntimeError: no screen');
  assert.strictEqual(reason('win32', 'File C:\\x\\monitor.ps1 cannot be loaded because running \r\nscripts is disabled on this system.\r\n    + CategoryInfo          : SecurityError\r\n'),
    'File C:\\x\\monitor.ps1 cannot be loaded because running scripts is disabled on this system.');
  assert.strictEqual(reason('win32', 'Not here\r\nAt C:\\x\\monitor.ps1:5 char:1\r\n+ throw 1\r\n'), 'Not here');
});

// Whatever a test opened is closed after it, also when it failed: a stand-in that goes on would keep the whole run waiting.
const opened = [];
const open = (...args) => { const monitor = launch(...args); if (monitor) opened.push(monitor); return monitor; };
test.afterEach(() => { for (const monitor of opened.splice(0)) monitor.dispose(); });

test('a monitor that cannot open says why once, and does not block the next one', async () => {
  for (const [start, why] of [
    [() => [path.join(root, 'nowhere', 'python3'), []], 'python3 was not found.'],
    [standIn('console.error("It needs GTK."); process.exit(1)'), 'It needs GTK.'],
    [standIn('process.exit(3)'), 'It ended with code 3.'],
  ]) {
    const dir = folder(), said = [], warn = text => said.push(text);
    open(dir, warn, start);
    await until(() => said.length);
    await wait(500); // a second message would come now
    assert.deepStrictEqual(said, ['The QuotaBoo monitor could not open. ' + why]);
    assert.deepStrictEqual(fs.readdirSync(dir), []);
    const next = open(dir, warn, standIn(STAYS));
    assert.ok(next?.pid);
    next.dispose();
    assert.strictEqual(said.length, 1);
  }
});

test('closing the monitor frees its place without a message', async () => {
  const dir = folder();
  open(dir, assert.fail, standIn(''));
  assert.ok(await until(() => !fs.readdirSync(dir).length));
});

test('there is one monitor at a time, and a second try asks it to the front', async () => {
  const dir = folder(), first = open(dir, assert.fail, standIn(STAYS));
  assert.strictEqual(open(dir, assert.fail, standIn(STAYS)), undefined);
  assert.ok(fs.existsSync(`${dir}/monitor.show`));
  first.dispose();
  assert.ok(await until(() => !fs.readdirSync(dir).length && !runs(first.pid)));
  const second = open(dir, assert.fail, standIn(STAYS));
  assert.ok(second);
  second.dispose();
});

test('a lock that stayed behind blocks nothing, also when its number belongs to another program now', () => {
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  for (const [pid, seconds] of [[gone, 0], [process.ppid, 60], [process.ppid, 8 * 3600], [process.ppid, -3600]]) {
    const dir = folder(), time = new Date(Date.now() - seconds * 1000);
    put(`${dir}/monitor.pid`, `${pid}-abc`);
    fs.utimesSync(`${dir}/monitor.pid`, time, time);
    const monitor = open(dir, assert.fail, standIn(STAYS));
    assert.ok(monitor, `blocked by ${pid === gone ? 'a program that ended' : `a lock of ${seconds} seconds ago`}`);
    monitor.dispose();
  }
});

test('a monitor that lost its place closes, and leaves the new one alone', async () => {
  const dir = folder(), old = new Date(Date.now() - 60e3);
  const first = open(dir, assert.fail, standIn(STAYS));
  fs.utimesSync(`${dir}/monitor.pid`, old, old); // its window hung for a minute
  const second = open(dir, assert.fail, standIn(STAYS));
  assert.ok(await until(() => !runs(first.pid)));
  await wait(300);
  first.dispose();
  assert.ok(fs.existsSync(`${dir}/monitor.pid`) && fs.existsSync(`${dir}/monitor.txt`) && runs(second.pid));
  second.dispose();
});

test('the text and the lock are renewed while the monitor is open', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const dir = folder(), shown = () => fs.readFileSync(`${dir}/monitor.txt`, 'utf8').split('\n')[2];
  const write = percent => put(`${dir}/latest-3.json`, JSON.stringify(reading({ claude: ai('Claude', [limit('5h', percent)]) })));
  write(40);
  const monitor = open(dir, assert.fail, standIn(STAYS)), old = new Date(Date.now() - 60e3);
  assert.strictEqual(shown(), 'Claude   5h 60%');
  write(70);
  fs.utimesSync(`${dir}/monitor.pid`, old, old);
  t.mock.timers.tick(5000);
  assert.strictEqual(shown(), 'Claude   5h 30%');
  assert.ok(Date.now() - fs.statSync(`${dir}/monitor.pid`).mtimeMs < 30e3);
  put(`${dir}/latest-3.json`, '{"tools'); // read in the middle of a change
  t.mock.timers.tick(5000);
  assert.strictEqual(shown(), 'Claude   5h 30%');
  monitor.dispose();
});

test('the monitor gets the settings of the system, not those of VS Code from Snap', async () => {
  const dir = folder(), out = `${dir}/env`;
  Object.assign(process.env, { QB_ONE: 'snap', QB_ONE_VSCODE_SNAP_ORIG: '', QB_TWO: 'snap', QB_TWO_VSCODE_SNAP_ORIG: 'own', QB_OUT: out });
  open(dir, assert.fail, standIn('const { QB_ONE, QB_TWO } = process.env; require("fs").writeFileSync(process.env.QB_OUT, JSON.stringify({ QB_ONE, QB_TWO }))'));
  assert.ok(await until(() => fs.existsSync(out) && fs.statSync(out).size));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { QB_TWO: 'own' });
});

const works = (bin, ...args) => spawnSync(bin, args, { stdio: 'ignore' }).status === 0;
const python = linux && program('linux')[0];
const gtk = linux && works(python, '-c', 'import gi; gi.require_version("Gtk", "3.0"); from gi.repository import Gtk');

test('the Linux monitor says what is missing', { skip: gtk ? false : 'needs GTK 3 for Python' }, async () => {
  const bare = (...a) => { const [bin, args] = program(...a); return [bin, ['-S', ...args]]; }; // without the installed packages
  for (const [start, why] of [[bare, /^The QuotaBoo monitor could not open\. It needs GTK 3 for Python\. .*python3-gi gir1\.2-gtk-3\.0$/], [program, /^The QuotaBoo monitor could not open\. It needs a desktop session\.$/]]) {
    const dir = folder(), said = [];
    launch(dir, text => said.push(text), start);
    assert.ok(await until(() => said.length));
    assert.match(said[0], why);
    assert.deepStrictEqual(fs.readdirSync(dir), []);
  }
});

// From here on with a real window.
const skip = linux ? !(gtk && works('sh', '-c', 'command -v Xvfb && command -v xwininfo')) && 'needs Xvfb, xwininfo and GTK 3 for Python'
  : !process.env.CI && 'opens a window, so only in CI';

// The virtual display tells its number on an extra pipe when it is ready.
async function display(t) {
  if (!linux) return;
  const screen = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '800x600x24'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
  t.after(() => { screen.kill(); delete process.env.DISPLAY; });
  process.env.DISPLAY = ':' + String(await once(screen.stdio[3], 'data')).trim();
}
// Whether the system says that the window is on the screen. macOS tells this only to programs with special permission.
function visible() {
  if (linux) {
    const ask = (...args) => spawnSync('xwininfo', args, { encoding: 'utf8' }).stdout;
    return (ask('-root', '-tree').match(/0x[0-9a-f]+(?= "QuotaBoo")/g) || []).some(id => /IsViewable/.test(ask('-id', id)));
  }
  if (process.platform === 'darwin') return true;
  const code = `Add-Type -Namespace Q -Name W -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string kind, string title); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);'
    [Q.W]::IsWindowVisible([Q.W]::FindWindow([NullString]::Value, 'QuotaBoo'))`;
  return /True/.test(spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')], { encoding: 'utf8' }).stdout);
}
// A running monitor takes the request to come to the front away. The first window of PowerShell can take long.
async function answers(dir, said = []) {
  fs.writeFileSync(`${dir}/monitor.show`, '');
  await until(() => said.length || !fs.existsSync(`${dir}/monitor.show`), 60e3);
  return !said.length && !fs.existsSync(`${dir}/monitor.show`);
}

test('a real monitor opens, stays the only one, and closes in every way', { skip, timeout: 180e3 }, async t => {
  await display(t);
  const dir = folder(), said = [], warn = text => said.push(text);
  put(`${dir}/latest-3.json`, JSON.stringify(reading({ claude: ai('Claude', [limit('5h', 48), limit('wk', 30)]) })));
  const open = async () => {
    const monitor = launch(dir, warn);
    t.after(() => monitor.dispose());
    assert.ok(await answers(dir, said), said[0] || 'no answer');
    assert.ok(visible(), 'no window on the screen');
    return monitor;
  };
  const first = await open();
  assert.strictEqual(launch(dir, warn), undefined);
  assert.ok(await answers(dir, said), said[0] || 'no answer to the second try');
  fs.rmSync(`${dir}/monitor.pid`); // it has to go by itself without its lock, or Windows would keep its tray icon
  assert.ok(await until(() => !runs(first.pid)), 'still running without its lock');
  await wait(500);
  const second = await open();
  second.dispose();
  assert.ok(await until(() => !runs(second.pid)), 'still running after closing it');
  assert.deepStrictEqual(said, []);
  assert.deepStrictEqual(fs.readdirSync(dir), ['latest-3.json']);
});

test('a real monitor closes when the window that opened it crashes', { skip, timeout: 120e3 }, async t => {
  await display(t);
  const dir = folder();
  const code = `console.log(require(${JSON.stringify(`${SOURCE}/desktop.js`)}).launch(${JSON.stringify(dir)}, console.error).pid); setInterval(() => {}, 1000);`;
  const editor = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => editor.kill('SIGKILL'));
  const pid = Number(await once(editor.stdout, 'data'));
  assert.ok(await answers(dir), 'no answer');
  editor.kill('SIGKILL');
  assert.ok(await until(() => !runs(pid)), 'still running');
  const next = launch(dir, assert.fail, standIn(STAYS));
  assert.ok(next, 'the next one is blocked');
  next.dispose();
});
