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
const insights = require('./insights.js');
const { readSettings } = require('./settings.js');
const compacting = require('./compact.js');
const { storage } = require('./storage.js');
const antigravity = require('./antigravity.js');
const { findBin, launch, notify, alive } = require('./platform.js');

const HOME = os.homedir();
const DIRS = {
  claude: process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude'),
  codex: process.env.CODEX_HOME || path.join(HOME, '.codex'),
  grok: process.env.GROK_HOME || path.join(HOME, '.grok'),
  antigravity: antigravity.HOME,
  data: process.env.QUOTABOO_DATA_DIR || path.join(HOME, '.local', 'share', 'quotaboo'),
};
const APP = '0.1.0'; // keep in step with package.json
// Tells apart copies of the same version, so one never shows results that another one worded or counted differently.
const BUILD = require('crypto').createHash('sha256').update(['collector', 'insights', 'compact', 'storage', 'antigravity'].map(f => fs.readFileSync(path.join(__dirname, `${f}.js`), 'utf8')).join('')).digest('hex').slice(0, 12);
const VERSION = 6;
const STATE = 'state-6.json';
const ACTIVE_MS = 10 * 60e3;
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
function readLines(file, offset, onLine) {
  const fd = fs.openSync(file, 'r');
  try {
    let pending = [];
    let pos = offset;
    let done = offset;
    for (;;) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, pos);
      if (!n) return done;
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

function claudeLine(st, line) {
  // The chat's name, which Claude Code writes itself and may update.
  if (line.length < 2000 && line.includes('"aiTitle"')) {
    const d = parse(line);
    if (d && d.type === 'ai-title') { st.name = String(d.aiTitle).slice(0, 120); return; }
  }
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return;
  const d = parse(line);
  const m = d && d.type === 'assistant' && d.message;
  if (!m || !m.usage || m.model === '<synthetic>') return;
  // One reply is logged once per content block, with the same id and usage each time.
  if (st.ids.includes(m.id)) return;
  st.ids.push(m.id);
  if (st.ids.length > 40) st.ids.shift();
  const u = m.usage;
  const size = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  if (!d.isSidechain) st.ctx = size;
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

function codexLine(st, line, state) {
  const head = line.subarray(0, 250);
  // Whether a turn is running, for the open sessions list.
  if (head.includes('"task_started"')) st.busy = true;
  else if (head.includes('"task_complete"') || head.includes('"turn_aborted"')) st.busy = false;
  if (!head.includes('"token_count"') && !head.includes('"turn_context"') && !head.includes('"session_meta"')) return;
  const d = parse(line);
  const p = d && d.payload;
  if (!p) return;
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
    if (rl && rl.limit_id === 'codex' && (!state.codexLimits || d.timestamp > state.codexLimits.at)) {
      state.codexLimits = { at: d.timestamp, plan: rl.plan_type, windows: [rl.primary, rl.secondary].filter(Boolean) };
    }
    if (rl && rl.limit_id === 'codex') {
      for (const w of [rl.primary, rl.secondary]) if (w && w.window_minutes === 10080 && w.resets_at) addPeak(state, 'codex', w.resets_at * 1000, w.used_percent);
    }
    const i = p.info;
    if (i && i.model_context_window) Object.assign(st, { ctx: i.last_token_usage.total_tokens, ctxMax: i.model_context_window });
    // The same total is repeated when only the limits changed.
    if (!i || i.total_token_usage.total_tokens === st.total) return;
    st.total = i.total_token_usage.total_tokens;
    const u = i.last_token_usage;
    const cached = u.cached_input_tokens || 0;
    add(st, d.timestamp, st.source || 'cli', st.model, st.cwd, u.input_tokens - cached, cached, u.output_tokens);
    const weight = insights.weigh(u.input_tokens - cached, 0, cached, u.output_tokens);
    if (!st.sub) insights.noteOwn(st, d.timestamp, weight);
    insights.noteCoach(st, d.timestamp, { tool: 'codex', weight, size: u.input_tokens, output: u.output_tokens, effort: st.effort });
    insights.note(st, d.timestamp, st.cwd, weight, {
      size: insights.sizeOf(u.input_tokens), effort: st.effort || 'not recorded', source: st.sub ? 'Subagents' : 'Your chats',
      branch: st.branch && st.cwd ? `${st.cwd}|${st.branch}` : null,
    });
  }
}

function scanLogs(state, tool, files, keyOf, onLine) {
  // Imported chats were used elsewhere, or are counted already: only what is added here from now on counts.
  const imported = readJson(path.join(DIRS.data, 'imported', 'logs.json'), {});
  for (const file of files) {
    let size;
    try { size = fs.statSync(file).size; } catch { continue; }
    const key = `${tool}:${keyOf(file)}`;
    let st = state.files[key];
    if (!st || size < st.offset) st = { offset: 0, rows: {}, ids: [], ...(imported[file] && size >= imported[file].offset ? imported[file] : {}) };
    if (size > st.offset) {
      try { st.offset = readLines(file, st.offset, l => onLine(st, l, state)); } catch { continue; }
    }
    insights.prune(st);
    state.files[key] = st;
  }
}

// One line per step. Replies carry their own tokens, with cached input counted apart.
function antigravityLine(st, line, source) {
  if (!line.includes('"output_tokens"')) return;
  const d = parse(line);
  if (!d || d.source !== 'MODEL' || !(d.step_index > (st.step ?? -1))) return;
  st.step = d.step_index;
  const [input, cached, output] = [d.input_tokens || 0, d.cache_read_tokens || 0, d.output_tokens || 0];
  const effort = (/-(low|medium|high|xhigh)$/.exec(d.model || '') || [])[1];
  const size = input + cached;
  const weight = insights.weigh(input, 0, cached, output);
  st.ctx = size;
  if (!st.sub) insights.noteOwn(st, d.created_at, weight);
  insights.noteCoach(st, d.created_at, { tool: 'antigravity', weight, size, output, effort });
  insights.note(st, d.created_at, st.cwd, weight, { size: insights.sizeOf(size), effort: effort || 'not recorded', source: st.sub ? 'Subagents' : 'Your chats' });
  add(st, d.created_at, source, d.model, st.cwd, input, cached, output);
}
function scanAntigravity(state) {
  const chats = antigravity.transcripts();
  if (!chats.length) return {};
  const about = antigravity.about();
  for (const c of chats) {
    const key = `antigravity:${c.id}`;
    const { name, cwd, sub } = about[c.id] || {};
    let st = state.files[key];
    let size;
    try { size = fs.statSync(c.file).size; } catch { continue; }
    // The folder is written a little after the first reply, so such a chat is read again once it is known.
    if (!st || size < st.offset || (cwd && !st.cwd)) st = { offset: 0, rows: {}, ids: [], cwd: cwd || '', sub: Boolean(sub) };
    if (name) st.name = name;
    if (size > st.offset) {
      try { st.offset = readLines(c.file, st.offset, l => antigravityLine(st, l, c.root === 'antigravity-cli' ? 'cli' : 'extension')); } catch { continue; }
    }
    insights.prune(st);
    state.files[key] = st;
  }
  return about;
}

function scanGrok(state) {
  for (const file of walk(path.join(DIRS.grok, 'sessions'), n => n === 'usage.json')) {
    let mtime;
    try { mtime = fs.statSync(file).mtimeMs; } catch { continue; }
    const key = `grok:${path.basename(path.dirname(file))}`;
    if (state.files[key] && state.files[key].mtime === mtime) continue;
    const d = readJson(file, null);
    if (!d) continue;
    const st = { mtime, rows: {} };
    const { cwd } = readJson(path.join(path.dirname(file), 'summary.json'), {}).info || {};
    for (const t of d.turns || []) {
      const models = Object.entries(t.modelUsage || {});
      for (const [model, u] of models.length ? models : [[t.primaryModelId, t]]) {
        const cached = u.cachedReadTokens || 0;
        add(st, t.endedAt || d.updatedAt, 'cli', model, cwd, (u.inputTokens || 0) - cached, cached, u.outputTokens || 0);
      }
    }
    state.files[key] = st;
  }
  // Grok writes its plan limit to its own log whenever it checks it.
  const log = path.join(DIRS.grok, 'logs', 'unified.jsonl');
  try {
    const size = fs.statSync(log).size;
    if (size < (state.grokLogOffset || 0)) state.grokLogOffset = 0;
    state.grokLogOffset = readLines(log, state.grokLogOffset || 0, line => {
      if (!line.includes('billing: fetched credits config')) return;
      const d = parse(line);
      const c = d && d.ctx && d.ctx.config;
      if (!c || !c.currentPeriod) return;
      if (/WEEKLY/.test(c.currentPeriod.type || '')) addPeak(state, 'grok', Date.parse(c.currentPeriod.end), c.creditUsagePercent ?? 0);
      state.grokLimits = {
        at: d.ts, plan: d.ctx.subscriptionTier, percent: c.creditUsagePercent ?? 0,
        end: c.currentPeriod.end, weekly: /WEEKLY/.test(c.currentPeriod.type || ''),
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
  try { Object.assign(saved, await run(), { at: new Date().toISOString(), error: undefined }); }
  catch (e) { saved.error = e.message; }
  writeJson(file, saved);
  return saved;
}

function runClaude(bin, args) {
  return new Promise((resolve, reject) => {
    const child = execFile(...launch(bin, args, { cwd: DIRS.data, env: { ...process.env, QUOTABOO_CHECK: '1' }, timeout: 45e3, maxBuffer: 4 << 20 }), (err, stdout) => {
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error(`claude ${args[0] === 'auth' ? 'auth status' : '/usage'} failed`)); }
    });
    child.stdin.end();
  });
}

// Claude Code's own /usage command. It makes no model call, so it uses no tokens.
async function checkClaude() {
  const bin = findBin('claude');
  if (!bin) throw new Error('claude command not found');
  const [usage, auth] = await Promise.all([
    runClaude(bin, ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--safe-mode', '--strict-mcp-config']),
    runClaude(bin, ['auth', 'status']).catch(() => ({})),
  ]);
  const limits = parseClaudeUsage(usage.result || '');
  if (!limits.length) throw new Error('claude /usage returned no limits');
  return { limits, plan: auth.subscriptionType };
}

// Asks Codex's local app server, the same way its editor extension does. It starts no session and
// uses no tokens. Only the read call is used; the one that spends a reset credit never is.
function checkCodex() {
  const bin = findBin('codex');
  if (!bin) return Promise.reject(new Error('codex command not found'));
  return new Promise((resolve, reject) => {
    const child = spawn(...launch(bin, ['app-server'], { cwd: DIRS.data, stdio: ['pipe', 'pipe', 'ignore'] }));
    const finish = (fn, value) => { clearTimeout(timer); child.kill(); fn(value); };
    const timer = setTimeout(() => finish(reject, new Error('codex did not answer')), 30e3);
    const send = o => child.stdin.write(JSON.stringify(o) + '\n');
    child.on('error', e => finish(reject, e));
    child.on('exit', () => finish(reject, new Error('codex closed early')));
    child.stdin.on('error', () => {});
    readline.createInterface({ input: child.stdout }).on('line', line => {
      const d = parse(line);
      if (!d || d.id !== 1) return;
      if (d.result) finish(resolve, parseCodexLimits(d.result));
      else finish(reject, new Error('codex could not read limits'));
    });
    send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'quotaboo', version: APP } } });
    send({ method: 'initialized' });
    send({ id: 1, method: 'account/rateLimits/read' });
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
  return { label: w.name ? `${w.name} ${label}` : label, percent: w.used_percent, minutes: w.window_minutes, resetsAt, expired, idle };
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
  const label = session ? 'Session (5h)' : l.label.replace(/^week/, 'Week').replace(' (all models)', '');
  const resetsAt = parseResetText(l.resetText, Date.parse(at));
  return { label, percent: l.percent, minutes: session ? 300 : 10080, resetsAt, resetText: l.resetText, expired: resetsAt !== null && resetsAt < Date.now() };
}

// Remembers each limit between checks, to notice a new window or a reset part-way through one.
function track(history, key, l, at) {
  let h = history[key];
  if (!h || Math.abs(h.resetsAt - l.resetsAt) > 10 * 60e3) h = history[key] = { resetsAt: l.resetsAt, from: 0, base: 0, last: l.percent, at };
  else if (at > h.at) {
    if (l.percent < h.last - 4) Object.assign(h, { from: at, base: l.percent });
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

function codexExtras(c) {
  const out = [];
  if (c.credits) out.push({ label: 'Credits', value: c.credits.unlimited ? 'unlimited' : c.credits.hasCredits ? String(c.credits.balance) : 'none', none: !c.credits.unlimited && !c.credits.hasCredits });
  if (c.resets) {
    const until = c.resets.expires[0];
    out.push({ label: 'Free resets', value: c.resets.count ? `${c.resets.count} available${until ? `, use by ${day(until)}` : ''}` : 'none', good: c.resets.count > 0, none: !c.resets.count,
      ...(c.resets.count && until ? { expiresAt: until, key: `codex-reset-${until}` } : {}) });
  }
  return out;
}

// Limited-time offers come from the notices Claude Code downloads. They are matched by shape, since
// their internal names change. Claude Code doesn't say locally whether a reset was already used.
function claudeOffers(config, now = Date.now()) {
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
        expiresAt: by, key: `claude-reset-${by}`, canDismiss: true, hint: 'Claude app, Settings > Usage.' });
    }
  }
  return out;
}

