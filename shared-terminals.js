'use strict';
// Only panes on this dedicated server are shared. The default tmux server is never queried.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { randomBytes, createHash } = require('crypto');
const { setTimeout: pause } = require('timers/promises');
const { findBin, callOf, startOf } = require('./platform.js');

const socket = 'quotaboo';
const format = '#{pid} #{session_id} #{window_id} #{pane_id} #{pane_pid} #{pane_tty} #{pane_current_command}';
const keys = ['Enter', 'Escape', 'Tab', 'Up', 'Down', 'Left', 'Right', 'BSpace', 'C-c', 'C-u', 'Space'];
const clean = s => s.replace(/[\p{C}]/gu, '').slice(0, 100);
const command = bin => `${callOf(bin)} -L ${socket} new-session`;
const problem = message => Object.assign(new Error(message), { public: true });

function run(bin, args, input) {
  return new Promise((resolve, reject) => {
    const p = execFile(bin, args, { timeout: 3500, maxBuffer: 1024 * 1024, encoding: 'utf8' },
      (err, out, stderr) => err ? reject(Object.assign(err, { stderr })) : resolve(out));
    p.stdin.on('error', () => {}).end(input);
  });
}

// No arguments or working directories of unrelated processes leave the computer.
async function localTerminals(exclude, execute) {
  if (process.platform !== 'linux') return [];
  try {
    const lines = await execute('/usr/bin/ps', ['-u', String(process.getuid()), '-o', 'tty=,stat=,comm=']);
    const byTty = new Map();
    for (const line of lines.split('\n')) {
      const m = /^\s*(pts\/\d+)\s+(\S+)\s+(.+)$/.exec(line);
      if (!m || exclude.has('/dev/' + m[1])) continue;
      if (!byTty.has(m[1]) || m[2].includes('+')) byTty.set(m[1], clean(m[3]));
    }
    return [...byTty].map(([tty, program]) => ({ tty, program }));
  } catch { return []; }
}

function paneOf(line) {
  const m = /^(\d+) \$(\d+) @(\d+) %(\d+) (\d+) (\S+) (.*)$/.exec(line);
  if (!m) return null;
  const [, server, session, window, pane, pid, tty, program] = m;
  let folder = '';
  try { folder = clean(path.basename(fs.readlinkSync('/proc/' + pid + '/cwd'))); } catch { /* unavailable */ }
  // Pane numbers can restart at zero after the last session closes.
  const identity = [server, startOf(server) || 0, pane, pid, startOf(pid) || 0].join('-');
  const id = createHash('sha256').update(identity).digest('base64url');
  return { id, target: '%' + pane, pid: Number(pid), tty, session, window, program: clean(program), folder };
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
  const local = panes => localTerminals(new Set(panes.map(p => p.tty)), execute);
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
  async function create(index, check) {
    if (!bin || !Number.isInteger(index) || !projects[index]) throw problem('Choose an available project on the laptop.');
    if ((await list()).length >= 32) throw problem('Close a shared terminal first.');
    check();
    const out = await tmux(['new-session', '-d', '-P', '-F', format, '-x', '84', '-y', '30', '-c', projects[index]]);
    const pane = paneOf(out.split('\n')[0]);
    if (!pane) throw problem('Refresh the terminal list to check for the new shell.');
    return { id: pane.id };
  }
  return { available: Boolean(bin), list, local, screen, input, create };
}

module.exports = { terminals, command };
