'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const accounts = require('./accounts.js');
// Every choice in the dashboard's settings, with its default and allowed values. Saved in config.json.
const on = { value: true };
const number = (value, min, max) => ({ value, min, max });
const perDay = { ...number(null, 1, 100), optional: true }; // percent of the week, or null for automatic
const SETTINGS = {
  privacy: { value: false }, recovery: { value: false }, unusual: { value: false }, sessionAlerts: on, stallMinutes: number(20, 2, 240),
  quiet: { value: false }, quietStart: number(22, 0, 23), quietEnd: number(8, 0, 23), snoozeUntil: number(0, 0, Number.MAX_SAFE_INTEGER),
  currency: { value: 'USD', valid: v => typeof v === 'string' && /^[A-Z]{3}$/.test(v), hint: 'Use a three-letter currency code, like USD' },
  ...Object.fromEntries(['Claude', 'Codex', 'Grok', 'Antigravity'].flatMap(name => [
    ['reserve' + name, number(0, 0, 99)], ['block' + name, { value: false }],
    ['price' + name, { ...number(null, 0, 1e7), valid: v => v === null || (Number.isFinite(v) && v >= 0 && v <= 1e7) }],
    ['renew' + name, { value: '', valid: v => v === '' || (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().startsWith(v)), hint: 'Enter a date, like 2027-01-28' }],
  ])),
  limits: on, warnAt: number(80, 1, 99), urgentAt: number(95, 2, 100),
  budget: on, budgetClaude: perDay, budgetCodex: perDay, budgetGrok: perDay, budgetAntigravity: perDay,
  longChat: on, longChatAt: number(200, 20, 2000), // thousands of tokens
  done: on, doneMinutes: number(1, 0, 240), ask: on,
  status: on, unused: on, unusedLeft: number(30, 1, 99), resetReminders: on, weekly: on, party: on,
  switch: on, coach: on, planCheck: on, keepNotes: { value: false },
  reopen: { value: 'ask', options: ['ask', 'always', 'off'] }, // the chats that were open when a VS Code window closed
  continueAfter: { value: 'ask', options: ['ask', 'always', 'off'] }, // the chats that a used-up limit has stopped, once it has reset
  // What the dashboard, the VS Code status bar and its popup show. The widget and panel icon have their own choices.
  showClaude: on, showCodex: on, showGrok: on, showAntigravity: on, barLimits: { value: 'both', options: ['both', '5h', 'wk'] },
  accountSort: { value: 'custom', options: accounts.sorts },
  providerOrder: { value: [], valid: v => accounts.keys(v) && v.every(id => Object.hasOwn(accounts.AIS, id)) },
  accountOrder: { value: [], valid: accounts.keys },
  accountPins: { value: [], valid: accounts.keys },
  accountDefaults: { value: [], valid: v => accounts.keys(v) && new Set(v.map(accounts.aiOf)).size === v.length },
  budgetOffClaude: { value: false }, budgetOffCodex: { value: false }, budgetOffGrok: { value: false }, budgetOffAntigravity: { value: false },
  closeAfter: { value: '1', options: ['1', '3', '7', 'off'] }, // days without use, after which closing a chat is suggested
  popup: { value: 'normal', options: ['normal', 'compact'] },
  notesSize: { value: 'normal', options: ['short', 'normal', 'long'] },
  // Where they go, and what locks them, is set up in one go and saved as `backup`.
  backups: { value: 'off', options: ['off', 'daily', 'weekly'] }, backupsKeep: number(5, 1, 60), backupFiles: { value: 'none', options: ['none', 'clean', 'exact'] },
};

// An AI's other accounts have the same settings as its first, with their number: budgetClaude and budgetClaude-2.
const PER_AI = ['reserve', 'block', 'price', 'renew', 'budget', 'budgetOff', 'show'];
function settingOf(key) {
  if (Object.hasOwn(SETTINGS, key)) return SETTINGS[key];
  const first = typeof key === 'string' && /-[2-9]$/.test(key) && key.slice(0, -2);
  return first && PER_AI.some(k => first.startsWith(k)) && Object.hasOwn(SETTINGS, first) ? SETTINGS[first] : null;
}

function valid(key, v) {
  const s = settingOf(key);
  if (!s) return false;
  if (s.valid) return s.valid(v);
  if (s.options) return s.options.includes(v);
  if (typeof s.value === 'boolean') return typeof v === 'boolean';
  return (v === null && Boolean(s.optional)) || (Number.isInteger(v) && v >= s.min && v <= s.max);
}

// The saved choices, with defaults for anything missing or unusable.
function readSettings(config) {
  const more = accounts.list(config || {}).filter(a => !a.first).flatMap(a => PER_AI.map(k => k + a.own));
  const out = Object.fromEntries([...Object.keys(SETTINGS), ...more].map(k => [k, config && valid(k, config[k]) ? config[k] : settingOf(k).value]));
  if (out.urgentAt <= out.warnAt) out.urgentAt = Math.min(100, out.warnAt + 1);
  return out;
}

// Weekly limits for single folders: path -> AI -> { percent, stop }. Older versions had them for Claude only.
const folderLimits = config => Object.fromEntries(Object.entries((config && config.projects) || {}).filter(([, l]) => l).map(([p, l]) => [p, l.percent ? { claude: l } : l]));

// Why a new value can't be saved, or null when it can.
function problem(config, key, v) {
  const s = settingOf(key);
  if (!s) return 'Unknown setting';
  if (!valid(key, v)) return s.hint || (s.min !== undefined ? `Enter ${s.min} to ${s.max}` : 'That choice is not available');
  const now = { ...readSettings(config), [key]: v };
  if ((key === 'warnAt' || key === 'urgentAt') && now.urgentAt <= now.warnAt) return 'The second alert must be higher than the first';
  return null;
}

// Changes config.json in one step, so a reader never sees half a file.
function changeConfig(file, change) {
  let config = {};
  try { config = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
  change(config);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`; // the app and VS Code can save at the same moment
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

module.exports = { SETTINGS, readSettings, folderLimits, problem, changeConfig };

// The panel icon saves its popup size with: node settings.js popup compact
if (require.main === module) {
  const [key, value] = process.argv.slice(2);
  const file = path.join(process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo'), 'config.json');
  changeConfig(file, c => { const wrong = problem(c, key, value); if (wrong) { console.error(wrong); process.exitCode = 1; } else c[key] = value; });
}