// Claude Code caches its account usage response, which includes credits, in its own config file.
function claudeExtras() {
  const file = process.env.CLAUDE_CONFIG_DIR ? path.join(DIRS.claude, '.claude.json') : path.join(HOME, '.claude.json');
  const config = readJson(file, {});
  const offers = claudeOffers(config);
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

// The end of the paid period is a plain field inside Codex's login file. Nothing else is kept from it.
function codexPlanEnd() {
  try {
    const jwt = readJson(path.join(DIRS.codex, 'auth.json'), null).tokens.id_token;
    const claims = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
    return claims['https://api.openai.com/auth'].chatgpt_subscription_active_until || null;
  } catch { return null; }
}

const limitName = l => (l.label === 'Session (5h)' ? '5-hour limit' : l.label === 'Week' ? 'Weekly limit' : l.label);
const windowLabel = min => min === 300 ? 'Session (5h)' : min === 10080 ? 'Week'
  : min % 1440 === 0 ? `${min / 1440} days` : `${Math.round(min / 60)}h`;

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
function notifyOnce(id, title, body, urgency = 'critical') {
  const mark = path.join(markDir(), id);
  fs.mkdirSync(markDir(), { recursive: true, mode: 0o700 });
  try { fs.closeSync(fs.openSync(mark, 'wx')); } catch { return; } // already sent
  // The logo sits in media/ for VS Code and beside this file for the desktop add-ons.
  const logo = () => [path.join(__dirname, 'media', 'logo.png'), path.join(__dirname, 'icon.png')].find(f => fs.existsSync(f)) || 'appointment-soon';
  notify(title, body, { urgency, logo: logo() }, err => {
    if (err) fs.rmSync(mark, { force: true }); // try again next time
  });
}

function remind(name, x) {
  const hours = dueReminder(x.expiresAt);
  if (!hours || !settings.resetReminders) return;
  const left = Math.max(1, Math.round((x.expiresAt - Date.now()) / 3600e3));
  notifyOnce(`${x.key}-${hours}h`, `${name}: use your free reset`,
    `Expires ${dayTime(x.expiresAt)} (${left} hour${left === 1 ? '' : 's'} left).${x.hint ? ` Open the ${x.hint}` : ''}`);
}

function alertLimit(id, t, l, h, tools) {
  const level = dueAlert(l.percent);
  if (!level || !settings.limits) return;
  const reset = t.extras.find(x => x.expiresAt);
  const other = level === settings.urgentAt && settings.switch ? insights.switchTo(tools, id, settings.urgentAt) : null;
  const slug = l.label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  notifyOnce(`limit-${id}-${slug}-${h.resetsAt}-${h.from}-${level}`, `${t.name}: ${Math.round(l.percent)}% of ${limitName(l).toLowerCase()} used`,
    `Resets ${dayTime(l.resetsAt)}.${reset ? ` Free reset available until ${dayTime(reset.expiresAt)}.` : ''}${other ? ` ${other.name} has ${other.left}% left.` : ''}`);
}

function cleanMarks() {
  let names = [];
  try { names = fs.readdirSync(markDir()); } catch { return; }
  for (const n of names) {
    const f = path.join(markDir(), n);
    try { if (Date.now() - fs.statSync(f).mtimeMs > 60 * 864e5) fs.rmSync(f); } catch { /* another window got it */ }
  }
}

// Tells you when a limit you had used up is available again.
function announceBack(id, t, history) {
  if (!settings.limits) return;
  const now = Date.now();
  for (const [key, h] of Object.entries(history)) {
    if (!key.startsWith(`${id}:`) || !(h.last >= 95) || now < h.resetsAt || now - h.resetsAt > 12 * 3600e3) continue;
    const label = key.slice(id.length + 1);
    if (t.limits.some(l => l.label !== label && !l.expired && l.percent >= 100)) continue; // still blocked by another limit
    notifyOnce(`back-${id}-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${h.resetsAt}`, `${t.name}: ${limitName({ label }).toLowerCase()} has reset`, 'Ready to use.');
  }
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
  if (now && settings.resetReminders) notifyOnce(`${x.key}-worth`, 'Claude: good time for your free reset', `${Math.round(week.percent)}% of your weekly limit used. Open the ${x.hint}`);
}

// What is left for each tool, always comparing the same kind of limit: 5-hour with 5-hour, week with week.
function whatIsLeft(tools) {
  const list = Object.entries(tools).filter(([, t]) => t.installed && !t.dormant);
  const lines = [['Session (5h)', '5-hour left'], ['Week', 'Weekly left']].map(([limit, label]) => {
    const items = list.map(([id, t]) => ({ id, name: t.name, limit: t.limits.find(l => l.label === limit && !l.expired) }))
      .filter(x => x.limit).map(x => ({ id: x.id, name: x.name, left: Math.max(0, Math.round(100 - x.limit.percent)) })).sort((a, b) => b.left - a.left);
    return { label, items, text: items.map(x => `${x.name} ${x.left}%`).join(' · ') };
  }).filter(l => l.items.length > 1);
  if (!lines.length) return null;
  const blocked = list.flatMap(([, t]) => t.limits.filter(l => !l.expired && l.percent >= 100).slice(-1).map(l => `${t.name} is at its limit until ${l.resetLabel}`));
  return { lines, note: blocked.join('. ') || null };
}

// Long chats use up limits fastest, because the whole chat is read again for every reply.
function markLongChats(sessions) {
  for (const s of sessions) {
    s.long = s.context >= settings.longChatAt * 1e3 || Boolean(s.contextMax && s.context / s.contextMax >= 0.8);
    if (!s.long || !settings.longChat || !(s.busy || Date.now() - s.last < ACTIVE_MS)) continue;
    notifyOnce(`chat-${s.tool}-${s.id}`, `Long chat: ${shortCount(s.context)} tokens`, `${s.name} (${s.folder}). Type /compact or start a new chat.`, 'normal');
  }
}

// A reminder on the last day when a good part of the week would go to waste.
function remindUnused(id, t, l) {
  const left = Math.round(100 - l.percent);
  if (l.label !== 'Week' || left < settings.unusedLeft || l.resetsAt - Date.now() > 24 * 3600e3 || !settings.unused) return;
  notifyOnce(`unused-${id}-${l.resetsAt}`, `${t.name}: ${left}% of weekly limit unused`, `It resets ${dayTime(l.resetsAt)}.`, 'normal');
}

// Public status pages, so a limit isn't mistaken for an outage. Nothing about you is sent.
const STATUS_URL = { claude: 'https://status.claude.com/api/v2/summary.json', codex: 'https://status.openai.com/api/v2/summary.json' };
async function checkServices(ids) {
  if (!settings.status || process.env.QUOTABOO_OFFLINE) return {};
  const file = path.join(DIRS.data, 'service-status.json');
  const saved = readJson(file, {});
  // A check that failed or was cut short is repeated after a minute.
  if (Date.now() - (saved.tried || 0) >= (saved.answered ? LIMIT_TTL : 60e3)) {
    Object.assign(saved, { tried: Date.now(), answered: false });
    writeJson(file, saved); // other windows wait for the next round
    await Promise.all(ids.filter(id => STATUS_URL[id]).map(async id => {
      try {
        const r = await fetch(STATUS_URL[id], { signal: AbortSignal.timeout(8e3) });
        const now = insights.serviceState(id, await r.json());
        if (!now) return;
        const was = saved[id];
        saved[id] = { ...now, at: Date.now(), since: was && was.state === now.state ? was.since : Date.now(), wasDown: Boolean(was && was.down) };
        saved.answered = true;
      } catch { /* offline, or the page itself is down */ }
    }));
    writeJson(file, saved);
  }
  // An old answer says nothing about now.
  return Object.fromEntries(ids.filter(id => saved[id] && Date.now() - saved[id].at < 30 * 60e3).map(id => [id, saved[id]]));
}
function alertService(id, t) {
  const s = t.service;
  if (!s || t.dormant) return;
  if (s.down) notifyOnce(`service-${id}-${s.since}`, `${t.name} is ${s.text}`, "You'll be notified when it's back.", 'normal');
  else if (s.ok && s.wasDown && Date.now() - s.since < 3600e3) notifyOnce(`service-${id}-${s.since}`, `${t.name} is working again`, 'Service is back to normal.', 'normal');
}

// Weekly limits chosen for single folders. Only Claude Code can stop at one, through its prompt hook.
function applyFolderLimits(folders, t, state) {
  const week = t.limits.find(l => l.label === 'Week' && !l.expired && l.from);
  if (!week) return;
  const cache = new Map();
  const shares = insights.folderShares(state.files, 'claude', week.from, week.percent - week.base, f => projectOf(f, cache));
  for (const f of folders) {
    f.weekShare = Math.round((shares[f.path] || 0) * 10) / 10;
    const limit = (config.projects || {})[f.path];
    if (!limit) continue;
    f.limit = { percent: limit.percent, stop: Boolean(limit.stop), reached: f.weekShare >= limit.percent };
    if (f.limit.reached) notifyOnce(`folder-${crypto.createHash('sha1').update(f.path).digest('hex').slice(0, 10)}-${limit.percent}-${week.from}`, `${f.name} reached its folder limit`,
      `${Math.round(f.weekShare)}% used, limit ${limit.percent}%.${limit.stop ? ' New prompts are blocked.' : ''}`);
  }
}

// Draws Buddy for the widget and panel, which load pictures from files.
function drawBuddy(tools) {
  const live = Object.entries(tools).filter(([, t]) => t.installed && !t.dormant);
  const make = list => { const m = insights.mood(list, settings.warnAt); return { ...m, svg: insights.buddySvg(m) }; };
  const out = { all: make(live.map(([, t]) => t)) };
  for (const [id, t] of live) out[id] = make([t]);
  const dir = path.join(DIRS.data, 'buddy');
  const file = path.join(dir, `${crypto.createHash('sha1').update(out.all.svg).digest('hex').slice(0, 12)}.svg`);
  if (!fs.existsSync(file)) {
    // The name changes with the picture, because the desktop caches pictures by name.
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const old = fs.readdirSync(dir).map(n => path.join(dir, n)).filter(f => { try { return Date.now() - fs.statSync(f).mtimeMs > 864e5; } catch { return false; } });
    for (const f of old) fs.rmSync(f, { force: true });
    fs.writeFileSync(file, out.all.svg, { mode: 0o600 });
  }
  out.all.file = file;
  return out;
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
    `${change === null ? '' : `${Math.abs(change)}% ${change < 0 ? 'less' : 'more'} than the previous week. `}Top folders: ${top.map(f => `${f.name} (${shortCount(f.n)})`).join(', ')}.`);
}

