#!/usr/bin/env node
'use strict';
// Claude Code, Codex, Grok and Antigravity (all but the first with their name as argument) run this when you send a prompt, when a reply is finished
// and when they need an answer. It must never get in their way: any problem ends quietly with no output.
const fs = require('fs');
const os = require('os');
const path = require('path');
const shared = f => require(fs.existsSync(path.join(__dirname, f)) ? `./${f}` : `../${f}`);

const DATA = process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo');
const CLAUDE = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const CODEX = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const TOOL = ['codex', 'grok', 'antigravity'].includes(process.argv[2]) ? process.argv[2] : 'claude';
// The account this runs in: its key, like "claude-2", its name, and what its settings end with. See accounts.js.
const [ACCOUNT, NAME, OWN] = (() => {
  const name = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity' }[TOOL];
  try { const a = shared('accounts.js'); const key = a.current(TOOL); return [key, a.nameOf(key), a.ownOf(key)]; } catch { return [TOOL, name, name]; }
})();
const TURNS = path.join(DATA, 'turns');
const PROGRAMS = path.join(DATA, 'programs');
const ASKS = ['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input'];
const readJson = (f, other) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return other; } };

function notify(title, body, kind, chat) {
  shared('platform.js').notify(title, body, { logo: path.join(__dirname, 'logo.png'), leave: true,
    meta: { kind, tool: ACCOUNT, chat, severity: kind === 'done' ? 'success' : 'warning' } });
}

function sessionName(id) {
  if (TOOL === 'antigravity') return (shared('antigravity.js').about()[id] || {}).name || null;
  if (TOOL === 'codex') {
    let name = null;
    try { for (const l of fs.readFileSync(path.join(CODEX, 'session_index.jsonl'), 'utf8').split('\n')) if (l.includes(id)) name = JSON.parse(l).thread_name || name; } catch { /* unnamed */ }
    return name;
  }
  if (TOOL === 'grok') return shared('grok.js').of(shared('accounts.js').homeOf(ACCOUNT)).about(String(id)).name || null;
  const dir = path.join(CLAUDE, 'sessions');
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const s = readJson(path.join(dir, f), {});
    if (s.sessionId === id && s.name) return s.name;
  }
  return null;
}

// The closest folder above `cwd` that has a limit for this tool, with its latest reading.
function folderLimit(cwd) {
  const latest = readJson(path.join(DATA, 'latest-3.json'), null);
  if (!latest || !cwd || Date.now() - Date.parse(latest.generatedAt) > 3600e3) return null; // too old to act on
  // The limit may have been changed or removed since the last reading.
  const now = shared('settings.js').folderLimits(readJson(path.join(DATA, 'config.json'), {}));
  const { period } = (latest.tools || {})[ACCOUNT] || {};
  return (latest.folders || []).map(f => ({ name: f.name, path: f.path, period, share: ((f.by || {})[ACCOUNT] || {}).weekShare, limit: (now[f.path] || {})[ACCOUNT] }))
    .filter(f => f.limit && f.share !== undefined && (cwd === f.path || cwd.startsWith(f.path + path.sep)))
    .sort((a, b) => b.path.length - a.path.length)[0] || null;
}

// Why a new prompt has to wait, or only what to tell you about it: the part of a limit you keep aside, or a folder's own limit.
function reached(d, config) {
  const settings = shared('settings.js').readSettings(config);
  const name = settings.privacy ? OWN.replace('-', ' ') : NAME;
  const reserve = settings['reserve' + OWN];
  if (reserve && settings['block' + OWN]) {
    const t = readJson(path.join(DATA, 'latest-3.json'), null)?.tools?.[ACCOUNT];
    const age = Date.now() - Date.parse(t?.limitsAt);
    if (age >= 0 && age < 3600e3 && t.limits?.some(l => l.short && !l.expired && l.resetsAt > Date.now() && (l.exact ?? l.percent) >= 100 - reserve)) {
      return { decision: 'block', reason: 'QuotaBoo: ' + name + ' reached your ' + reserve + '% reserve. To use it, turn off blocking in QuotaBoo > Planner.' };
    }
  }
  const f = folderLimit(d.cwd);
  if (!f || f.share < f.limit.percent) return null;
  const text = `QuotaBoo: ${settings.privacy ? 'This project' : f.name} used ${Math.round(f.share)}% of your ${name} ${f.period || 'week'}ly limit (folder limit ${f.limit.percent}%).`;
  return f.limit.stop ? { decision: 'block', reason: `${text} Change it in QuotaBoo > Folders > ${settings.privacy ? 'this project' : f.name}.` } : { systemMessage: text };
}

