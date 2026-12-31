'use strict';
// What each chat has been doing: files read again, long and failed results, who edits what, and how long replies take.
// The collector passes on each new line of a log. Only counts, times, file names and hashes are kept: never a message,
// a command or a result.
const path = require('path');
const { createHash } = require('crypto');
const { chatOf } = require('./insights.js');

const MONTH = 30 * 864e5;
const LARGE = 16000; // characters, about 4K tokens
const AGAIN = 5 * 60e3; // the same part of a file read twice within this time is a repeat
const SCORED = 10; // calls a chat needs for a score
const TOGETHER = 10 * 60e3; // two chats that change a file within this time can undo each other's work

const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 20);
const json = s => { try { return JSON.parse(s); } catch { return null; } };
const recent = (list, item, max) => [...(list || []).slice(1 - max), item];
const several = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
// The text of a message or result. Pictures are left out: they are long in a log and small for the model.
const textOf = v => (typeof v === 'string' ? v : Array.isArray(v) ? v.map(textOf).join('\n') : v && typeof v === 'object' ? textOf(v.text ?? v.content) : '');

// Searches and comparisons end with code 1 when they find nothing. The last command of a line decides its code.
const finds = command => typeof command === 'string' && /(?:^|[;&|(\n])\s*!?\s*(?:\S*\/)?(?:rg|[efz]?grep|ag|git (?:grep|diff)|diff|cmp|test|\[{1,2}|which|command -v|pgrep)(?:\s[^;&|\n]*)?$/
  .test(command.replace(/'[^']*'|"(?:\\.|[^"\\])*"|\d?>&\d/g, '').trim());
// 130 and 143 mean that a command was stopped on purpose.
const isBad = (code, search) => Boolean(code) && code !== 130 && code !== 143 && !(code === 1 && search);

function sample(st, size) {
  if (size > 0 && !st.sub) st.sizes = recent(st.sizes, size, 6);
}
function duration(st, model, end, start) {
  if (!model || !(end > start) || end - start > 864e5) return;
  st.times = recent(st.times, { model, end, ms: end - start }, 100);
}

// Codex only says when a used-up limit resets in its message to you: "try again at 8:38 PM", with a date when it isn't today.
function againAt(text, at) {
  const m = /try again at (?:([A-Z][a-z]{2}) (\d{1,2})[a-z]{2}, (\d{4}) )?(\d{1,2}):(\d\d) ([AP])M/.exec(text || '');
  if (!m) return null;
  const d = m[1] ? new Date(`${m[1]} ${m[2]}, ${m[3]}`) : new Date(at);
  d.setHours(m[4] % 12 + (m[6] === 'P' ? 12 : 0), Number(m[5]), 0, 0);
  if (!m[1] && d.getTime() < at - 60e3) d.setDate(d.getDate() + 1);
  return d.getTime() || null;
}

const lastOf = st => Math.max(st.activity?.at || 0, ...Object.values(st.last || {}));

// What can happen in a chat at one moment, and what that changes in its record.
function steps(st, at, cwd = st.cwd) {
  const a = st.activity ||= { reads: [], edits: [], count: 0, repeats: 0, failures: 0, large: 0 };
  a.at = Math.max(a.at || 0, at);
  const locate = f => (typeof f === 'string' && f && (cwd || path.isAbsolute(f)) ? path.resolve(cwd || '', f) : null);
  const idOf = full => hash(process.platform === 'win32' ? full.toLowerCase() : full);
  const s = {
    a,
    start() { Object.assign(a, { start: at, action: 'Thinking', streak: 0 }); delete a.limit; },
    stop() { Object.assign(a, { start: null, action: '' }); },
    end(model) { duration(st, model, at, a.start); s.stop(); },
    // A used-up limit ended the reply. `limit` stays until the next one begins.
    limited(resetsAt) { a.limit = { at, ...(resetsAt > at ? { resetsAt } : {}) }; },
    // A chat that goes on from another one begins by naming its notes. Later on they may only be talked about.
    input(message) {
      if (a.origin || a.count) return;
      const notes = /Read all of .*?[\\/]+handoffs[\\/]+([\w-]+\.md)\. It holds notes from my earlier chat/.exec(textOf(message));
      if (notes) a.origin = notes[1];
    },
    read(f, part = '') {
      const full = locate(f);
      if (!full) return;
      a.action = 'Reading files';
      const [file, id] = [idOf(full), idOf(full + part)];
      const before = a.reads.findLast(r => r.id === id);
      if (before && at - before.at < AGAIN && !a.edits.some(e => e.id === file && e.at > before.at)) a.repeats++;
      a.reads = recent(a.reads.filter(r => r.id !== id), { id, at }, 30);
    },
    edit(f) {
      const full = locate(f);
      if (!full) return;
      a.action = 'Editing files';
      const id = idOf(full);
      a.edits = recent(a.edits.filter(e => e.id !== id), { id, file: path.basename(full).slice(0, 100), at }, 24);
    },
    call(name = '', args) {
      a.count++;
      a.action = /shell|command|bash|exec/i.test(name) ? 'Running a command' : 'Using a tool';
      const data = (typeof args === 'string' ? json(args) : args) || {};
      const command = data.command ?? data.cmd ?? data.CommandLine;
      a.search ||= finds(command);
      if (/^mcp__/.test(name)) return; // its paths can be anywhere
      const f = data.file_path ?? data.notebook_path ?? data.path ?? data.target_file ?? data.TargetFile ?? data.Path ?? data.AbsolutePath;
      const cat = typeof command === 'string' && /^\s*cat\s+(?:--\s+)?["']?([^\s"'|;&<>]+)["']?\s*$/.exec(command);
      if (cat) s.read(cat[1]);
      else if (/write|edit|replace|patch|create|delete/i.test(name)) s.edit(f);
      else if (/read|view_file|open_file/i.test(name)) s.read(f, [data.offset, data.limit, data.pages, data.StartLine, data.EndLine].filter(v => v != null).join());
      if (/patch/i.test(name) && typeof args === 'string') for (const m of args.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)) s.edit(m[1].trim());
    },
    came(result) {
      const text = textOf(result);
      if (text.length >= LARGE) a.large++;
      a.action = 'Reviewing output';
      return text;
    },
    went(failed) {
      if (failed) Object.assign(a, { failures: a.failures + 1, streak: (a.streak || 0) + 1, failedAt: at });
      else a.streak = 0;
    },
  };
  return s;
}

// How each AI writes that down.
const READERS = {
  claude(d, st, s) {
    const { a } = s;
    const m = d.message || {};
    const parts = Array.isArray(m.content) ? m.content : [];
    const results = parts.filter(b => b.type === 'tool_result');
    if (d.type === 'user' && !results.length && !d.isMeta && !d.isCompactSummary) {
      const text = textOf(m.content);
      // What you stopped, and what Claude Code answers itself, gets no reply.
      if (/^\s*(?:\[Request interrupted|<(?:local-command|bash)-)/.test(text)) s.stop();
      // News from a background task can come in the middle of a reply.
      else if (!a.start || !/^\s*<task-notification>/.test(text)) {
        const { limit } = a;
        s.start();
        if (limit && /^\s*<task-notification>/.test(text)) a.limit = limit; // it only starts a reply when there is something left
        s.input(text);
      }
    }
    if (d.type === 'assistant') {
      if (m.model === '<synthetic>') { // an error in place of a reply
        s.stop();
        if (d.error === 'rate_limit' && d.apiError === 'usage_limit_reached') s.limited(d.apiErrorParams?.rate_limit_info?.resetsAt * 1000);
      } else { a.model = m.model || a.model; delete a.limit; }
    }
    // Claude Code mostly goes on by itself after the reset. It says so, and also when it needs you for that after all.
    if (d.type === 'system' && a.limit && typeof d.content === 'string') {
      if (/set to continue automatically/i.test(d.content)) a.limit.self = true;
      else if (/enter to continue|automatic continue was turned off/i.test(d.content)) delete a.limit.self;
    }
    for (const b of parts) if (b.type === 'tool_use') s.call(b.name, b.input);
    for (const b of results) {
      const text = s.came(b.content);
      s.went(b.is_error && !/^(?:The user doesn't want|\[Request interrupted)/.test(text)); // refusing a call is your choice
    }
    if (m.stop_reason === 'end_turn' || d.subtype === 'turn_duration') s.end(a.model);
  },

  codex(d, st, s) {
    const { a } = s;
    const p = d.payload || {};
    const item = p.item || {};
    if (p.type === 'task_started') s.start();
    else if (p.type === 'task_complete') {
      s.end(st.model);
      if (p.error?.codex_error_info === 'usage_limit_exceeded') s.limited(againAt(p.error.message, a.at));
    }
    else if (p.type === 'turn_aborted') s.stop();
    else if (p.type === 'user_message' || item.type === 'UserMessage') s.input(p.message || item.content);
    else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      Object.assign(a, { search: false, open: true });
      s.call(p.name, p.arguments ?? p.input);
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const text = s.came(p.output);
      // Older versions don't log commands on their own, so the result has to tell how they ended.
      if (!a.commands) s.went(p.success === false || isBad(Number(/(?:exited with code|exit code:)\s*(\d+)/i.exec(text.slice(0, 500))?.[1]), a.search));
    } else if (item.type === 'CommandExecution') {
      // One call can run several commands. Each of them counts, the first one as the call itself.
      if (!a.open) a.count++;
      Object.assign(a, { open: false, commands: true });
      const parsed = item.parsed_cmd || [];
      for (const c of parsed) if (c.type === 'read') s.read(c.path, c.cmd);
      s.went(isBad(item.exit_code, item.exit_code === 1 && (parsed.some(c => c.type === 'search') || finds([].concat(item.command).pop()))));
    } else if (item.type === 'FileChange') {
      if (item.status !== 'failed') for (const f of Object.keys(item.changes || {})) s.edit(f);
      s.went(item.status === 'failed');
    }
  },

  antigravity(d, st, s) {
    const { a } = s;
    delete a.done;
    if (d.type === 'USER_INPUT') { s.start(); s.input(d.content); }
    else if (d.type === 'ERROR_MESSAGE') s.stop();
    else if (d.type === 'PLANNER_RESPONSE') {
      Object.assign(a, { model: d.model || a.model, search: false });
      // Each argument is JSON of its own.
      const plain = args => Object.fromEntries(Object.entries(args || {}).map(([k, v]) => [k, typeof v === 'string' && v.startsWith('"') ? json(v) : v]));
      for (const c of d.tool_calls || []) s.call(c.name, plain(c.args));
      if (!d.tool_calls?.length) { a.done = a.start; s.stop(); }
    } else if (d.type === 'GENERIC' || d.type === 'TOOL_RESULT') { s.came(d.content); s.went(isBad(d.exit_code, a.search)); }
  },

  // Its events say when something happened and whether it worked. What it was about is in its history, see below.
  grok(d, st, s) {
    const doing = { read_file: 'Reading files', search_replace: 'Editing files', write: 'Editing files', run_terminal_command: 'Running a command' };
    if (d.type === 'turn_started') s.start();
    else if (d.type === 'turn_ended') s.stop(); // timed by the collector, which knows the model's full name
    else if (d.type === 'tool_started') s.a.action = doing[d.tool_name] || 'Using a tool';
    else if (d.type === 'tool_completed') s.a.action = 'Reviewing output';
  },
};

function event(st, tool, d, now = Date.now()) {
  const at = Date.parse(d?.timestamp || d?.created_at || d?.ts);
  // Old ones too, because the history doesn't say how old it is.
  if (tool === 'grok' && d?.type === 'tool_completed') (st.calls ||= {})[d.tool_call_id] = [at, d.outcome === 'error'];
  if (now - at <= MONTH) READERS[tool](d, st, steps(st, at, d.cwd || d.payload?.cwd || d.payload?.item?.cwd));
}

// Grok's history has no times. `st.calls` holds when each call ended, until its result is read here.
function history(st, d, now = Date.now()) {
  const a = st.activity;
  if (!a || !d) return; // nothing happened lately
  const { action } = a;
  const when = id => st.calls?.[id] || [a.at, false];
  if (d.type === 'user' && !d.synthetic_reason) { steps(st, a.at).input(d.content); a.streak = 0; }
  if (d.type === 'assistant') a.search = false;
  for (const c of d.tool_calls || []) {
    const [at] = when(c.id);
    if (now - at <= MONTH) steps(st, at).call(c.name || c.function?.name, c.arguments ?? c.function?.arguments);
  }
  if (d.type === 'tool_result') {
    const [at, failed] = when(d.tool_call_id);
    if (st.calls) delete st.calls[d.tool_call_id];
    if (now - at <= MONTH) {
      const s = steps(st, at);
      const text = s.came(d.content);
      s.went(failed && !(a.search && /^exit: 1\b/.test(text)));
    }
  }
  a.action = action; // the events know this better
}

// Antigravity notes when a step began, so its last reply is over when the log was last written.
function written(st, at) {
  const a = st.activity;
  if (!a?.done) return;
  duration(st, a.model, at, a.done);
  delete a.done;
}

// Drops what is too old to matter, because everything kept is read and written every minute.
function prune(st, now = Date.now()) {
  const a = st.activity;
  if (st.times) st.times = st.times.filter(t => now - t.end < MONTH);
  if (st.calls) st.calls = Object.fromEntries(Object.entries(st.calls).slice(-50));
  if (a) Object.assign(a, { reads: a.reads.filter(r => now - r.at < AGAIN), edits: a.edits.filter(e => now - e.at < TOGETHER) });
  if (now - lastOf(st) > MONTH) for (const k of ['activity', 'sizes', 'times', 'calls']) delete st[k];
}

// More of a limit used than this computer accounts for, or much of it at once. `replying` means that a reply is still
// being written, which can use tokens that are not in the logs yet.
function anomaly(before, l, at, total, plan, replying = false, now = Date.now()) {
  const gap = at - before?.at;
  if (!before || before.plan !== plan || !(gap > 0 && gap <= 30 * 60000) || now - at > 15 * 60000 ||
      Math.abs(l.resetsAt - before.resetsAt) > 600000 || before.local == null || total < before.local) return null;
  const delta = Math.round(l.percent - before.last);
  if (delta >= 5 && total === before.local && !replying) return delta + ' percentage points used without matching local tokens. Other devices or delayed logs may explain it.';
  if (delta >= 15 && gap <= 15 * 60000) return delta + ' percentage points used in ' + Math.max(1, Math.round(gap / 60000)) + ' min.';
  return null;
}

function report(files, sessions, names, settings, now = Date.now()) {
  const models = {}, chats = [], conflicts = [], origins = {};
  const known = new Map();
  // A chat can be in two logs, for example after it was moved to another folder. It is still one chat.
  const logs = new Map();
  for (const [key, st] of Object.entries(files)) {
    if (st.sub || key.includes('/subagents/')) continue;
    const chat = `${key.split(':')[0]}:${chatOf(key)}`;
    logs.set(chat, [...(logs.get(chat) || []), st]);
  }
  for (const [chat, list] of logs) {
    const [tool, id] = [chat.slice(0, chat.indexOf(':')), chat.slice(chat.indexOf(':') + 1)];
    const session = sessions.find(s => s.tool === tool && s.id === id);
    for (const st of list) {
      if (st.activity?.origin) origins[st.activity.origin] = { tool, id };
      for (const t of st.times || []) {
        if (now - t.end > MONTH) continue;
        ((models[tool] ||= Object.create(null))[t.model] ||= []).push(t.ms);
      }
    }
    list.sort((a, b) => lastOf(b) - lastOf(a));
    const [st] = list; // the one in use
    const last = lastOf(st);
    if (!session && now - last > MONTH) continue;
    const total = f => list.reduce((n, x) => n + f(x), 0);
    const [calls, repeats, large, failures] = ['count', 'repeats', 'large', 'failures'].map(k => total(x => x.activity?.[k] || 0));
    // Without cached input, from a day on.
    const fresh = (x, since) => Object.entries(x.rows || {}).reduce((n, [k, [i, , o]]) => (k.slice(0, 10) >= since ? n + i + o : n), 0);
    const sizes = st.sizes || [];
    const growth = sizes.at(-1) - sizes[0];
    const compact = sizes.length >= 3 && growth >= 20000 && sizes.at(-1) >= (st.ctxMax ? 0.65 * st.ctxMax : 100000);
    const issues = [];
    if (repeats) issues.push(several(repeats, 'repeat read'));
    if (large) issues.push(several(large, 'large result'));
    if (failures) issues.push(several(failures, 'failed call'));
    if (compact) issues.push('Context grew by ' + Math.round(growth / 1000) + 'K. Consider compacting.');
    // A share of a few calls says nothing: one that failed would make it 0.
    const score = calls >= SCORED ? Math.max(0, 100 - Math.round(100 * (repeats + large + failures) / calls)) : null;
    const row = { id, tool, name: session?.name || names[id] || 'Untitled', tokens: total(x => fresh(x, '')), last, calls, score, issues, compact, cwd: st.cwd || Object.keys(st.last || {})[0] };
    const replies = total(x => Object.values(x.own || {}).reduce((n, [count]) => n + count, 0));
    if (replies >= 3) row.perReply = Math.round(total(x => fresh(x, Object.keys(x.own || {}).sort()[0] || 'never')) / replies);
    if (calls || issues.length || row.perReply) chats.push(row);
    known.set(chat, { row, a: st.activity });
  }
  for (const tool of new Set(chats.map(c => c.tool))) {
    const group = chats.filter(c => c.tool === tool && c.perReply).sort((a, b) => a.perReply - b.perReply);
    if (group.length < 3) continue;
    const typical = group[Math.floor(group.length / 2)].perReply;
    for (const c of group) {
      const ratio = c.perReply / typical;
      if (ratio >= 2) c.issues.push(Math.round(ratio * 10) / 10 + '× typical tokens per reply');
      c.score = Math.round((c.score ?? 100) / Math.max(1, ratio));
    }
  }
  // The middle one: a reply that waited hours for your answer would spoil an average.
  for (const by of Object.values(models)) for (const [model, all] of Object.entries(by)) by[model] = { count: all.length, ms: all.sort((a, b) => a - b)[all.length >> 1] };
  const editors = new Map();
  for (const s of sessions) {
    const { row, a = {} } = known.get(`${s.tool}:${s.id}`) || {};
    if (row) Object.assign(s, { tokens: row.tokens, compact: row.compact, score: row.score, issues: row.issues });
    // The add-on's note can be from an earlier reply, and so can the log's when it is a little behind.
    const started = Math.max(s.started || 0, a.start || 0) || null;
    Object.assign(s, { started: s.busy ? started : null, action: s.waiting ? 'Needs input' : s.busy ? a.action || 'Working' : 'Idle' });
    if (a.limit && !s.busy && !s.waiting) s.limit = a.limit; // for the collector, which knows whether it has reset
    if (!s.busy || s.waiting) continue;
    if (a.streak >= 3 && now - a.failedAt < TOGETHER) Object.assign(s, { stall: 'Repeated failures', stalledAt: a.failedAt });
    else if (started && now - started >= settings.stallMinutes * 60000) Object.assign(s, { stall: 'Long reply', stalledAt: started + settings.stallMinutes * 60000 });
    for (const e of a.edits || []) {
      if (now - e.at > TOGETHER || e.at < started) continue;
      const other = editors.get(e.id);
      if (other && other.id !== s.id) conflicts.push({ file: e.file, key: e.id, sessions: [other.id, s.id], at: Math.max(other.at, e.at) });
      editors.set(e.id, { id: s.id, at: e.at });
    }
  }
  chats.sort((x, y) => (x.score ?? 100) - (y.score ?? 100) || y.tokens - x.tokens);
  conflicts.sort((x, y) => y.at - x.at);
  return { models, chats: chats.slice(0, 100), conflicts, origins };
}

// The form of a log can change with any update. That must never keep its tokens from being counted.
const safely = fn => (...args) => { try { fn(...args); } catch { /* a line of a form that isn't known yet */ } };
module.exports = { sample, duration, event: safely(event), history: safely(history), written, prune, anomaly, report };