function codexNames() {
  const names = {};
  try { for (const l of fs.readFileSync(path.join(DIRS.codex, 'session_index.jsonl'), 'utf8').split('\n')) { const d = l && parse(l); if (d) names[d.id] = d.thread_name; } } catch { /* unnamed */ }
  return names;
}
// Chat id -> name, for chats that may be closed.
function chatNames(state = readJson(path.join(DIRS.data, STATE), { files: {} })) {
  const names = codexNames();
  for (const [k, st] of Object.entries(state.files)) if (st.name) names[insights.chatOf(k)] = st.name;
  for (const f of walk(path.join(DIRS.claude, 'sessions'), n => /^\d+\.json$/.test(n))) { const s = readJson(f, {}); if (s.name) names[s.sessionId] = s.name; }
  for (const f of walk(path.join(DIRS.grok, 'sessions'), n => n === 'summary.json')) { const d = readJson(f, {}); const s = d.generated_title || d.session_summary; if (s) names[path.basename(path.dirname(f))] = String(s).slice(0, 120); }
  return names;
}

// The chats that took the largest part of this week's limit, and each open chat's own part.
function costs(tools, sessions, state) {
  const names = chatNames(state);
  const cache = new Map();
  const out = {};
  for (const [id, t] of Object.entries(tools)) {
    const week = t.limits.find(l => l.label === 'Week' && !l.expired && l.from);
    if (!week) continue;
    const list = insights.chatShares(state.files, id, week.from, week.percent - week.base);
    for (const s of sessions) if (s.tool === id) s.share = (list.find(c => c.id === s.id) || { share: 0 }).share;
    out[id] = list.filter(c => c.share > 0).slice(0, 10).map(c => ({ id: c.id, share: c.share, name: c.id === 'subagents' ? 'Subagents of all chats' : names[c.id] || 'Unnamed chat', folder: c.id === 'subagents' ? '' : path.basename(projectOf(c.folder || HOME, cache)), last: c.last ? dayTime(c.last) : '', open: sessions.some(s => s.id === c.id) }));
  }
  return out;
}