// "/continue-in codex luna" is answered here, before it reaches the model, so it uses no tokens.
// Codex refuses commands it doesn't know, so there it is typed without the slash, as the whole message. Grok takes both.
const TYPED = TOOL !== 'claude' ? /^\s*\/?continue-in((?:\s+\S+){0,4})\s*$/i : /^\s*\/continue-in(?:\s+([\s\S]*))?$/;
const COMMAND = TOOL !== 'claude' ? 'continue-in' : '/continue-in';
// An account is meant by its name, in one word or more, or by its number: "claude work", "claude 1". Without one it is the
// account this chat is in, so its notes don't end up in another by accident, or the first account of another AI.
async function continueIn(d, words) {
  const { start, models, findBin, TOOLS } = shared('handoff.js');
  const { accountsOf } = shared('accounts.js');
  const wordOf = a => a.label.toLowerCase().replace(/\s+/g, '-') || (accountsOf(a.ai).length > 1 ? '1' : '');
  const [typed = '', ...rest] = words.toLowerCase().split(/\s+/).filter(Boolean);
  const ai = { gemini: 'antigravity', agy: 'antigravity' }[typed] || typed;
  if (TOOLS[ai]) {
    const all = accountsOf(ai);
    let [to, used] = [ai === TOOL ? ACCOUNT : ai, 0];
    for (let n = rest.length; n && !used; n--) { const a = all.find(x => wordOf(x) === rest.slice(0, n).join('-')); if (a) [to, used] = [a.key, n]; }
    return (await start({ tool: ACCOUNT, id: d.session_id, name: sessionName(d.session_id) || path.basename(d.cwd || ''), cwd: d.cwd, to, model: rest.slice(used).join(' ') })
      .catch(e => { throw all.length > 1 && /has no model called/.test(e.message) ? new Error(`${e.message} Accounts: ${all.map(wordOf).join(', ')}.`) : e; })).text;
  }
  const { tools = {} } = readJson(path.join(DATA, 'latest-3.json'), {});
  const rows = await Promise.all(Object.keys(TOOLS).filter(findBin).map(async t => {
    const all = accountsOf(t);
    let known = '';
    const out = [];
    for (const a of all) {
      const offer = await models(a.key);
      const list = offer.models.map(m => m.id).join(', ');
      out.push(`  ${COMMAND} ${t}${all.length > 1 ? ` ${wordOf(a)}` : ''}${tools[a.key] && tools[a.key].room ? `   (${tools[a.key].room})` : ''}${offer.signedOut || (!a.first && tools[a.key] && tools[a.key].signedOut) ? '   (signed out)' : ''}${all.length > 1 && a.key === ACCOUNT ? '   (this account)' : ''}${list && list !== known ? `\n      models: ${list}` : ''}`);
      known = list;
    }
    return out.join('\n');
  }));
  const several = accountsOf('claude').length > 1 ? ` ${wordOf(accountsOf('claude')[0])}` : '';
  return `${ai ? `"${ai}" isn't available. ` : ''}Continue this chat in:\n${rows.join('\n')}\nOptional model, example: ${COMMAND} claude${several} sonnet\nTo shorten this chat: /compact`;
}

