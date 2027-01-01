'use strict';
// Carries on with a chat in a shared terminal, so a phone can use it too.
// No program can type into a terminal that is open already. So the chat moves: it ends there, and the same chat opens again
// in a shared terminal. A VS Code terminal then shows that one, so the chat is where it was, and on the phone.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { setTimeout: pause } = require('timers/promises');
const accounts = require('./accounts.js');
const { readJson } = require('./collector.js');
const { resume, openInWindow } = require('./handoff.js');
const { alive, startOf, inTerminal, ancestors, findBin } = require('./platform.js');
const { attach } = require('./shared-terminals.js');

const problem = message => Object.assign(new Error(message), { public: true });
const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const AI = /^(?:claude|codex|grok|agy|node|bun)/;
// Codex can leave its screen behind when it is ended from outside.
const TIDY = '\x1b[<1u\x1b[?1049l\x1b[?2004l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?25h\x1b[0m';

// How a chat that is open on this computer can go on in a shared terminal:
//   move: it ends in its own terminal first. join: Codex shows one chat on several screens. copy: it is in a side panel,
//   which can't be ended from here, and two programs must not write one chat. Nothing for an AI that can't make a copy.
function way(s, system = process.platform) {
  if (system === 'linux' && s.pid && inTerminal(s.pid)) return 'move';
  if (system === 'linux' && accounts.aiOf(s.tool) === 'codex' && s.host && read(`/proc/${Number(s.host)}/cmdline`).split('\0').includes('--managed-daemon')) return 'join';
  return accounts.aiOf(s.tool) === 'antigravity' ? undefined : 'copy';
}

// The chat has to be the one that its program has open now. Says what it is doing, and when the program began.
function look(s) {
  const start = startOf(s.pid);
  if (process.platform === 'linux' ? !start || !AI.test(read(`/proc/${s.pid}/comm`)) : !alive(s.pid)) throw problem('This chat has just closed on the computer. Try again in a minute.');
  // Claude says at every moment which chat it has open and whether it works. For the others, the last reading has to do.
  const now = accounts.aiOf(s.tool) === 'claude' ? readJson(path.join(accounts.homeOf(s.tool), 'sessions', `${s.pid}.json`), null) : { sessionId: s.id, status: s.busy ? 'busy' : s.waiting ? 'waiting' : '' };
  if (!now || now.sessionId !== s.id || !alive(s.pid, now.procStart)) throw problem('Another chat is open in that terminal now. Try again in a minute.');
  return { start, status: now.status };
}

// Asks the program to end, like closing its terminal would. It is never forced.
async function leave(s, check, patience) {
  const { start, status } = look(s);
  if (status === 'busy') throw problem('This chat is working now. Continue here once it has finished.');
  let tty = '';
  try { tty = fs.readlinkSync(`/proc/${s.pid}/fd/0`); } catch { /* it ends below or not at all */ }
  const from = ancestors(s.pid).slice(1);
  check();
  try {
    process.kill(s.pid, 'SIGTERM');
    process.kill(s.pid, 'SIGCONT'); // one that is paused would never notice
  } catch { /* gone already */ }
  for (const end = Date.now() + patience; alive(s.pid, start);) {
    if (Date.now() > end) throw problem('The chat did not close on the computer, so it stays there.');
    await pause(100);
  }
  return { tty, from };
}

// Says in the old terminal where the chat went. Only its screen is written to.
function tell(tty, tidy, text) {
  if (!/^\/dev\/pts\/\d+$/.test(tty)) return;
  let fd;
  try {
    fd = fs.openSync(tty, fs.constants.O_WRONLY | fs.constants.O_NOCTTY | fs.constants.O_NONBLOCK);
    fs.writeSync(fd, `${tidy ? TIDY : ''}\r\n${text.replace(/\n/g, '\r\n')}\r\n`);
  } catch { /* its window is closed */ } finally { if (fd !== undefined) fs.closeSync(fd); }
}

// s: a chat as in the reading, or { tool, id, path } of one that is closed. open: whether it is open now.
// check: throws when the phone may no longer do this. The answer is the shared terminal's id.
async function continueHere({ s, open, bin, terminal, check, patience = 8000, ask = openInWindow }) {
  const how = open ? way(s) : 'open';
  if (!how) throw problem('Close this chat on the computer first. Then you can continue it here.');
  const program = bin || findBin(s.tool === 'antigravity' ? 'agy' : accounts.aiOf(s.tool));
  if (!program) throw problem('This AI was not found on the computer.');
  let line;
  try { line = resume({ tool: s.tool, bin: program, id: s.id, copy: how === 'copy', shared: true }); } catch (e) { throw problem(e.message); }
  // First the new terminal, so nothing has ended if that fails.
  const pane = await terminal.open([s.path, os.homedir()].find(f => f && fs.existsSync(f)), check);
  let left;
  try { if (how === 'move') left = await leave(s, check, patience); else check(); }
  catch (e) { await terminal.end(pane).catch(() => {}); throw e; }
  await terminal.start(pane, line, how === 'copy' ? '' : `${s.tool}:${s.id}`);
  if (left && !await ask({ pids: left.from, attach: pane.session }))
    tell(left.tty, accounts.aiOf(s.tool) === 'codex', `This chat goes on in a terminal that is shared with your phone. To use it here too, run:\n  ${attach('tmux', pane.session)}`);
  return { id: pane.id };
}

module.exports = { continueHere, way, look, leave, tell };