const NAMES = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity' };
// One saving tip a week, from Tuesday 10 am, so it doesn't arrive together with Monday's summary.
function weeklyTip(tips, now = new Date()) {
  const weekday = (now.getDay() + 6) % 7;
  if (!settings.coach || !tips.length || !weekday || (weekday === 1 && now.getHours() < 10)) return;
  const [t] = tips;
  notifyOnce(`coach-${dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - weekday, 12))}`, `Saving tip: ${t.title.toLowerCase()}`, `${t.text}${t.save ? ` Saves about ${t.save}%.` : ''}`, 'normal');
}

// Whether the tools' own settings already hold QuotaBoo's hooks, for the setup page.
function hooked(id) {
  const ours = JSON.stringify(path.join(DIRS.data, 'claude-code')).slice(1, -1);
  try { const t = fs.readFileSync(path.join(DIRS[id], { claude: 'settings.json', codex: 'hooks.json', grok: 'hooks/quotaboo.json', antigravity: 'config/hooks.json' }[id]), 'utf8'); return t.includes(ours) || t.includes(path.join(DIRS.data, 'claude-code').split(path.sep).join('/')); } catch { return false; }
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
  const push = (id, tool, name, cwd, busy, last, st, pid) => out.push({
    id, tool, pid, name: name || 'Untitled', folder: path.basename(projectOf(cwd || HOME, cache)), path: cwd, busy: Boolean(busy), last: last || 0, lastLabel: last ? dayTime(last) : '',
    context: (st && st.ctx) || 0, contextMax: (st && st.ctxMax) || 0,
  });
  const find = (tool, end) => { const k = Object.keys(state.files).find(x => x.startsWith(`${tool}:`) && x.endsWith(end)); return k && state.files[k]; };
  const latest = st => Math.max(0, ...Object.values((st && st.last) || {}));

  const dir = path.join(DIRS.claude, 'sessions');
  for (const f of walk(dir, n => /^\d+\.json$/.test(n))) {
    const s = readJson(f, null);
    if (!s || !alive(s.pid, s.procStart)) continue;
    const st = find('claude', `/${s.sessionId}.jsonl`);
    push(s.sessionId, 'claude', s.name, s.cwd, s.status === 'busy', latest(st) || s.updatedAt, st, s.pid);
  }

  // Codex keeps a lock on every session it has open. Only Linux shows those, so elsewhere recent use has to do.
  let held = new Set();
  try { held = new Set(fs.readFileSync('/proc/locks', 'utf8').split('\n').map(l => (l.trim().split(/\s+/)[5] || '').split(':')[2])); } catch { /* not Linux */ }
  const locks = walk(path.join(DIRS.codex, 'thread-writer-locks'), n => /^[0-9a-f].*\.lock$/.test(n)).filter(f => { try { return held.has(String(fs.statSync(f).ino)); } catch { return false; } });
  const open = process.platform === 'linux' ? locks.map(f => path.basename(f, '.lock'))
    : Object.entries(state.files).filter(([k, st]) => k.startsWith('codex:') && !st.sub && Date.now() - latest(st) < 30 * 60e3).map(([k]) => insights.chatOf(k));
  if (open.length) {
    const names = codexNames();
    for (const id of open) {
      const st = find('codex', `${id}.jsonl`);
      if (!st || st.sub) continue;
      push(id, 'codex', names[id], st.cwd, st.busy && Date.now() - latest(st) < ACTIVE_MS, latest(st), st);
    }
  }

  const grok = readJson(path.join(DIRS.grok, 'active_sessions.json'), []);
  for (const s of Array.isArray(grok) ? grok : []) {
    if (!alive(s.pid, s.pid_start)) continue;
    const st = find('grok', s.session_id);
    // Grok keeps a chat's title and size in its folder.
    const summary = walk(path.join(DIRS.grok, 'sessions'), n => n === 'summary.json').find(f => path.basename(path.dirname(f)) === s.session_id);
    const about = summary ? readJson(summary, {}) : {};
    const size = summary ? readJson(path.join(path.dirname(summary), 'signals.json'), {}) : {};
    const seen = summary ? lastEvent(path.join(path.dirname(summary), 'events.jsonl')) : null;
    const busy = Boolean(seen) && !/^turn_ended$/.test(seen.type) && Date.now() - Date.parse(seen.ts) < ACTIVE_MS;
    push(s.session_id, 'grok', about.generated_title || about.session_summary, s.cwd, busy, latest(st) || Date.parse(s.opened_at),
      { ctx: size.contextTokensUsed, ctxMax: size.contextWindowTokens }, s.pid);
  }

  // Antigravity opens its latest chats again by itself, so one that hasn't been used for a day is left out.
  for (const c of antigravity.transcripts()) {
    const st = state.files[`antigravity:${c.id}`];
    const age = st ? Date.now() - latest(st) : Infinity;
    if (!st || st.sub || age > 864e5 || !(process.platform === 'linux' ? antigravity.held(c.root, c.id) : age < 30 * 60e3)) continue;
    push(c.id, 'antigravity', st.name, st.cwd, (gemini[c.id] || {}).busy && age < ACTIVE_MS, latest(st), st);
  }
  return out.sort((a, b) => b.busy - a.busy || b.last - a.last);
}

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
function finish(tools, state) {
  const file = path.join(DIRS.data, 'limit-history.json');
  const history = readJson(file, {});
  for (const t of Object.values(tools)) for (const l of t.limits) l.name = limitName(l), l.short = l.label === 'Session (5h)' ? '5h' : l.label === 'Week' ? 'wk' : null;
  for (const [id, t] of Object.entries(tools)) {
    t.extras = t.extras.filter(x => !x.key || !isDismissed(x.key));
    for (const x of t.extras) if (x.key) remind(t.name, x);
    const at = Date.parse(t.limitsAt);
    // How serious each limit is. Every display uses this, so they always agree.
    for (const l of t.limits) l.level = l.expired ? null : l.percent >= settings.urgentAt ? 'urgent' : l.percent >= settings.warnAt ? 'high' : null;
    announceBack(id, t, history);
    for (const l of t.limits) {
      l.resetLabel = l.resetsAt ? dayTime(l.resetsAt) : l.resetText || null;
      l.resetShort = l.resetsAt ? shortTime(l.resetsAt) : l.resetLabel;
      if (l.expired || l.idle || !l.resetsAt || !l.minutes) continue;
      const key = `${id}:${l.label}`;
      const before = history[key] && { ...history[key] };
      const h = track(history, key, l, at);
      l.forecast = forecast(l, at, h);
      if (l.label === 'Week') {
        Object.assign(l, { from: Math.max(l.resetsAt - l.minutes * 60e3, h.from), base: h.base, budget: insights.dailyBudget(l, h, Date.now(), settings[`budget${t.name}`]) });
        if (l.budget && l.budget.over && settings.budget) notifyOnce(`budget-${id}-${h.day.midnight}`, `${t.name}: daily budget reached`, `${l.budget.used}% used today, budget ${l.budget.budget}%.`, 'normal');
        // A new week, or a free reset during one, is worth celebrating.
        if (before && (h.resetsAt - before.resetsAt > 3 * 864e5 || (h.from && h.from !== before.from))) history.party = { key: `${id}-${h.resetsAt}-${h.from}`, name: t.name, at: Date.now() };
        remindUnused(id, t, l);
      }
      alertLimit(id, t, l, h, tools);
      if (l.label === 'Week') addPeak(history, id, l.resetsAt, l.percent);
    }
    if (id === 'claude') adviseReset(t);
    if (t.limitsAt) t.limitsAtLabel = dayTime(at);
    if (t.planEnds) {
      const end = Date.parse(t.planEnds);
      t.planEndsLabel = `${day(end)} ${new Date(end).getFullYear()}`;
      t.planDaysLeft = Math.ceil((end - Date.now()) / 864e5);
    }
    for (const d of t.daily) d.label = day(Date.parse(`${d.date}T12:00:00`));
    // Nothing used for 30 days and no current limit: hidden until it is used again.
    // Antigravity always reports limits, also when it is only installed.
    t.dormant = !(t.d30.input + t.d30.cached + t.d30.output) && (id === 'antigravity' || !t.limits.some(l => !l.expired));
  }
  writeJson(file, history);
  cleanMarks();
  return { limitWeeks: limitWeeks(tools, state.peaks || {}, history.peaks || {}), party: history.party && Date.now() - history.party.at < 864e5 ? history.party : null };
}