// Antigravity has its own events and answers. An empty answer changes nothing. It is only asked about messages and
// finished replies, never about tools, because there an answer would count as your approval.
async function antigravity(d) {
  if (d.rootConversationId && d.rootConversationId !== d.conversationId) return {}; // a subagent
  const same = { session_id: d.conversationId, cwd: d.cwd || (d.workspacePaths || [])[0] };
  if (d.hookEventName === 'PreInvocation' && !d.invocationNum) {
    const prompt = shared('antigravity.js').asked(d.lastUserInput);
    const out = await main({ ...same, hook_event_name: 'UserPromptSubmit', prompt });
    const text = out && (out.reason || out.systemMessage);
    if (text) {
      // Antigravity keeps the message it was stopped at, so the model is told that nothing is left to do about it.
      const stop = out.decision === 'block';
      const model = !stop ? '' : TYPED.test(prompt) ? 'The message above was a command for the QuotaBoo add-on, which has answered it. Ignore it.' : 'The message above was stopped by a usage limit in the QuotaBoo add-on and not answered.';
      const markdown = text.replace(/^ {6}(models: .*)$/gm, '  - $1').replace(/^ {2}(continue-in \S+(?: \S+)?)/gm, '- `$1`').replace(/^(Optional model|To shorten)/gm, '\n$1');
      const message = shown => ({ systemMessage: { systemMessage: model, ...(shown ? { metadata: { user_markdown: markdown } } : {}) } });
      // The app and the editor panel fold an error into one line, so there it is a message that only you see.
      const panel = /[\\/]\.gemini[\\/](?!antigravity-cli[\\/])/.test(d.transcriptPath || '');
      return { injectSteps: panel || !stop ? [message(true)] : [message(false), { errorMessage: { userMessage: text } }], ...(stop ? { terminationBehavior: 'terminate' } : {}) };
    }
  } else if (d.hookEventName === 'Stop' && d.fullyIdle !== false) {
    await main({ ...same, hook_event_name: /CANCEL|ERROR|HOOK/.test(d.terminationReason || '') ? 'StopCancelled' : 'Stop' });
  }
  return {};
}

// Notes which program the chat runs in, so that QuotaBoo can find its terminal or window. Claude Code tells that itself, and
// so does Linux for Codex and Antigravity. Asking for it takes up to a second on Windows, so there it waits for the end of
// a reply. The answer counts for an hour, because a program's number can be used again.
function noteProgram(id, ended) {
  if (TOOL === 'claude' || (TOOL === 'grok' ? !shared('grok.js').of(shared('accounts.js').homeOf(ACCOUNT)).isNew() : process.platform === 'linux')) return;
  const { WIN, stillRuns, programOf } = shared('platform.js');
  const file = path.join(PROGRAMS, `${id}.json`);
  const age = f => Date.now() - fs.statSync(f).mtimeMs;
  let n = readJson(file, null);
  if (!n || !stillRuns(n) || Date.now() - n.found > 3600e3) {
    if (WIN && !ended) return;
    n = { ...programOf(), found: Date.now() };
    if (!n.pid) return;
    fs.mkdirSync(PROGRAMS, { recursive: true, mode: 0o700 });
    for (const f of fs.readdirSync(PROGRAMS).map(f => path.join(PROGRAMS, f))) {
      try { const old = readJson(f, null); if ((!old || !stillRuns(old)) && age(f) > 3600e3) fs.rmSync(f); } catch { /* gone */ }
    }
  }
  const temp = `${file}.${process.pid}`;
  fs.writeFileSync(temp, JSON.stringify({ ...n, id, tool: ACCOUNT, at: Date.now() }), { mode: 0o600 });
  fs.renameSync(temp, file);
}

