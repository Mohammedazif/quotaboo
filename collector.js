#!/usr/bin/env node
'use strict';
// Reads local Claude Code, Codex and Grok session logs and prints a usage summary as JSON.
// Only token counts, model names, folders, chat names, dates and limits are kept: never prompts, replies or credentials.
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const activity = require('./activity.js');
const journal = require('./journal.js');
const notices = require('./notifications.js');
const insights = require('./insights.js');
const { readSettings, folderLimits } = require('./settings.js');
const compacting = require('./compact.js');
const { storage } = require('./storage.js');
const antigravity = require('./antigravity.js');
const { findBin, launch, notifyBatch, alive, stillRuns, inTerminal, codexRunning, programsOnlyFor, hasCommand } = require('./platform.js');
const sync = require('./sync.js');
const grokFiles = require('./grok.js');
const accounts = require('./accounts.js');
const { aiOf } = accounts;

const HOME = os.homedir();
// The folders of the first accounts. For the others, see accounts.js.
const DIRS = {
  get claude() { return accounts.homeOf('claude'); },
  get codex() { return accounts.homeOf('codex'); },
  get grok() { return accounts.homeOf('grok'); },
  antigravity: antigravity.HOME,
  data: process.env.QUOTABOO_DATA_DIR || path.join(HOME, '.local', 'share', 'quotaboo'),
};
const APP = '0.1.1'; // keep in step with package.json
// Tells apart copies of the same version, so one never shows results that another one worded or counted differently.
const BUILD = require('crypto').createHash('sha256').update(['collector', 'insights', 'compact', 'storage', 'antigravity', 'activity', 'settings', 'journal', 'notifications', 'grok', 'accounts'].map(f => fs.readFileSync(path.join(__dirname, `${f}.js`), 'utf8')).join('')).digest('hex').slice(0, 12);
const VERSION = 9;
// How far each log was read. An older version, still running in a window that wasn't reloaded, has a file of its own: it
// would move this one on without counting what the chats did.
const STATE = 'state-9.json';
// The last result, which the add-ons read too. Its name gets a new number when older versions, still running in windows
// that weren't reloaded, would write something else there.
const LATEST = path.join(DIRS.data, 'latest-3.json');
const ACTIVE_MS = 10 * 60e3;
const NEWS_MS = 12 * 3600e3; // how long a weekly reset is worth celebrating, while there is still
const NEWS_USED = 10; // no more than this percentage used
const LIMIT_TTL = 5 * 60e3;

const pad = n => String(n).padStart(2, '0');
function dayOf(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function walk(dir, match, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, match, out);
    else if (e.isFile() && match(e.name)) out.push(p);
  }
  return out;
}

// Choices made in the dashboard, see settings.js.
const CONFIG = path.join(DIRS.data, 'config.json');
let config = {};
let settings = readSettings({});

// Calls onLine for each complete line after `offset`. Returns the offset after the last one,
// so a line that is still being written is picked up next time.
const chunk = Buffer.allocUnsafeSlow(1 << 20); // reused: a new buffer per file made the first scan far slower
// How much of the logs has been read, for the loading picture: lines like "progress 40".
const progress = { all: 0, done: 0, shown: -1 };
function tick(n) {
  progress.done += n;
  const p = progress.all ? Math.min(99, Math.floor(progress.done / progress.all * 100)) : -1;
  if (p > progress.shown) process.stderr.write(`progress ${progress.shown = p}\n`);
}
function readLines(file, offset, onLine) {
  const fd = fs.openSync(file, 'r');
  try {
    let pending = [];
    let pos = offset;
    let done = offset;
    for (;;) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, pos);
      if (!n) return done;
      tick(n);
      let start = 0;
      for (;;) {
        const nl = chunk.indexOf(10, start);
        if (nl < 0 || nl >= n) break;
        let line = chunk.subarray(start, nl);
        if (pending.length) { line = Buffer.concat([...pending, line]); pending = []; }
        onLine(line);
        start = nl + 1;
        done = pos + start;
      }
      if (start < n) pending.push(Buffer.from(chunk.subarray(start, n)));
      pos += n;
    }
  } finally { fs.closeSync(fd); }
}

// st.rows: "day|source|model|folder" -> [fresh input, cache read, output]; st.last: folder -> latest time
function add(st, ts, source, model, folder, input, cached, output) {
  const { rows } = st;
  if (folder) {
    st.last = st.last || {};
    if (!(st.last[folder] >= Date.parse(ts))) st.last[folder] = Date.parse(ts);
  }
  const key = `${dayOf(ts)}|${source}|${(model || 'unknown').replace(/\|/g, '/')}|${folder || ''}`;
  const r = rows[key] || (rows[key] = [0, 0, 0]);
  r[0] += input; r[1] += cached; r[2] += output;
}
const parse = line => { try { return JSON.parse(line.toString('utf8')); } catch { return null; } };

// Pictures are most of a log's size, and nothing here looks at them. Without them a first reading takes half as long.
function slim(line) {
  const kept = [];
  let from = 0;
  for (let p = 4096; p < line.length; p += 4096) {
    if (!/^[\w+/]{64}$/.test(line.toString('latin1', p, p + 64))) continue;
    const [start, end] = [line.lastIndexOf(34, p) + 1, line.indexOf(34, p)];
    // Text of that length has a space or a backslash somewhere. That also means that both quotes are real ones.
    if (end < 0 || line.subarray(start, end).includes(32) || line.subarray(start, end).includes(92)) continue;
    kept.push(line.subarray(from, start));
    from = p = end;
  }
  return from ? Buffer.concat([...kept, line.subarray(from)]) : line;
}

// lately: whether the log changed in the last 30 days. What happened in a chat before that is no longer shown.
function claudeLine(st, line, state, lately = true) {
  const head = line.toString('latin1', 0, 200);
  // The chat's name, which Claude Code writes itself and may update.
  if (line.length < 2000 && line.includes('"aiTitle"')) {
    const d = parse(line);
    if (d && d.type === 'ai-title') { st.name = String(d.aiTitle).slice(0, 120); return; }
  }
  if (/^\{"type":"(?!user|assistant|system)/.test(head)) return; // its own notes between the messages
  const step = lately && !head.includes('"isSidechain":true') && (line.includes('"type":"user"') || line.includes('"turn_duration"') || line.includes('"subtype":"informational"'));
  if (!step && !line.includes('"usage"')) return;
  const d = parse(slim(line));
  if (d && !d.isSidechain && lately) activity.event(st, 'claude', d);
  const m = d && d.type === 'assistant' && d.message;
  if (!m || !m.usage || m.model === '<synthetic>') return;
  // One reply is logged once per content block, with the same id and usage each time.
  if (st.ids.includes(m.id)) return;
  st.ids.push(m.id);
  if (st.ids.length > 40) st.ids.shift();
  const u = m.usage;
  const size = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  if (!d.isSidechain) { st.ctx = size; activity.sample(st, size); }
  const weight = insights.weigh(u.input_tokens || 0, u.cache_creation_input_tokens || 0, u.cache_read_input_tokens || 0, u.output_tokens || 0);
  if (!d.isSidechain) insights.noteOwn(st, d.timestamp, weight);
  insights.noteCoach(st, d.timestamp, { tool: 'claude', weight, size, output: u.output_tokens || 0, effort: d.effort, rewritten: d.isSidechain ? 0 : u.cache_creation_input_tokens || 0 });
  insights.note(st, d.timestamp, d.cwd, weight, {
    size: insights.sizeOf(size), effort: d.effort || 'not recorded',
    source: d.attributionSkill ? `Skill: ${d.attributionSkill}` : d.attributionMcpServer ? `Connector: ${d.attributionMcpServer}` : d.isSidechain ? 'Subagents' : 'Your chats',
    branch: d.gitBranch && d.gitBranch !== 'HEAD' && d.cwd ? `${d.cwd}|${d.gitBranch}` : null,
  });
  const source = /vscode|jetbrains|ide/i.test(d.entrypoint || '') ? 'extension' : 'cli';
  add(st, d.timestamp, source, m.model, d.cwd,
    (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0), u.cache_read_input_tokens || 0, u.output_tokens || 0);
}

// Highest percentage seen in each weekly window, keyed by when the window ends.
function addPeak(state, tool, end, percent) {
  const all = state.peaks = state.peaks || {};
  const weeks = all[tool] = all[tool] || {};
  // The reported end can move by a few seconds between readings.
  const key = Object.keys(weeks).find(k => Math.abs(k - end) < 6 * 3600e3) || end;
  weeks[key] = Math.max(weeks[key] || 0, percent);
}

// What tells how a chat goes. The rest of these logs is long and says nothing about it.
const CODEX_STEPS = /"type":"(?:task_started|task_complete|turn_aborted|user_message|UserMessage|CommandExecution|FileChange|function_call(?:_output)?|custom_tool_call(?:_output)?)"/;
function codexLine(st, line, state, lately = true, account = 'codex') {
  const head = line.toString('latin1', 0, 400);
  // Whether a turn is running, for the open sessions list.
  if (head.includes('"task_started"')) st.busy = true;
  else if (head.includes('"task_complete"') || head.includes('"turn_aborted"')) st.busy = false;
  const step = lately && !st.sub && CODEX_STEPS.test(head);
  if (!step && !/"(?:token_count|turn_context|session_meta)"/.test(head)) return;
  const d = parse(slim(line));
  const p = d && d.payload;
  if (!p) return;
  if (step) activity.event(st, 'codex', d);
  if (p.cwd && (d.type === 'turn_context' || !st.cwd)) st.cwd = p.cwd;
  if (d.type === 'session_meta') {
    if (p.source && typeof p.source === 'object') st.sub = true;
    if (p.git && p.git.branch) st.branch = p.git.branch;
    if (!st.source) st.source = /vscode|ide/i.test(p.originator || '') ? 'extension' : 'cli';
  } else if (d.type === 'turn_context') {
    st.model = p.model || st.model;
    st.effort = p.effort || st.effort;
  } else if (p.type === 'token_count') {
    const rl = p.rate_limits;
    if (rl && rl.limit_id === 'codex' && !(d.timestamp <= state[`${account}Limits`]?.at)) {
      state[`${account}Limits`] = { at: d.timestamp, plan: rl.plan_type, windows: [rl.primary, rl.secondary].filter(Boolean) };
    }
    if (rl && rl.limit_id === 'codex') {
      for (const w of [rl.primary, rl.secondary]) if (w && w.window_minutes === 10080 && w.resets_at) addPeak(state, account, w.resets_at * 1000, w.used_percent);
    }
    const i = p.info;
    if (i && i.model_context_window) Object.assign(st, { ctx: i.last_token_usage.total_tokens, ctxMax: i.model_context_window });
    // The same total is repeated when only the limits changed.
    if (!i || i.total_token_usage.total_tokens === st.total) return;
    st.total = i.total_token_usage.total_tokens;
    const u = i.last_token_usage;
    activity.sample(st, u.input_tokens);
    const cached = u.cached_input_tokens || 0;
    add(st, d.timestamp, st.source || 'cli', st.model, st.cwd, u.input_tokens - cached, cached, u.output_tokens);
    const weight = insights.weigh(u.input_tokens - cached, 0, cached, u.output_tokens);
    if (!st.sub) insights.noteOwn(st, d.timestamp, weight);
    insights.noteCoach(st, d.timestamp, { tool: 'codex', weight, size: u.input_tokens, output: u.output_tokens, effort: st.effort, rewritten: st.sub ? 0 : u.input_tokens - cached });
    insights.note(st, d.timestamp, st.cwd, weight, {
      size: insights.sizeOf(u.input_tokens), effort: st.effort || 'not recorded', source: st.sub ? 'Subagents' : 'Your chats',
      branch: st.branch && st.cwd ? `${st.cwd}|${st.branch}` : null,
    });
  }
}

// A first reading can take a minute. It pauses now and then, so the limit checks that run meanwhile get their answers in time.
// How much two logs have in common from their start, in whole lines.
function sameStart(a, b) {
  const [x, y] = [Buffer.alloc(1 << 20), Buffer.alloc(1 << 20)];
  const open = [];
  let [at, whole] = [0, 0];
  try {
    for (const f of [a, b]) open.push(fs.openSync(f));
    for (;;) {
      const n = Math.min(fs.readSync(open[0], x, 0, x.length, at), fs.readSync(open[1], y, 0, y.length, at));
      let i = 0;
      if (x.subarray(0, n).equals(y.subarray(0, n))) i = n; else while (x[i] === y[i]) i++;
      const line = i ? x.lastIndexOf(10, i - 1) : -1;
      if (line >= 0) whole = at + line + 1;
      if (!n || i < x.length) return whole;
      at += i;
    }
  } catch { return whole; } finally { for (const f of open) fs.closeSync(f); }
}

// others: the other accounts' copy of a log, if there is one: [{ key, file }].
async function scanLogs(state, tool, files, keyOf, onLine, others = () => []) {
  let paused = Date.now();
  // Imported chats were used elsewhere, or are counted already: only what is added here from now on counts.
  const imported = readJson(path.join(DIRS.data, 'imported', 'logs.json'), {});
  for (const file of files) {
    if (Date.now() - paused > 100) { await new Promise(r => setImmediate(r)); paused = Date.now(); }
    let size, mtimeMs;
    try { ({ size, mtimeMs } = fs.statSync(file)); } catch { continue; }
    const lately = Date.now() - mtimeMs < 30 * 864e5;
    const key = `${tool}:${keyOf(file)}`;
    let st = state.files[key];
    if (!st || size < st.offset) st = { offset: 0, rows: {}, ids: [], ...(imported[file] && size >= imported[file].offset ? imported[file] : {}) };
    // A chat that was copied from another account: what is in both is counted there. It is still read, for its name and folder.
    let copied = st.offset ? 0 : Math.max(0, ...others(file).map(o => Math.min(sameStart(file, o.file), (state.files[o.key] || {}).offset || 0)));
    if (size > st.offset) {
      try {
        st.offset = readLines(file, st.offset, l => {
          onLine(st, l, state, lately, tool);
          if (copied > 0 && (copied -= l.length + 1) <= 0) Object.assign(st, { rows: {}, why: {}, hours: {}, own: {}, coach: {} });
        });
      } catch { continue; }
    }
    insights.prune(st);
    state.files[key] = st;
  }
}

// One line per step. Replies carry their own tokens, with cached input counted apart.
function antigravityLine(st, line, source) {
  const d = parse(line);
  if (d && !st.sub && d.step_index > (st.step ?? -1)) activity.event(st, 'antigravity', d);
  if (!d || !line.includes('"output_tokens"') || d.source !== 'MODEL' || !(d.step_index > (st.step ?? -1))) return;
  st.step = d.step_index;
  const [input, cached, output] = [d.input_tokens || 0, d.cache_read_tokens || 0, d.output_tokens || 0];
  const effort = (/-(low|medium|high|xhigh)$/.exec(d.model || '') || [])[1];
  const size = input + cached;
  const weight = insights.weigh(input, 0, cached, output);
  st.ctx = size;
  activity.sample(st, size);
  if (!st.sub) insights.noteOwn(st, d.created_at, weight);
  // Its compacting size can only be set for chats in a terminal, so nothing could be saved in the others.
  insights.noteCoach(st, d.created_at, { tool: 'antigravity', weight, size: source === 'cli' ? size : 0, output, effort, rewritten: st.sub ? 0 : input });
  insights.note(st, d.created_at, st.cwd, weight, { size: insights.sizeOf(size), effort: effort || 'not recorded', source: st.sub ? 'Subagents' : 'Your chats' });
  add(st, d.created_at, source, d.model, st.cwd, input, cached, output);
}
function scanAntigravity(state) {
  const chats = antigravity.transcripts();
  if (!chats.length) return {};
  const about = antigravity.about();
  const imported = readJson(path.join(DIRS.data, 'imported', 'logs.json'), {});
  for (const c of chats) {
    const key = `antigravity:${c.id}`;
    const { name, cwd, sub } = about[c.id] || {};
    let st = state.files[key];
    let size, mtimeMs;
    try { ({ size, mtimeMs } = fs.statSync(c.file)); } catch { continue; }
    // The folder is written a little after the first reply, so such a chat is read again once it is known.
    if (!st || size < st.offset || (cwd && !st.cwd)) st = { offset: 0, rows: {}, ids: [], cwd: cwd || '', sub: Boolean(sub), ...(imported[c.file] && size >= imported[c.file].offset ? imported[c.file] : {}) };
    if (name) st.name = name;
    if (size > st.offset) {
      try { st.offset = readLines(c.file, st.offset, l => antigravityLine(st, l, c.root === 'antigravity-cli' ? 'cli' : 'extension')); } catch { continue; }
      activity.written(st, mtimeMs);
    }
    insights.prune(st);
    state.files[key] = st;
  }
  return about;
}

// Grok writes one line of totals per turn, which can hold many replies.
function grokChat(d, dir, mtime, about = readJson(path.join(dir, 'summary.json'), {})) {
  const st = { mtime, rows: {}, detail: true };
  const { cwd } = about.info || {};
  if (cwd) st.cwd = cwd;
  if (/^subagent/.test(about.session_kind || '')) st.sub = true;
  const max = about.context_window || readJson(path.join(dir, 'signals.json'), {}).contextWindowTokens;
  if (max) st.ctxMax = max;
  let turns = null;
  let before = 0; // the average size of the last turn
  for (const t of [...(d.turns || [])].sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt))) {
    const at = t.endedAt || d.updatedAt;
    const models = Object.entries(t.modelUsage || {});
    let [input, cached, output] = [0, 0, 0];
    for (const [model, u] of models.length ? models : [[t.primaryModelId, t]]) {
      const kept = u.cachedReadTokens || 0;
      const used = [(u.inputTokens || 0) - kept, kept, u.outputTokens || 0];
      add(st, at, 'cli', model, cwd, ...used);
      input += used[0]; cached += used[1]; output += used[2];
    }
    const replies = Math.max(1, t.modelCalls || 0);
    const size = (input + cached) / replies;
    activity.sample(st, size);
    const weight = insights.weigh(input, 0, cached, output);
    const effort = about.reasoning_effort;
    // A turn can take hours itself, so only a gap before it began is a break.
    const gap = before > 50e3 && Date.parse(at) - st.at > 3600e3;
    if (gap || (!st.sub && Date.now() - Date.parse(at) < 30 * 864e5)) turns = turns || grokTurns(dir);
    const turn = (turns || []).filter(x => x.start <= Date.parse(at)).pop();
    const began = gap && turn && turn.start;
    if (turn && turn.done && !st.sub) activity.duration(st, t.primaryModelId || (models[0] || [])[0], Date.parse(at), turn.start);
    if (!st.sub) insights.noteOwn(st, at, weight, replies);
    insights.noteCoach(st, at, { tool: 'grok', weight, size, output, effort, replies, rewritten: began ? Math.min(input, before) : 0, ...(began ? { began: new Date(began).toISOString() } : {}) });
    insights.note(st, at, cwd, weight, { size: insights.sizeOf(size), effort: effort || 'not recorded', source: st.sub ? 'Subagents' : 'Your chats',
      branch: about.head_branch && about.head_branch !== 'HEAD' && cwd ? `${cwd}|${about.head_branch}` : null });
    before = size;
  }
  insights.prune(st);
  return st;
}
// When each turn began, and whether it was finished rather than stopped.
function grokTurns(dir) {
  const out = [];
  try {
    readLines(path.join(dir, 'events.jsonl'), 0, l => {
      const e = l.includes('"turn_') && parse(l);
      if (e && e.type === 'turn_started') out.push({ start: Date.parse(e.ts), done: false });
      if (e && e.type === 'turn_ended' && out.length) out[out.length - 1].done = e.outcome === 'completed';
    });
  } catch { /* none kept */ }
  return out.sort((a, b) => a.start - b.start);
}

