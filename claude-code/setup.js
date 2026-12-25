#!/usr/bin/env node
'use strict';
// Adds QuotaBoo's hooks and status line to Claude Code, Codex, Grok and Antigravity, and the /continue-in command to Claude Code.
// Each account has a folder of its own, and gets them there.
// --remove takes them out again. --only=claude, codex, grok or antigravity leaves the others alone, and so does --only=claude-2 for
// one more account, see accounts.js. --update changes only the accounts that already have them.
// --keep-shared leaves files alone that another account uses too, for when an account is removed from QuotaBoo.
// Everything else in those files is kept, and a copy is saved before any change.
const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA = process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo');
const shared = f => require(fs.existsSync(path.join(__dirname, f)) ? `./${f}` : `../${f}`);
const accounts = shared('accounts.js');
const BIN = path.join(DATA, 'claude-code');
// Forward slashes work in every shell that Claude Code and Codex use on Windows.
const slashes = s => s.split(path.sep).join('/');
const command = f => `node "${slashes(path.join(BIN, f))}"`;
const ours = c => typeof c === 'string' && slashes(c).includes(slashes(BIN));

const GEMINI = process.env.QUOTABOO_GEMINI_DIR || path.join(os.homedir(), '.gemini');
const GEMINI_HOOKS = path.join(GEMINI, 'config', 'hooks.json');
const remove = process.argv.includes('--remove');
const only = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7);
const has = file => { try { return slashes(fs.readFileSync(file, 'utf8').replace(/\\\\/g, '\\')).includes(slashes(BIN)); } catch { return false; } };
const read = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
if (remove && !only) {
  const { setCompact } = shared('compact.js');
  let changed = {}; // the sizes from before QuotaBoo changed them
  try { changed = JSON.parse(read(path.join(DATA, 'config.json'))).compactBefore || {}; } catch { /* nothing was changed */ }
  for (const { key, first } of accounts.list()) if (first || changed[key]) setCompact(key, null);
  fs.rmSync(path.join(DATA, 'programs'), { recursive: true, force: true }); // the hook's notes
}

// Saves a copy before the first change to a file that isn't ours.
let account = null; // whose files are changed right now
function write(file, before, after) {
  if (before !== null) {
    const copy = path.join(DATA, `${account.first ? '' : `${account.key}-`}${path.basename(path.dirname(file)).replace('.', '')}-${path.basename(file).replace(/(\.\w+)$/, `-${new Date().toISOString().replace(/[:.]/g, '-')}$1`)}`);
    fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
    fs.copyFileSync(file, copy);
    console.log(`${file} updated. The previous version is in ${copy}`);
  } else console.log(`${file} added.`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, after);
}

const keep = file => process.argv.includes('--keep-shared') && accounts.isShared(account.key, file);

// Changes our own entries in a JSON file that holds hooks, and nothing else.
function setHooks(file, argument, events, more = () => {}) {
  if (keep(file)) return false;
  const before = read(file);
  const settings = JSON.parse(before || '{}'); // a broken file stops here, untouched
  const hooks = settings.hooks || {};
  for (const event of Object.keys(hooks)) {
    hooks[event] = hooks[event].map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !ours(h.command)) })).filter(g => g.hooks.length);
    if (!hooks[event].length) delete hooks[event];
  }
  if (!remove) {
    for (const [event, matcher] of events) {
      (hooks[event] = hooks[event] || []).push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: command('hook.js') + argument, timeout: 10 }] });
    }
  }
  if (Object.keys(hooks).length) settings.hooks = hooks; else delete settings.hooks;
  more(settings);
  if (before === null ? !Object.keys(settings).length : JSON.stringify(JSON.parse(before)) === JSON.stringify(settings)) return false;
  if (!Object.keys(settings).length && argument) { fs.rmSync(file); console.log(`${file} removed.`); } // it only held our hooks
  else write(file, before, `${JSON.stringify(settings, null, 2)}\n`);
  return true;
}