async function collect({ force = false } = {}) {
  config = readJson(CONFIG, {});
  settings = readSettings(config);
  const stateFile = path.join(DIRS.data, STATE);
  let state = readJson(stateFile, null);
  if (!state || state.version !== VERSION) state = null;
  // Older versions kept less detail. Logs are read again; totals from logs deleted since then are carried over.
  const old = state ? null : ['state-5.json', 'state-4.json', 'state-3.json', 'state-2.json', 'state.json'].map(f => readJson(path.join(DIRS.data, f), null)).find(Boolean);
  state = state || { version: VERSION, files: {} };
  const claudePending = fs.existsSync(DIRS.claude) ? cachedCheck('claude', force, checkClaude) : null;
  const servicesPending = checkServices(['claude', 'codex'].filter(id => fs.existsSync(DIRS[id])));
  const codexPending = fs.existsSync(DIRS.codex) ? cachedCheck('codex', force, checkCodex) : null;

  const geminiPending = antigravity.installed() ? cachedCheck('antigravity', force, checkAntigravity) : null;

  const isJsonl = n => n.endsWith('.jsonl');
  const claudeRoot = path.join(DIRS.claude, 'projects');
  scanLogs(state, 'claude', walk(claudeRoot, isJsonl), f => path.relative(claudeRoot, f).split(path.sep).join('/'), claudeLine);
  const codexFiles = ['sessions', 'archived_sessions'].flatMap(d => walk(path.join(DIRS.codex, d), isJsonl));
  scanLogs(state, 'codex', codexFiles, f => path.basename(f), codexLine);
  scanGrok(state);
  const gemini = scanAntigravity(state);
  if (old && old.files) {
    for (const [k, st] of Object.entries(old.files)) if (!state.files[k]) state.files[k] = st;
    for (const k of ['codexLimits', 'grokLimits']) if (!state[k] && old[k]) state[k] = old[k];
  }
  writeJson(stateFile, state);

  const tools = {};
  for (const [id, name] of [['claude', 'Claude'], ['codex', 'Codex'], ['grok', 'Grok'], ['antigravity', 'Antigravity']]) {
    tools[id] = { name, installed: id === 'antigravity' ? antigravity.installed() : fs.existsSync(DIRS[id]), bin: findBin(id) || null, limits: [], extras: [], ...summarize(state, id) };
  }
  if (claudePending) {
    const c = await claudePending;
    Object.assign(tools.claude, { limits: (c.limits || []).map(l => claudeWindow(l, c.at)), plan: c.plan, limitsAt: c.at, limitsError: c.error, extras: claudeExtras() });
  }
  const now = Date.now();
  if (codexPending) {
    const live = await codexPending;
    // While Codex is working its log can be newer than the last live check.
    const log = state.codexLimits;
    const c = log && (!live.at || log.at > live.at) ? log : live;
    if (c.windows) Object.assign(tools.codex, { plan: c.plan, limitsAt: c.at, limits: c.windows.map(w => codexWindow(w, c.at)) });
    Object.assign(tools.codex, { limitsError: live.error, extras: codexExtras(live), planEnds: codexPlanEnd() });
  }
  if (state.grokLimits) {
    const g = state.grokLimits;
    const resetsAt = Date.parse(g.end);
    Object.assign(tools.grok, { plan: g.plan, limitsAt: g.at, limits: [{ label: g.weekly ? 'Week' : 'Period', percent: g.percent, minutes: g.weekly ? 10080 : null, resetsAt, expired: resetsAt < now }] });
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
  const { limitWeeks, party } = finish(tools, state);
  const services = await servicesPending;
  const cache = new Map();
  const firstDay = dayOf(new Date().setDate(new Date().getDate() - 29));
  for (const [id, t] of Object.entries(tools)) {
    if (services[id]) t.service = services[id];
    alertService(id, t);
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
  applyFolderLimits(folders, tools.claude, state);
  weeklySummary(tools, folders);
  for (const t of Object.values(tools)) {
    t.room = t.limits.filter(l => l.short && !l.expired).map(l => `${Math.max(0, Math.round(100 - l.percent))}% of ${l.short === '5h' ? '5h' : 'week'} left`).join(', ');
  }
  const autoCompact = compacting.status();
  for (const [id, a] of Object.entries(autoCompact)) a.savings = id === 'grok' ? null : insights.savings(state.files, id, a.at === null ? null : a.since);
  const sessions = openSessions(state, gemini);
  markLongChats(sessions);
  const weeks = costs(tools, sessions, state);
  const tipList = insights.tips(state.files, { claude: tools.claude, codex: tools.codex }, autoCompact).filter(t => !(config.hiddenTips || []).includes(t.id));
  weeklyTip(tipList);
  for (const [id, t] of Object.entries(tools)) {
    t.fit = t.dormant ? null : insights.planFit(limitWeeks[id] || [], t.name);
    if (t.fit && t.fit.fit !== 'good' && settings.planCheck) notifyOnce(`plan-${id}-${dayOf(now).slice(0, 7)}`, 'Monthly plan check', t.fit.text, 'normal');
  }
  // Offered only for chats in use, so a limit reached hours ago doesn't come up again.
  const move = !settings.switch ? null : Object.keys(tools).map(id => insights.switchTo(tools, id, settings.urgentAt)).find(Boolean) || null;
  if (move) Object.assign(move, { key: `switch-${move.from}-${move.resetsAt}`, chats: sessions.filter(s => s.tool === move.from && (s.busy || now - s.last < 3600e3)).map(s => s.id) });
  const hooks = { claude: hooked('claude'), codex: hooked('codex'), grok: hooked('grok'), antigravity: hooked('antigravity') };
  const result = {
    app: APP, build: BUILD, hiddenTips: (config.hiddenTips || []).length, generatedAt: new Date().toISOString(), updatedLabel: dayTime(now), tools, folders, limitWeeks,
    left: whatIsLeft(tools), sessions, company: { claude: 'Anthropic', codex: 'OpenAI', grok: 'xAI', antigravity: 'Google' }, party: settings.party ? party : null, buddy: drawBuddy(tools),
    costs: weeks, tips: tipList, move, setup: { done: Boolean(config.setupDone || hooks.claude || hooks.codex || hooks.grok || hooks.antigravity), ...hooks },
    settings, storage: storage(Object.fromEntries(Object.entries(tools).map(([id, t]) => [id, t.bin])), force), autoCompact, folderLimits: Object.entries(config.projects || {}).map(([p, l]) => {
      const f = folders.find(x => x.path === p);
      return { path: p, name: path.basename(p), percent: l.percent, stop: Boolean(l.stop), used: f ? f.weekShare : 0 };
    }),
  };
  writeJson(path.join(DIRS.data, 'latest.json'), result);
  return result;
}

module.exports = { STATE, chatNames, alive, shortTime, DIRS, walk, readLines, findBin, readJson, collect, parseClaudeUsage, parseCodexLimits, codexWindow, codexExtras, claudeOffers, dueReminder, dueAlert, parseResetText, track, forecast, dayTime, projectOf, resetIsWorth, whatIsLeft, weeklySummary, toCsv };
if (require.main === module) {
  const has = f => process.argv.includes(f);
  const latest = has('--force') || has('--fresh') || has('--csv') ? null : readJson(path.join(DIRS.data, 'latest.json'), null);
  // The widget, panel icon and every VS Code window share one result, so the logs are read once a minute.
  const age = latest ? Date.now() - Date.parse(latest.generatedAt) : Infinity;
  (latest && latest.build === BUILD && age >= 0 && age < 45e3 ? Promise.resolve(latest) : collect({ force: has('--force') }))
    .then(r => process.stdout.write(has('--csv') ? toCsv(readJson(path.join(DIRS.data, STATE), { files: {} })) : JSON.stringify(r) + '\n'))
    .catch(e => { console.error(e.message); process.exitCode = 1; });
}