// Reads what was added to one of a chat's other logs. `st.read` holds how far each has been read.
function follow(st, file, onLine) {
  const read = st.read = st.read || {};
  const name = path.basename(file);
  try {
    const { size, mtimeMs } = fs.statSync(file);
    if (Date.now() - mtimeMs > 30 * 864e5) return;
    if (size < read[name]) read[name] = size; // shortened by compacting or going back: what is left was read before
    if (size > (read[name] || 0)) read[name] = readLines(file, read[name] || 0, onLine);
  } catch { /* not every chat has it */ }
}

// owner: which chat has each turn, over all accounts. A turn counts in one chat only: the first that had it.
function scanGrok(state, { key: account, home }, owner) {
  const own = grokFiles.of(home);
  const once = (key, turns, raw) => {
    const all = raw.map(grokFiles.turnKey);
    const ends = new Map(raw.map((t, i) => [t.endedAt, all[i]]));
    const mine = turns.filter(t => { const id = ends.get(t.endedAt); const has = owner.get(id); if (has === undefined) owner.set(id, key); return has === undefined || has === key; });
    return { turns: mine, ids: mine.map(t => ends.get(t.endedAt)) };
  };
  const chats = new Set(walk(path.join(home, 'sessions'), n => n === 'usage.json' || n === 'events.jsonl').map(f => path.dirname(f)));
  for (const dir of chats) {
    const file = path.join(dir, 'usage.json');
    let mtime = 0; // a new chat has no usage until its first reply is done
    try { mtime = fs.statSync(file).mtimeMs; } catch { /* not yet */ }
    const key = `${account}:${path.basename(dir)}`;
    let st = state.files[key];
    if (!st || !st.detail || (mtime && st.mtime !== mtime)) {
      const d = mtime ? readJson(file, null) : {};
      if (!d) continue;
      const { activity: known, read, calls } = st || {};
      const { turns, ids } = once(key, own.withoutSubagents(dir, grokFiles.turnsOf(d)), grokFiles.turnsOf(d));
      st = state.files[key] = { ...grokChat({ ...d, turns }, dir, mtime), turns: ids, activity: known, read, calls };
    }
    if (st.sub) continue;
    st.cwd = st.cwd || Object.keys(st.last || {})[0];
    // Nearly all events only say that the reply goes on. The history needs the times of the others, so it comes second.
    follow(st, path.join(dir, 'events.jsonl'), l => { if (!l.includes('"phase_changed"')) activity.event(st, 'grok', parse(l)); });
    follow(st, path.join(dir, 'chat_history.jsonl'), l => activity.history(st, parse(slim(l))));
  }
  // 2.x has a folder of its own. A chat in both gets an entry for each, because its turns are in two lists.
  for (const { id, dir } of own.hostChats()) {
    let mtime = 0;
    try { mtime = fs.statSync(path.join(dir, 'usage.json')).mtimeMs; } catch { continue; } // nothing was used yet
    const key = `${account}:agent-host/${id}`;
    const st = state.files[key];
    if (st && st.mtime === mtime && st.cwd) continue; // its folder can be written after its first turn
    const d = readJson(path.join(dir, 'usage.json'), null);
    if (!d) continue;
    const { turns, ids } = once(key, grokFiles.turnsOf(d), grokFiles.turnsOf(d));
    state.files[key] = { ...grokChat({ ...d, turns }, dir, mtime, { info: { cwd: own.about(id).cwd } }), turns: ids, end: Math.max(0, ...grokFiles.turnsOf(d).map(t => Date.parse(t.endedAt))) };
  }
  // Grok 1.x writes its plan limit to its own log whenever it checks it.
  const log = path.join(home, 'logs', 'unified.jsonl');
  const [offset, limits] = [`${account}LogOffset`, `${account}Limits`];
  try {
    const size = fs.statSync(log).size;
    if (size < (state[offset] || 0)) state[offset] = 0;
    state[offset] = readLines(log, state[offset] || 0, line => {
      if (!line.includes('billing: fetched credits config')) return;
      const d = parse(line);
      const c = d && d.ctx && d.ctx.config;
      if (!c || !c.currentPeriod) return;
      if (/WEEKLY/.test(c.currentPeriod.type || '')) addPeak(state, account, Date.parse(c.currentPeriod.end), c.creditUsagePercent ?? 0);
      state[limits] = {
        at: d.ts, plan: d.ctx.subscriptionTier, percent: c.creditUsagePercent ?? 0,
        start: c.currentPeriod.start, end: c.currentPeriod.end, weekly: /WEEKLY/.test(c.currentPeriod.type || ''), credits: c.prepaidBalance ? c.prepaidBalance.val : null,
      };
    });
  } catch { /* no log */ }
}

function parseClaudeUsage(text) {
  const limits = [];
  for (const line of text.split("What's contributing")[0].split('\n')) {
    const m = /^(.+?): (\d+(?:\.\d+)?)% used(?:.*?resets (.+))?$/.exec(line.trim());
    if (m) limits.push({ label: m[1].replace(/^Current /, ''), percent: Number(m[2]), resetText: (m[3] || '').replace(/ \([^)]*\)$/, '') });
  }
  return limits;
}

// Runs a live limit check at most every 5 minutes, shared by every window and the desktop widget.
async function cachedCheck(name, force, run) {
  const file = path.join(DIRS.data, `${name}-limits.json`);
  const saved = readJson(file, {});
  if (Date.now() - (saved.tried || 0) < (force ? 15e3 : LIMIT_TTL)) return saved;
  saved.tried = Date.now();
  writeJson(file, saved); // claims this check, so other windows don't repeat it
  try { Object.assign(saved, await run(), { at: new Date().toISOString(), error: undefined, signedOut: undefined }); }
  catch (e) { Object.assign(saved, { error: e.message, signedOut: e.signedOut }); }
  writeJson(file, saved);
  return saved;
}

// Who is signed in, as a mark that says nothing by itself. It only tells whether two readings are of the same account.
function markOf(...who) {
  if (!who.some(Boolean)) return undefined;
  const file = path.join(DIRS.data, 'salt.json');
  let salt = readJson(file, null);
  if (!salt) { salt = crypto.randomBytes(16).toString('hex'); writeJson(file, salt); salt = readJson(file, salt); } // another window may have been first
  return crypto.createHash('sha256').update([salt, ...who].join('\0')).digest('hex').slice(0, 16);
}

function runClaude(bin, args, account) {
  return new Promise((resolve, reject) => {
    const child = execFile(...launch(bin, args, { cwd: DIRS.data, env: { ...accounts.envOf(account), QUOTABOO_CHECK: '1' }, timeout: 45e3, maxBuffer: 4 << 20 }), (err, stdout) => {
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error(`claude ${args[0] === 'auth' ? 'auth status' : '/usage'} failed`)); }
    });
    child.stdin.end();
  });
}

const signedOut = name => Object.assign(new Error(`Signed out of ${name}`), { signedOut: true });

