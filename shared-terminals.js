'use strict';
// Only panes on this dedicated server are shared. The default tmux server is never queried.
const fs = require('fs');
const path = require('path');
const { execFile, spawnSync } = require('child_process');
const { randomBytes, createHash } = require('crypto');
const { setTimeout: pause } = require('timers/promises');
const { findBin, callOf, startOf, outside } = require('./platform.js');

const socket = 'quotaboo';
const format = '#{pid} #{session_id} #{window_id} #{pane_id} #{pane_pid} #{pane_tty} #{?@quotaboo-chat,#{@quotaboo-chat},-} #{pane_current_command}';
const keys = ['Enter', 'Escape', 'Tab', 'Up', 'Down', 'Left', 'Right', 'BSpace', 'C-c', 'C-u', 'Space'];
// They take several lines as one text. Any other program could run each line at once.
const several = /^-?(?:claude|codex|grok|agy|bash|zsh|fish)$/;
// Mouse tracking and the alternate screen are independent. Some programs handle
// wheel events inline. In others, Up and Down edit the prompt or change a selection.
const scrollFlags = '#{alternate_on} #{mouse_any_flag} #{mouse_sgr_flag} #{pane_width} #{pane_height} #{pane_in_mode}';
function scrollMode(program, [alternate, mouse, , , , inMode]) {
  if (inMode) return 'local';
  if (mouse) return 'wheel';
  if (!alternate) return 'local';
  return /^-?(?:codex|grok|agy|antigravity)$/.test(program) ? 'page' : 'keys';
}
const clean = s => s.replace(/[\p{C}]/gu, '').slice(0, 100);
const command = bin => `${callOf(bin)} -L ${socket} new-session`;
// Shows a shared terminal that is there already.
const attach = (bin, session) => `${bin === 'tmux' ? bin : callOf(bin)} -L ${socket} attach-session -t '$${Number(session)}'`;
const problem = message => Object.assign(new Error(message), { public: true });

function run(bin, args, input) {
  return new Promise((resolve, reject) => {
    const p = execFile(bin, args, { timeout: 3500, maxBuffer: 1024 * 1024, encoding: 'utf8', env: outside() },
      (err, out, stderr) => err ? reject(Object.assign(err, { stderr })) : resolve(out));
    p.stdin.on('error', () => {}).end(input);
  });
}

function paneOf(line) {
  const m = /^(\d+) \$(\d+) @(\d+) %(\d+) (\d+) (\S+) (\S+) (.*)$/.exec(line);
  if (!m) return null;
  const [, server, session, window, pane, pid, tty, chat, program] = m;
  let folder = '';
  try { folder = clean(path.basename(fs.readlinkSync('/proc/' + pid + '/cwd'))); } catch { /* unavailable */ }
  // Pane numbers can restart at zero after the last session closes.
  const identity = [server, startOf(server) || 0, pane, pid, startOf(pid) || 0].join('-');
  const id = createHash('sha256').update(identity).digest('base64url');
  return { id, target: '%' + pane, pid: Number(pid), tty, session, window, program: clean(program), folder, chat: chat === '-' ? undefined : chat };
}

