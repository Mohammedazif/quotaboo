'use strict';
// Only panes on this dedicated server are shared. The default tmux server is never queried.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { randomBytes, createHash } = require('crypto');
const { setTimeout: pause } = require('timers/promises');
const { findBin, callOf, startOf, outside } = require('./platform.js');

const socket = 'quotaboo';
const format = '#{pid} #{session_id} #{window_id} #{pane_id} #{pane_pid} #{pane_tty} #{?@quotaboo-chat,#{@quotaboo-chat},-} #{pane_current_command}';
const keys = ['Enter', 'Escape', 'Tab', 'Up', 'Down', 'Left', 'Right', 'BSpace', 'C-c', 'C-u', 'Space'];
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

function terminals({ projects, execute = run, bin = process.platform === 'win32' ? null : findBin('tmux') }) {
  const tmux = (args, input) => execute(bin, ['-L', socket, ...args], input);
  async function list() {
    if (!bin) return [];
    try {
      const lines = await tmux(['list-panes', '-a', '-F', format]);
      return lines.split('\n').map(paneOf).filter(Boolean);
    } catch (e) {
      if (/no server running|No such file or directory|no sessions|Connection refused/i.test(e.stderr)) return [];
      throw problem('Could not list shared terminals. Check tmux on the laptop.');
    }
  }
  async function select(id) {
    const pane = (await list()).find(p => p.id === id);
    if (!pane) throw problem('This terminal has closed. Choose a terminal again.');
    return pane;
  }
  async function screen(id) {
    const p = await select(id);
    const text = await tmux(['capture-pane', '-p', '-S', '-120', '-t', p.target]);
    if ((await select(id)).program !== p.program) throw problem('Program changed. Reopen the terminal to review it.');
    return { text: text.trimEnd().slice(-131072), program: p.program };
  }
  // Serialize input, including the gap some terminal editors need between a paste and Enter.
  let busy = false;
  async function input({ id, key, text, submit, program }, check) {
    if (busy) throw problem('Another input is in progress. Check the screen and try again.');
    if (key !== undefined ? !keys.includes(key) || text !== undefined :
      typeof text !== 'string' || !text || text.length > 8192 || /[\x00-\x1f\x7f-\x9f]/.test(text)) throw problem('Use a single line of up to 8,192 characters.');
    busy = true;
    try {
      const target = async () => {
        const p = await select(id);
        if (p.program !== program) throw problem('The foreground program changed. Review the screen before sending.');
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
      return { sent: true };
    } finally { busy = false; }
  }
  async function open(folder, check) {
    if (!bin) throw problem('Install tmux on the laptop first.');
    if ((await list()).length >= 32) throw problem('Close a shared terminal first.');
    check();
    const out = await tmux(['new-session', '-d', '-P', '-F', format, '-x', '84', '-y', '30', '-c', folder]);
    const pane = paneOf(out.split('\n')[0]);
    if (!pane) throw problem('Refresh the terminal list to check for the new shell.');
    return pane;
  }
  async function create(index, check) {
    if (!Number.isInteger(index) || !projects[index]) throw problem('Choose an available project on the laptop.');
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
  return { available: Boolean(bin), list, screen, input, create, open, start, end, close };
}

module.exports = { terminals, command, attach };