// Claude Code's own /usage command. It makes no model call, so it uses no tokens.
async function checkClaude({ key }) {
  const bin = findBin('claude');
  if (!bin) throw new Error('claude command not found');
  const [usage, auth] = await Promise.all([
    runClaude(bin, ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--safe-mode', '--strict-mcp-config'], key).catch(e => e),
    runClaude(bin, ['auth', 'status'], key).catch(() => ({})),
  ]);
  if (auth.loggedIn === false) throw signedOut('Claude');
  if (usage instanceof Error) throw usage;
  const limits = parseClaudeUsage(usage.result || '');
  if (!limits.length) throw new Error('claude /usage returned no limits');
  return { limits, plan: auth.subscriptionType, who: markOf(auth.email, auth.orgId) };
}

// Asks Codex's local app server, the same way its editor extension does. It starts no session and
// uses no tokens. Only the read call is used; the one that spends a reset credit never is.
function checkCodex({ key }) {
  const bin = findBin('codex');
  if (!bin) return Promise.reject(new Error('codex command not found'));
  return new Promise((resolve, reject) => {
    const child = spawn(...launch(bin, ['app-server'], { cwd: DIRS.data, env: accounts.envOf(key), stdio: ['pipe', 'pipe', 'ignore'] }));
    const finish = (fn, value) => { clearTimeout(timer); child.kill(); fn(value); };
    const timer = setTimeout(() => finish(reject, new Error('codex did not answer')), 30e3);
    const send = o => child.stdin.write(JSON.stringify(o) + '\n');
    child.on('error', e => finish(reject, e));
    child.on('exit', () => finish(reject, new Error('codex closed early')));
    child.stdin.on('error', () => {});
    readline.createInterface({ input: child.stdout }).on('line', line => {
      const d = parse(line);
      if (!d || d.id !== 1) return;
      if (d.result) finish(resolve, { ...parseCodexLimits(d.result), who: codexLogin(key).who });
      else finish(reject, /codex account authentication required/i.test(d.error && d.error.message) ? signedOut('Codex') : new Error('codex could not read limits'));
    });
    send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'quotaboo', version: APP } } });
    send({ method: 'initialized' });
    send({ id: 1, method: 'account/rateLimits/read' });
  });
}

// Grok's own usage command, which 2.x has. It makes no model call, so it uses no tokens.
function checkGrok({ key }) {
  const bin = findBin('grok');
  if (!bin) return Promise.reject(new Error('grok command not found'));
  return new Promise((resolve, reject) => {
    const child = execFile(...launch(bin, ['usage', '--json'], { cwd: DIRS.data, env: { ...accounts.envOf(key), QUOTABOO_CHECK: '1', GROK_DISABLE_AUTOUPDATER: '1' }, timeout: 45e3, maxBuffer: 1 << 20 }), (err, stdout) => {
      try { resolve(grokFiles.parseUsage(stdout)); } catch (e) { reject(e); }
    });
    child.stdin.end();
  });
}

// Antigravity's own usage command. It makes no model call, so it uses no tokens. Signed out, it only says so.
function checkAntigravity() {
  const bin = findBin('antigravity');
  if (!bin) return Promise.reject(new Error('agy command not found'));
  const listed = antigravity.models({ renew: true }).catch(() => {});
  return new Promise((resolve, reject) => {
    execFile(...launch(bin, ['usage', '--json'], { cwd: DIRS.data, env: { ...process.env, QUOTABOO_CHECK: '1' }, timeout: 30e3 }), (err, stdout) => {
      try { const r = antigravity.parseLimits(String(stdout)); listed.then(() => resolve(r)); } catch { reject(new Error('agy could not read limits')); }
    }).stdin.end();
  });
}

function parseCodexLimits(r) {
  const windows = [];
  for (const [id, l] of Object.entries(r.rateLimitsByLimitId || { codex: r.rateLimits })) {
    for (const w of [l.primary, l.secondary]) {
      if (w) windows.push({ name: id === 'codex' ? '' : l.limitName || id, used_percent: w.usedPercent, window_minutes: w.windowDurationMins, resets_at: w.resetsAt });
    }
  }
  const resets = r.rateLimitResetCredits;
  return {
    plan: r.rateLimits.planType, windows, credits: r.rateLimits.credits,
    resets: resets && { count: resets.availableCount, expires: (resets.credits || []).filter(c => c.status === 'available' && c.expiresAt).map(c => c.expiresAt * 1000).sort((x, y) => x - y) },
  };
}

function codexWindow(w, at) {
  const resetsAt = w.resets_at ? w.resets_at * 1000 : null;
  const expired = resetsAt !== null && resetsAt < Date.now();
  // With nothing used, Codex reports a full window counting from now: it hasn't really started.
  const idle = !expired && w.used_percent === 0 && (!resetsAt || resetsAt - Date.parse(at) > (w.window_minutes - 3) * 60e3);
  const label = w.window_minutes ? windowLabel(w.window_minutes) : 'limit';
  return { label: w.name ? `${w.name} ${label}` : label, main: !w.name, exact: w.exact, percent: w.used_percent, minutes: w.window_minutes, resetsAt, expired, idle };
}

// Every date is formatted here, so the dashboard, status bar, widget and notifications always match.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const day = ms => { const d = new Date(ms); return `${d.getDate()} ${MONTHS[d.getMonth()]}`; };
function dayTime(ms) {
  const d = new Date(ms);
  const min = d.getMinutes() ? `:${pad(d.getMinutes())}` : '';
  return `${day(ms)}, ${d.getHours() % 12 || 12}${min} ${d.getHours() < 12 ? 'am' : 'pm'}`;
}

// The shortest form that is still clear: "9 pm" today, "Tue 2:30 am" within a week.
function shortTime(ms, now = Date.now()) {
  const time = dayTime(ms).split(', ')[1];
  const from = new Date(now).setHours(0, 0, 0, 0);
  if (ms >= from && ms < from + 864e5) return time;
  return ms > now && ms - now < 6.5 * 864e5 ? `${new Date(ms).toLocaleDateString('en-GB', { weekday: 'short' })} ${time}` : dayTime(ms);
}

// "Dec 23, 6:30am" or "6:30am" in local time, as printed by claude /usage.
function parseResetText(text, near) {
  const m = /^(?:([A-Z][a-z]{2}) (\d{1,2}),? (?:at )?)?(\d{1,2})(?::(\d{2}))?(am|pm)$/.exec(text || '');
  if (!m) return null;
  const hour = Number(m[3]) % 12 + (m[5] === 'pm' ? 12 : 0);
  const ref = new Date(near);
  if (!m[1]) {
    const d = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate(), hour, Number(m[4] || 0));
    if (d <= ref) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  const years = [-1, 0, 1].map(y => new Date(ref.getFullYear() + y, MONTHS.indexOf(m[1]), Number(m[2]), hour, Number(m[4] || 0)).getTime());
  return years.sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0];
}

function claudeWindow(l, at) {
  const session = /^session/i.test(l.label);
  const label = session ? 'Session (5h)' : l.label.replace(/^week/, 'Week').replace(/^month/, 'Month').replace(' (all models)', '');
  const resetsAt = parseResetText(l.resetText, Date.parse(at));
  return { label, main: Boolean(KINDS[label]), percent: l.percent, minutes: session ? 300 : /^Month/.test(label) ? MONTH : 10080, resetsAt, resetText: l.resetText, expired: resetsAt !== null && resetsAt < Date.now() };
}

// Remembers each limit between checks, to notice a new window or a reset part-way through one.
function track(history, key, l, at) {
  let h = history[key];
  if (!h || Math.abs(h.resetsAt - l.resetsAt) > 10 * 60e3) h = history[key] = { resetsAt: l.resetsAt, from: 0, base: 0, last: l.percent, at };
  else if (at > h.at) {
    if (l.percent < h.last - 4) Object.assign(h, { from: at, base: l.percent, mark: null });
    Object.assign(h, { last: l.percent, at });
  }
  return h;
}

// Projects the average pace so far, since the window began or was last reset, to the end of the window.
function forecast(l, at, h) {
  if (l.percent >= 100) return { over: true, text: 'Limit reached', short: 'limit reached' };
  const span = l.minutes * 60e3;
  const elapsed = at - Math.max(l.resetsAt - span, h.from);
  if (elapsed < span * 0.08 || l.percent <= h.base) return null; // too early to say
  const rate = (l.percent - h.base) / elapsed;
  const end = l.percent + rate * (l.resetsAt - at);
  if (end < 100) return { over: false, text: `About ${Math.round(100 - end)}% left at reset` };
  const hits = Math.round((at + (100 - l.percent) / rate) / 18e5) * 18e5; // to the half hour
  return { over: true, text: `Runs out ${WEEKDAYS[new Date(hits).getDay()]} ${dayTime(hits)}`, short: `could run out ${shortTime(hits, at)}` };
}

const dueAlert = percent => [settings.urgentAt, settings.warnAt].find(p => percent >= p) || null;

function codexExtras(c, id = 'codex') {
  const out = [];
  if (c.credits) out.push({ label: 'Credits', value: c.credits.unlimited ? 'unlimited' : c.credits.hasCredits ? String(c.credits.balance) : 'none', none: !c.credits.unlimited && !c.credits.hasCredits });
  if (c.resets) {
    const until = c.resets.expires[0];
    out.push({ label: 'Free resets', value: c.resets.count ? `${c.resets.count} available${until ? `, use by ${day(until)}` : ''}` : 'none', good: c.resets.count > 0, none: !c.resets.count,
      ...(c.resets.count && until ? { expiresAt: until, key: `${id}-reset-${until}` } : {}) });
  }
  return out;
}

// Limited-time offers come from the notices Claude Code downloads. They are matched by shape, since
// their internal names change. Claude Code doesn't say locally whether a reset was already used.
function claudeOffers(config, now = Date.now(), id = 'claude') {
  const out = [];
  const started = Date.parse((config.oauthAccount || {}).subscriptionCreatedAt);
  for (const f of Object.values(config.cachedGrowthBookFeatures || {})) {
    if (!f || typeof f.notice !== 'string' || !f.from || !f.to) continue;
    const from = Date.parse(f.from);
    const to = Date.parse(f.to);
    if (!(started < from) || now < from) continue; // offers cover plans that began before they did
    if (/usage/i.test(f.notice) && /^\d+x$/i.test(f.label || '') && now < to) {
      out.push({ label: `${f.label} usage`, value: `until ${dayTime(to)}`, good: true, tip: 'Claude may end it early.' });
    }
    const m = /limit reset to use by ([A-Z][a-z]{2} \d{1,2})/.exec(f.notice);
    if (m) {
      // Deadlines are the end of that day in US Pacific time.
      const by = Date.parse(`${m[1]}, ${new Date(from).getUTCFullYear()} 23:59 GMT-0800`);
      if (now < by) out.push({ label: 'Free reset', value: `use by ${dayTime(by)}`, good: true,
        expiresAt: by, key: `${id}-reset-${by}`, canDismiss: true, hint: 'Claude app, Settings > Usage.' });
    }
  }
  return out;
}

// Claude Code caches its account usage response, which includes credits, in its own config file.
function claudeExtras({ key, home }) {
  // Without a folder of its own, Claude Code keeps this file beside its usual one.
  const file = accounts.envOf(key).CLAUDE_CONFIG_DIR ? path.join(home, '.claude.json') : path.join(HOME, '.claude.json');
  const config = readJson(file, {});
  const offers = claudeOffers(config, Date.now(), key);
  const u = (config.cachedUsageUtilization || {}).utilization;
  if (!u) return offers;
  const b = u.spend && u.spend.balance;
  let value = 'none';
  if (b && typeof b.amount_minor === 'number') value = `${(b.amount_minor / 10 ** (b.exponent ?? 2)).toFixed(2)} ${b.currency || ''}`.trim();
  else if (b || (u.extra_usage && u.extra_usage.is_enabled)) value = 'on, see /usage in Claude';
  const out = [...offers, { label: 'Credits', value, none: value === 'none' }];
  if (u.promo_credits) out.push({ label: 'Free credits', value: 'available, see /usage in Claude', good: true });
  return out;
}

// The end of the paid period is a plain field inside Codex's login file. Nothing else is kept from it, except a mark that
// changes when someone else signs in.
function codexLogin(key) {
  try {
    const jwt = readJson(path.join(accounts.homeOf(key), 'auth.json'), null).tokens.id_token;
    const about = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'))['https://api.openai.com/auth'];
    return { ends: about.chatgpt_subscription_active_until || null, who: markOf(about.chatgpt_user_id, about.chatgpt_account_id) };
  } catch { return { ends: null }; }
}

// Which limits there are depends on the plan: some have a 5-hour one, some a weekly or monthly one, some several.
// label -> [short, name, what is left]
const KINDS = { 'Session (5h)': ['5h', '5-hour limit', '5-hour left'], Day: ['day', 'Daily limit', 'Daily left'], Week: ['wk', 'Weekly limit', 'Weekly left'], Month: ['mo', 'Monthly limit', 'Monthly left'] };
const MONTH = 43200;
// The weekly limit, or the monthly one on a plan that has that instead. Folder limits, budgets and shares per chat are parts of it.
const isLong = l => l.short === 'wk' || l.short === 'mo';
const longLimit = t => t.limits.find(l => isLong(l) && !l.expired && l.from);
const limitName = l => (KINDS[l.label] ? KINDS[l.label][1] : l.main ? `${l.label} limit` : l.label);
function windowLabel(min) {
  const near = n => Math.abs(min - n) <= n * 0.01; // sometimes a minute short
  return near(300) ? 'Session (5h)' : near(1440) ? 'Day' : near(10080) ? 'Week' : min >= 40000 && min <= 45000 ? 'Month'
    : min % 1440 === 0 ? `${min / 1440}-day` : `${Math.round(min / 60)}-hour`;
}

