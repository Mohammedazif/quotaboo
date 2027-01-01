#!/usr/bin/env node
'use strict';
// Writes notes from one chat so another tool or model can carry on. Everything comes from the chat's own
// log on this computer: no model is asked, so it costs nothing. The notes hold real chat text, so they are
// only written when asked for, only this user can read them, and they are deleted after a week.
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { execFile } = require('child_process');
const { readSettings } = require('./settings.js');
const { DIRS, walk, readLines, readJson, dayTime } = require('./collector.js');
const grokFiles = require('./grok.js');
const antigravity = require('./antigravity.js');
const accounts = require('./accounts.js');
const { aiOf } = accounts;
const { WIN, findBin, launch, ancestors, startOf, socketOf, quote, callOf, openTerminal } = require('./platform.js');
const { variable, VARIABLE } = require('./compact.js');

const DIR = path.join(DIRS.data, 'handoffs');
const SIZES = { short: 24e3, normal: 60e3, long: 90e3 }; // characters, about four to a token
// tool: everywhere the account, like "claude" or "claude-2". See accounts.js.
const TOOLS = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity' };
const known = tool => typeof tool === 'string' && Object.hasOwn(TOOLS, aiOf(tool)) && Boolean(accounts.find(tool));
const parse = l => { try { return JSON.parse(l.toString('utf8')); } catch { return null; } };