// What tmux answers for a moment after its last terminal has closed.
const ENDING = /server exited|lost server|no current target/i;
function terminals({ projects, execute = run, bin = process.platform === 'win32' ? null : findBin('tmux') }) {
  const tmux = (args, input) => execute(bin, ['-L', socket, ...args], input);
  async function list() {
    if (!bin) return [];
    try {
      const lines = await tmux(['list-panes', '-a', '-F', format]);
      return lines.split('\n').map(paneOf).filter(Boolean);
    } catch (e) {
      if (/no server running|No such file or directory|no sessions|Connection refused/i.test(e.stderr) || ENDING.test(e.stderr)) return [];
      throw problem('The shared terminals can\'t be read now.');
    }
  }
  // Where one of these programs can be seen, when it runs in a shared terminal: its session, and the programs that show it.
  async function seenIn(pids) {
    const pane = (await list()).find(p => pids.includes(p.pid));
    if (!pane) return null;
    const out = await tmux(['list-clients', '-t', '$' + pane.session, '-F', '#{client_pid}']);
    return { session: pane.session, viewers: out.split('\n').map(Number).filter(Boolean) };
  }
  async function select(id) {
    const pane = (await list()).find(p => p.id === id);
    if (!pane) throw problem('This terminal has closed.');
    return pane;
  }
  // While a phone looks at a terminal, its window has the phone's size, so no line is broken in the middle. Like tmux itself,
  // this follows whoever used it last: it goes back when somebody types on the computer, or when the phone looks away.
  const looks = new Map(); // id of a pane -> { touched, seen, cols, size, window }, window only while it has the phone's size
  let guard = null, leaving = false;
  const back = window => ['set-option', '-wu', '-t', window, 'window-size'];
  async function giveBack(look) {
    const { window } = look;
    look.window = undefined;
    if (window) await tmux(back(window)).catch(() => {}); // it has closed
  }
  function watch() {
    if (guard) return;
    guard = setInterval(() => {
      for (const [id, look] of looks) if (Date.now() - look.seen > 6000) { looks.delete(id); giveBack(look); }
      if (!looks.size) { clearInterval(guard); guard = null; }
    }, 2000);
    guard.unref();
    if (execute !== run || leaving) return;
    leaving = true;
    process.once('exit', () => { for (const { window } of looks.values()) if (window) spawnSync(bin, ['-L', socket, ...back(window)], { timeout: 1000, env: outside() }); });
  }
  async function fit(p, { cols, rows, opened }) {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 30 || cols > 200 || rows < 10 || rows > 100) return false;
    const look = looks.get(p.id) || {};
    look.seen = Date.now();
    const size = cols + 'x' + rows;
    if (opened === true) look.touched = look.seen;
    if (opened === true || !look.cols || look.cols === cols) Object.assign(look, { cols, size });
    looks.set(p.id, look);
    watch();
    if (look.size !== size) return false; // another phone is looking too
    const window = '@' + p.window;
    const out = await tmux(['display-message', '-p', '-t', p.target, '#{window_panes} #{window_width} #{window_height}', ';', 'list-clients', '-t', '$' + p.session, '-F', '#{client_activity}']);
    const [panes, width, height, ...used] = out.split(/\s+/).filter(Boolean).map(Number);
    if (panes !== 1 || !look.touched || Math.max(0, ...used) * 1000 > look.touched) { await giveBack(look); return false; }
    if (width !== cols || height !== rows) {
      await tmux(['resize-window', '-t', window, '-x', String(cols), '-y', String(rows)]);
      await pause(150); // the program draws itself again
    }
    look.window = window;
    return true;
  }
  // With its colours. size: how many letters and lines the phone can show.
  async function screen(id, size = {}, again = 3) {
    const p = await select(id);
    const fits = await fit(p, size).catch(() => false);
    const history = Number.isInteger(size.history) ? Math.max(400, Math.min(2000, size.history)) : 400;
    const out = await tmux(['capture-pane', '-e', '-p', '-S', String(-history), '-t', p.target, ';',
      'display-message', '-p', '-t', p.target, 'scroll ' + scrollFlags + ' #{history_size}']);
    const meta = /(?:^|\n)scroll ([\d ]+)\n?$/.exec(out);
    const flags = meta ? meta[1].split(' ').map(Number) : [];
    let text = (meta ? out.slice(0, meta.index) : out).replace(/(?:\s|\x1b\[[\d;:]*m)+$/, '');
    const more = !flags[0] && flags[6] > history && history < 2000 && text.length < 131072;
    if (text.length > 131072) {
      const line = text.indexOf('\n', text.length - 131072);
      text = text.slice(line < 0 ? -131072 : line + 1);
    }
    if ((await select(id)).program !== p.program) { // it changed right then, so this may be the screen of either
      if (again) return screen(id, size, again - 1);
      throw problem('Another program is running now. Open the terminal again.');
    }
    return { text, program: p.program, fits, own: flags[0] === 1, scroll: scrollMode(p.program, flags), more };
  }
  // Check the live mode again. The phone may have seen a different screen.
  async function scroll({ id, program, lines, mode: seen }, check) {
    if (!Number.isInteger(lines) || !lines || Math.abs(lines) > 60) throw problem('That can\'t be scrolled.');
    const p = await select(id);
    if (p.program !== program) throw problem('Another program is running now. Look at the screen before you send.');
    const flags = (await tmux(['display-message', '-p', '-t', p.target, scrollFlags])).trim().split(' ').map(Number);
    const mode = scrollMode(program, flags);
    if (mode === 'local' || (seen !== undefined && seen !== mode)) return {};
    const [, , sgr, width, height] = flags;
    check();
    const n = Math.abs(lines);
    if (mode === 'wheel') {
      const x = Math.ceil(width / 2), y = Math.ceil(height / 2), code = lines < 0 ? 64 : 65;
      if (!(x > 0 && y > 0)) return {};
      const wheel = sgr ? Buffer.from('\x1b[<' + code + ';' + x + ';' + y + 'M')
        : Buffer.from([27, 91, 77, code + 32, Math.min(x, 223) + 32, Math.min(y, 223) + 32]);
      // Claude moves one line for each step of the wheel, and most others three.
      const step = wheel.toString('hex').match(/../g);
      await tmux(['send-keys', '-t', p.target, '-H', ...Array(program === 'claude' ? n : Math.ceil(n / 3)).fill(step).flat()]);
    } else if (mode === 'page') {
      await tmux(['send-keys', '-t', p.target, lines < 0 ? 'PageUp' : 'PageDown']);
    } else await tmux(['send-keys', '-t', p.target, '-N', String(n), lines < 0 ? 'Up' : 'Down']);
    if (looks.has(id)) looks.get(id).touched = Date.now();
    return {};
  }
  // Serialize input, including the gap some terminal editors need between a paste and Enter.
  let busy = false;
  async function input({ id, key, text, submit, program }, check) {
    if (busy) throw problem('Still sending. Try again.');
    if (key !== undefined ? !keys.includes(key) || text !== undefined :
      typeof text !== 'string' || !text || text.length > 8192 || /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(text)) throw problem('This text can\'t be sent. Use up to 8,192 characters.');
    if (text?.includes('\n') && !several.test(program)) throw problem('This program takes one line at a time.');
    busy = true;
    try {
      const target = async () => {
        const p = await select(id);
        if (p.program !== program) throw problem('Another program is running now. Look at the screen before you send.');
        check();
        return p.target;
      };
      if (key) await tmux(['send-keys', '-t', await target(), key]);
      else {
        const buffer = 'qb-' + randomBytes(12).toString('hex');
        await target();
        // No prompt text in the process list or command parser.
        await tmux(['load-buffer', '-b', buffer, '-'], text);
        try { await tmux(['paste-buffer', '-p', '-d', '-b', buffer, '-t', await target()]); }
        catch (e) { await tmux(['delete-buffer', '-b', buffer]).catch(() => {}); throw e; }
        if (submit === true) {
          await pause(140);
          await tmux(['send-keys', '-t', await target(), 'Enter']);
        }
      }
      if (looks.has(id)) looks.get(id).touched = Date.now();
      return { sent: true };
    } finally { busy = false; }
  }
  async function open(folder, check) {
    if (!bin) throw problem('Install tmux on the computer first.');
    if ((await list()).length >= 32) throw problem('Close a shared terminal first.');
    check();
    const fresh = again => tmux(['new-session', '-d', '-P', '-F', format, '-x', '84', '-y', '30', '-c', folder]).catch(async e => {
      if (!again || !ENDING.test(e.stderr)) throw e;
      await pause(100);
      check();
      return fresh(again - 1);
    });
    const out = await fresh(5);
    const pane = paneOf(out.split('\n')[0]);
    if (!pane) throw problem('Look under Terminals for the new one.');
    return pane;
  }
  async function create(index, check) {
    if (!Number.isInteger(index) || !projects[index]) throw problem('Choose a folder.');
    return { id: (await open(projects[index], check)).id };
  }
  // chat: what is noted on the terminal, because Codex doesn't show in which one its chat is.
  async function start(pane, line, chat) {
    if (chat) await tmux(['set-option', '-p', '-t', pane.target, '@quotaboo-chat', chat]).catch(() => {}); // not before tmux 3
    await tmux(['send-keys', '-t', pane.target, '-l', '--', line]);
    await tmux(['send-keys', '-t', pane.target, 'Enter']);
  }
  const end = pane => tmux(['kill-pane', '-t', pane.target]);
  async function close({ id, program }, check) {
    const pane = await select(id);
    if (pane.program !== program) throw problem('Another program runs there now. Look at the screen before you close it.');
    check();
    await end(pane);
    return {};
  }
  return { available: Boolean(bin), list, seenIn, screen, scroll, input, create, open, start, end, close };
}

module.exports = { terminals, command, attach };
