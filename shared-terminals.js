'use strict';
// Only panes on this dedicated server are shared. The default tmux server is never queried.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawnSync } = require('child_process');
const { randomBytes, createHash } = require('crypto');
const { setTimeout: pause } = require('timers/promises');
const { findBin, callOf, quote, startOf, alive, programName, programsSoon, outside } = require('./platform.js');

// Windows has no tmux. psmux is the same for Windows, with the same commands. What differs is marked with win.
const nameOf = (system = process.platform) => (system === 'win32' ? 'psmux' : 'tmux');
// psmux comes with the desktop app. It runs from a place of its own, because its terminals stay open when the app is closed or
// updated, and Windows can't replace a program that runs.
const PSMUX = '3.4.0';
const TOOLS = path.join(process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo'), 'tools');
const ownPsmux = path.join(TOOLS, `psmux-${PSMUX}`, 'psmux.exe');
const findTmux = (system = process.platform) => (system === 'win32' && fs.existsSync(ownPsmux) ? ownPsmux : findBin(nameOf(system)));
async function bringPsmux(from) {
  if (fs.existsSync(ownPsmux) || !fs.existsSync(from)) return;
  const dir = path.dirname(ownPsmux), part = `${ownPsmux}.${process.pid}`;
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.copyFile(from, part);
  await fs.promises.rename(part, ownPsmux);
  for (const old of await fs.promises.readdir(TOOLS)) {
    if (/^psmux-[\d.]+$/.test(old) && old !== path.basename(dir)) await fs.promises.rm(path.join(TOOLS, old), { recursive: true, force: true }).catch(() => {}); // still in use
  }
}

const socket = 'quotaboo';
const format = '#{pid} #{session_id} #{window_id} #{pane_id} #{pane_pid} #{pane_tty} #{?@quotaboo-chat,#{@quotaboo-chat},-} #{pane_current_command}';
// psmux says more here, because Windows has no /proc. No name or place on Windows has a | in it.
const winFormat = ['pid', 'window_id', 'pane_id', 'pane_pid', 'pane_tty', '@quotaboo-chat', 'pane_current_command', 'pane_current_path', 'session_name'].map(n => `#{${n}}`).join('|');
const keys = ['Enter', 'Escape', 'Tab', 'Up', 'Down', 'Left', 'Right', 'BSpace', 'C-c', 'C-u', 'Space'];
// They take several lines as one text. Any other program could run each line at once.
const several = /^-?(?:claude|codex|grok|agy|bash|zsh|fish)$/;
// Mouse tracking and the alternate screen are independent. Some programs handle
// wheel events inline. In others, Up and Down edit the prompt or change a selection.
const scrollFlags = '#{alternate_on} #{mouse_any_flag} #{mouse_sgr_flag} #{pane_width} #{pane_height} #{pane_in_mode}';
function scrollMode(program, [alternate, mouse, , , , inMode], win) {
  if (inMode) return 'local';
  if (win && alternate && /^(?:claude|codex|grok|agy)$/.test(program)) return 'page'; // not every Windows passes the wheel on
  if (mouse) return 'wheel';
  if (!alternate) return 'local';
  return /^-?(?:codex|grok|agy|antigravity)$/.test(program) ? 'page' : 'keys';
}
const clean = s => s.replace(/[\p{C}]/gu, '').slice(0, 100);
const command = (bin, system) => `${callOf(bin, system)} -L ${socket} new-session`;
// Shows a shared terminal that is there already.
const attach = (bin, session, system = process.platform) => `${bin === 'tmux' ? bin : callOf(bin, system)} -L ${socket} attach-session -t ${system === 'win32' ? quote(session, system) : `'$${Number(session)}'`}`;
const problem = message => Object.assign(new Error(message), { public: true });

const WIN = process.platform === 'win32';
// The commands that are typed there are for PowerShell, which psmux opens unless this names another shell.
const around = () => { const env = outside(); if (WIN) for (const k of Object.keys(env)) if (/^(?:SHELL|TMUX.*|PSMUX_.*)$/i.test(k)) delete env[k]; return env; };
function run(bin, args, input) {
  return new Promise((resolve, reject) => {
    const p = execFile(bin, args, { timeout: WIN ? 8000 : 3500, maxBuffer: 1024 * 1024, encoding: 'utf8', windowsHide: true, env: around() },
      (err, out, stderr) => err ? reject(Object.assign(err, { stderr })) : resolve(out));
    p.stdin.on('error', () => {}).end(input);
  });
}

function winPaneOf(line) {
  const [server, window, pane, pid, tty, chat, program, folder, ...name] = line.replace(/\r$/, '').split('|');
  const session = name.join('|');
  if (!/^\d+$/.test(server) || !/^@\d+$/.test(window) || !/^%\d+$/.test(pane) || !/^\d+$/.test(pid) || !session) return null;
  // Every session has a server of its own, and each counts from the start. So a pane is only clear together with its session.
  const id = createHash('sha256').update([server, session, pane, pid].join('-')).digest('base64url');
  return { id, target: `${session}:${window}.${pane}`, label: '%' + session, pid: Number(pid), tty, session, window: `${session}:${window}`,
    program: clean(program).toLowerCase().replace(/\.exe$/, ''), folder: clean(path.win32.basename(folder)), chat: chat || undefined };
}

// Windows doesn't know which program is in front in a terminal. psmux tells the newest one below the shell there, and that can be
// a tool which an AI runs for a moment. So the AI itself is looked up, once: it counts for as long as it runs.
const PACKAGES = { claude: /[\\/]@anthropic-ai[\\/]claude-code[\\/]/i, codex: /[\\/]@openai[\\/]codex[\\/]/i };
function aiOf(command = '') {
  const program = programName(command).toLowerCase();
  if (/^(?:claude|codex|grok|agy)$/.test(program)) return program;
  return /^(?:node|bun)$/.test(program) ? Object.keys(PACKAGES).find(k => PACKAGES[k].test(command)) : undefined;
}
function aiBelow(shell, all) {
  const below = new Map();
  for (const [pid, { parent }] of all) if (pid !== parent) below.set(parent, [...(below.get(parent) || []), pid]);
  const line = [shell]; // the closest first
  for (const pid of line) {
    const name = aiOf(all.get(pid)?.command);
    if (!name) { line.push(...(below.get(pid) || []).filter(p => !line.includes(p))); continue; }
    const pids = [pid]; // Codex from npm is two programs
    for (const p of pids) pids.push(...(below.get(p) || []).filter(q => !pids.includes(q) && aiOf(all.get(q)?.command) === name));
    return { name, pids };
  }
  return null;
}
function namer(read, runs) {
  const known = new Map(); // the shell's number -> what was found below it
  let reading = null;
  const unsure = p => {
    const k = known.get(p.pid);
    if (!k) return true;
    return k.ai ? !runs(k.ai.pids[0]) : k.program !== p.program && Date.now() - k.at > 3000;
  };
  return async panes => {
    for (const pid of known.keys()) if (!panes.some(p => p.pid === pid)) known.delete(pid);
    for (let n = 0; n < 2 && panes.some(unsure); n++) {
      const own = !reading; // one that was under way may be too old to say that there is none
      const all = await (reading ||= read().finally(() => { reading = null; }));
      for (const p of panes.filter(unsure)) {
        const ai = aiBelow(p.pid, all);
        if (ai || own) known.set(p.pid, { ai, program: p.program, at: Date.now() });
      }
    }
    for (const p of panes) {
      const ai = known.get(p.pid)?.ai;
      if (ai) Object.assign(p, { program: ai.name, pids: ai.pids });
    }
    return panes;
  };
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
// bin: the program, looked for again until it is there. The others are for tests.
function terminals({ projects, execute = run, bin, system = process.platform, read = programsSoon, runs = alive }) {
  const win = system === 'win32';
  let found = bin;
  const program = () => (bin === undefined ? found ||= findTmux(system) : bin);
  const tmux = (args, input) => execute(program(), ['-L', socket, ...args], input);
  // Several commands at once, so nothing changes in between. psmux gets them one by one.
  const each = async (...commands) => {
    if (!win) return tmux(commands.flatMap((c, i) => (i ? [';', ...c] : c)));
    let out = '';
    for (const c of commands) out += (out && !out.endsWith('\n') ? '\n' : '') + await tmux(c);
    return out.replace(/\r\n/g, '\n');
  };
  const find = win ? namer(read, runs) : null;
  async function list() {
    if (!program()) return [];
    try {
      const lines = await tmux(['list-panes', '-a', '-F', win ? winFormat : format]);
      return win ? await find(lines.split('\n').map(winPaneOf).filter(Boolean)) : lines.split('\n').map(paneOf).filter(Boolean);
    } catch (e) {
      if (/no server running|No such file or directory|no sessions|Connection refused/i.test(e.stderr) || ENDING.test(e.stderr)) return [];
      throw problem('The shared terminals can\'t be read now.');
    }
  }
  async function viewers(pane) {
    // psmux only tells the one that was used last.
    const out = await tmux(win ? ['display-message', '-p', '-t', pane.target, '#{client_pid}'] : ['list-clients', '-t', '$' + pane.session, '-F', '#{client_pid}']);
    return out.split('\n').map(Number).filter(p => Number.isInteger(p) && p > 0);
  }
  // Where one of these programs can be seen, when it runs in a shared terminal: its session, and the programs that show it.
  async function seenIn(pids) {
    const pane = (await list()).find(p => pids.includes(p.pid) || p.pids?.some(pid => pids.includes(pid)));
    return pane ? { session: pane.session, viewers: await viewers(pane) } : null;
  }
  async function select(id) {
    const pane = (await list()).find(p => p.id === id);
    if (!pane) throw problem('This terminal has closed.');
    return pane;
  }
  async function directory(id) {
    const p = await select(id);
    return (await tmux(['display-message', '-p', '-t', p.target, '#{pane_current_path}'])).replace(/\r?\n$/, '');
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
    process.once('exit', () => { for (const { window } of looks.values()) if (window) spawnSync(program(), ['-L', socket, ...back(window)], { timeout: 1000, windowsHide: true, env: around() }); });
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
    const window = win ? p.window : '@' + p.window;
    const out = await tmux(['display-message', '-p', '-t', p.target, '#{window_panes} #{window_width} #{window_height}' + (win ? ' #{client_activity}' : ''),
      ...(win ? [] : [';', 'list-clients', '-t', '$' + p.session, '-F', '#{client_activity}'])]);
    const [panes, width, height, ...used] = out.split(/\s+/).filter(Boolean).map(Number);
    if (panes !== 1 || !look.touched || Math.max(0, ...used) * 1000 > look.touched) { await giveBack(look); return false; }
    if (width !== cols || height !== rows) {
      await tmux(['resize-window', '-t', window, '-x', String(cols), '-y', String(rows)]);
      await pause(win ? 300 : 150); // the program draws itself again
    }
    look.window = window;
    return true;
  }
  // With its colours. size: how many letters and lines the phone can show.
  async function screen(id, size = {}, again = 3) {
    const p = await select(id);
    const fits = await fit(p, size).catch(() => false);
    const history = Number.isInteger(size.history) ? Math.max(400, Math.min(2000, size.history)) : 400;
    const out = await each(['capture-pane', '-e', '-p', ...(win ? [] : ['-J']), '-S', String(-history), '-t', p.target],
      ['display-message', '-p', '-t', p.target, 'scroll ' + scrollFlags + ' #{history_size}']);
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
    return { text, program: p.program, fits, own: flags[0] === 1, scroll: scrollMode(p.program, flags, win), more };
  }
  // Check the live mode again. The phone may have seen a different screen.
  async function scroll({ id, program, lines, mode: seen }, check) {
    if (!Number.isInteger(lines) || !lines || Math.abs(lines) > 60) throw problem('That can\'t be scrolled.');
    const p = await select(id);
    if (p.program !== program) throw problem('Another program is running now. Look at the screen before you send.');
    const flags = (await tmux(['display-message', '-p', '-t', p.target, scrollFlags])).trim().split(' ').map(Number);
    const mode = scrollMode(program, flags, win);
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
  // No prompt text in the process list or command parser. target() checks each time that this may still be done, and where.
  async function paste(target, text, how) {
    const buffer = 'qb-' + randomBytes(12).toString('hex');
    const first = await target(), at = win ? ['-t', first] : []; // in psmux a text belongs to one session
    await tmux(['load-buffer', ...at, '-b', buffer, '-'], text);
    try { await tmux(['paste-buffer', ...how, '-d', '-b', buffer, '-t', await target()]); }
    catch (e) { await tmux(['delete-buffer', ...at, '-b', buffer]).catch(() => {}); throw e; }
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
        await paste(target, text, ['-p']);
        if (submit === true) {
          await pause(win ? 300 : 140);
          await tmux(['send-keys', '-t', await target(), 'Enter']);
        }
      }
      if (looks.has(id)) looks.get(id).touched = Date.now();
      return { sent: true };
    } finally { busy = false; }
  }
  async function open(folder, check) {
    if (!program()) throw problem(`Install ${nameOf(system)} on the computer first.`);
    if ((await list()).length >= 32) throw problem('Close a shared terminal first.');
    check();
    const fresh = again => tmux(['new-session', '-d', '-P', '-F', win ? winFormat : format, '-x', '84', '-y', '30', '-c', folder]).catch(async e => {
      if (!again || !ENDING.test(e.stderr)) throw e;
      await pause(100);
      check();
      return fresh(again - 1);
    });
    const out = await fresh(5);
    const pane = (win ? winPaneOf : paneOf)(out.split('\n')[0]);
    if (!pane) throw problem('Look under Terminals for the new one.');
    return pane;
  }
  async function create(index, check) {
    if (!Number.isInteger(index) || !projects[index]) throw problem('Choose a folder.');
    return { id: (await open(projects[index], check)).id };
  }
  // chat: what is noted on the terminal, because Codex doesn't show in which one its chat is.
  async function start(pane, line, chat, check = () => {}) {
    if (chat) await tmux(['set-option', '-p', '-t', pane.target, '@quotaboo-chat', chat]).catch(() => {}); // not before tmux 3
    if (win) {
      // PowerShell takes a moment. What is typed before that can get lost.
      for (let i = 0; i < 40 && !/\S/.test(await tmux(['capture-pane', '-p', '-t', pane.target]).catch(() => '')); i++) await pause(200);
      await paste(async () => { check(); return pane.target; }, line, []);
    } else { check(); await tmux(['send-keys', '-t', pane.target, '-l', '--', line]); }
    check();
    await tmux(['send-keys', '-t', pane.target, 'Enter']);
  }
  const end = pane => tmux(['kill-pane', '-t', pane.target]);
  // Session numbers are reused after reboot. Only attach to a live pane with the saved identity.
  // A resume command always goes to a brand new shell, never to an existing pane.
  async function restore(id, folder, chat, resume, check) {
    if (!program()) throw problem(`Install ${nameOf(system)} on the computer first.`);
    const existing = (await list()).find(p => p.id === id);
    if (existing) {
      if ((await viewers(existing)).length) return null; // already back
      return existing;
    }
    const line = resume();
    const pane = await open(folder, check);
    try { check(); await start(pane, line, chat); }
    catch (e) { await end(pane).catch(() => {}); throw e; }
    return pane;
  }
  async function close({ id, program }, check) {
    const pane = await select(id);
    if (pane.program !== program) throw problem('Another program runs there now. Look at the screen before you close it.');
    check();
    await end(pane);
    return {};
  }
  return { get available() { return Boolean(program()); }, name: nameOf(system), list, viewers, seenIn, directory, screen, scroll, input, create, open, start, end, close,
    restore, attach: session => attach(program(), session, system) };
}

module.exports = { terminals, run, command, attach, findTmux, bringPsmux, PSMUX };