// Things that should never travel, in case one was pasted into the chat.
const SECRETS = [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, /\b(?:sk|pk|rk)[-_](?:[a-z]+[-_])*[A-Za-z0-9_-]{16,}/g, /\b(?:gh[opsur]_|github_pat_|glpat-|xox[abprs]-|xai-|hf_|npm_)[A-Za-z0-9_-]{12,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g, /\bAIza[0-9A-Za-z_-]{30,}/g, /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}/g, /\b(bearer\s+)[\w.~+/-]{16,}=*/gi, /((?:password|passwd|secret|api[-_ ]?key|private[-_ ]?key|(?:access|auth|refresh)[-_ ]?token)["']?\s*[:=]\s*["']?)[^\s"'`,;]{6,}/gi,
  // Settings such as DB_PASS=… and AWS_SECRET_ACCESS_KEY=…, but not a value that only names another one, like $DB_PASS.
  /\b((?:(?:[A-Z0-9]+_)*(?:TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)|(?:[A-Z0-9]+_)+(?:PASS|PWD|KEY))(?:_[A-Z0-9]+)*["']?\s*[:=]\s*["']?)(?![$<]|process\.|os\.)[^\s"'`,;]{6,}/g,
  /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@"'`]*:)[^\s/@"'`]+(?=@)/gi]; // postgres://user:password@host
// The first group of a pattern is its name, which stays.
const hide = s => SECRETS.reduce((t, r) => t.replace(r, (m, name) => `${typeof name === 'string' ? name : ''}[removed]`), s);

const clean = s => hide(String(s || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/<\/?pasted_content[^>]*>/g, '')).replace(/\n{3,}/g, '\n\n').trim();
// Keeps the start and the end of a long text.
function cut(s, max) {
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.6);
  return `${s.slice(0, head).trimEnd()}\n[… shortened …]\n${s.slice(s.length - (max - head)).trimStart()}`;
}
const textOf = c => (typeof c === 'string' ? c : (Array.isArray(c) ? c : []).map(b => (/^(text|input_text|output_text)$/i.test(b.type || '') ? b.text : /image/i.test(b.type || '') ? '[image]' : '')).filter(Boolean).join('\n'));

// One chat as { turns: [{ ask, reply, at }], files, summary, cwd, branch }. `reply` is the last thing said in a turn.
// For voice chat, also: complete, whether that is the whole answer. failed, the error that ended the turn, empty when you
// stopped it. tasks, what Claude started in the background and has no news from yet, with the time of each.
function reader() {
  const chat = { turns: [], files: new Map(), summary: '', cwd: '', branch: '', tasks: new Map() };
  let n = 0;
  return {
    chat,
    ask(text, at) {
      const t = clean(text);
      if (t.startsWith('[Request interrupted by user')) chat.failed = '';
      if (!t || /^(\[Request interrupted by user|\/continue-in\b|continue-in(\s+\S+){0,4}$)/.test(t)) return;
      chat.turns.push({ ask: t, reply: '', at });
      delete chat.complete;
      delete chat.failed;
    },
    say(text) { const t = clean(text); if (t && chat.turns.length) chat.turns[chat.turns.length - 1].reply = t; },
    file(f) { if (f) { chat.files.delete(f); chat.files.set(f, n++); } },
  };
}

function readClaude(file, r) {
  let id = null;
  let said = '';
  const ended = text => { for (const [, task] of text.matchAll(/<task-id>([\w-]+)<\/task-id>/g)) r.chat.tasks.delete(task); };
  readLines(file, r.offset, line => {
    const head = line.includes('"type":"user"') || line.includes('"type":"assistant"') || line.includes('"queued_command"');
    if (!head) return;
    const d = parse(line);
    if (!d || d.isSidechain) return;
    if (d.cwd) r.chat.cwd = r.chat.cwd || d.cwd;
    if (d.gitBranch && d.gitBranch !== 'HEAD') r.chat.branch = d.gitBranch;
    if (d.type === 'attachment') {
      const a = d.attachment || {};
      if (a.commandMode === 'task-notification') ended(textOf(a.prompt));
      if (a.type === 'queued_command' && a.commandMode === 'prompt' && (!a.origin || a.origin.kind === 'human')) r.ask(textOf(a.prompt), d.timestamp);
    } else if (d.type === 'user' && d.message) {
      const text = textOf(d.message.content);
      const made = d.toolUseResult;
      if (made?.backgroundTaskId || made?.status === 'async_launched') r.chat.tasks.set(made.backgroundTaskId || made.agentId, Date.parse(d.timestamp));
      if (/^\s*<task-notification>/.test(text)) { // Claude answers it by itself
        ended(text);
        r.chat.complete = false;
        delete r.chat.failed;
      }
      // Only the summary itself: the lines around it tell Claude to carry on without a word.
      if (d.isCompactSummary) r.chat.summary = clean(text.replace(/^[\s\S]*?\nSummary:\n/, '').replace(/\nIf you need specific details from before compaction[\s\S]*$/, ''));
      else if (!d.isMeta && !d.toolUseResult && (!d.origin || d.origin.kind === 'human') && !/^\s*<(command-|local-command|task-notification|bash-)/.test(text)) r.ask(text, d.timestamp);
    } else if (d.type === 'assistant' && d.message) {
      // A reply is logged in pieces that share an id.
      const reason = d.message.stop_reason;
      const usingTool = Array.isArray(d.message.content) && d.message.content.some(c => c?.type === 'tool_use');
      r.chat.complete = usingTool || reason === 'tool_use' ? false : reason === 'end_turn' ? true : undefined;
      if (d.isApiErrorMessage) r.chat.failed = clean(textOf(d.message.content)) || 'Error';
      else delete r.chat.failed;
      if (d.message.id !== id) { id = d.message.id; said = ''; }
      for (const b of Array.isArray(d.message.content) ? d.message.content : []) {
        if (b.type === 'text' && b.text.trim()) { said += (said ? '\n\n' : '') + b.text; r.say(said); }
        else if (b.type === 'tool_use' && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(b.name)) r.file(b.input && (b.input.file_path || b.input.notebook_path));
      }
    }
  });
}

function readCodex(file, r) {
  readLines(file, r.offset, line => {
    const head = line.subarray(0, 400);
    const wanted = head.includes('"item_completed"') && (head.includes('"UserMessage"') || head.includes('"AgentMessage"') || head.includes('"FileChange"'));
    const over = head.includes('"task_complete"') || head.includes('"turn_aborted"');
    if (!wanted && !over && !head.includes('"session_meta"') && !head.includes('"turn_context"')) return;
    const d = parse(line);
    const p = d && d.payload;
    if (!p) return;
    if (p.cwd) r.chat.cwd = r.chat.cwd || p.cwd;
    if (p.source && typeof p.source === 'object') r.chat.sub = true; // started by another chat
    if (p.git && p.git.branch) r.chat.branch = p.git.branch;
    if (p.type === 'turn_aborted') r.chat.failed = '';
    else if (p.type === 'task_complete') {
      if (p.error) r.chat.failed = clean(p.error.message) || 'Error';
      else r.chat.complete = true;
    }
    const it = p.item;
    if (!it) return;
    if (it.type === 'UserMessage') r.ask(textOf(it.content).split('## My request for Codex:').pop(), d.timestamp);
    else if (it.type === 'AgentMessage') {
      r.say(textOf(it.content));
      r.chat.complete = it.phase ? it.phase === 'final_answer' : undefined;
    }
    else if (it.type === 'FileChange') for (const f of Object.keys(it.changes || {})) r.file(f);
  });
}

// How the last turn of a Grok 1.x chat went. The chat itself doesn't say, but the list of events next to it does.
function grokTurn(file, r) {
  const events = path.join(path.dirname(file), 'events.jsonl');
  let last;
  try {
    const { size } = fs.statSync(events);
    readLines(events, Math.max(0, size - 65536), line => { if (line.includes('"turn_')) last = parse(line) || last; });
  } catch { return; }
  const at = Date.parse(last?.ts), answered = r.chat.turns.at(-1)?.reply;
  if (last?.type !== 'turn_ended' || Date.now() - at < 1500) r.chat.complete = false; // the answer can be written a moment later
  else if (last.outcome === 'completed') r.chat.complete = answered ? true : undefined; // otherwise the next turn is about to begin
  else if (answered || fs.statSync(file).mtimeMs - at < 2000) r.chat.failed = last.outcome === 'error' ? 'Look at the terminal for the reason.' : '';
}

function readGrok(file, r, tool) {
  r.chat.cwd = grokFiles.of(accounts.homeOf(tool) || DIRS.grok).about(grokFiles.idOf(file)).cwd;
  readLines(file, r.offset, line => {
    const d = parse(line);
    if (!d) return;
    if (d.type === 'turn_ended') {
      if (d.status === 'completed') r.chat.complete = true;
      else r.chat.failed = d.status === 'error' ? 'Look at the terminal for the reason.' : '';
    }
    // 2.x: { role, message }, with the calls among the texts.
    const said = d.message && Array.isArray(d.message.content) && d.message.content;
    if (said && d.role === 'user') {
      const t = textOf(said);
      const q = /<user_query>([\s\S]*?)<\/user_query>/.exec(t);
      if (q || !/^\s*<\w+/.test(t)) r.ask(q ? q[1] : t);
    } else if (said && d.role === 'assistant') {
      r.say(textOf(said));
      for (const c of said) if (c && c.type === 'tool_use' && /write|edit|replace|patch/i.test(c.name)) r.file(c.input && (c.input.path || c.input.file_path || c.input.target_file));
    } else if (d.type === 'user' && !d.synthetic_reason) {
      const t = textOf(d.content);
      const q = /<user_query>([\s\S]*?)<\/user_query>/.exec(t);
      if (q || !/^\s*<\w+/.test(t)) r.ask(q ? q[1] : t);
    } else if (d.type === 'assistant') {
      r.say(textOf(d.content));
      for (const c of d.tool_calls || []) {
        if (!/write|edit|replace|patch/i.test(c.name)) continue;
        const a = typeof c.arguments === 'string' ? parse(c.arguments) : c.arguments;
        r.file(a && (a.path || a.file_path || a.target_file));
      }
    }
  });
  if (path.basename(file) === 'chat_history.jsonl') grokTurn(file, r);
}

function readAntigravity(file, r) {
  r.chat.cwd = (antigravity.about()[antigravity.idOf(file)] || {}).cwd || '';
  readLines(file, r.offset, line => {
    const d = parse(line);
    if (!d) return;
    if (d.type === 'USER_INPUT') { const text = antigravity.asked(d.content); if (!antigravity.forQuotaBoo(text)) r.ask(text, d.created_at); }
    else if (d.type === 'ERROR_MESSAGE') r.chat.failed = clean(d.content) || 'Look at the terminal for the reason.';
    else if (d.type === 'PLANNER_RESPONSE') {
      r.say(d.content);
      r.chat.complete = !d.tool_calls?.length;
      delete r.chat.failed;
      for (const c of d.tool_calls || []) {
        if (!/write|edit|replace|create|delete/i.test(c.name)) continue;
        const f = (c.args || {}).Path || (c.args || {}).TargetFile; // written as JSON inside JSON
        if (typeof f === 'string') r.file(f.startsWith('"') ? parse(f) : f);
      }
    }
  });
}

function findLog(tool, id) {
  if (!/^[\w-]{8,}$/.test(id)) return null;
  const ai = aiOf(tool);
  const home = accounts.homeOf(tool);
  if (!home) return null; // the account was removed
  if (ai === 'claude') return walk(path.join(home, 'projects'), n => n === `${id}.jsonl`)[0];
  if (ai === 'codex') return ['sessions', 'archived_sessions'].flatMap(d => walk(path.join(home, d), n => n.endsWith(`${id}.jsonl`)))[0];
  if (ai === 'grok') return grokFiles.of(home).logs().get(id);
  if (tool === 'antigravity') return (antigravity.transcripts().find(c => c.id === id) || {}).file;
  return null;
}

function notes({ tool, name, log, chat, size, busy }) {
  const room = SIZES[size] || SIZES.normal;
  const { turns } = chat;
  const last = turns[turns.length - 1];
  const out = [`# Notes from an earlier ${TOOLS[aiOf(tool)]} chat`, '',
    ...[['Chat', name], ['Folder', chat.cwd], ['Git branch', chat.branch], ['Last request', last.at && dayTime(Date.parse(last.at))], ['Full log', log]].filter(([, v]) => v).map(([k, v]) => `- ${k}: ${v}`), '',
    `These notes are background, so the work can carry on in a new chat. The requests below were made in the earlier chat and most are finished: do not do them again. Files may have changed since, so check them before relying on anything here. Long messages were shortened.${log ? ' If something essential is missing, search the full log for it, but do not read all of it.' : ''}`, '',
    '## Where it stopped', '', '**Last request:**', '', cut(last.ask, room * 0.1), '',
    last.reply ? (busy ? '**Last message so far. The chat was still working on this:**' : '**Last reply:**') : '**There was no reply yet, so this request is still open.**', '', ...(last.reply ? [cut(last.reply, room * 0.2), ''] : [])];
  const length = a => a.join('\n').length;
  const files = [...chat.files].sort((a, b) => b[1] - a[1]).map(([f]) => f);
  const fileList = files.length ? ['## Files changed, latest first', '', ...files.slice(0, 40).map(f => `- ${f}`), ...(files.length > 40 ? [`- and ${files.length - 40} more`] : []), ''] : [];
  const summary = chat.summary ? ['## Summary the chat wrote of its earlier part', '', cut(chat.summary, room * 0.35), ''] : [];

  // Whole exchanges while they fit, then only the requests before them.
  let left = room - 300 - length(out) - length(fileList) - length(summary);
  const recent = [];
  let i = turns.length - 2;
  for (; i >= 0; i--) {
    const t = turns[i];
    const block = ['**You asked:**', '', cut(t.ask, 1500), '', ...(t.reply ? ['**It replied:**', '', cut(t.reply, 3000), ''] : [])];
    if (length(block) > left - room * 0.08) break;
    recent.unshift(...block);
    left -= length(block) + 1;
  }
  const earlier = [];
  for (; i >= 0; i--) {
    const l = `- ${cut(turns[i].ask.replace(/\s+/g, ' '), 260).replace(/\n/g, ' ')}`;
    if (l.length > left) { earlier.unshift(`- (${i + 1} older requests left out)`); break; }
    earlier.unshift(l);
    left -= l.length + 1;
  }
  return [...out, ...(recent.length ? ['## Before that', '', ...recent] : []), ...fileList, ...(earlier.length ? ['## Earlier requests, oldest first', '', ...earlier, ''] : []), ...summary].join('\n');
}

function readChat(tool, log, offset = 0) {
  const r = reader();
  r.offset = offset;
  ({ claude: readClaude, codex: readCodex, grok: readGrok, antigravity: readAntigravity })[aiOf(tool)](log, r, tool);
  return r.chat;
}
function writeNotes(file, { tool, name, log, chat, size, busy }) {
  const text = notes({ tool, name: clean(name).replace(/\s+/g, ' '), log, chat, size, busy });
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, text, { mode: 0o600 });
  return text;
}

function draft({ tool, id, name, size, busy }) {
  const log = known(tool) && findLog(tool, String(id));
  if (!log) throw new Error('The log of this chat was not found.');
  const r = { chat: readChat(tool, log) };
  if (!r.chat.turns.length) throw new Error('This chat has no messages yet.');
  const text = hide(notes({ tool, name: clean(name).replace(/\s+/g, ' '), log, chat: r.chat, size, busy }));
  return { text, cwd: r.chat.cwd, requests: r.chat.turns.length };
}

function writeDraft(tool, id, text) {
  if (!known(tool) || !text?.trim() || text.length > 500000) throw new Error('Use between 1 and 500,000 characters.');
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  for (const n of fs.readdirSync(DIR)) {
    if (!/^(claude|codex|grok|antigravity)-[\w-]+\.md$/.test(n)) continue;
    const f = path.join(DIR, n);
    try { if (Date.now() - fs.statSync(f).mtimeMs > 7 * 864e5) fs.rmSync(f); } catch { /* gone */ }
  }
  const file = path.join(DIR, `${tool}-${String(id).replace(/[^\w-]/g, '').slice(0, 13)}-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${require('crypto').randomBytes(5).toString('hex')}.md`);
  fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
  return { file, tokens: Math.ceil(text.length / 4) };
}

function handoff(source) {
  const { text, ...rest } = draft(source);
  return { ...rest, ...writeDraft(source.tool, source.id, text) };
}

// The models each tool offers on this computer. Names come from the tools, so new ones appear by themselves.
async function models(tool) {
  const ai = aiOf(tool);
  if (ai === 'claude') return { models: [['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'], ['fable', 'Fable']].map(([id, label]) => ({ id, label })) };
  if (ai === 'codex') {
    const list = readJson(path.join(accounts.homeOf(tool) || DIRS.codex, 'models_cache.json'), {}).models || [];
    return { models: list.filter(m => m.visibility === 'list').sort((a, b) => a.priority - b.priority).map(m => ({ id: m.slug, label: m.display_name || m.slug })) };
  }
  if (tool === 'antigravity') return antigravity.models();
  const bin = findBin('grok');
  if (ai !== 'grok' || !bin) return { models: [] };
  const text = await new Promise(resolve => { execFile(...launch(bin, ['models'], { env: accounts.envOf(tool), timeout: 15e3 }), (e, stdout, stderr) => resolve(`${stdout}\n${stderr}`)).stdin.end(); });
  return { signedOut: /not (authenticated|signed in|logged in)/i.test(text), models: [...text.matchAll(/^\s+[*-]\s+(\S+)/gm)].map(m => ({ id: m[1], label: m[1] })) };
}

// Antigravity takes its compacting size only from its environment.
function withSize(call) {
  const size = variable();
  return !size ? call : WIN ? `$env:${VARIABLE}='${size}'; ${call}` : `env ${VARIABLE}=${size} ${call}`;
}

const inAccount = (tool, call) => accounts.inAccount(tool, call, { WIN, quote });

// The command that opens the new chat. The question comes first, because --add-dir takes every word after it.
// from: the folder the earlier chat worked in, when the new one starts in another.
function command({ tool, bin, model, file, from }) {
  if (model && !/^[\w.:/[\]-]+$/.test(model)) throw new Error('Invalid model name.');
  const ask = `Read all of ${file}. It holds notes from my earlier chat.${from ? ` That chat worked in ${from}; this one works in the current folder.` : ''} Then tell me in a few lines where things stand and what is still open, and wait for my next message. Don't start any work yet.`;
  if (tool === 'antigravity') return [withSize(callOf(bin || 'agy')), '-i', quote(ask), ...(model ? ['--model', quote(model)] : []), '--add-dir', quote(path.dirname(file))].join(' ');
  const ai = aiOf(tool);
  return [inAccount(tool, callOf(bin || ai)), quote(ask), ...(model ? [ai === 'claude' ? '--model' : '-m', quote(model)] : []), ...(ai === 'codex' ? [] : ['--add-dir', quote(path.dirname(file))])].join(' ');
}

// Finds the model that was meant: its exact name, or a word that fits only one.
function findModel(list, word, to) {
  const w = String(word || '').trim().toLowerCase().replace(/\s+/g, '-');
  if (!w) return { id: '', label: '' };
  const exact = list.find(m => m.id.toLowerCase() === w || m.label.toLowerCase() === w);
  const fits = exact ? [exact] : list.filter(m => m.id.toLowerCase().includes(w));
  if (fits.length === 1) return fits[0];
  if (!fits.length && aiOf(to) === 'claude' && /^claude-[\w.[\]-]+$/.test(w)) return { id: w, label: w };
  throw new Error(fits.length ? `"${word}" fits more than one ${TOOLS[aiOf(to)]} model: ${fits.map(m => m.id).join(', ')}.` : `${TOOLS[aiOf(to)]} has no model called "${word}" here. It offers: ${list.map(m => m.id).join(', ')}.`);
}

// Each VS Code window with QuotaBoo listens here. The one this chat runs in opens the new chat beside it.
// The answer is false, or true, or the window's name if it gave one.
const WINDOWS = path.join(DIRS.data, 'windows');
function askWindow(sock, request) {
  return new Promise(resolve => {
    let answer = '';
    const c = net.connect(socketOf(sock), () => c.write(`${JSON.stringify(request)}\n`));
    c.setTimeout(2000, () => c.destroy());
    c.on('data', d => { answer += d; }).on('close', () => resolve(/^opened\b/.test(answer) && (answer.slice(7).trim() || true)))
      .on('error', e => { if (e.code === 'ECONNREFUSED' || (e.code === 'ENOENT' && socketOf(sock) !== sock)) fs.rmSync(sock, { force: true }); });
  });
}
async function openInWindow(request) {
  const socks = fs.existsSync(WINDOWS) ? fs.readdirSync(WINDOWS).filter(n => n.endsWith('.sock')) : [];
  for (const n of socks) { const answer = await askWindow(path.join(WINDOWS, n), request); if (answer) return answer; } // one at a time, so only one opens it
  return false;
}

// Codex chats run in a shared background program, which doesn't say in which terminal a chat is. How Codex was started there
// does: with the chat's id, or moments before the chat began, which its id tells. When none fits, it can be any in the folder.
const CHAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const beganAt = id => (/^[0-9a-f]{8}-[0-9a-f]{4}-7/i.test(id) ? parseInt(id.slice(0, 8) + id.slice(9, 13), 16) : NaN);
// sure: whether these really show the chat.
function codexPrograms(cwd, id) {
  const all = [];
  for (const p of fs.existsSync('/proc') ? fs.readdirSync('/proc') : []) {
    try {
      if (!/^\d+$/.test(p) || fs.readFileSync(`/proc/${p}/comm`, 'utf8').trim() !== 'codex' || !fs.readlinkSync(`/proc/${p}/fd/0`).startsWith('/dev/pts/')) continue;
      const args = fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0');
      all.push({ pid: Number(p), folder: fs.readlinkSync(`/proc/${p}/cwd`), chat: args.includes('resume') ? args.find(a => CHAT.test(a)) : undefined,
        start: Date.now() - (os.uptime() - Number(startOf(p)) / 100) * 1000 });
    } catch { /* not ours, or gone */ }
  }
  const here = all.filter(p => p.folder === cwd);
  const after = p => beganAt(id) - p.start;
  const [fresh] = here.filter(p => !p.chat && after(p) > -2000 && after(p) < 60e3).sort((a, b) => Math.abs(after(a)) - Math.abs(after(b)));
  const found = [...all.filter(p => id && p.chat === id), ...(fresh ? [fresh] : [])]; // one chat can be on several screens
  return { pids: (found.length ? found : here).map(p => p.pid), sure: found.length > 0 || !here.length || (here.length === 1 && !here[0].chat) };
}
const codexTerminals = (cwd, id) => codexPrograms(cwd, id).pids.flatMap(p => ancestors(p));

// Everything in one step, for the panel icon and for /continue-in: notes, then the new chat.
async function start({ tool, id, name, busy, cwd, to, model }) {
  const bin = known(to) && findBin(aiOf(to));
  if (!bin) throw new Error(`${known(to) ? TOOLS[aiOf(to)] : `"${to}"`} was not found on this computer.`);
  const offer = await models(to);
  if (offer.signedOut) throw new Error(`You are signed out of ${accounts.nameOf(to)}. ${accounts.accountsOf(aiOf(to)).length > 1 ? 'Sign in under Settings > Accounts in QuotaBoo' : `Run "${to === 'antigravity' ? 'agy' : to} login" in a terminal`}, then try again.`);
  const chosen = findModel(offer.models, model, to);
  const made = handoff({ tool, id, name, busy, size: readSettings(readJson(path.join(DIRS.data, 'config.json'), {})).notesSize });
  const folder = [cwd, made.cwd].find(d => d && fs.existsSync(d)) || os.homedir();
  const opened = await openInWindow({ pids: [...ancestors(), ...(aiOf(tool) === 'codex' ? codexTerminals(folder, id) : [])], to, model: chosen.id, file: made.file, cwd: folder, name });
  if (!opened) openTerminal(folder, command({ tool: to, bin, model: chosen.id, file: made.file }));
  require('./journal.js').link({ tool, id, name, cwd: folder }, to, made.file, chosen.id);
  return { ...made, text: `Continuing in ${accounts.nameOf(to)}${chosen.label ? ` (${chosen.label})` : ''} in a new ${opened ? 'VS Code terminal' : 'terminal window'}. This chat is kept.` };
}

// Types /compact into the terminal a chat runs in. Enter is left to the user, who may have something half-typed there.
async function compact({ pid, busy }) {
  if (busy) throw new Error('This chat is still running. Try again when it finishes.');
  if (!await openInWindow({ pids: ancestors(pid), compact: true })) throw new Error('Chat window not found. Type /compact in the chat.');
  return { text: 'Open the chat in VS Code and press Enter.' };
}

// The command that opens an old chat again.
// copy: carry on in a copy, which is what the tools offer for a chat from another account.
function resume({ tool, bin, id, copy, shared }) {
  if (!/^[\w-]{8,}$/.test(id)) throw new Error('This chat can\'t be opened from here.');
  if (tool === 'antigravity') {
    // The app, the extension and the command line each keep their own chats.
    const c = antigravity.transcripts().find(x => x.id === id);
    return [withSize(callOf(bin)), ...(c && c.root !== 'antigravity-cli' ? [`--app_data_dir=${c.root}`] : []), '--resume', quote(id)].join(' ');
  }
  const codex = aiOf(tool) === 'codex';
  // Keep previous replies in shared terminal history for phone scrolling.
  const inline = shared && (codex || aiOf(tool) === 'grok');
  return [inAccount(tool, callOf(bin)), ...(codex ? [copy ? 'fork' : 'resume'] : ['--resume']), quote(id), ...(copy && !codex ? ['--fork-session'] : []), ...(inline ? ['--no-alt-screen'] : [])].join(' ');
}

// A new, empty chat.
const newChat = (tool, bin) => (tool === 'antigravity' ? withSize(callOf(bin)) : inAccount(tool, callOf(bin)));

// The command of an AI's own sign-in. QuotaBoo doesn't see what is typed there.
const login = (tool, bin) => `${inAccount(tool, callOf(bin || (tool === 'antigravity' ? 'agy' : aiOf(tool))))} ${aiOf(tool) === 'claude' ? 'auth login' : 'login'}`;

module.exports = { draft, writeDraft, openInWindow, codexPrograms, codexTerminals, findLog, readChat, writeNotes, resume, compact, ancestors, handoff, models, command, hide, cut, notes, findModel, findBin, start, login, newChat, TOOLS, DIR, WINDOWS };
if (require.main === module) {
  const a = JSON.parse(process.argv[2] || '{}');
  Promise.resolve().then(() => (a.models ? models(a.models) : a.start ? start(a.start) : a.compact ? compact(a.compact) : a.draft ? draft(a.draft) : handoff(a))).then(r => process.stdout.write(JSON.stringify(r)), e => { console.error(e.message); process.exitCode = 1; });
}