for (account of accounts.list()) {
  const { key, ai, home, first } = account;
  if (only && only !== key) continue;
  // An account that was only just added has no folder yet.
  if (!(ai === 'antigravity' ? ['antigravity', 'antigravity-cli', 'antigravity-ide'].some(d => fs.existsSync(path.join(home, d))) : fs.existsSync(home) || (first ? ai === 'claude' : only))) continue;
  if (process.argv.includes('--update') && !has(path.join(home, { claude: 'settings.json', codex: 'hooks.json', grok: 'hooks/quotaboo.json', antigravity: 'config/hooks.json' }[ai]))) continue;
  // Its name in the messages, where only one of several can be meant.
  const name = accounts.accountsOf(ai).length > 1 ? account.name : { claude: 'Claude Code', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity' }[ai];
  ({ claude, codex, grok, antigravity })[ai](home, name);
}

function claude(home, name) {
if (!setHooks(path.join(home, 'settings.json'), '', [['UserPromptSubmit'], ['Stop'], ['PreToolUse', 'AskUserQuestion'], ['Notification', 'permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input']], settings => {
  if (remove) { if (settings.statusLine && ours(settings.statusLine.command)) delete settings.statusLine; }
  else if (settings.statusLine && !ours(settings.statusLine.command)) console.log(`You already have a ${name} status line, so it was left as it is.`);
  else settings.statusLine = { type: 'command', command: command('statusline.js') };
})) console.log(`${name} settings are already up to date.`);

// The hook answers this command itself. The text below only reaches Claude if the hook isn't running.
const COMMAND = path.join(home, 'commands', 'continue-in.md');
const TEXT = `---
description: "Continue this chat in a new one, in Claude, Codex, Grok or Antigravity (QuotaBoo)"
argument-hint: "[claude|codex|grok|antigravity] [model]"
disable-model-invocation: true
---
QuotaBoo normally handles this command before it reaches you, but its hook did not run. Don't do anything else: just tell the user in one sentence to start a new Claude Code session and try again, or to run QuotaBoo's install.sh if that doesn't help.
`;
const existing = fs.existsSync(COMMAND) ? fs.readFileSync(COMMAND, 'utf8') : null;
if (existing !== null && !existing.includes('QuotaBoo')) console.log('You already have a /continue-in command, so it was left as it is.');
else if (remove) { if (!keep(COMMAND)) fs.rmSync(COMMAND, { force: true }); }
else if (existing !== TEXT) { fs.mkdirSync(path.dirname(COMMAND), { recursive: true }); fs.writeFileSync(COMMAND, TEXT); console.log(`Added the /continue-in command: ${COMMAND}`); }

}

// Codex runs new hooks only after you approve them there.
function codex(home, name) {
  const changed = setHooks(path.join(home, 'hooks.json'), ' codex', [['UserPromptSubmit'], ['Stop'], ['PermissionRequest']]);
  if (changed && !remove) console.log(`${name} shows "Hooks need review" the next time it starts. Approve the three QuotaBoo hooks there, or later with /hooks.`);

  // Its status line has a fixed set of items, so this only picks some. One you chose yourself is kept.
  const file = path.join(home, 'config.toml');
  const before = read(file);
  const MARK = '# added by QuotaBoo';
  const LINE = `status_line = ["model-with-reasoning", "current-dir", "context-used", "five-hour-limit", "weekly-limit"] ${MARK}`;
  const lines = (before || '').split('\n');
  const mine = lines.findIndex(l => l.includes(MARK) && /^\s*status_line/.test(l));
  const theirs = lines.some((l, n) => n !== mine && /^\s*(tui\s*[.=]|status_line\s*=)/.test(l));
  if (remove) { if (mine >= 0 && !keep(file)) write(file, before, lines.filter((l, n) => n !== mine).join('\n')); }
  else if (mine < 0 && !theirs) {
    const table = lines.findIndex(l => /^\s*\[tui\]\s*(#.*)?$/.test(l));
    if (table >= 0) lines.splice(table + 1, 0, LINE);
    else lines.push(...(lines[lines.length - 1] === '' ? [] : ['']), '[tui]', LINE, '');
    write(file, before, lines.join('\n'));
  } else if (theirs) console.log(`${name}: you already have a status line or an unusual [tui] setting, so it was left as it is.`);
}

function grok(home, name) {
  setHooks(path.join(home, 'hooks', 'quotaboo.json'), ' grok', [['UserPromptSubmit'], ['Stop'], ['StopCancelled'], ['StopFailure'], ['PreToolUse', 'AskUserQuestion'], ['Notification', 'permission_prompt']]);

  // A status line you chose yourself is kept.
  const file = path.join(home, 'config.toml');
  const before = read(file);
  const lines = (before || '').split('\n');
  const at = lines.findIndex(l => /^\s*\[\s*ui\s*\.\s*status_line\s*\]/.test(l));
  const length = at < 0 ? 0 : 1 + lines.slice(at + 1).findIndex((l, n, rest) => n === rest.length || /^\s*\[/.test(l));
  const end = at < 0 ? -1 : length ? at + length : lines.length;
  const mine = at >= 0 && lines.slice(at, end).some(l => /^\s*command\s*=/.test(l) && ours(l.replace(/\\"/g, '"')));
  if (remove) {
    if (!mine || keep(file)) return;
    lines.splice(at, end - at);
    write(file, before, `${lines.join('\n').replace(/\n+$/, '')}\n`);
  } else if (at < 0 && !lines.some(l => /^\s*(ui\s*=|(ui\s*\.\s*)?status_line\s*[.=])/.test(l))) {
    const text = (before || '').replace(/\n*$/, '');
    write(file, before, `${text}${text ? '\n\n' : ''}[ui.status_line]\ntype = "command"\ncommand = ${JSON.stringify(`${command('statusline.js')} grok`)}\nrefresh_interval = 60\n`);
  } else if (!mine) console.log(`${name}: you already have a status line, so it was left as it is.`);
}

// Antigravity keeps hooks by name, for its app, extension and command line together. The status line is only for the last.
function antigravity() {
  const change = (file, edit) => {
    const before = read(file);
    const d = JSON.parse(before || '{}'); // a broken file stops here, untouched
    edit(d);
    if (JSON.stringify(d) === JSON.stringify(JSON.parse(before || '{}'))) return;
    if (!Object.keys(d).length) { fs.rmSync(file); console.log(`${file} removed.`); } // it only held our part
    else write(file, before, `${JSON.stringify(d, null, 2)}\n`);
  };
  const hook = [{ type: 'command', command: `${command('hook.js')} antigravity`, timeout: 10 }];
  change(GEMINI_HOOKS, d => { if (remove) delete d.quotaboo; else d.quotaboo = { PreInvocation: hook, Stop: hook }; });
  change(path.join(GEMINI, 'antigravity-cli', 'settings.json'), d => {
    const mine = d.statusLine && ours(d.statusLine.command);
    if (remove) { if (mine) delete d.statusLine; }
    else if (d.statusLine && !mine) console.log('Antigravity: you already have a status line, so it was left as it is.');
    else d.statusLine = { type: 'command', command: `${command('statusline.js')} antigravity`, stack_with_default: true };
  });
}