async function main(d) {
  const out = await respond(d);
  const id = String(d.session_id || '').replace(/[^\w-]/g, '');
  const ended = /^Stop/.test(d.hook_event_name);
  try { if (id && (ended || d.hook_event_name === 'UserPromptSubmit')) noteProgram(id, ended); } catch { /* the chat is only not found then */ }
  return out;
}
async function respond(d) {
  const config = readJson(path.join(DATA, 'config.json'), {}) || {};
  const id = String(d.session_id || '').replace(/[^\w-]/g, '');
  const turn = path.join(TURNS, id || 'none');
  const where = () => `${sessionName(d.session_id) || (TOOL === 'claude' ? 'Claude Code' : NAME)} (${path.basename(d.cwd || '')})`;

  if (d.hook_event_name === 'UserPromptSubmit') {
    const typed = TYPED.exec(d.prompt || '');
    if (typed) return { decision: 'block', reason: `QuotaBoo: ${await continueIn(d, typed[1] || '').catch(e => e.message)}`, ...(TOOL === 'claude' ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true } } : {}) };
    let told = null;
    try { told = reached(d, config); } catch { /* an unusual reading never holds up a prompt */ }
    if (told && told.decision) return told;
    fs.mkdirSync(TURNS, { recursive: true, mode: 0o700 });
    for (const n of fs.readdirSync(TURNS)) {
      try { if (Date.now() - fs.statSync(path.join(TURNS, n)).mtimeMs > 7 * 864e5) fs.rmSync(path.join(TURNS, n)); } catch { /* gone */ }
    }
    // A background task that ends, or a subagent that reports back, comes in like a prompt. The reply it comes into goes on.
    if (!(/^\s*<(?:task-notification|agent-message)\b/.test(d.prompt || '') && fs.existsSync(turn))) fs.writeFileSync(turn, String(Date.now()), { mode: 0o600 });
    return told;
  } else if (/^Stop(Cancelled|Failure)$/.test(d.hook_event_name)) fs.rmSync(turn, { force: true });
  else if (d.hook_event_name === 'Stop') {
    let started = 0;
    try { started = Number(fs.readFileSync(turn, 'utf8')); fs.rmSync(turn); } catch { return null; }
    const took = Date.now() - started;
    if (config.done !== false && took >= (Number.isFinite(config.doneMinutes) ? config.doneMinutes : 1) * 60e3) // you are probably still watching a shorter reply
      notify(`${NAME} finished a reply`, `${where()} · ${took < 60e3 ? 'under 1 min' : Math.round(took / 60e3) + ' min'}`, 'done', d.session_id);
  } else if (d.hook_event_name === 'PermissionRequest' || (d.hook_event_name === 'Notification' ? ASKS.includes(d.notification_type || d.notificationType) : d.hook_event_name === 'PreToolUse' && /^ask_?(user_?)?question$/i.test(d.tool_name || d.toolName || ''))) {
    // The list of open chats shows a question by the time of this file, with or without the alert. A question can be
    // reported twice, a few seconds apart, so the file also holds when the last alert was sent.
    const asked = `${turn}-asked`;
    let told = 0;
    try { told = Number(fs.readFileSync(asked, 'utf8')); } catch { /* first time */ }
    const again = Date.now() - told < 20e3;
    fs.mkdirSync(TURNS, { recursive: true, mode: 0o700 });
    fs.writeFileSync(asked, String(again ? told : Date.now()), { mode: 0o600 });
    if (!again && config.ask !== false) notify(`${NAME} is waiting for you`, where(), 'input', d.session_id);
  }
  return null;
}

let input = '';
process.stdin.on('data', c => { input += c; }).on('end', async () => {
  if (TOOL === 'antigravity') {
    let out = {};
    try { if (!process.env.QUOTABOO_CHECK) out = await antigravity(JSON.parse(input)); } catch { /* never disturb it */ }
    process.stdout.write(JSON.stringify(out));
    return;
  }
  if (process.env.QUOTABOO_CHECK) return; // the monitor's own limit check
  if (TOOL === 'claude' && process.env.GROK_HOOK_EVENT) return; // Grok runs Claude Code's hooks too, but has its own
  try {
    const out = await main(JSON.parse(input));
    if (out) process.stdout.write(JSON.stringify(out));
  } catch { /* never disturb Claude */ }
});
