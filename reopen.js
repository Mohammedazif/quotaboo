'use strict';
// The chats in the terminals and side panels of a VS Code window, so they can be opened again after it closed. The chats themselves stay in
// each AI's own files; here are only their ids, names, folders and, for shared chats, the identity of the pane.
// Every window has a file of its own, and only that window writes to it. Once the window is gone, the next one with the same
// folders takes the file over. A lock beside it makes sure that only one does.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomBytes } = require('crypto');
const { stillRuns, startOf } = require('./platform.js');

const DIR = path.join(process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo'), 'open-chats');
const FILE = /^\d+-[0-9a-f]{8}\.json$/;
const KEEP = 7 * 864e5;
// How long a chat has to be missing before it counts as closed by you. When the computer shuts down, the chats can end a
// moment before their window does.
const SURE = 30e3;
// How long the AIs' own extensions get to bring back their chats when a window opens.
const START = 10e3;

const keyOf = c => `${c.tool}:${c.id}`;
const remove = file => { try { fs.unlinkSync(file); } catch { /* gone already */ } };
function read(file) {
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    return r && [r.chats, r.closed, r.folders].every(Array.isArray) ? r : null;
  } catch { return null; }
}
// left: the window said goodbye. Otherwise its program has ended, or the computer was started again since.
const isGone = r => Boolean(r.left) || !stillRuns(r);
const same = (r, w) => r.app === w.app && r.workspace === w.workspace && JSON.stringify(r.folders) === JSON.stringify(w.folders);
// panel: it was in a side panel or an editor tab, not in a terminal.
const plain = ({ id, tool, name, path: folder, panel, pane, at, asked }) => ({ id, tool, name, path: folder, panel: Boolean(panel), pane, at, asked: Boolean(asked) });
// Closing VS Code detaches its viewer. The AI in that exact pane can still be running.
function alreadyOpen(c, open, detached) {
  const key = keyOf(c);
  if (!open.has(key)) return false;
  if (!c.pane) return true;
  const pane = detached?.get(key);
  return pane !== null && pane !== c.pane; // null means the server was unreadable. Keep the saved entry.
}
// One list without doubles, the newest first. Each chat counts from when it was closed.
function merge(...lists) {
  const all = new Map();
  for (const c of lists.flat()) if (Date.now() - c.at < KEEP && !(all.get(keyOf(c))?.at > c.at)) all.set(keyOf(c), plain(c));
  return [...all.values()].sort((a, b) => b.at - a.at);
}
const leftIn = r => merge(r.closed, r.chats.map(c => ({ ...c, at: r.at })));

// What windows that are gone have left behind. Files with nothing to open again are cleaned up.
function others() {
  let names = [];
  try { names = fs.readdirSync(DIR); } catch { /* nothing saved yet */ }
  const out = [];
  for (const name of names) {
    const file = path.join(DIR, name);
    const r = FILE.test(name) ? read(file) : null;
    if (!r) { // a save or a takeover that was cut short
      try { if (Date.now() - fs.statSync(file).mtimeMs > 3600e3) remove(file); } catch { /* gone already */ }
      continue;
    }
    if (!isGone(r)) continue;
    const chats = leftIn(r);
    if (chats.length) out.push({ file: name, app: r.app, workspace: r.workspace, folders: r.folders, at: r.at, chats });
    else remove(file);
  }
  return out.sort((a, b) => b.at - a.at);
}
function claim(name) {
  if (!FILE.test(name)) return null;
  const file = path.join(DIR, name);
  const lock = `${file}.lock`;
  // Renaming the file isn't enough: on Windows and macOS that can work for two windows at once.
  const take = () => { try { fs.closeSync(fs.openSync(lock, 'wx', 0o600)); return true; } catch { return false; } };
  if (!take()) {
    try { if (Date.now() - fs.statSync(lock).mtimeMs < 30e3) return null; } catch { return null; } // another window was first
    remove(lock); // that one crashed right then
    if (!take()) return null;
  }
  const r = read(file);
  if (!r) { remove(lock); return null; } // another window has just finished
  return { chats: leftIn(r), done: () => { remove(file); remove(lock); } };
}

// The list of this window. where(): its program and folders, which can change while it is open.
function keep(where) {
  const file = path.join(DIR, `${process.pid}-${randomBytes(4).toString('hex')}.json`);
  const start = startOf(process.pid);
  let chats = []; // open now. missing: since when it isn't found. opening: it was just started here
  let closed = []; // left by the last window. asked: you were asked about it already
  let at = 0; // of the last reading
  let left = false;
  function save() {
    if (!chats.length && !closed.length) { remove(file); return; }
    const temp = `${file}.tmp`;
    try {
      fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
      fs.writeFileSync(temp, JSON.stringify({ pid: process.pid, start, ...where(), at: Date.now(), left, chats, closed }), { mode: 0o600 });
      fs.renameSync(temp, file);
    } catch { remove(temp); } // a full disk: the next reading tries again
  }
  function take(names) {
    const got = names.map(claim).filter(Boolean);
    closed = merge(closed, ...got.map(g => g.chats));
    save();
    for (const g of got) g.done(); // only now, so that nothing is lost in between
  }
  return {
    closed: () => closed,
    chats: () => chats,
    take,
    takeOver() { const w = where(); take(others().filter(r => same(r, w)).map(r => r.file)); },
    // list: the chats in this window. open: the keys of all chats that are open anywhere. when: of the reading.
    saw(list, open, when, detached) {
      if (left || when <= at) return;
      at = when;
      const here = new Set(list.map(keyOf));
      const pids = new Set(list.map(c => c.pid).filter(Boolean)); // the same program with another chat, as after /clear
      const missing = chats.filter(c => !here.has(keyOf(c)) && !alreadyOpen(c, open, detached) && !(c.pid && pids.has(c.pid))).map(c => ({ ...c, missing: c.missing || at }));
      const over = missing.filter(c => at - c.missing >= SURE);
      closed = merge(closed.filter(c => !alreadyOpen(c, open, detached)), over.filter(c => c.opening).map(c => ({ ...c, at: c.opening, asked: true }))); // it never started, so it isn't lost
      chats = [...list.map(({ id, tool, name, path: folder, panel, pid, pane }) => ({ id, tool, name, path: folder, panel, pid, pane })), ...missing.filter(c => !over.includes(c))];
      save();
    },
    opening(c) {
      const now = Date.now();
      closed = closed.filter(x => keyOf(x) !== keyOf(c));
      chats = [...chats.filter(x => keyOf(x) !== keyOf(c)), { id: c.id, tool: c.tool, name: c.name, path: c.path, panel: c.panel, pane: c.pane, missing: now, opening: now }];
      save();
    },
    ended(keys) { if (!left && chats.some(c => keys.has(keyOf(c)))) { chats = chats.filter(c => !keys.has(keyOf(c))); save(); } },
    asked() { if (closed.some(c => !c.asked)) { closed = closed.map(c => ({ ...c, asked: true })); save(); } },
    leave() { if (!left) { left = true; save(); } },
    forget() { left = true; remove(file); },
  };
}

// Turned off: what other windows left goes too.
function forgetAll() { for (const r of others()) remove(path.join(DIR, r.file)); }

module.exports = { keep, others, same, keyOf, alreadyOpen, forgetAll, DIR, START };
