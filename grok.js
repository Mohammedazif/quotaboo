'use strict';
// Where Grok keeps its chats, in both of its layouts.
// 1.x: sessions/<folder>/<id>/ with summary.json, usage.json and chat_history.jsonl.
// 2.x, which is also the Cursor command line: agent-host/sessions/<id>/ with meta.json and usage.json, and the messages in
//   agent-host/projects/<name>/agent-transcripts/<id>/<id>.jsonl. Some builds still write chat_history.jsonl in the old place.
// A chat that began in 1.x keeps its id in 2.x and starts a new list of turns there, so both lists count.
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');
const accounts = require('./accounts.js');

const ID = /^[\w-]{8,}$/;

const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const names = dir => { try { return fs.readdirSync(dir); } catch { return []; } };
const time = file => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };

function metaOf(dir) {
  const m = readJson(path.join(dir, 'meta.json')) || {};
  let cwd = Array.isArray(m.workspacePaths) && typeof m.workspacePaths[0] === 'string' ? m.workspacePaths[0] : '';
  if (cwd.startsWith('file://')) try { cwd = fileURLToPath(cwd); } catch { cwd = ''; }
  return { name: typeof m.title === 'string' ? m.title : '', cwd, at: Number(m.updatedAtMs) || 0 };
}

// The turns that count: not the empty ones, which made no model call.
const turnsOf = usage => (usage && Array.isArray(usage.turns) ? usage.turns : []).filter(t => t && (t.inputTokens || t.outputTokens || Object.keys(t.modelUsage || {}).length) && Number.isFinite(Date.parse(t.endedAt)));
// The same turn in two chats: a copy begins with the turns of the chat it was made from, and so can a 2.x list with those of 1.x.
const turnKey = t => [Date.parse(t.endedAt).toString(36), t.inputTokens || 0, t.outputTokens || 0].join('.');

const isSubagent = dir => /^subagent/.test((readJson(path.join(dir, 'summary.json')) || {}).session_kind || '');

// The chats in one of Grok's folders. Each account has its own.
function of(home) {
  const OLD = path.join(home, 'sessions');
  const HOST = path.join(home, 'agent-host');

  // Whether 2.x has been used here. Only then is its usage command there to be asked.
  const isNew = () => fs.existsSync(path.join(HOST, 'sessions'));

  // The chats of 2.x.
  const hostChats = () => names(path.join(HOST, 'sessions')).filter(id => ID.test(id)).map(id => ({ id, dir: path.join(HOST, 'sessions', id) }));
  const oldDir = id => names(OLD).map(folder => path.join(OLD, folder, id)).find(dir => fs.existsSync(dir));

  // Title and folder of one chat, whichever layout it is in.
  function about(id) {
    if (!ID.test(id)) return { name: '', cwd: '' };
    const now = metaOf(path.join(HOST, 'sessions', id));
    const dir = (!now.name || !now.cwd) && oldDir(id);
    const before = (dir && readJson(path.join(dir, 'summary.json'))) || {};
    return { name: now.name || before.generated_title || before.session_summary || '', cwd: now.cwd || (before.info && before.info.cwd) || '' };
  }

  // Grok adds what a subagent used to the turn of the chat that started it, and keeps it in the subagent's own chat as well.
  // It is taken off the first turn that ended after it, so both chats show what they used themselves. 1.x only: 2.x doesn't
  // say who started a chat.
  function withoutSubagents(dir, turns) {
    const own = turns.map(t => ({ ...t, modelUsage: Object.fromEntries(Object.entries(t.modelUsage || {}).map(([m, u]) => [m, { ...u }])) })).sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt));
    const less = (from, u) => { for (const k of ['inputTokens', 'cachedReadTokens', 'outputTokens', 'modelCalls']) if (from[k]) from[k] = Math.max(0, from[k] - (u[k] || 0)); };
    for (const id of names(path.join(dir, 'subagents'))) {
      const child = ID.test(id) && oldDir(id);
      for (const t of child ? turnsOf(readJson(path.join(child, 'usage.json'))) : []) {
        const into = own.find(p => Date.parse(p.endedAt) >= Date.parse(t.endedAt));
        if (!into) continue; // that turn still runs
        less(into, t);
        for (const [model, u] of Object.entries(t.modelUsage || {})) if (into.modelUsage[model]) less(into.modelUsage[model], u);
      }
    }
    return own;
  }

  // The messages of every chat, as id -> file. One that is in both layouts was carried on in the one written last.
  function logs() {
    const out = new Map();
    const add = (id, file) => { if (ID.test(id) && time(file) > (out.has(id) ? time(out.get(id)) : 0)) out.set(id, file); };
    for (const folder of names(OLD)) for (const id of names(path.join(OLD, folder))) add(id, path.join(OLD, folder, id, 'chat_history.jsonl'));
    for (const project of names(path.join(HOST, 'projects'))) {
      const dir = path.join(HOST, 'projects', project, 'agent-transcripts');
      for (const n of names(dir)) if (n.endsWith('.jsonl')) add(n.slice(0, -6), path.join(dir, n)); else add(n, path.join(dir, n, `${n}.jsonl`));
    }
    return out;
  }
  return { isNew, hostChats, about, withoutSubagents, logs };
}
const idOf = file => (path.basename(file) === 'chat_history.jsonl' ? path.basename(path.dirname(file)) : path.basename(file, '.jsonl'));

// The answer of "grok usage --json", or an error. A part of it alone could look like a limit that has just been reset.
function parseUsage(text) {
  let d = null;
  try { d = JSON.parse(text); } catch { /* 1.x answers in words */ }
  const minutes = d && { weekly: 10080, monthly: 43200 }[d.period];
  if (d && d.status === 'modelEndpoint') throw new Error('No plan limit: Grok uses an API key');
  if (!d || d.status !== 'ok' || d.partialFailure || !minutes || typeof d.usedPercent !== 'number' || !(d.usedPercent >= 0 && d.usedPercent <= 100) || !Number.isFinite(Date.parse(d.resetsAt))) throw new Error('grok could not read limits');
  return { plan: typeof d.plan === 'string' ? d.plan : null, percent: d.usedPercent, end: d.resetsAt, weekly: d.period === 'weekly' };
}

// Those of the first account, unless another is named.
const first = name => (...args) => of(accounts.homeOf('grok'))[name](...args);
module.exports = { of, metaOf, turnsOf, turnKey, isSubagent, idOf, parseUsage, ...Object.fromEntries(['isNew', 'hostChats', 'about', 'withoutSubagents', 'logs'].map(n => [n, first(n)])) };