// Groups subfolders under their project. A folder that directly holds git repositories, like
// ~/Documents, is treated as a container, so the project is the folder inside it.
function projectOf(from, cache) {
  if (cache.has(from)) return cache.get(from);
  // Folders that were renamed: config.moved maps the old path to the new one.
  const moved = Object.entries(config.moved || {}).find(([old]) => from === old || from.startsWith(old + path.sep));
  const cwd = moved ? moved[1] + from.slice(moved[0].length) : from;
  const isRepo = d => fs.existsSync(path.join(d, '.git'));
  const isContainer = d => {
    const k = `container:${d}`;
    if (!cache.has(k)) {
      let kids = [];
      try { kids = fs.readdirSync(d, { withFileTypes: true }); } catch { /* moved or deleted */ }
      cache.set(k, kids.some(e => e.isDirectory() && isRepo(path.join(d, e.name))));
    }
    return cache.get(k);
  };
  let project = cwd;
  const tmp = os.tmpdir();
  if (cwd === tmp || cwd.startsWith(tmp + path.sep)) project = tmp;
  else if (cwd.startsWith(HOME + path.sep)) {
    project = HOME;
    for (const part of path.relative(HOME, cwd).split(path.sep)) {
      project = path.join(project, part);
      if (isRepo(project) || !isContainer(project)) break;
    }
  }
  cache.set(from, project);
  return project;
}

function summarizeFolders(state) {
  const cache = new Map();
  const now = new Date();
  const since = n => dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n, 12));
  const [today, week, month] = [since(0), since(6), since(29)];
  const zero = () => ({ input: 0, cached: 0, output: 0 });
  const folders = {};
  const days = Array.from({ length: 30 }, (_, i) => since(29 - i));
  // The same figures split by tool, so the dashboard can filter.
  const part = (f, tool) => f.by[tool] || (f.by[tool] = { models: {}, daily: days.map(zero), today: zero(), d7: zero(), d30: zero(), last: 0 });
  const get = cwd => {
    const p = projectOf(cwd, cache);
    return folders[p] || (folders[p] = { path: p, by: {}, tools: {}, models: {}, daily: days.map(zero), today: zero(), d7: zero(), d30: zero(), last: 0 });
  };
  const sum = (o, r) => { o.input += r[0]; o.cached += r[1]; o.output += r[2]; };
  for (const [key, st] of Object.entries(state.files)) {
    const tool = key.split(':')[0];
    for (const [k, r] of Object.entries(st.rows)) {
      const [d, , model, ...rest] = k.split('|');
      const cwd = rest.join('|');
      if (!cwd || d < month) continue;
      const f = get(cwd);
      for (const o of [f, part(f, tool)]) {
        sum(o.d30, r);
        if (days.includes(d)) sum(o.daily[days.indexOf(d)], r);
        sum(o.models[model] || (o.models[model] = zero()), r);
        if (d >= week) sum(o.d7, r);
        if (d >= today) sum(o.today, r);
      }
      f.tools[tool] = f.tools[tool] || 0;
    }
    for (const [cwd, t] of Object.entries(st.last || {})) {
      if (dayOf(t) < month) continue;
      const f = get(cwd);
      f.last = Math.max(f.last, t);
      const p = part(f, tool);
      p.last = Math.max(p.last, t);
      p.lastLabel = dayTime(p.last);
      f.tools[tool] = Math.max(f.tools[tool] || 0, t);
    }
  }
  return Object.values(folders).sort((a, b) => b.last - a.last).map(f => {
    const parent = path.dirname(f.path);
    return { ...f,
      name: f.path === os.tmpdir() ? 'Temporary files' : f.path === HOME ? 'Home' : path.basename(f.path),
      parent: f.path === os.tmpdir() ? f.path : parent === HOME || parent.startsWith(HOME + path.sep) ? parent.replace(HOME, '~') : parent,
      lastLabel: dayTime(f.last),
      tools: Object.keys(f.tools),
      activeTools: Object.keys(f.tools).filter(t => now - f.tools[t] < ACTIVE_MS),
    };
  });
}

// Marks where an AI is replying at this moment. The others that are active were used a few minutes ago.
function markWorking(folders, sessions) {
  const ago = t => `${Math.max(1, Math.round((Date.now() - t) / 60e3))} min ago`;
  for (const f of folders) {
    f.working = [...new Set(sessions.filter(s => s.busy && s.at === f.path).map(s => s.tool))].filter(id => f.by[id]);
    f.activeTools = [...new Set([...f.working, ...f.activeTools])];
    for (const o of [f, ...Object.values(f.by)]) o.agoLabel = Date.now() - o.last < 36e5 ? ago(o.last) : o.lastLabel;
  }
}

function summarize(state, tool) {
  const now = new Date();
  const days = Array.from({ length: 30 }, (_, i) => dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29 + i, 12)));
  const index = new Map(days.map((d, i) => [d, i]));
  const zero = () => ({ input: 0, cached: 0, output: 0 });
  const sum = (o, r) => { o.input += r[0]; o.cached += r[1]; o.output += r[2]; };
  const out = { daily: days.map(date => ({ date, ...zero() })), today: zero(), d7: zero(), prev7: zero(), d30: zero(), all: zero(), models: {}, sources: {} };
  for (const [key, st] of Object.entries(state.files)) {
    if (!key.startsWith(`${tool}:`)) continue;
    for (const [k, r] of Object.entries(st.rows)) {
      const [day, source, model] = k.split('|');
      sum(out.all, r);
      const i = index.get(day);
      if (i === undefined) continue;
      sum(out.d30, r); sum(out.daily[i], r);
      if (i >= 23) sum(out.d7, r);
      else if (i >= 16) sum(out.prev7, r);
      if (i === 29) sum(out.today, r);
      sum(out.models[model] || (out.models[model] = zero()), r);
      sum(out.sources[source] || (out.sources[source] = zero()), r);
    }
  }
  return out;
}

// Desktop reminders before a free reset expires. After sleep or a late start only the most urgent
// one that is due is sent, and each is sent once however many windows are open.
const REMIND_HOURS = [1, 4, 16, 24];
function dueReminder(expiresAt, now = Date.now()) {
  if (now >= expiresAt) return null;
  return REMIND_HOURS.find(h => expiresAt - now <= h * 3600e3) || null;
}

const markDir = () => path.join(DIRS.data, 'reminders');
const isDismissed = key => fs.existsSync(path.join(markDir(), `${key}-used`));

// Shows a desktop notification once, however many windows are open.
function notifyOnce(id, title, body, meta, batch) {
  const mark = path.join(markDir(), id);
  fs.mkdirSync(markDir(), { recursive: true, mode: 0o700 });
  try { fs.closeSync(fs.openSync(mark, 'wx')); } catch { return; } // already sent
  const message = { id, title, body, meta, mark };
  if (batch) batch.push(message);
  else deliver([message]);
}

function deliver(messages) {
  if (!messages.length) return;
  const rank = e => ({ critical: 4, warning: 2, info: 0 }[e.meta.severity] || 0) + (e.meta.kind === 'limit' ? 1 : 0);
  messages.sort((a, b) => rank(b) - rank(a));
  // The logo sits in media/ for VS Code and beside this file for the desktop add-ons.
  const logo = () => [path.join(__dirname, 'media', 'logo.png'), path.join(__dirname, 'icon.png')].find(f => fs.existsSync(f)) || 'appointment-soon';
  notifyBatch(messages, { logo: logo() }, err => {
    if (err) for (const { mark } of messages) fs.rmSync(mark, { force: true }); // try again next time
  });
}

function remind(name, x) {
  const hours = dueReminder(x.expiresAt);
  if (!hours || !settings.resetReminders) return;
  const left = Math.max(1, Math.round((x.expiresAt - Date.now()) / 3600e3));
  notifyOnce(`${x.key}-${hours}h`, `${name}: use your free reset`,
    `Expires ${dayTime(x.expiresAt)} (${left} hour${left === 1 ? '' : 's'} left).${x.hint ? ` Open the ${x.hint}` : ''}`, { kind: 'freeReset', severity: 'warning' });
}

function alertLimit(id, t, l, h, tools, batch) {
  const level = dueAlert(l.percent);
  if (!level || !settings.limits) return;
  const reset = t.extras.find(x => x.expiresAt);
  const other = level === settings.urgentAt && settings.switch ? insights.switchTo(tools, id, settings.urgentAt, settings) : null;
  const slug = l.label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const left = Math.max(0, 100 - Math.round(l.percent));
  const urgent = level === settings.urgentAt;
  const window = limitName(l).toLowerCase();
  const title = left ? `${t.name} has ${urgent ? 'only ' : ''}${left}% of the ${window} left` : `${t.name} reached the ${window}`;
  const body = `Resets ${dayTime(l.resetsAt)}.${other ? ` ${other.name} has ${other.left}% left${other.lasts ? `, ${other.lasts}` : ''}.` : ''}${reset ? ` Free reset available until ${dayTime(reset.expiresAt)}.` : ''}`;
  notifyOnce(`limit-${id}-${slug}-${h.resetsAt}-${h.from}-${level}`, title, body,
    { kind: 'limit', severity: urgent ? 'critical' : 'warning', tool: id, resetsAt: l.resetsAt, target: other?.to }, batch);
}

function cleanMarks() {
  let names = [];
  try { names = fs.readdirSync(markDir()); } catch { return; }
  for (const n of names) {
    const f = path.join(markDir(), n);
    try { if (Date.now() - fs.statSync(f).mtimeMs > 60 * 864e5) fs.rmSync(f); } catch { /* another window got it */ }
  }
}

// A chat that a used-up limit has stopped. ready: it can go on, but only when you tell it to. self: Claude said that it goes
// on by itself, which can take a few minutes. After that it needs you too.
function stopped(limit, t, now = Date.now()) {
  const { at, resetsAt, self } = limit;
  if (now - (resetsAt || at) > 864e5) return null; // you have left it
  const live = t.limits.filter(l => !l.expired);
  const read = Date.parse(t.limitsAt) > at + 60e3;
  // A limit can also reset early, for example with a free reset.
  const over = resetsAt ? now >= resetsAt || (read && live.length > 0 && live.every(l => l.percent < 95)) : read;
  const ready = over && !live.some(l => l.percent >= 100) && !(self && now < (resetsAt || at) + 10 * 60e3);
  return { at, ...(resetsAt ? { resetsAt } : {}), ...(self ? { self } : {}), ready };
}

// Finds the limits you had used up that are available again. You are told once the open chats are known.
function announceBack(id, t, history) {
  const back = [];
  if (!settings.limits) return back;
  const now = Date.now();
  for (const [key, h] of Object.entries(history)) {
    if (!key.startsWith(`${id}:`) || !(h.last >= 95) || now < h.resetsAt || now - h.resetsAt > 12 * 3600e3) continue;
    const label = key.slice(id.length + 1);
    if (t.limits.some(l => l.label !== label && !l.expired && l.percent >= 100)) continue; // still blocked by another limit
    const [mark, title] = [`back-${id}-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${h.resetsAt}`, `${t.name}: ${limitName({ label }).toLowerCase()} has reset`];
    back.push(sessions => {
      const n = sessions.filter(s => s.stopped?.ready && (s.tool === id || s.sameAs === t.name)).length;
      notifyOnce(mark, title, n ? `${n} chat${n === 1 ? '' : 's'} stopped at the limit and can continue.` : 'Ready to use.', { kind: 'reset', severity: 'success', tool: id });
    });
  }
  return back;
}

// The free reset is worth most when the limits are nearly used up.
const RESET_WORTH = 85;
function resetIsWorth(limits, expiresAt, now = Date.now()) {
  const live = limits.filter(l => !l.expired);
  const week = live.find(l => l.label === 'Week');
  const session = live.find(l => l.label === 'Session (5h)');
  return Boolean((week && week.percent >= RESET_WORTH) || (session && session.percent >= 95 && expiresAt - now < 24 * 3600e3));
}
function adviseReset(t) {
  const x = t.extras.find(e => e.canDismiss);
  const week = t.limits.find(l => l.label === 'Week' && !l.expired);
  if (!x || !week) return;
  const now = resetIsWorth(t.limits, x.expiresAt);
  x.tip = now ? 'Good time to use it.' : `Best used when your weekly limit is nearly full.`;
  if (now && settings.resetReminders) notifyOnce(`${x.key}-worth`, `${t.name}: good time for your free reset`, `${Math.round(week.percent)}% of your weekly limit used. Open the ${x.hint}`, { kind: 'freeReset', severity: 'info' });
}

// What is left in each AI, side by side: how long it lasts, because percentages of different plans can't be compared.
// Until that is known for two of them, percentages of the same kind of limit: 5-hour with 5-hour, week with week.
function whatIsLeft(tools) {
  const list = Object.entries(tools).filter(([, t]) => t.installed && !t.dormant && !t.sameAs);
  const line = (label, items) => ({ label, items, text: items.map(x => `${x.name} ${x.value}`).join(' · ') });
  const lasting = list.filter(([, t]) => t.lasts).sort(([, a], [, b]) => b.lasts.hours - a.lasts.hours).map(([id, t]) => ({ id, name: t.name, value: t.lasts.short }));
  const lines = lasting.length > 1 ? [line('Work left', lasting)] : Object.entries(KINDS).map(([limit, [, , label]]) => line(label, list
    .map(([id, t]) => ({ id, name: t.name, limit: t.limits.find(l => l.label === limit && !l.expired) })).filter(x => x.limit)
    .sort((a, b) => a.limit.percent - b.limit.percent).map(x => ({ id: x.id, name: x.name, value: `${Math.max(0, Math.round(100 - x.limit.percent))}%` })))).filter(l => l.items.length > 1);
  if (!lines.length) return null;
  const blocked = list.flatMap(([, t]) => t.limits.filter(l => !l.expired && l.percent >= 100).slice(-1).map(l => `${t.name} is at its limit until ${l.resetLabel}`));
  return { lines, note: blocked.join('. ') || null };
}

