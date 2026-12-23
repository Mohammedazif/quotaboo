#!/usr/bin/env node
'use strict';
// Writes notes from one chat so another tool or model can carry on. Everything comes from the chat's own
// log on this computer: no model is asked, so it costs nothing. The notes hold real chat text, so they are
// only written when asked for, only this user can read them, and they are deleted after a week.
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { execFile, spawn } = require('child_process');
const { readSettings } = require('./settings.js');
const { DIRS, walk, readLines, findBin, readJson, dayTime } = require('./collector.js');

const DIR = path.join(DIRS.data, 'handoffs');
const SIZES = { short: 24e3, normal: 60e3, long: 90e3 }; // characters, about four to a token
const TOOLS = { claude: 'Claude', codex: 'Codex', grok: 'Grok' };
const parse = l => { try { return JSON.parse(l.toString('utf8')); } catch { return null; } };

// Things that should never travel, in case one was pasted into the chat.
const SECRETS = [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, /\b(sk|pk|rk)[-_](?:[a-z]+[-_])*[A-Za-z0-9_-]{16,}/g, /\b(gh[opsur]_|github_pat_|glpat-|xox[abprs]-|xai-|hf_|npm_)[A-Za-z0-9_-]{12,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g, /\bAIza[0-9A-Za-z_-]{30,}/g, /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}/g, /\b(bearer\s+)[\w.~+/-]{16,}=*/gi, /((?:password|passwd|secret|api[-_ ]?key|access[-_ ]?token)["']?\s*[:=]\s*["']?)[^\s"'`,;]{6,}/gi];
const hide = s => SECRETS.reduce((t, r) => t.replace(r, (m, a) => (/^(bearer|password|passwd|secret|api|access)/i.test(m) && typeof a === 'string' ? `${a}[removed]` : '[removed]')), s);

const clean = s => hide(String(s || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/<\/?pasted_content[^>]*>/g, '')).replace(/\n{3,}/g, '\n\n').trim();
// Keeps the start and the end of a long text.
function cut(s, max) {
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.6);
  return `${s.slice(0, head).trimEnd()}\n[… shortened …]\n${s.slice(s.length - (max - head)).trimStart()}`;
}
const textOf = c => (typeof c === 'string' ? c : (Array.isArray(c) ? c : []).map(b => (/^(text|input_text|output_text)$/i.test(b.type || '') ? b.text : /image/i.test(b.type || '') ? '[image]' : '')).filter(Boolean).join('\n'));

// One chat as { turns: [{ ask, reply, at }], files, summary, cwd, branch }. `reply` is the last thing said in a turn.
function reader() {
  const chat = { turns: [], files: new Map(), summary: '', cwd: '', branch: '' };
  let n = 0;
  return {
    chat,
    ask(text, at) {
      const t = clean(text);
      if (!t || /^(\[Request interrupted by user|\/continue-in\b|continue-in(\s+\S+){0,4}$)/.test(t)) return;
      chat.turns.push({ ask: t, reply: '', at });
    },
    say(text) { const t = clean(text); if (t && chat.turns.length) chat.turns[chat.turns.length - 1].reply = t; },
    file(f) { if (f) { chat.files.delete(f); chat.files.set(f, n++); } },
  };
}

function readClaude(file, r) {
  let id = null;
  let said = '';
  readLines(file, 0, line => {
    const head = line.includes('"type":"user"') || line.includes('"type":"assistant"') || line.includes('"queued_command"');
    if (!head) return;
    const d = parse(line);
    if (!d || d.isSidechain) return;
    if (d.cwd) r.chat.cwd = r.chat.cwd || d.cwd;
    if (d.gitBranch && d.gitBranch !== 'HEAD') r.chat.branch = d.gitBranch;
    if (d.type === 'attachment') {
      const a = d.attachment || {};
      if (a.type === 'queued_command' && a.commandMode === 'prompt' && (!a.origin || a.origin.kind === 'human')) r.ask(textOf(a.prompt), d.timestamp);
    } else if (d.type === 'user' && d.message) {
      const text = textOf(d.message.content);
      // Only the summary itself: the lines around it tell Claude to carry on without a word.
      if (d.isCompactSummary) r.chat.summary = clean(text.replace(/^[\s\S]*?\nSummary:\n/, '').replace(/\nIf you need specific details from before compaction[\s\S]*$/, ''));
      else if (!d.isMeta && !d.toolUseResult && (!d.origin || d.origin.kind === 'human') && !/^\s*<(command-|local-command|task-notification|bash-)/.test(text)) r.ask(text, d.timestamp);
    } else if (d.type === 'assistant' && d.message) {
      // A reply is logged in pieces that share an id.
      if (d.message.id !== id) { id = d.message.id; said = ''; }
      for (const b of Array.isArray(d.message.content) ? d.message.content : []) {
        if (b.type === 'text' && b.text.trim()) { said += (said ? '\n\n' : '') + b.text; r.say(said); }
        else if (b.type === 'tool_use' && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(b.name)) r.file(b.input && (b.input.file_path || b.input.notebook_path));
      }
    }
  });
}

function readCodex(file, r) {
  readLines(file, 0, line => {
    const head = line.subarray(0, 400);
    const wanted = head.includes('"item_completed"') && (head.includes('"UserMessage"') || head.includes('"AgentMessage"') || head.includes('"FileChange"'));
    if (!wanted && !head.includes('"session_meta"') && !head.includes('"turn_context"')) return;
    const d = parse(line);
    const p = d && d.payload;
    if (!p) return;
    if (p.cwd) r.chat.cwd = r.chat.cwd || p.cwd;
    if (p.git && p.git.branch) r.chat.branch = p.git.branch;
    const it = p.item;
    if (!it) return;
    if (it.type === 'UserMessage') r.ask(textOf(it.content).split('## My request for Codex:').pop(), d.timestamp);
    else if (it.type === 'AgentMessage') r.say(textOf(it.content));
    else if (it.type === 'FileChange') for (const f of Object.keys(it.changes || {})) r.file(f);
  });
}

function readGrok(file, r) {
  const { info } = readJson(path.join(path.dirname(file), 'summary.json'), {});
  r.chat.cwd = (info && info.cwd) || '';
  readLines(file, 0, line => {
    const d = parse(line);
    if (!d) return;
    if (d.type === 'user' && !d.synthetic_reason) {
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
}

function findLog(tool, id) {
  if (!/^[\w-]{8,}$/.test(id)) return null;
  if (tool === 'claude') return walk(path.join(DIRS.claude, 'projects'), n => n === `${id}.jsonl`)[0];
  if (tool === 'codex') return ['sessions', 'archived_sessions'].flatMap(d => walk(path.join(DIRS.codex, d), n => n.endsWith(`${id}.jsonl`)))[0];
  if (tool === 'grok') return walk(path.join(DIRS.grok, 'sessions'), n => n === 'chat_history.jsonl').find(f => path.basename(path.dirname(f)) === id);
  return null;
}

function notes({ tool, name, log, chat, size, busy }) {
  const room = SIZES[size] || SIZES.normal;
  const { turns } = chat;
  const last = turns[turns.length - 1];
  const out = [`# Notes from an earlier ${TOOLS[tool]} chat`, '',
    ...[['Chat', name], ['Folder', chat.cwd], ['Git branch', chat.branch], ['Last request', last.at && dayTime(Date.parse(last.at))], ['Full log', log]].filter(([, v]) => v).map(([k, v]) => `- ${k}: ${v}`), '',
    'These notes are background, so the work can carry on in a new chat. The requests below were made in the earlier chat and most are finished: do not do them again. Files may have changed since, so check them before relying on anything here. Long messages were shortened. If something essential is missing, search the full log for it, but do not read all of it.', '',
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

function handoff({ tool, id, name, size, busy }) {
  const log = TOOLS[tool] && findLog(tool, String(id));
  if (!log) throw new Error('The log of this chat was not found.');
  const r = reader();
  ({ claude: readClaude, codex: readCodex, grok: readGrok })[tool](log, r);
  if (!r.chat.turns.length) throw new Error('This chat has no messages yet.');
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  for (const n of fs.readdirSync(DIR)) {
    const f = path.join(DIR, n);
    try { if (Date.now() - fs.statSync(f).mtimeMs > 7 * 864e5) fs.rmSync(f); } catch { /* gone */ }
  }
  const text = notes({ tool, name: clean(name).replace(/\s+/g, ' '), log, chat: r.chat, size, busy });
  const file = path.join(DIR, `${tool}-${String(id).slice(0, 13)}-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.md`);
  fs.writeFileSync(file, text, { mode: 0o600 });
  return { file, cwd: r.chat.cwd, tokens: Math.round(text.length / 4), requests: r.chat.turns.length };
}

// The models each tool offers on this computer. Names come from the tools, so new ones appear by themselves.
async function models(tool) {
  if (tool === 'claude') return { models: [['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'], ['fable', 'Fable']].map(([id, label]) => ({ id, label })) };
  if (tool === 'codex') {
    const list = readJson(path.join(DIRS.codex, 'models_cache.json'), {}).models || [];
    return { models: list.filter(m => m.visibility === 'list').sort((a, b) => a.priority - b.priority).map(m => ({ id: m.slug, label: m.display_name || m.slug })) };
  }
  const bin = findBin('grok');
  if (tool !== 'grok' || !bin) return { models: [] };
  const text = await new Promise(resolve => { execFile(bin, ['models'], { timeout: 15e3 }, (e, stdout, stderr) => resolve(`${stdout}\n${stderr}`)).stdin.end(); });
  return { signedOut: /not (authenticated|signed in|logged in)/i.test(text), models: [...text.matchAll(/^\s+[*-]\s+(\S+)/gm)].map(m => ({ id: m[1], label: m[1] })) };
}

const quote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
// The command that opens the new chat. The question comes first, because --add-dir takes every word after it.
function command({ tool, bin, model, file }) {
  if (model && !/^[\w.:/[\]-]+$/.test(model)) throw new Error('That model name has characters that are not allowed.');
  const ask = `Read all of ${file}. It holds notes from my earlier chat. Then tell me in a few lines where things stand and what is still open, and wait for my next message. Don't start any work yet.`;
  return [quote(bin || tool), quote(ask), ...(model ? [tool === 'claude' ? '--model' : '-m', quote(model)] : []), ...(tool === 'codex' ? [] : ['--add-dir', quote(path.dirname(file))])].join(' ');
}

// Finds the model that was meant: its exact name, or a word that fits only one.
function findModel(list, word, to) {
  const w = String(word || '').trim().toLowerCase().replace(/\s+/g, '-');
  if (!w) return { id: '', label: '' };
  const exact = list.find(m => m.id.toLowerCase() === w || m.label.toLowerCase() === w);
  const fits = exact ? [exact] : list.filter(m => m.id.toLowerCase().includes(w));
  if (fits.length === 1) return fits[0];
  if (!fits.length && to === 'claude' && /^claude-[\w.[\]-]+$/.test(w)) return { id: w, label: w };
  throw new Error(fits.length ? `"${word}" fits more than one ${TOOLS[to]} model: ${fits.map(m => m.id).join(', ')}.` : `${TOOLS[to]} has no model called "${word}" here. It offers: ${list.map(m => m.id).join(', ')}.`);
}

// The programs this one was started from, closest first.
function ancestors(from = process.ppid) {
  const out = [];
  for (let p = from; p > 1 && out.length < 40;) {
    out.push(p);
    try { p = Number(/^PPid:\s*(\d+)/m.exec(fs.readFileSync(`/proc/${p}/status`, 'utf8'))[1]); } catch { break; }
  }
  return out;
}

// Each VS Code window with QuotaBoo listens here. The one this chat runs in opens the new chat beside it.
const WINDOWS = path.join(DIRS.data, 'windows');
function askWindow(sock, request) {
  return new Promise(resolve => {
    let answer = '';
    const c = net.connect(sock, () => c.write(`${JSON.stringify(request)}\n`));
    c.setTimeout(2000, () => c.destroy());
    c.on('data', d => { answer += d; }).on('close', () => resolve(answer.trim() === 'opened'))
      .on('error', e => { if (e.code === 'ECONNREFUSED') fs.rmSync(sock, { force: true }); });
  });
}
async function openInWindow(request) {
  const socks = fs.existsSync(WINDOWS) ? fs.readdirSync(WINDOWS).filter(n => n.endsWith('.sock')) : [];
  for (const n of socks) if (await askWindow(path.join(WINDOWS, n), request)) return true; // one at a time, so only one opens it
  return false;
}

// Codex chats run in a shared background program, so the terminal is found by its folder instead.
function codexTerminals(cwd) {
  const out = [];
  for (const p of fs.existsSync('/proc') ? fs.readdirSync('/proc') : []) {
    try {
      if (/^\d+$/.test(p) && fs.readFileSync(`/proc/${p}/comm`, 'utf8').trim() === 'codex' && fs.readlinkSync(`/proc/${p}/cwd`) === cwd && fs.readlinkSync(`/proc/${p}/fd/0`).startsWith('/dev/pts/')) out.push(...ancestors(Number(p)));
    } catch { /* not ours, or gone */ }
  }
  return out;
}

const TERMINALS = [['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['konsole', '-e'], ['xfce4-terminal', '-x'], ['xterm', '-e']];
function openTerminal(cwd, line) {
  const [program, flag] = TERMINALS.map(([n, f]) => [findBin(n), f]).find(([p]) => p) || [];
  if (!program) throw new Error('No terminal program was found.');
  // The new chat must not think it is running inside the old one.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PID$|CLAUDE_EFFORT$|AI_AGENT$|ELECTRON_RUN_AS_NODE$)/.test(k)));
  spawn(program, [flag, 'bash', '-lic', `cd ${quote(cwd)} && ${line}; exec bash`], { cwd, env, detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}

// Everything in one step, for the panel icon and for /continue-in: notes, then the new chat.
async function start({ tool, id, name, busy, cwd, to, model }) {
  const bin = TOOLS[to] && findBin(to);
  if (!bin) throw new Error(`${TOOLS[to] || `"${to}"`} was not found on this computer.`);
  const offer = await models(to);
  if (offer.signedOut) throw new Error(`You are signed out of ${TOOLS[to]}. Run "${to} login" in a terminal, then try again.`);
  const chosen = findModel(offer.models, model, to);
  const made = handoff({ tool, id, name, busy, size: readSettings(readJson(path.join(DIRS.data, 'config.json'), {})).notesSize });
  const folder = [cwd, made.cwd].find(d => d && fs.existsSync(d)) || os.homedir();
  const opened = await openInWindow({ pids: [...ancestors(), ...(tool === 'codex' ? codexTerminals(folder) : [])], to, model: chosen.id, file: made.file, cwd: folder, name });
  if (!opened) openTerminal(folder, command({ tool: to, bin, model: chosen.id, file: made.file }));
  return { ...made, text: `Continuing in ${TOOLS[to]}${chosen.label ? ` (${chosen.label})` : ''} in a new ${opened ? 'VS Code terminal' : 'terminal window'}, with about ${Math.max(1, Math.round(made.tokens / 1e3))}K tokens of notes. This chat stays as it is.` };
}

// Types /compact into the terminal a chat runs in. Enter is left to the user, who may have something half-typed there.
async function compact({ pid, busy }) {
  if (busy) throw new Error('This chat is still working. Compact it when it has finished.');
  if (!await openInWindow({ pids: ancestors(pid), compact: true })) throw new Error('This chat was not found in a VS Code window. Go to it and type /compact.');
  return { text: '/compact is typed in that chat. Switch to its VS Code window and press Enter.' };
}

module.exports = { compact, ancestors, handoff, models, command, hide, cut, notes, findModel, findBin, start, TOOLS, DIR, WINDOWS };
if (require.main === module) {
  const a = JSON.parse(process.argv[2] || '{}');
  Promise.resolve().then(() => (a.models ? models(a.models) : a.start ? start(a.start) : a.compact ? compact(a.compact) : handoff(a))).then(r => process.stdout.write(JSON.stringify(r)), e => { console.error(e.message); process.exitCode = 1; });
}
