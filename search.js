#!/usr/bin/env node
'use strict';
// Finds an old Claude, Codex, Grok or Antigravity chat by its words, and keeps short notes of Claude chats that are about
// to be deleted. Chats are read when you search. No copy or index of them is made, except the notes, if you turn them on.
const fs = require('fs');
const path = require('path');
const { DIRS, walk, readJson, dayTime, chatNames } = require('./collector.js');
const accounts = require('./accounts.js');
const { aiOf } = accounts;
const antigravity = require('./antigravity.js');
const grokFiles = require('./grok.js');
const { readChat, writeNotes, hide } = require('./handoff.js');

const KEPT = path.join(DIRS.data, 'kept');
const IMPORTED = path.join(DIRS.data, 'imported'); // chats from another computer or folder, written by transfer.js
const DELETE_DAYS = 30; // Claude Code's own default
const KEEP_AFTER = 7; // days before that, when notes are made
const time = f => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

// Every main chat on this computer, latest first. The chats of subagents are left out. tool: the account it is in.
function allChats() {
  const from = (tool, files, id) => files.map(file => ({ tool, file, id: id(file), at: time(file) }));
  const isLog = n => n.endsWith('.jsonl');
  const logs = {
    claude: ({ key, home }) => from(key, walk(path.join(home, 'projects'), isLog).filter(f => !path.relative(home, f).split(path.sep).includes('subagents')), f => path.basename(f, '.jsonl')),
    codex: ({ key, home }) => from(key, ['sessions', 'archived_sessions'].flatMap(d => walk(path.join(home, d), isLog)), f => path.basename(f, '.jsonl').slice(-36)),
    grok: ({ key, home }) => from(key, [...grokFiles.of(home).logs().values()].filter(f => !grokFiles.isSubagent(path.dirname(f))), grokFiles.idOf),
    antigravity: () => from('antigravity', antigravity.transcripts().map(c => c.file), antigravity.idOf),
  };
  const all = accounts.list();
  // Accounts can share one folder of chats through a link. Those are the first account's.
  const seen = new Set();
  const once = c => { let at = c.file; try { at = fs.realpathSync(at); } catch { /* just deleted */ } return !seen.has(at) && seen.add(at); };
  return all.flatMap(a => { const found = logs[a.ai](a); return all.filter(x => x.ai === a.ai).length > 1 ? found.filter(once) : found; }).sort((a, b) => b.at - a.at);
}

function snippet(text, words) {
  const flat = text.replace(/\s+/g, ' ');
  const i = Math.max(0, flat.toLowerCase().indexOf(words[0]) - 60);
  return `${i ? '…' : ''}${flat.slice(i, i + 200)}${i + 200 < flat.length ? '…' : ''}`;
}

// How well a chat fits: 3 the name has every word, 2 one message has, 1 the chat as a whole has, 0 no.
function match(name, texts, words) {
  const has = (t, w) => t.toLowerCase().includes(w);
  const all = t => words.every(w => has(t, w));
  const best = texts.find(all);
  if (all(name)) return { score: 3, text: best || texts[0] || '' };
  if (best) return { score: 2, text: best };
  return words.every(w => has(name, w) || texts.some(t => has(t, w))) ? { score: 1, text: texts.find(t => words.some(w => has(t, w))) || '' } : { score: 0 };
}

// Newest first. onFound gets each chat as soon as it is found; the result keeps the best ones if there are too many.
function search(query, tool = null, max = 50, onFound = () => {}) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length || words.join('').length < 2) throw new Error('Type at least two letters');
  const names = chatNames();
  const found = [];
  const add = c => { found.push({ ...c, label: dayTime(c.at) }); onFound(found[found.length - 1]); };
  const seen = new Set();
  for (const c of allChats()) {
    if (tool && c.tool !== tool) continue;
    seen.add(`${c.tool}-${c.id}`);
    let chat;
    try { chat = readChat(c.tool, c.file); } catch { continue; }
    if (!chat.turns.length || chat.sub) continue;
    const texts = [...chat.turns].reverse().flatMap(t => [t.ask, t.reply]).concat(chat.summary).filter(Boolean);
    const name = names[c.id] || texts[texts.length - (chat.summary ? 2 : 1)].replace(/\s+/g, ' ').slice(0, 60);
    const m = match(name, texts, words);
    if (m.score) add({ ...c, name: hide(name), score: m.score, path: chat.cwd, folder: path.basename(chat.cwd || ''), text: snippet(hide(m.text), words) });
  }
  // Notes of chats that are gone by now, or were imported.
  for (const f of [...walk(IMPORTED, n => n.endsWith('.md')), ...walk(KEPT, n => n.endsWith('.md'))]) {
    const [, was, id] = /^((?:claude|codex|grok)(?:-[2-9])?|antigravity)-(.+)\.md$/.exec(path.basename(f)) || [];
    const from = !was || accounts.find(was) ? was : aiOf(was); // its account was removed
    if (!id || (tool && tool !== from) || seen.has(`${from}-${id}`)) continue;
    seen.add(`${from}-${id}`);
    const text = fs.readFileSync(f, 'utf8');
    const line = k => (new RegExp(`^- ${k}: (.*)$`, 'm').exec(text) || [])[1] || '';
    const m = match(line('Chat'), [text], words);
    if (m.score) add({ tool: from, id, file: f, notes: true, at: time(f), name: line('Chat'), score: m.score, path: line('Folder'), folder: path.basename(line('Folder')), text: snippet(text, words) });
  }
  const best = [...found].sort((a, b) => b.score - a.score || b.at - a.at).slice(0, max);
  return { total: found.length, items: best.sort((a, b) => b.at - a.at) };
}

// Notes for Claude chats that Claude Code will delete within a week, or sooner if you set it so there. Each account has its
// own setting for it.
function keepNotes(now = Date.now()) {
  const limits = Object.fromEntries(accounts.accountsOf('claude').map(({ key, home }) => {
    const days = readJson(path.join(home, 'settings.json'), {}).cleanupPeriodDays;
    return [key, Number.isFinite(days) && days > 0 ? days : DELETE_DAYS];
  }));
  const names = chatNames();
  let made = 0;
  for (const c of allChats()) {
    const target = path.join(KEPT, `${c.tool}-${c.id}.md`);
    if (aiOf(c.tool) !== 'claude' || now - c.at < Math.max(0, limits[c.tool] - KEEP_AFTER) * 864e5 || time(target) + 1000 > c.at) /* some disks round the time */ continue;
    try {
      const chat = readChat(c.tool, c.file);
      if (!chat.turns.length) continue;
      writeNotes(target, { tool: c.tool, name: names[c.id] || chat.turns[0].ask.slice(0, 60), log: null, chat, size: 'short' });
      fs.utimesSync(target, new Date(c.at), new Date(c.at));
      made++;
    } catch { /* unreadable */ }
  }
  return { made };
}

module.exports = { search, keepNotes, match, allChats, KEPT, IMPORTED };
if (require.main === module) {
  // Written at once, because reading chats keeps this process busy until the end.
  const line = o => fs.writeSync(1, `${JSON.stringify(o)}\n`);
  try { const a = JSON.parse(process.argv[2] || '{}'); line(a.keep ? keepNotes() : search(a.query, a.tool, 50, a.live ? c => line({ found: c }) : undefined)); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