// Open chats that you may be done with: not used for days, or continued in another chat. Closing them is only ever suggested.
// Never one that works, waits for you or can go on after a reset, and only those whose terminal is known for certain.
// to: where it was continued. command: something that it started still runs, and would stop.
function markOld(sessions, now) {
  if (settings.closeAfter === 'off') return;
  const [moved, staying] = [journal.moved(), journal.staying()];
  let codex;
  for (const s of sessions) {
    const key = `${s.tool}:${s.id}`;
    if (s.busy || s.waiting || !s.last || staying[key]?.last >= s.last) continue;
    const to = s.last < (moved.get(key)?.at || 0) + 60e3 ? moved.get(key).to : undefined;
    if (!to && (s.stopped || now - s.last < Number(settings.closeAfter) * 864e5)) continue;
    const pids = programsOnlyFor(s, sessions, codex ||= codexRunning());
    if (pids.length) s.old = { to, command: pids.some(hasCommand) || undefined };
  }
}

// Long chats use up limits fastest, because the whole chat is read again for every reply.
function markLongChats(sessions) {
  for (const s of sessions) {
    s.long = s.context >= settings.longChatAt * 1e3 || Boolean(s.contextMax && s.context / s.contextMax >= 0.8);
    if (!s.long || !settings.longChat || !(s.busy || Date.now() - s.last < ACTIVE_MS)) continue;
    notifyOnce(`chat-${s.tool}-${s.id}`, `Long chat: ${shortCount(s.context)} tokens`, `${s.name} (${s.folder}). Type /compact or start a new chat.`, { kind: 'longChat', severity: 'warning', tool: s.tool, chat: s.id });
  }
}

// A reminder on the last day when a good part of the week would go to waste.
function remindUnused(id, t, l, batch) {
  const left = Math.round(100 - l.percent);
  if (!isLong(l) || left < settings.unusedLeft || l.resetsAt - Date.now() > 24 * 3600e3 || !settings.unused) return;
  notifyOnce(`unused-${id}-${l.resetsAt}`, `${t.name}: ${left}% of ${limitName(l).toLowerCase()} unused`, `Resets ${dayTime(l.resetsAt)}.`, { kind: 'unused', severity: 'info', tool: id, resetsAt: l.resetsAt }, batch);
}

// Public status pages, so a limit isn't mistaken for an outage. Nothing about you is sent.
const STATUS_URL = {
  claude: 'https://status.claude.com/api/v2/summary.json', codex: 'https://status.openai.com/api/v2/summary.json',
  grok: 'https://status.x.ai/feed.xml', antigravity: 'https://status.cloud.google.com/incidents.json',
};
const RARELY = 15 * 60e3; // for the page that always sends its whole list
async function checkServices(ids) {
  if (!settings.status || process.env.QUOTABOO_OFFLINE) return {};
  const file = path.join(DIRS.data, 'service-status-2.json');
  const saved = readJson(file, {});
  // A check that failed or was cut short is repeated after a minute.
  if (Date.now() - (saved.tried || 0) >= (saved.answered ? LIMIT_TTL : 60e3)) {
    Object.assign(saved, { tried: Date.now(), answered: false });
    writeJson(file, saved); // other windows wait for the next round
    await Promise.all(ids.filter(id => STATUS_URL[id]).map(async id => {
      const was = saved[id];
      if (id === 'grok' && was && !was.down && Date.now() - was.at < RARELY) { saved.answered = true; return; }
      try {
        const r = await fetch(STATUS_URL[id], { headers: was && was.modified ? { 'If-Modified-Since': was.modified } : {}, signal: AbortSignal.timeout(8e3) });
        if (r.status === 304) { was.at = Date.now(); saved.answered = true; return; }
        const text = await r.text();
        const now = r.ok ? insights.serviceState(id, id === 'grok' ? text : JSON.parse(text)) : null;
        if (!now) return;
        saved[id] = { ...now, at: Date.now(), since: was && was.state === now.state ? was.since : Date.now(), wasDown: Boolean(was && was.down), ...(id === 'antigravity' ? { modified: r.headers.get('last-modified') || undefined } : {}) };
        saved.answered = true;
      } catch { /* offline, or the page itself is down */ }
    }));
    writeJson(file, saved);
  }
  // An old answer says nothing about now.
  return Object.fromEntries(ids.filter(id => saved[id] && Date.now() - saved[id].at < 30 * 60e3).map(id => [id, saved[id]]));
}
function alertService(id, t, tools) {
  const s = t.service;
  // Once for each AI, not for each of its accounts.
  if (!s || t.dormant || Object.keys(tools).find(k => aiOf(k) === aiOf(id) && !tools[k].dormant) !== id) return;
  const { name } = accounts.AIS[aiOf(id)];
  if (s.down) notifyOnce(`service-${id}-${s.since}`, `${name} is ${s.text}`, "We'll let you know when service returns.", { kind: 'outage', severity: 'critical', tool: id });
  else if (s.ok && s.wasDown && Date.now() - s.since < 3600e3) notifyOnce(`service-${id}-${s.since}`, `${name} is back online`, 'Service is back to normal.', { kind: 'recovery', severity: 'success', tool: id });
}

// Each folder's share of the week, for every AI used in it, and the limits chosen for single folders. The add-on in each
// tool reads both, and can stop new prompts there.
function applyFolderLimits(folders, tools, state) {
  const chosen = folderLimits(config);
  const cache = new Map();
  for (const [id, t] of Object.entries(tools)) {
    const week = longLimit(t);
    if (!week) continue;
    const shares = insights.folderShares(state.files, id, week.from, week.percent - week.base, f => projectOf(f, cache));
    for (const f of folders) {
      const own = f.by[id];
      if (!own) continue;
      own.weekShare = Math.round((shares[f.path] || 0) * 10) / 10;
      const limit = (chosen[f.path] || {})[id];
      if (!limit) continue;
      own.limit = { percent: limit.percent, stop: Boolean(limit.stop), reached: own.weekShare >= limit.percent };
      if (own.limit.reached) notifyOnce(`folder-${id === 'claude' ? '' : `${id}-`}${crypto.createHash('sha1').update(f.path).digest('hex').slice(0, 10)}-${limit.percent}-${week.from}`, `${f.name} reached its folder limit`,
        `${t.name}: ${Math.round(own.weekShare)}% of your ${t.period} used, limit ${limit.percent}%.${limit.stop && hooked(id) ? ' New prompts are blocked.' : ''}`, { kind: 'folder', severity: 'warning', tool: id });
    }
  }
}

// Antigravity's add-on is never asked about approvals, because an answer would count as yours. Its own records tell instead.
function alertWaiting(sessions) {
  for (const s of sessions) if (s.tool === 'antigravity' && s.waiting && settings.ask && Date.now() - s.waiting > 10e3) notifyOnce(`ask-${s.tool}-${s.id}-${s.waiting}`, `${accounts.nameOf(s.tool)} is waiting for you`, `${s.name} (${s.folder})`, { kind: 'input', severity: 'warning', tool: s.tool, chat: s.id });
}

// Buddy for every choice of AIs, like "claude+grok", because each display shows its own. The widget and panel load him from a file.
// One for everything, one for each account, and one for every choice of AIs, each with all its accounts. A choice of accounts would
// make far too many, so those only come without the added accounts that are switched off in the settings.
function drawBuddy(tools, sessions = [], party = null) {
  const live = Object.keys(tools).filter(id => tools[id].installed && !tools[id].dormant);
  const aiFor = id => tools[id].ai || id;
  const ais = [...new Set(live.map(aiFor))];
  const dir = path.join(DIRS.data, 'buddy');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const used = new Set();
  const make = ids => {
    const m = insights.mood(ids.filter(id => ids.length === 1 || !tools[id].sameAs).map(id => tools[id]), settings.warnAt);
    const active = sessions.filter(s => ids.includes(s.tool));
    if (party && ids.some(id => tools[id].name === party.name) && Date.now() - party.at < 600000) m.mood = 'celebrating';
    else if (active.some(s => s.waiting)) m.mood = 'waiting';
    else if (m.mood === 'happy' && active.some(s => s.busy)) m.mood = 'working';
    const svg = insights.buddySvg(m);
    // The name changes with the picture, because the desktop caches pictures by name.
    const file = path.join(dir, `${crypto.createHash('sha1').update(svg).digest('hex').slice(0, 12)}.svg`);
    if (!used.has(file) && !fs.existsSync(file)) fs.writeFileSync(file, svg, { mode: 0o600 });
    used.add(file);
    return { ...m, svg, file };
  };
  const out = { all: make(live) };
  for (const id of live) out[id] = make([id]);
  for (let n = 1; n < 2 ** ais.length; n++) {
    const ids = live.filter(id => n & 2 ** ais.indexOf(aiFor(id)));
    for (const some of [ids, ids.filter(id => aiFor(id) === id || settings['show' + tools[id].own] !== false)]) if (some.length) out[some.join('+')] ||= make(some);
  }
  const on = live.filter(id => settings['show' + tools[id].own] !== false); // what the dashboard shows
  if (on.length) out[on.join('+')] ||= make(on);
  const old = fs.readdirSync(dir).map(n => path.join(dir, n)).filter(f => { try { return !used.has(f) && Date.now() - fs.statSync(f).mtimeMs > 864e5; } catch { return false; } });
  for (const f of old) fs.rmSync(f, { force: true });
  return out;
}

// The last reading, without what is no longer true: limits that have reset since, and who was working then.
function aged(r, now = Date.now()) {
  config = readJson(CONFIG, {});
  r.settings = settings = readSettings(config);
  for (const t of Object.values(r.tools)) {
    for (const l of t.limits) {
      if (l.resetsAt && l.resetsAt < now) Object.assign(l, { expired: true, level: null, forecast: null, lasts: null });
      if (settings[`budgetOff${t.own}`]) l.budget = null;
    }
    t.lasts = insights.staying(t, now);
  }
  if (r.move && (!settings.switch || settings[`show${r.tools[r.move.to]?.own}`] === false)) r.move = null;
  if (now - Date.parse(r.generatedAt) > ACTIVE_MS) {
    r.move = null;
    r.party = null;
    for (const s of r.sessions) Object.assign(s, { busy: false, waiting: undefined, started: null, stall: undefined, action: 'Idle' });
    for (const t of Object.values(r.tools)) for (const l of t.limits) delete l.unusual;
    if (r.analysis) r.analysis.conflicts = [];
    for (const f of r.folders) for (const o of [f, ...Object.values(f.by)]) if (o.activeTools) o.activeTools = [];
    markWorking(r.folders, []);
  }
  r.tools = accounts.ordered(r.tools, settings, r.sessions);
  return Object.assign(r, { left: whatIsLeft(r.tools), buddy: drawBuddy(r.tools, r.sessions, r.party) });
}

function limitWeeks(tools, fromLogs, seen) {
  const out = {};
  for (const id of Object.keys(tools)) {
    const both = { peaks: {} };
    for (const src of [fromLogs[id], seen[id]]) for (const [end, p] of Object.entries(src || {})) addPeak(both, id, Number(end), p);
    out[id] = Object.entries(both.peaks[id] || {}).map(([end, peak]) => ({ end: Number(end), label: day(Number(end)), peak: Math.round(peak), current: false }))
      .sort((a, b) => a.end - b.end).slice(-12);
    const newest = out[id][out[id].length - 1];
    if (newest) newest.current = newest.end > Date.now();
  }
  return out;
}

const shortCount = n => n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);

// Sent on Monday, or Tuesday if the computer was off, about the week before (Monday to Sunday).
function weeklySummary(tools, folders, now = new Date()) {
  const weekday = now.getDay();
  if ((weekday !== 1 && weekday !== 2) || (weekday === 1 && now.getHours() < 9)) return;
  const sinceMonday = weekday - 1;
  const from = 29 - sinceMonday - 7;
  const total = (daily, a) => daily.slice(a, a + 7).reduce((s, d) => s + d.input + d.output, 0);
  const all = a => Object.values(tools).reduce((s, t) => s + total(t.daily, a), 0);
  const last = all(from);
  const before = all(from - 7);
  if (!last || !settings.weekly) return;
  const change = before ? Math.round((last - before) / before * 100) : null;
  const top = folders.map(f => ({ name: f.name, n: total(f.daily, from) })).filter(f => f.n).sort((a, b) => b.n - a.n).slice(0, 3);
  notifyOnce(`week-${dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday, 12))}`, `Last week: ${shortCount(last)} tokens`,
    `${change === null ? '' : `${Math.abs(change)}% ${change < 0 ? 'less' : 'more'} than the previous week. `}Top folders: ${top.map(f => `${f.name} (${shortCount(f.n)})`).join(', ')}.`, { kind: 'summary', severity: 'info' });
}

function codexNames(home = DIRS.codex) {
  const names = {};
  try { for (const l of fs.readFileSync(path.join(home, 'session_index.jsonl'), 'utf8').split('\n')) { const d = l && parse(l); if (d) names[d.id] = d.thread_name; } } catch { /* unnamed */ }
  return names;
}
// Chat id -> name, for chats that may be closed.
function chatNames(state = readJson(path.join(DIRS.data, STATE), { files: {} })) {
  const all = accounts.list();
  const names = Object.assign({}, ...all.filter(a => a.ai === 'codex').map(a => codexNames(a.home)));
  for (const [k, st] of Object.entries(state.files)) if (st.name) names[insights.chatOf(k)] = st.name;
  for (const { home } of all.filter(a => a.ai === 'claude')) for (const f of walk(path.join(home, 'sessions'), n => /^\d+\.json$/.test(n))) { const s = readJson(f, {}); if (s.name) names[s.sessionId] = s.name; }
  for (const { home } of all.filter(a => a.ai === 'grok')) {
    for (const f of walk(path.join(home, 'sessions'), n => n === 'summary.json')) { const d = readJson(f, {}); const s = d.generated_title || d.session_summary; if (s) names[path.basename(path.dirname(f))] = String(s).slice(0, 120); }
    for (const { id, dir } of grokFiles.of(home).hostChats()) { const { name } = grokFiles.metaOf(dir); if (name) names[id] = name.slice(0, 120); }
  }
  return names;
}

