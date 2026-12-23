#!/usr/bin/env node
'use strict';
// Claude Code and Codex (with "codex" as argument) run this when you send a prompt, when a reply is finished
// and when they need an answer. It must never get in their way: any problem ends quietly with no output.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DATA = process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo');
const CLAUDE = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const CODEX = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const TOOL = process.argv[2] === 'codex' ? 'codex' : 'claude';
const NAME = TOOL === 'codex' ? 'Codex' : 'Claude';
const TURNS = path.join(DATA, 'turns');
const ASKS = ['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input'];
const readJson = (f, other) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return other; } };

function notify(title, body) {
  spawn('notify-send', ['--urgency=normal', '--app-name=QuotaBoo', `--icon=${path.join(__dirname, 'logo.png')}`, title, body], { detached: true, stdio: 'ignore' })
    .on('error', () => {}).unref();
}

function sessionName(id) {
  if (TOOL === 'codex') {
    let name = null;
    try { for (const l of fs.readFileSync(path.join(CODEX, 'session_index.jsonl'), 'utf8').split('\n')) if (l.includes(id)) name = JSON.parse(l).thread_name || name; } catch { /* unnamed */ }
    return name;
  }
  const dir = path.join(CLAUDE, 'sessions');
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const s = readJson(path.join(dir, f), {});
    if (s.sessionId === id && s.name) return s.name;
  }
  return null;
}

// The closest folder above `cwd` that has a limit, with its latest reading.
function folderLimit(cwd) {
  const latest = readJson(path.join(DATA, 'latest.json'), null);
  if (!latest || !cwd || Date.now() - Date.parse(latest.generatedAt) > 3600e3) return null; // too old to act on
  // The limit may have been changed or removed since the last reading.
  const now = readJson(path.join(DATA, 'config.json'), {}).projects || {};
  return latest.folders.filter(f => f.limit && now[f.path] && (cwd === f.path || cwd.startsWith(f.path + path.sep)))
    .map(f => ({ ...f, limit: { ...now[f.path], reached: f.weekShare >= now[f.path].percent } }))
    .sort((a, b) => b.path.length - a.path.length)[0] || null;
}

// "/continue-in codex luna" is answered here, before it reaches the model, so it uses no tokens.
// Codex refuses commands it doesn't know, so there it is typed without the slash, as the whole message.
const TYPED = TOOL === 'codex' ? /^\s*\/?continue-in((?:\s+\S+){0,4})\s*$/i : /^\s*\/continue-in(?:\s+([\s\S]*))?$/;
const COMMAND = TOOL === 'codex' ? 'continue-in' : '/continue-in';
async function continueIn(d, words) {
  const { start, models, findBin, TOOLS } = require(fs.existsSync(path.join(__dirname, 'handoff.js')) ? './handoff.js' : '../handoff.js');
  const [to = '', ...model] = words.toLowerCase().split(/\s+/).filter(Boolean);
  if (TOOLS[to]) return (await start({ tool: TOOL, id: d.session_id, name: sessionName(d.session_id) || path.basename(d.cwd || ''), cwd: d.cwd, to, model: model.join(' ') })).text;
  const { tools = {} } = readJson(path.join(DATA, 'latest.json'), {});
  const rows = await Promise.all(Object.keys(TOOLS).filter(findBin).map(async t => {
    const offer = await models(t);
    return `  ${COMMAND} ${t}${tools[t] && tools[t].room ? `   (${tools[t].room})` : ''}${offer.signedOut ? '   (signed out)' : ''}${offer.models.length ? `\n      models: ${offer.models.map(m => m.id).join(', ')}` : ''}`;
  }));
  return `${to ? `"${to}" is not one of the choices. ` : ''}Where do you want to continue this chat?\n${rows.join('\n')}\nAdd a model if you like, for example: ${COMMAND} claude sonnet\nOr stay in this chat and shorten it: /compact`;
}

async function main(d) {
  const config = readJson(path.join(DATA, 'config.json'), {});
  const id = String(d.session_id || '').replace(/[^\w-]/g, '');
  const turn = path.join(TURNS, id || 'none');
  const where = () => `${sessionName(d.session_id) || (TOOL === 'codex' ? 'Codex' : 'Claude Code')} (${path.basename(d.cwd || '')})`;

  if (d.hook_event_name === 'UserPromptSubmit') {
    const typed = TYPED.exec(d.prompt || '');
    if (typed) return { decision: 'block', reason: `QuotaBoo: ${await continueIn(d, typed[1] || '').catch(e => e.message)}`, ...(TOOL === 'claude' ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true } } : {}) };
    const f = TOOL === 'claude' && folderLimit(d.cwd); // folder limits are a share of the Claude week
    if (f && f.limit.reached) {
      const text = `QuotaBoo: ${f.name} has used about ${Math.round(f.weekShare)}% of your Claude week, and you set a limit of ${f.limit.percent}%.`;
      if (f.limit.stop) return { decision: 'block', reason: `${text} To continue, change the limit in the QuotaBoo dashboard: Folders > ${f.name}.` };
      return { systemMessage: text };
    }
    fs.mkdirSync(TURNS, { recursive: true, mode: 0o700 });
    for (const n of fs.readdirSync(TURNS)) {
      try { if (Date.now() - fs.statSync(path.join(TURNS, n)).mtimeMs > 7 * 864e5) fs.rmSync(path.join(TURNS, n)); } catch { /* gone */ }
    }
    fs.writeFileSync(turn, String(Date.now()), { mode: 0o600 });
  } else if (d.hook_event_name === 'Stop') {
    let started = 0;
    try { started = Number(fs.readFileSync(turn, 'utf8')); fs.rmSync(turn); } catch { return null; }
    const took = Date.now() - started;
    if (config.done !== false && took >= (Number.isFinite(config.doneMinutes) ? config.doneMinutes : 1) * 60e3) // you are probably still watching a shorter reply
      notify(`${NAME} is done`, `${where()}, after ${Math.round(took / 60e3)} min.`);
  } else if (d.hook_event_name === 'PermissionRequest' || (d.hook_event_name === 'Notification' ? ASKS.includes(d.notification_type) : d.hook_event_name === 'PreToolUse' && d.tool_name === 'AskUserQuestion')) {
    if (config.ask === false) return null;
    // A question can be reported twice, a few seconds apart.
    const asked = `${turn}-asked`;
    try { if (Date.now() - fs.statSync(asked).mtimeMs < 20e3) return null; } catch { /* first time */ }
    fs.mkdirSync(TURNS, { recursive: true, mode: 0o700 });
    fs.writeFileSync(asked, '', { mode: 0o600 });
    notify(`${NAME} needs your answer`, where());
  }
  return null;
}

let input = '';
process.stdin.on('data', c => { input += c; }).on('end', async () => {
  if (process.env.QUOTABOO_CHECK) return; // the monitor's own limit check
  try {
    const out = await main(JSON.parse(input));
    if (out) process.stdout.write(JSON.stringify(out));
  } catch { /* never disturb Claude */ }
});
