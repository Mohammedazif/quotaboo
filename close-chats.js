'use strict';
// Closes open chats that you don't need any more, together with their terminals. Only ever the ones you chose. The chats
// themselves stay in each AI's own files, so they can be opened again. One that isn't surely idle stays open.
const fs = require('fs');
const { setTimeout: pause } = require('timers/promises');
const { aiOf } = require('./accounts.js');
const { findLog, openInWindow } = require('./handoff.js');
const { look, leave, tell } = require('./continue-here.js');
const { alive, inSameTerminal, programsOnlyFor, programsSoon, runsOnly } = require('./platform.js');

const LINUX = process.platform === 'linux';
const problem = message => Object.assign(new Error(message), { public: true });
const USED = 'It was used just now.';

// Asks the window that has this terminal to close it. It does when nothing else runs there.
// s: the chat, with the program it is in. terminal: the shared ones. ask: how VS Code's windows are reached. all: every
// program, on systems that don't show them one by one.
async function closeOne(s, { terminal, ask, check, patience, all }) {
  const line = inSameTerminal(s.pid, all);
  const pane = (await terminal.list()).find(p => line.includes(p.pid) || p.pids?.includes(s.pid));
  check();
  if (pane && runsOnly(pane.pid, line, all)) {
    const viewers = (await terminal.viewers(pane).catch(() => [])).map(pid => ({ pid, line: inSameTerminal(pid, all) }));
    check();
    await terminal.end(pane);
    // What showed it is left with an empty shell. One that goes on shows other shared terminals too.
    for (const v of viewers) {
      for (let i = 0; i < 20 && alive(v.pid); i++) await pause(50);
      if (!alive(v.pid)) await ask({ pids: v.line.slice(1), close: 0 });
    }
    return;
  }
  if (!pane && await ask({ pids: line, close: s.pid })) return;
  // Something else runs in there too, or it is a terminal that QuotaBoo can't close. So only the chat ends.
  if (!LINUX) throw problem('Its terminal can only be closed by hand.');
  const { tty } = await leave(s, check, patience);
  tell(tty, aiOf(s.tool) === 'codex', 'This chat was closed with QuotaBoo. It is kept, so you can open it again.');
}

// chats: as in the reading, which sessions and at belong to. check: throws when this may no longer be done.
// Returns the chats that were closed, and why others are still open.
async function closeChats(chats, { sessions, at, terminal, ask = openInWindow, check = () => {}, patience = 8000 }) {
  const closed = [], open = [];
  const all = !LINUX && chats.length ? await programsSoon() : null;
  for (const s of chats) {
    check();
    try {
      const pids = programsOnlyFor(s, sessions);
      if (!pids.length) throw problem('QuotaBoo can\'t tell which terminal it is in.');
      const log = findLog(s.tool, s.id);
      if (s.busy || s.waiting || pids.some(pid => /^(busy|waiting)$/.test(look({ ...s, pid }).status)) || (log && fs.statSync(log).mtimeMs > at - 10e3)) throw problem(USED);
      for (const pid of pids) await closeOne({ ...s, pid }, { terminal, ask, check, patience, all });
      closed.push(s);
    } catch (e) { open.push({ chat: s, why: e.public ? e.message : 'It couldn\'t be closed.' }); }
  }
  return { closed, open };
}

module.exports = { closeChats };