// The chats that took the largest part of this week's limit, and each open chat's own part.
function costs(tools, sessions, state, names) {
  const cache = new Map();
  const out = {};
  for (const [id, t] of Object.entries(tools)) {
    const week = longLimit(t);
    if (!week) continue;
    const list = insights.chatShares(state.files, id, week.from, week.percent - week.base);
    for (const s of sessions) if (s.tool === id) s.share = (list.find(c => c.id === s.id) || { share: 0 }).share;
    out[id] = list.filter(c => c.share > 0).slice(0, 10).map(c => ({ id: c.id, share: c.share, name: c.id === 'subagents' ? 'Subagents of all chats' : names[c.id] || 'Unnamed chat', folder: c.id === 'subagents' ? '' : path.basename(projectOf(c.folder || HOME, cache)), last: c.last ? dayTime(c.last) : '', open: sessions.some(s => s.id === c.id) }));
  }
  return out;
}

// One saving tip a week, from Tuesday 10 am, so it doesn't arrive together with Monday's summary.
function weeklyTip(tips, now = new Date()) {
  const weekday = (now.getDay() + 6) % 7;
  if (!settings.coach || !tips.length || !weekday || (weekday === 1 && now.getHours() < 10)) return;
  const [t] = tips;
  notifyOnce(`coach-${dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - weekday, 12))}`, `Saving tip: ${t.title.toLowerCase()}`, `${t.text}${t.save ? ` Saves about ${t.save}%.` : ''}`, { kind: 'tip', severity: 'info', tool: t.tool });
}

// Whether the tools' own settings already hold QuotaBoo's hooks, for the setup page.
function hooked(id) {
  const ai = aiOf(id);
  const ours = JSON.stringify(path.join(DIRS.data, 'claude-code')).slice(1, -1);
  try { const t = fs.readFileSync(path.join(accounts.homeOf(id), { claude: 'settings.json', codex: 'hooks.json', grok: 'hooks/quotaboo.json', antigravity: 'config/hooks.json' }[ai]), 'utf8'); return t.includes(ours) || t.includes(path.join(DIRS.data, 'claude-code').split(path.sep).join('/')); } catch { return false; }
}

