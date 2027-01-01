'use strict';
// Which chat was continued where, and short notes to recover a chat from after a crash. Both stay on this computer.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');
const data = process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo');
const events = path.join(data, 'timeline');
const recovery = path.join(data, 'checkpoints');
const parse = text => { try { return JSON.parse(text); } catch { return null; } };
const remove = file => { try { fs.unlinkSync(file); } catch { /* another collector was first */ } };
// False when the settings can't be read: then nothing says that it was turned off.
const turnedOff = () => { try { return JSON.parse(fs.readFileSync(path.join(data, 'config.json'), 'utf8')).recovery !== true; } catch { return false; } };
function save(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(tmp, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (e) { remove(tmp); throw e; }
}
// The newest records. The rest is deleted: too old, too many, broken, or left behind by a save that was cut short.
function list(dir, days, max) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { /* nothing saved yet */ }
  const rows = [];
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      if (/^[\w-]+\.json$/.test(name)) rows.push({ ...parse(fs.readFileSync(file, 'utf8')), file });
      else if (/^[\w-]+\.json\.[\w-]+$/.test(name) && Date.now() - fs.statSync(file).mtimeMs > 3600e3) remove(file);
    } catch { /* being replaced right now */ }
  }
  const kept = rows.filter(r => Date.now() - r.at < days * 864e5).sort((a, b) => b.at - a.at).slice(0, max);
  for (const r of rows) if (!kept.includes(r)) remove(r.file);
  return kept;
}

function link(source, to, file, model) {
  try {
    save(path.join(events, randomUUID() + '.json'), { at: Date.now(), tool: source.tool, id: source.id,
      name: source.name, cwd: source.path || source.cwd, to, model, notes: path.basename(file) });
  } catch { /* an opened terminal must never be launched again */ }
}

// Only join transfers when the target log mentions the unique handoff file.
function timeline(origins) {
  const rows = list(events, 90, 200);
  const threads = [];
  const byChat = new Map();
  for (const r of rows.reverse()) {
    const key = r.tool + ':' + r.id;
    const target = origins[r.notes];
    if (!r.target && target?.tool === r.to) {
      r.target = target.id;
      const { file, ...record } = r;
      try { save(file, record); } catch { /* retry next refresh */ }
    }
    let group = byChat.get(key);
    if (!group) { group = []; threads.push(group); byChat.set(key, group); }
    group.push({ tool: r.tool, to: r.to, name: r.name, model: r.model, at: r.at, cwd: r.cwd, confirmed: Boolean(r.target) });
    if (r.target) byChat.set(r.to + ':' + r.target, group);
  }
  return threads.sort((a, b) => b.at(-1).at - a.at(-1).at);
}

// The chats that were continued in another one: key -> { to, at }. Only once the new chat has read the notes, see timeline().
function moved() {
  const out = new Map();
  for (const r of list(events, 90, 200)) if (r.target && !out.has(r.tool + ':' + r.id)) out.set(r.tool + ':' + r.id, { to: r.to, at: r.at });
  return out;
}

// Chats that you want to keep open, so closing them isn't suggested: key -> when each was last used then. Once one is used
// again, that no longer counts.
const stays = path.join(data, 'stay-open.json');
function stayOpen(chats) {
  const all = Object.entries(staying()).filter(([, c]) => Date.now() - c.at < 90 * 864e5);
  save(stays, Object.fromEntries([...all, ...chats.map(c => [c.tool + ':' + c.id, { last: c.last, at: Date.now() }])]));
}
function staying() {
  try { return parse(fs.readFileSync(stays, 'utf8')) || {}; } catch { return {}; }
}

// Keep one short, local note per recently active chat. Read only the tail of a changed log.
function checkpoints(sessions, enabled) {
  const old = list(recovery, 7, 50);
  if (!enabled) {
    // The saved notes hold chat text and can't be opened while this is off, so they go too.
    if (old.length && turnedOff()) for (const r of old) remove(r.file);
    return [];
  }
  const { readChat, findLog, notes, hide } = require('./handoff.js');
  for (const s of sessions.slice(0, 50)) {
    if (!/^[\w-]{8,}$/.test(s.id) || (!s.busy && Date.now() - s.last > 3600e3)) continue;
    try {
      const file = path.join(recovery, s.tool + '-' + s.id + '.json');
      const existing = old.find(r => r.file === file);
      if (existing && Math.abs(Date.now() - existing.at) < 55000) continue;
      const log = findLog(s.tool, s.id);
      if (!log) continue;
      const stat = fs.statSync(log);
      if (stat.mtimeMs === existing?.mtime) continue;
      // One long reply can fill the tail, so look further back until there is a request.
      let chat;
      for (const mb of [1, 8, 64]) {
        const from = Math.max(0, stat.size - mb * 1024 * 1024);
        chat = readChat(s.tool, log, from);
        if (chat.turns.length || !from) break;
      }
      if (!chat.turns.length) continue;
      const text = hide(notes({ tool: s.tool, name: s.name, chat, busy: s.busy, size: 'short' }));
      // A chat without a title is named after its first message, so its name can hold a secret too.
      save(file, { at: Date.now(), mtime: stat.mtimeMs, id: s.id, tool: s.tool, name: hide(s.name || ''), cwd: s.path || chat.cwd, text });
    } catch { /* a chat was moved or has no readable messages */ }
  }
  return list(recovery, 7, 50).map(({ text, file, ...r }) => r);
}
function recover(s) {
  if (!/^[\w-]+$/.test(s.id) || !/^[a-z]+(-[2-9])?$/.test(s.tool)) throw new Error('Invalid checkpoint.');
  try { return JSON.parse(fs.readFileSync(path.join(recovery, s.tool + '-' + s.id + '.json'), 'utf8')).text; }
  catch { throw new Error('This checkpoint was not found.'); }
}
module.exports = { link, timeline, moved, stayOpen, staying, checkpoints, recover };