// The last whole line of a log that may be very long.
function lastEvent(file) {
  let fd;
  try {
    fd = fs.openSync(file);
    const { size } = fs.fstatSync(fd);
    const b = Buffer.alloc(Math.min(size, 16384));
    fs.readSync(fd, b, 0, b.length, size - b.length);
    return b.toString('utf8').split('\n').map(parse).filter(Boolean).pop() || null;
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

// Sessions that are open right now. Names come from the tools themselves.
function openSessions(state, gemini = {}) {
  const cache = new Map();
  const out = [];
  // A chat can move on to another folder than the one it was started in: `at` is where it is now.
  const newest = st => Object.entries((st && st.last) || {}).reduce((a, b) => (b[1] > a[1] ? b : a), [null, 0])[0];
  // From the add-on: when you sent the last message, until its reply is done, and when the AI last asked you something.
  const noted = id => {
    const file = path.join(DIRS.data, 'turns', /^[\w-]+$/.test(id) ? id : 'none');
    let [sent, asked] = [0, 0];
    try { sent = Number(fs.readFileSync(file, 'utf8')); } catch { /* no add-on, or the reply is done */ }
    try { asked = fs.statSync(`${file}-asked`).mtimeMs; } catch { /* nothing asked */ }
    return { sent: Date.now() - sent < 6 * 3600e3 ? sent : 0, asked };
  };
  // state: what the tool itself says. That decides, because the add-on isn't told when you stop a reply.
  //   running: a reply has begun and not ended. step: when something last happened in it. waiting: since when it needs you.
  // After ten silent minutes a reply only counts as running when the add-on still expects its end too. `sure` skips that.
  // pid: the program in whose terminal the chat is. host: the one that has it open without a terminal, as for a side panel.
  // panel: the AI itself says that it has no terminal. Linux shows that for every program.
  const push = (id, tool, name, cwd, { running, step = 0, waiting, sure, panel }, last, st, pid, host) => {
    const { sent, asked } = noted(id);
    if (running && !waiting && asked > Math.max(sent, step)) waiting = asked;
    out.push({
      id, tool, pid, host, inTerminal: Boolean(pid) && (process.platform === 'linux' ? inTerminal(pid) : !panel), name: name || 'Untitled', folder: path.basename(projectOf(cwd || HOME, cache)), path: cwd, at: projectOf(newest(st) || cwd || HOME, cache), last: last || 0, lastLabel: last ? dayTime(last) : '',
      busy: Boolean(running && !waiting && (sure || sent || Date.now() - Math.max(step, last || 0) < ACTIVE_MS)), started: sent || undefined, waiting: waiting || undefined,
      context: (st && st.ctx) || 0, contextMax: (st && st.ctxMax) || 0,
    });
  };
  // Accounts can share one folder of chats. Those are listed under the first.
  const find = (key, end) => {
    const all = Object.keys(state.files).filter(x => x.endsWith(end));
    const k = [key, ...accounts.accountsOf(accounts.aiOf(key)).map(a => a.key)].map(a => all.find(x => x.startsWith(`${a}:`))).find(Boolean);
    return k && state.files[k];
  };
  const latest = st => Math.max(0, ...Object.values((st && st.last) || {}));
  const stepOf = st => (st && st.activity && st.activity.at) || latest(st);

  // Where the system or the AI doesn't say which program has a chat open, the add-on noted it with your last message:
  // chat -> that note, or null when the program has ended. In a terminal only its latest chat is still open.
  const programs = new Map();
  const known = new Set();
  for (const n of walk(path.join(DIRS.data, 'programs'), n => n.endsWith('.json')).map(f => readJson(f, null)).filter(n => n && n.id).sort((a, b) => b.at - a.at)) {
    const chat = `${n.tool}:${n.id}`;
    if (!stillRuns(n)) programs.set(chat, null);
    else if (n.server || !known.has(n.pid)) programs.set(chat, n);
    known.add(n.pid);
  }
  // Without a note, and in a program that serves many chats, recent use has to do.
  const inUse = (key, id, age) => { const n = programs.get(`${key}:${id}`); return n !== null && (Boolean(n && !n.server) || age < 30 * 60e3); };
  const notedBy = (key, id) => { const n = programs.get(`${key}:${id}`); return !n ? [] : n.server ? [undefined, n.pid] : [n.pid]; };

  const those = ai => accounts.accountsOf(ai);
  for (const { key, home } of those('claude')) for (const f of walk(path.join(home, 'sessions'), n => /^\d+\.json$/.test(n))) {
    const s = readJson(f, null);
    if (!s || !alive(s.pid, s.procStart)) continue;
    const st = find(key, `/${s.sessionId}.jsonl`);
    const since = s.statusUpdatedAt || s.updatedAt || 0;
    push(s.sessionId, key, s.name, s.cwd, { running: s.status === 'busy', step: Math.max(stepOf(st), since), waiting: s.status === 'waiting' && (since || Date.now()), sure: true, panel: (s.entrypoint || 'cli') !== 'cli' }, latest(st) || s.updatedAt, st, s.pid);
  }

  // Codex keeps a lock on every session it has open. Only Linux shows those.
  let held = new Map();
  try {
    for (const line of fs.readFileSync('/proc/locks', 'utf8').split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts[5]) held.set(parts[5].split(':')[2], Number(parts[4]));
    }
  } catch { /* not Linux */ }
  for (const { key, home } of those('codex')) {
    const locks = walk(path.join(home, 'thread-writer-locks'), n => /^[0-9a-f].*\.lock$/.test(n)).filter(f => { try { return held.has(String(fs.statSync(f).ino)); } catch { return false; } });
    const open = process.platform === 'linux' ? locks.map(f => path.basename(f, '.lock'))
      : Object.entries(state.files).filter(([k, st]) => k.startsWith(`${key}:`) && !st.sub && inUse(key, insights.chatOf(k), Date.now() - Math.max(latest(st), stepOf(st)))).map(([k]) => insights.chatOf(k));
    if (open.length) {
      const names = codexNames(home);
      for (const id of open) {
        const st = find(key, `${id}.jsonl`);
        if (!st || st.sub) continue;
        const lock = locks.find(file => path.basename(file, '.lock') === id);
        let [pid, host] = lock ? [] : notedBy(key, id);
        try {
          const owner = lock && held.get(String(fs.statSync(lock).ino));
          if (owner > 0) host = owner;
          if (owner > 0 && fs.readlinkSync('/proc/' + owner + '/fd/0').startsWith('/dev/pts/')) [pid, host] = [owner];
        } catch { /* a panel has no terminal */ }
        push(id, key, names[id], st.cwd, { running: st.busy, step: stepOf(st) }, latest(st), st, pid, host);
      }
    }
  }

  for (const { key, home } of those('grok')) {
    const own = grokFiles.of(home);
    const listed = new Map(); // chats of 2.x that are open for certain, and their program
    const hosted = new Set(own.hostChats().map(c => c.id));
    const grok = readJson(path.join(home, 'active_sessions.json'), []);
    for (const s of Array.isArray(grok) ? grok : []) {
      if (!alive(s.pid, s.pid_start)) continue;
      if (hosted.has(s.session_id)) { listed.set(s.session_id, s.pid); continue; } // see below
      const st = find(key, s.session_id);
      // Grok keeps a chat's title and size in its folder.
      const summary = walk(path.join(home, 'sessions'), n => n === 'summary.json').find(f => path.basename(path.dirname(f)) === s.session_id);
      const about = summary ? readJson(summary, {}) : {};
      const size = summary ? readJson(path.join(path.dirname(summary), 'signals.json'), {}) : {};
      const seen = summary ? lastEvent(path.join(path.dirname(summary), 'events.jsonl')) : null;
      const running = st && st.activity ? Boolean(st.activity.start) : Boolean(seen) && seen.type !== 'turn_ended';
      const asks = running && seen && (seen.type === 'permission_requested' || (seen.type === 'tool_started' && /^ask_?user/i.test(seen.tool_name)));
      const step = seen ? Date.parse(seen.ts) : 0;
      push(s.session_id, key, about.generated_title || about.session_summary || own.about(s.session_id).name, s.cwd, { running, step, waiting: asks && step }, latest(st) || Date.parse(s.opened_at),
        { ctx: size.contextTokensUsed, ctxMax: size.contextWindowTokens, last: st && st.last }, s.pid);
    }

    // 2.x doesn't say which chats are open, so those used in the last half hour count. A turn is noted when it has ended, so
    // messages that are newer than the last one belong to a reply that is still being written.
    const messages = own.isNew() ? own.logs() : new Map();
    for (const { id, dir } of own.hostChats()) {
      const st = state.files[`${key}:agent-host/${id}`];
      const { name, cwd } = own.about(id);
      const ended = Math.max(latest(st), (st && st.end) || 0); // a copy has the turns of the first chat, but they count there
      let step = 0;
      try { step = fs.statSync(messages.get(id)).mtimeMs; } catch { /* no messages kept */ }
      if (!listed.has(id) && !inUse(key, id, Date.now() - Math.max(ended, step))) continue;
      const seen = step ? lastEvent(messages.get(id)) : null;
      push(id, key, name, cwd || (st && st.cwd), { running: step > ended + 10e3 && !(seen && seen.type === 'turn_ended'), step }, Math.max(ended, step), st, ...(listed.has(id) ? [listed.get(id)] : notedBy(key, id)));
    }
  }

  // Antigravity opens its latest chats again by itself, so one that hasn't been used for a day is left out.
  for (const c of antigravity.transcripts()) {
    const st = state.files[`antigravity:${c.id}`];
    const age = st ? Date.now() - latest(st) : Infinity;
    const held = antigravity.held(c.root, c.id);
    if (!st || st.sub || age > 864e5 || !(process.platform === 'linux' ? held : inUse('antigravity', c.id, age))) continue;
    const { busy, waiting } = gemini[c.id] || {};
    push(c.id, 'antigravity', st.name, st.cwd, { running: busy, step: stepOf(st), waiting }, latest(st), st, ...(!held ? notedBy('antigravity', c.id) : antigravity.inTerminal(held) ? [held] : [undefined, held]));
  }
  return out.sort((a, b) => Boolean(b.waiting) - Boolean(a.waiting) || b.busy - a.busy || b.last - a.last);
}

// Without the chats of an account that was removed. They stay saved, for when it is added again.
const listed = (state, all = accounts.list()) => ({ ...state, files: Object.fromEntries(Object.entries(state.files).filter(([k]) => all.some(a => k.startsWith(`${a.key}:`)))) });

function toCsv(state) {
  const cell = v => /[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  const rows = {};
  for (const [key, st] of Object.entries(state.files)) {
    for (const [k, r] of Object.entries(st.rows)) {
      const [d, source, model, ...rest] = k.split('|');
      const id = JSON.stringify([d, key.split(':')[0], source, model, rest.join('|')]);
      const o = rows[id] || (rows[id] = [0, 0, 0]);
      r.forEach((n, i) => { o[i] += n; });
    }
  }
  return ['date,tool,source,model,folder,input_tokens,cached_tokens,output_tokens',
    ...Object.keys(rows).sort().map(id => [...JSON.parse(id), ...rows[id]].map(cell).join(','))].join('\n') + '\n';
}

// Adds what the displays need: ready-made date labels, the pace forecast and the dormant flag.
function finish(tools, state, elsewhere) {
  const file = path.join(DIRS.data, 'limit-history.json');
  const history = readJson(file, {});
  const hours = insights.hourly(state.files);
  const pace = insights.usualPace(hours);
  const worth = history.worth = history.worth || {};
  const due = [];
  const batches = new Map();
  let party = null; // the weekly reset that is still news
  for (const t of Object.values(tools)) {
    t.reserve = settings['reserve' + t.own];
    t.free = /^free/i.test(t.plan || '');
    for (const l of t.limits) l.name = limitName(l), l.short = !l.main ? null : KINDS[l.label] ? KINDS[l.label][0] : l.label;
    t.period = t.limits.some(l => l.short === 'mo') && !t.limits.some(l => l.short === 'wk') ? 'month' : 'week';
    // The same account in two folders has one limit, so it counts and alerts once.
    const same = t.who && Object.values(tools).find(o => o.ai === t.ai && o.who === t.who);
    if (same && same !== t) t.sameAs = same.name;
  }
  const who = history.who = history.who || {};
  const homes = history.homes = history.homes || {};
  const back = [];
  for (const [id, t] of Object.entries(tools)) {
    // Someone else signed in: what is known about the limits so far is of another account. The past weeks only go when it is
    // the same folder, because a window that was started with another one takes that for the first account's.
    const home = accounts.homeOf(id, config);
    if (t.who && who[id] && who[id] !== t.who && (homes[id] || home) === home) delete (history.peaks || {})[id];
    if (t.who && who[id] && who[id] !== t.who) for (const o of [history, worth]) for (const k of Object.keys(o)) if (k.startsWith(`${id}:`) || k.startsWith(`${id}|`)) delete o[k];
    if (t.who) [who[id], homes[id]] = [t.who, home];
    t.extras = t.extras.filter(x => !x.key || !isDismissed(x.key));
    for (const x of t.extras) if (x.key && !t.sameAs) remind(t.name, x);
    const batch = [];
    batches.set(id, batch);
    const at = Date.parse(t.limitsAt);
    const local = t.all.input + t.all.cached + t.all.output + (elsewhere ? elsewhere.all(t.ai) : 0); // use on your other computers explains a drop too
    const replying = Object.entries(state.files).some(([k, st]) => k.startsWith(`${id}:`) && st.activity && st.activity.start && Date.now() - st.activity.at < 30 * 60e3);
    // How serious each limit is. Every display uses this, so they always agree.
    for (const l of t.limits) l.level = l.expired ? null : l.percent >= settings.urgentAt ? 'urgent' : l.percent >= settings.warnAt ? 'high' : null;
    if (!t.sameAs) back.push(...announceBack(id, t, history));
    for (const l of t.limits) {
      l.resetLabel = l.resetsAt ? dayTime(l.resetsAt) : l.resetText || null;
      l.resetShort = l.resetsAt ? shortTime(l.resetsAt) : l.resetLabel;
      const plan = `${id}|${(t.plan || '').toLowerCase()}|${l.label}`; // another plan, another size
      const seen = l.short && (worth[plan] = worth[plan] || {});
      if (l.expired) { // full again, but not read since: only its pace is still known
        if (l.short) insights.lasting(l, null, {}, pace(id), seen);
        continue;
      }
      if (l.idle || !l.resetsAt || !l.minutes) {
        if (l.short && !l.percent) l.lasts = insights.lasting(l, null, {}, pace(id), seen);
        continue;
      }
      const key = `${id}:${l.label}`;
      const before = history[key] && { ...history[key] };
      const unusual = l.short && settings.unusual && activity.anomaly(before, l, at, local, plan, replying);
      const h = track(history, key, l, at);
      // Only with a new reading: tokens used since the last one belong to the next.
      if (h.at === at && (!before || before.at !== at)) {
        if (h.plan !== plan || h.from === at) delete h.surge;
        Object.assign(h, { local, plan });
      }
      if (unusual && !t.sameAs) {
        h.surge = { at, text: unusual };
        notifyOnce('surge-' + id + '-' + at, t.name + ' usage changed quickly', unusual, { kind: 'surge', severity: 'warning', tool: id }, batch);
      }
      if (settings.unusual && h.surge && Date.now() - h.surge.at < 30 * 60000) l.unusual = h.surge.text;
      if (l.short && t.reserve && !t.sameAs && (l.exact ?? l.percent) >= 100 - t.reserve)
        notifyOnce('reserve-' + id + '-' + h.resetsAt + '-' + h.from + '-' + t.reserve, t.name + ' reserve reached', 'You set aside ' + t.reserve + '% of your ' + l.name.toLowerCase() + '.', { kind: 'reserve', severity: 'warning', tool: id }, batch);
      l.forecast = forecast(l, at, h);
      if (l.short) l.lasts = insights.lasting(l, h, hours[id] || {}, pace(id), seen);
      if (isLong(l)) {
        Object.assign(l, { from: Math.max(l.resetsAt - l.minutes * 60e3, h.from), base: h.base, budget: settings[`budgetOff${t.own}`] ? null : insights.dailyBudget(l, h, Date.now(), settings[`budget${t.own}`]) });
        if (l.budget && l.budget.over && settings.budget && !t.sameAs) notifyOnce(`budget-${id}-${h.day.midnight}`, `${t.name}: daily budget reached`, `${l.budget.used}% used today, budget ${l.budget.budget}%.`, { kind: 'budget', severity: 'warning', tool: id }, batch);
        // A new week, or a free reset during one, is worth celebrating, if it gave something back.
        const week = `${id}-${h.resetsAt}-${h.from}`;
        const later = before ? h.resetsAt - before.resetsAt : 0; // only a little after a free reset early in the week
        if (before && l.percent < before.last && (later > 3600e3 || (h.from && h.from !== before.from))) history.party = { key: week, name: t.name, at: Date.now() };
        // An extra reset leaves the end of the week as it was. After a gift from the AI's maker, a new week can begin before the
        // last one was over. The card tells when.
        if (h.from) l.lastReset = `Last reset: ${dayTime(l.from)}`;
        else if (l.label === 'Week') {
          const ends = Object.keys((history.peaks || {})[id] || {}).map(Number).filter(end => h.resetsAt - end > 3600e3);
          const hours = Math.round((Math.max(0, ...ends) - l.from) / 3600e3);
          if (hours > 0) l.lastReset = `Last reset: ${dayTime(l.from)}, ${hours >= 36 ? `${Math.round(hours / 24)} days` : hours >= 20 ? 'a day' : hours > 1 ? `${hours} hours` : 'an hour'} early`;
        }
        if (history.party && history.party.key === week) {
          history.party.early = Boolean(l.lastReset) && !h.from;
          // Whoever looks much later, or has used a good part by then, isn't told that it is new.
          if (l.percent <= NEWS_USED && Date.now() - l.from < NEWS_MS) party = { ...history.party, tool: id };
        }
        if (!t.sameAs) remindUnused(id, t, l, batch);
      }
      if (!t.sameAs) due.push([id, t, l, h]);
      if (l.label === 'Week') addPeak(history, id, l.resetsAt, l.percent);
    }
    t.lasts = insights.staying(t);
    if (t.ai === 'claude' && !t.sameAs) adviseReset(t);
    if (t.limitsAt) t.limitsAtLabel = dayTime(at);
    if (t.planEnds) {
      const end = Date.parse(t.planEnds);
      t.planEndsLabel = `${day(end)} ${new Date(end).getFullYear()}`;
      t.planDaysLeft = Math.ceil((end - Date.now()) / 864e5);
    }
    for (const d of t.daily) d.label = day(Date.parse(`${d.date}T12:00:00`));
    // Nothing used for 30 days and no current limit: hidden until it is used again.
    // Antigravity always reports limits, also when it is only installed. An account that you added stays.
    t.dormant = t.ai === id && !(t.d30.input + t.d30.cached + t.d30.output) && (id === 'antigravity' || !t.limits.some(l => !l.expired));
    delete t.who; // it stays here
  }
  for (const [id, t, l, h] of due) alertLimit(id, t, l, h, tools, batches.get(id)); // after all, because it compares them
  for (const batch of batches.values()) deliver(batch);
  for (const k of Object.keys(worth)) if (!Object.keys(worth[k]).length) delete worth[k];
  writeJson(file, history);
  cleanMarks();
  return { back, limitWeeks: limitWeeks(tools, state.peaks || {}, history.peaks || {}), party };
}

// A folder can have counted as the first account's before you added it, in a window that was started in it. Its chats then
// move along with it, so they don't count twice. has: account -> the chats that it has now.
function moveAlong(state, has) {
  for (const [key, chats] of has) for (const chat of key === aiOf(key) ? [] : chats) {
    const [from, to] = [`${aiOf(key)}:${chat}`, `${key}:${chat}`];
    if (!state.files[from] || state.files[to] || has.get(aiOf(key)).has(chat)) continue;
    state.files[to] = state.files[from];
    delete state.files[from];
  }
}

// When each thing that can need your attention came up, so that the newest is listed first. What goes away for a moment, such
// as a forecast that changes back and forth, keeps its time. It has no chat in it, so Privacy mode can show it too.
function cameUp({ tools, sessions, move, left, storage }, now) {
  const found = []; // [its key, when it came up if that is known, the key on the page]
  for (const [id, t] of Object.entries(tools)) {
    const live = t.limits.filter(l => !l.expired);
    if (t.reserve && live.some(l => l.short && 100 - (l.exact ?? l.percent) <= t.reserve)) found.push([`reserve-${id}`]);
    for (const l of live) for (const [kind, on] of [['unusual', l.unusual], ['forecast', l.forecast?.over], [l.level, l.level], ['budget', l.budget?.over]]) if (on) found.push([`${kind}-${id}-${l.short || l.label}`]);
  }
  for (const s of sessions) {
    if (s.long) found.push([`long-${s.tool}-${s.id}`, 0, `long-${s.tool}`]);
    if (s.stopped?.ready) found.push([`back-${s.tool}-${s.id}`, s.stopped.resetsAt <= now ? s.stopped.resetsAt : 0, `back-${s.tool}`]);
  }
  if (move) found.push([`move-${move.from}`]);
  if (left?.note) found.push(['left']);
  if (sessions.some(s => s.old)) found.push(['old']);
  if (storage?.disk?.low) found.push(['disk']);
  const file = path.join(DIRS.data, 'attention.json');
  const { read, seen: before = {} } = readJson(file, null) || {};
  const seen = Object.fromEntries(Object.entries(before).filter(([, x]) => x.last === read || now - x.last < 30 * 60e3));
  const since = {};
  for (const [key, known, shown = key] of found) {
    seen[key] = { at: known || seen[key]?.at || now, last: now };
    since[shown] = Math.max(since[shown] || 0, seen[key].at);
  }
  writeJson(file, { read: now, seen });
  return since;
}

async function collect({ force = false, showProgress = false } = {}) {
  config = readJson(CONFIG, {});
  settings = readSettings(config);
  const stateFile = path.join(DIRS.data, STATE);
  let state = readJson(stateFile, null);
  if (!state || state.version !== VERSION) state = null;
  if (!state) { // the last version kept the same, only for one account
    const before = readJson(path.join(DIRS.data, 'state-8.json'), null);
    if (before && before.version === 8) state = { ...before, version: VERSION };
  }
  // Older versions kept less detail. Logs are read again; totals from logs deleted since then are carried over.
  const old = state ? null : ['state-7.json', 'state-6.json', 'state-5.json', 'state-4.json', 'state-3.json', 'state-2.json', 'state.json'].map(f => readJson(path.join(DIRS.data, f), null)).find(Boolean);
  state = state || { version: VERSION, files: {} };
  const all = accounts.list(config);
  const those = ai => all.filter(a => a.ai === ai);
  // Every account is asked by itself. pending: its key -> the answer.
  const ask = (ai, ready, check) => Object.fromEntries(those(ai).filter(ready).map(a => [a.key, cachedCheck(a.key, force, () => check(a))]));
  const claudePending = ask('claude', a => fs.existsSync(a.home), checkClaude);
  // Only for tools that are in use.
  const lately = id => Object.entries(state.files).some(([k, st]) => aiOf(k.split(':')[0]) === id && Object.values(st.last || {}).some(t => Date.now() - t < 30 * 864e5));
  const servicesPending = checkServices(Object.keys(STATUS_URL).filter(lately));
  const codexPending = ask('codex', a => fs.existsSync(a.home), checkCodex);
  const geminiPending = antigravity.installed() ? cachedCheck('antigravity', force, checkAntigravity) : null;
  const grokPending = ask('grok', a => grokFiles.of(a.home).isNew(), checkGrok);

  const isJsonl = n => n.endsWith('.jsonl');
  // Accounts can share one folder of chats through a link. Those count for the first account only.
  const seen = new Set();
  const own = dir => { let at = dir; try { at = fs.realpathSync(dir); } catch { /* not there yet */ } return seen.has(at) ? [] : (seen.add(at), walk(dir, isJsonl)); };
  const kept = [...those('claude').map(({ key, home }) => {
    const root = path.join(home, 'projects');
    return [key, own(root), f => path.relative(root, f).split(path.sep).join('/'), claudeLine];
  }), ...those('codex').map(({ key, home }) => [key, ['sessions', 'archived_sessions'].flatMap(d => own(path.join(home, d))), f => path.basename(f), codexLine])];
  const has = new Map(kept.map(([key, files, keyOf]) => [key, new Set(files.map(keyOf))]));
  if (those('grok').length > 1) for (const { key, home } of those('grok')) {
    has.set(key, new Set([...walk(path.join(home, 'sessions'), n => n === 'usage.json' || n === 'events.jsonl').map(f => path.basename(path.dirname(f))), ...grokFiles.of(home).hostChats().map(c => `agent-host/${c.id}`)]));
  }
  moveAlong(state, has);
  const copies = new Map(); // a chat's key without the account -> that chat in each account
  for (const [tool, files, keyOf] of kept) if (those(aiOf(tool)).length > 1) for (const file of files) {
    const id = `${aiOf(tool)}:${keyOf(file)}`;
    copies.set(id, [...(copies.get(id) || []), { key: `${tool}:${keyOf(file)}`, file }]);
  }
  if (showProgress) {
    const toRead = (key, f) => { try { return Math.max(0, fs.statSync(f).size - ((state.files[key] || {}).offset || 0)); } catch { return 0; } };
    progress.all = kept.reduce((n, [tool, files, keyOf]) => n + files.reduce((m, f) => m + toRead(`${tool}:${keyOf(f)}`, f), 0), 0);
  }
  for (const [tool, files, keyOf, onLine] of kept) await scanLogs(state, tool, files, keyOf, onLine, f => (copies.get(`${aiOf(tool)}:${keyOf(f)}`) || []).filter(o => o.file !== f));
  const owner = new Map();
  for (const { key } of those('grok')) for (const [k, st] of Object.entries(state.files)) if (k.startsWith(`${key}:`)) for (const id of st.turns || []) if (!owner.has(id)) owner.set(id, k);
  for (const a of those('grok')) scanGrok(state, a, owner);
  const gemini = scanAntigravity(state);
  if (showProgress) process.stderr.write('progress 100\n');
  if (old && old.files) {
    for (const [k, st] of Object.entries(old.files)) {
      const at = k.indexOf(':');
      if (!those(k.slice(0, at)).some(a => state.files[a.key + k.slice(at)])) state.files[k] = st;
    }
    for (const k of ['codexLimits', 'grokLimits']) if (!state[k] && old[k]) state[k] = old[k];
    for (const [tool, weeks] of Object.entries(old.peaks || {})) for (const [end, percent] of Object.entries(weeks)) addPeak(state, tool, Number(end), percent);
  }
  for (const st of Object.values(state.files)) activity.prune(st);
  writeJson(stateFile, state);
  state = listed(state, all);

  const tools = {};
  const bins = Object.fromEntries(Object.keys(accounts.AIS).map(ai => [ai, findBin(ai) || null]));
  for (const a of all) {
    const { key, ai, own, name } = a;
    tools[key] = { name, ai, own, installed: ai === 'antigravity' ? antigravity.installed() : fs.existsSync(a.home), bin: bins[ai], limits: [], extras: [], ...summarize(state, key) };
  }
  for (const a of those('claude').filter(x => claudePending[x.key])) {
    const c = await claudePending[a.key];
    Object.assign(tools[a.key], { limits: (c.limits || []).map(l => claudeWindow(l, c.at)), plan: c.plan, who: c.who, signedOut: c.signedOut, limitsAt: c.at, limitsError: c.error, extras: claudeExtras(a) });
  }
  const now = Date.now();
  for (const { key } of those('codex').filter(x => codexPending[x.key])) {
    const live = await codexPending[key];
    // While Codex is working its log can be newer than the last live check.
    const log = state[`${key}Limits`];
    const c = log && (!live.at || log.at > live.at) ? log : live;
    if (c.windows) Object.assign(tools[key], { plan: c.plan, limitsAt: c.at, limits: c.windows.map(w => codexWindow(w, c.at)) });
    Object.assign(tools[key], { limitsError: live.error, who: live.who, signedOut: live.signedOut, extras: codexExtras(live, key), planEnds: codexLogin(key).ends });
  }
  // The newest reading counts: from the log of 1.x, or the answer of 2.x.
  for (const { key, home } of those('grok')) {
    // Whether there is a sign-in is all that is looked at, never what is in it.
    if (key !== 'grok' && tools[key].installed && !fs.existsSync(path.join(home, 'auth.json'))) tools[key].signedOut = true;
    const grokLive = grokPending[key] && await grokPending[key];
    const kept = state[`${key}Limits`];
    // Someone who went back to 1.x still has the files of 2.x, but not its command. The log of 1.x says enough then.
    if (grokLive && !(kept && !(Date.parse(grokLive.at) > Date.parse(kept.at)))) tools[key].limitsError = grokLive.error;
    if (kept || (grokLive && grokLive.end)) {
      const g = grokLive && grokLive.end && !(kept && Date.parse(kept.at) > Date.parse(grokLive.at)) ? grokLive : kept;
      const resetsAt = Date.parse(g.end);
      Object.assign(tools[key], { plan: g.plan, limitsAt: g.at, extras: typeof g.credits === 'number' ? [{ label: 'Credits', value: g.credits ? 'available, see /usage in Grok' : 'none', none: !g.credits }] : [], limits: [{ label: g.weekly ? 'Week' : 'Month', main: true, percent: g.percent, minutes: g.weekly ? 10080 : (g.start && Math.round((resetsAt - Date.parse(g.start)) / 60e3)) || MONTH, resetsAt, expired: resetsAt < now }] });
    }
  }
  if (geminiPending) {
    const g = await geminiPending;
    Object.assign(tools.antigravity, { limitsAt: g.at, limitsError: g.error, limits: (g.windows || []).map(w => codexWindow(w, g.at)) });
  }
  // Dates the user entered, for tools that don't report one.
  const plans = readJson(path.join(DIRS.data, 'plan-dates.json'), {});
  for (const [id, t] of Object.entries(tools)) {
    if (!t.planEnds && plans[id]) Object.assign(t, { planEnds: `${plans[id]}T12:00:00`, planEndsManual: true });
  }
  const folders = summarizeFolders(state);
  const elsewhere = sync.exchange(config.sync, tools);
  const { back, limitWeeks, party } = finish(tools, state, elsewhere);
  const services = await servicesPending;
  const cache = new Map();
  const firstDay = dayOf(new Date().setDate(new Date().getDate() - 29));
  for (const [id, t] of Object.entries(tools)) {
    if (services[aiOf(id)]) t.service = services[aiOf(id)];
    alertService(id, t, tools);
    Object.assign(t, insights.whereItWent(state.files, id, firstDay));
    // "folder|branch" becomes "project: branch".
    const branches = {};
    for (const [k, w] of Object.entries(t.why.branch)) {
      const i = k.lastIndexOf('|');
      const name = `${path.basename(projectOf(k.slice(0, i), cache))}: ${k.slice(i + 1)}`;
      branches[name] = (branches[name] || 0) + w;
    }
    t.why.branch = branches;
  }
  applyFolderLimits(folders, tools, state);
  weeklySummary(tools, folders);
  for (const t of Object.values(tools)) {
    const of = { wk: 'week', mo: 'month' };
    t.room = [...t.limits.filter(l => l.short && !l.expired).map(l => `${Math.max(0, Math.round(100 - l.percent))}% of ${of[l.short] || l.short} left`), t.lasts && t.lasts.text].filter(Boolean).join(', ');
  }
  const autoCompact = compacting.status();
  for (const [id, a] of Object.entries(autoCompact)) a.savings = insights.savings(state.files, id, a.at === null ? null : a.since);
  for (const [id, a] of Object.entries(autoCompact).filter(([k]) => aiOf(k) === 'grok')) {
    // Grok takes a percentage of what its model can hold, so 200K tokens depends on the model used last.
    const newest = Object.entries(state.files).filter(([k, st]) => k.startsWith(`${id}:`) && st.ctxMax && st.last).sort(([, x], [, y]) => Math.max(...Object.values(y.last)) - Math.max(...Object.values(x.last)))[0];
    a.max = newest ? newest[1].ctxMax : 500e3;
    a.suggest = Math.max(20, Math.min(95, Math.round(200e3 / a.max * 100)));
  }
  const sessions = openSessions(state, gemini);
  markWorking(folders, sessions);
  markLongChats(sessions);
  alertWaiting(sessions);
  const names = chatNames(state);
  const weeks = costs(tools, sessions, state, names);
  const { origins, ...analysis } = activity.report(state.files, sessions, names, settings);
  for (const s of sessions) {
    const found = s.limit && stopped(s.limit, tools[s.tool]);
    delete s.limit;
    if (found) Object.assign(s, { stopped: found, action: found.ready ? 'Ready to continue' : 'Stopped at the limit' });
  }
  const timeline = journal.timeline(origins); // it finds where a chat was continued
  markOld(sessions, Number(now));
  for (const tell of back) tell(sessions.map(s => ({ tool: s.tool, stopped: s.stopped, sameAs: tools[s.tool]?.sameAs })));
  if (settings.sessionAlerts) {
    for (const c of analysis.conflicts) notifyOnce('overlap-' + c.key + '-' + Math.floor(now / 3600e3), 'Two chats edited the same file', 'Check ' + c.file + ' for conflicting changes.', { kind: 'conflict', severity: 'warning' });
    for (const s of sessions) if (s.stall) {
      const name = accounts.nameOf(s.tool);
      const minutes = Math.floor((now - s.started) / 60000);
      const title = s.stall === 'Long reply' ? `${name} has been working for ${minutes} min` : `${name} hit repeated errors`;
      notifyOnce('stall-' + s.tool + '-' + s.id.replace(/[^\w-]/g, '') + '-' + (s.started || dayOf(now)), title,
        `${s.name} (${s.folder})`, { kind: 'stall', severity: 'warning', tool: s.tool, chat: s.id });
    }
  }
  const recovery = journal.checkpoints(sessions, settings.recovery);
  const tipList = insights.tips(state.files, tools, autoCompact).filter(t => !(config.hiddenTips || []).includes(t.id));
  weeklyTip(tipList);
  for (const [id, t] of Object.entries(tools)) {
    t.fit = t.dormant ? null : insights.planFit(limitWeeks[id] || [], t.name, t.free);
    if (t.fit && t.fit.fit !== 'good' && settings.planCheck) notifyOnce(`plan-${id}-${dayOf(now).slice(0, 7)}`, 'Monthly plan check', t.fit.text, { kind: 'plan', severity: 'info', tool: id });
  }
  // Offered only for chats in use, so a limit reached hours ago doesn't come up again.
  const move = !settings.switch ? null : Object.keys(tools).map(id => insights.switchTo(tools, id, settings.urgentAt, settings)).find(Boolean) || null;
  if (move) Object.assign(move, { key: `switch-${move.from}-${move.resetsAt}`, chats: sessions.filter(s => s.tool === move.from && (s.busy || now - s.last < 3600e3)).map(s => s.id) });
  const first = !fs.existsSync(LATEST); // adding up all sizes takes seconds, so the very first result doesn't wait for it
  const hooks = Object.fromEntries(all.map(a => [a.key, hooked(a.key)]));
  for (const f of folders) for (const [id, use] of Object.entries(f.by || {})) {
    if (tools[id]) tools[id].last = Math.max(tools[id].last || 0, use.last || 0);
  }
  const orderedTools = accounts.ordered(tools, settings, sessions);
  const result = {
    app: APP, build: BUILD, hiddenTips: (config.hiddenTips || []).length, generatedAt: new Date().toISOString(), updatedLabel: dayTime(now), tools: orderedTools, folders, limitWeeks,
    left: whatIsLeft(tools), sessions, company: Object.fromEntries(all.map(a => [a.key, { claude: 'Anthropic', codex: 'OpenAI', grok: 'xAI', antigravity: 'Google' }[a.ai]])), party: settings.party ? party : null, buddy: drawBuddy(orderedTools, sessions, settings.party && party),
    timeline, recovery, analysis, notifications: notices.history(),
    sync: elsewhere && { name: config.sync.name, folder: config.sync.folder, error: elsewhere.error, computers: sync.shown(elsewhere.others, tools, dayTime) },
    costs: weeks, tips: tipList, move, setup: { done: Boolean(config.setupDone || Object.values(hooks).some(Boolean)), ...hooks },
    settings, storage: first ? null : storage(Object.fromEntries(Object.entries(tools).map(([id, t]) => [id, t.bin])), force), autoCompact, folderLimits: Object.entries(folderLimits(config)).flatMap(([p, by]) => Object.entries(by).filter(([id]) => tools[id]).map(([id, l]) => {
      const f = folders.find(x => x.path === p);
      return { path: p, tool: id, name: path.basename(p), percent: l.percent, stop: Boolean(l.stop), used: (f && f.by[id] && f.by[id].weekShare) || 0 };
    })),
  };
  result.since = cameUp(result, Number(now));
  writeJson(LATEST, result);
  return result;
}

module.exports = { stopped, slim, STATE, LATEST, markOf, chatNames, alive, shortTime, DIRS, walk, readLines, findBin, readJson, collect, parseClaudeUsage, parseCodexLimits, codexWindow, codexExtras, claudeOffers, dueReminder, dueAlert, parseResetText, track, forecast, dayTime, projectOf, resetIsWorth, whatIsLeft, weeklySummary, toCsv, claudeWindow, limitName, markWorking, aged, scanLogs };
if (require.main === module) {
  const has = f => process.argv.includes(f);
  const kept = readJson(LATEST, null);
  const latest = has('--force') || has('--fresh') || has('--csv') || !kept || kept.build !== BUILD ? null : kept;
  // One from before a setting was changed is too old, whatever its age.
  const same = () => JSON.stringify(latest.settings) === JSON.stringify(readSettings(readJson(CONFIG, {})));
  // The widget, panel icon and every VS Code window share one result, so the logs are read once a minute.
  const age = latest ? Date.now() - Date.parse(latest.generatedAt) : Infinity;
  // --saved: the last reading, however old, or null. It is there at once, while asking each AI for its limits takes seconds.
  (has('--saved') ? Promise.resolve(latest && aged(latest)) : latest && age >= 0 && age < 45e3 && same() ? Promise.resolve(latest) : collect({ force: has('--force'), showProgress: has('--progress') }))
    .then(r => process.stdout.write(has('--csv') ? toCsv(listed(readJson(path.join(DIRS.data, STATE), { files: {} }))) : JSON.stringify(r) + '\n'))
    .catch(e => { console.error(e.message); process.exitCode = 1; });
}
