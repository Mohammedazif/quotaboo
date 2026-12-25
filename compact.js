'use strict';
// How big a chat may get before Claude Code, Codex, Grok or Antigravity replaces its history with a summary by itself.
// Claude, Codex and Antigravity take a number of tokens. Grok takes a percentage of what the model can hold.
// The tools' own settings files hold the value. What was there before is kept in config.json, to put back.
// Antigravity has no setting for it, only a variable that its program reads when it starts in a terminal.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { changeConfig } = require('./settings.js');
const antigravity = require('./antigravity.js');
const accounts = require('./accounts.js');
const { aiOf } = accounts;

const DATA = process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo');
const CONFIG = path.join(DATA, 'config.json');
// tool: the account, everywhere here. Each has its own settings file.
const fileOf = tool => path.join(accounts.homeOf(tool), aiOf(tool) === 'claude' ? 'settings.json' : 'config.toml');
const LIMITS = { claude: [100, 1000], codex: [50, 1000], grok: [20, 95], antigravity: [50, 1000] }; // thousands of tokens; Claude Code accepts no less than 100
const KEY = 'autoCompactWindow';
const LINE = /^\s*model_auto_compact_token_limit\s*=\s*([\d_]+)/;

const GROK_LINE = /^\s*auto_compact_threshold_percent\s*=\s*(\d+)/;

const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const parse = text => { try { return JSON.parse(text) || {}; } catch { return {}; } };
const before = tool => (parse(read(CONFIG)).compactBefore || {})[tool] || null;
const size = n => (n === 'auto' ? 'automatic' : n >= 1e6 ? `${n / 1e6}M` : `${Math.round(n / 1e3)}K`);
const modelName = id => id.replace(/^claude-/, '').replace(/^([a-z]+)-(\d+)(?:-(\d{1,2}))?(?=$|\D).*$/, (m, name, a, b) => `${name[0].toUpperCase()}${name.slice(1)} ${a}${b ? `.${b}` : ''}`);
const topLine = lines => { const end = lines.findIndex(l => /^\s*\[/.test(l)); return lines.slice(0, end < 0 ? lines.length : end).findIndex(l => LINE.test(l)); };

// Where Grok's own setting is: the line of its [session] table and of the value in it, or -1.
function grokLines(lines) {
  const table = lines.findIndex(l => /^\s*\[\s*session\s*\]/.test(l));
  if (table < 0) return { table, at: -1 };
  const next = lines.findIndex((l, n) => n > table && /^\s*\[/.test(l));
  return { table, at: lines.findIndex((l, n) => n > table && (next < 0 || n < next) && GROK_LINE.test(l)) };
}

// What Antigravity gets in its environment, like "200K", or null to leave it alone.
const VARIABLE = 'AGY_CLI_AUTO_COMPACT_OVERRIDE';
function variable() {
  const n = parse(read(CONFIG)).compactAntigravity;
  return Number.isInteger(n) && n >= LIMITS.antigravity[0] && n <= LIMITS.antigravity[1] ? `${n}K` : null;
}

// When the size was first set, for comparing use before and after.
const since = tool => (parse(read(CONFIG)).compactSince || {})[tool] || null;

// { at: the size chosen here in thousands, or null; now: what the tool is set to, in words }
function status() {
  const out = {};
  for (const { key, ai, home } of accounts.list()) {
    if (ai !== 'antigravity' && fs.existsSync(home)) out[key] = statusOf[ai](key);
  }
  if (antigravity.installed()) out.antigravity = { at: variable() ? parseInt(variable(), 10) : null, since: since('antigravity'), now: 'Only for agy in a terminal, not the side panel' };
  return out;
}
const statusOf = {
  claude(tool) {
    const s = parse(read(fileOf(tool)));
    const at = before(tool) && Number.isInteger(s[KEY]) ? s[KEY] / 1e3 : null;
    const groups = new Map();
    for (const [id, m] of Object.entries(s.modelSettings || {})) if (m && m[KEY] !== undefined && m[KEY] !== at * 1e3) groups.set(m[KEY], [...(groups.get(m[KEY]) || []), modelName(id)]);
    const own = [...groups].map(([v, names]) => `${size(v)} for ${names.slice(0, 2).join(', ')}${names.length > 2 ? ` and ${names.length - 2} more` : ''}`).join('; ');
    return { at, since: since(tool), now: at ? own && `Except ${own}` : `Now ${[own, s[KEY] ? `${size(s[KEY])} for the rest` : own ? 'about 400K for newer models not listed' : 'automatic, about 400K for newer models'].filter(Boolean).join('; ')}` };
  },
  codex(tool) {
    const lines = (read(fileOf(tool)) || '').split('\n');
    const i = topLine(lines);
    const n = i < 0 ? null : Number(LINE.exec(lines[i])[1].replace(/_/g, ''));
    return { at: before(tool) && n ? n / 1e3 : null, since: since(tool), now: before(tool) && n ? '' : `Now ${n ? size(n) : 'automatic, set by the model'}` };
  },
  grok(tool) {
    const lines = (read(fileOf(tool)) || '').split('\n');
    const { at } = grokLines(lines);
    const n = at < 0 ? null : Number(GROK_LINE.exec(lines[at])[1]);
    return { unit: '%', at: before(tool) && n ? n : null, since: since(tool), now: before(tool) && n ? '' : `Now ${n || 85}% of the model's maximum` };
  },
};

function backup(tool) {
  const text = read(fileOf(tool));
  if (text === null) return;
  const name = path.basename(fileOf(tool)).replace(/(\.\w+)$/, `-${new Date().toISOString().replace(/[:.]/g, '-')}$1`);
  fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(DATA, `${tool}-${name}`), text, { mode: 0o600 });
}

// Sets the size in thousands of tokens, or with null puts back what was there before.
function setCompact(tool, value) {
  const ai = aiOf(tool);
  if (!Object.hasOwn(LIMITS, ai) || !accounts.find(tool)) throw new Error('Unknown tool');
  const [min, max] = LIMITS[ai];
  if (value !== null && !(Number.isInteger(value) && value >= min && value <= max)) throw new Error(`Enter ${min} to ${max}`);
  if (tool === 'antigravity') {
    changeConfig(CONFIG, c => {
      if (value !== null) { c.compactAntigravity = value; c.compactSince = { antigravity: Date.now(), ...c.compactSince }; return; }
      delete c.compactAntigravity;
      if (c.compactSince) delete c.compactSince.antigravity;
      if (c.compactSince && !Object.keys(c.compactSince).length) delete c.compactSince;
    });
    return;
  }
  const old = before(tool);
  if (value === null && !old) return;
  const file = fileOf(tool);
  const text = read(file);
  const n = value * 1e3;
  let save;
  let after;
  if (ai === 'claude') {
    let s;
    try { s = JSON.parse(text || '{}'); } catch { throw new Error('Claude Code\'s settings file could not be read, left as it is'); }
    const models = s.modelSettings || {};
    if (value === null) {
      // Anything changed in Claude Code since then is the newer choice, so it stays.
      for (const [id, v] of Object.entries(old.models)) if (models[id] && models[id][KEY] === s[KEY]) models[id][KEY] = v;
      if (old.top === null) delete s[KEY]; else s[KEY] = old.top;
    } else {
      save = old || { top: s[KEY] === undefined ? null : s[KEY], models: {} };
      for (const [id, m] of Object.entries(models)) {
        if (!m || m[KEY] === undefined) continue; // the general value covers this model
        if (!(id in save.models)) save.models[id] = m[KEY];
        m[KEY] = n;
      }
      s[KEY] = n;
    }
    after = `${JSON.stringify(s, null, 2)}\n`;
  } else if (ai === 'grok') {
    const lines = (text || '').split('\n');
    const { table, at } = grokLines(lines);
    if (value === null) {
      if (at >= 0) lines.splice(at, 1, ...(old.line === null ? [] : [old.line]));
      if (old.table && table >= 0 && !(lines[table + 1] || '').trim()) lines.splice(table, 1); // the table was ours, and is empty again
      while (old.table && lines.length > 1 && !lines[lines.length - 1].trim() && !lines[lines.length - 2].trim()) lines.pop();
    } else {
      save = old || { line: at < 0 ? null : lines[at], table: table < 0 };
      const line = `auto_compact_threshold_percent = ${value} # set in QuotaBoo`;
      if (at >= 0) lines[at] = line;
      else if (table >= 0) lines.splice(table + 1, 0, line);
      else lines.push(...(lines[lines.length - 1].trim() ? [''] : []), '[session]', line, '');
    }
    after = lines.join('\n');
  } else {
    const lines = (text || '').split('\n');
    const i = topLine(lines);
    if (value === null) { if (i >= 0) lines.splice(i, 1, ...(old.line === null ? [] : [old.line])); } else {
      save = old || { line: i < 0 ? null : lines[i] };
      lines.splice(Math.max(i, 0), i < 0 ? 0 : 1, `model_auto_compact_token_limit = ${n} # set in QuotaBoo`);
    }
    after = lines.join('\n');
  }
  if (!old) backup(tool);
  // What to put back is saved first, so it can't be lost.
  if (save) changeConfig(CONFIG, c => { c.compactBefore = { ...c.compactBefore, [tool]: save }; c.compactSince = { [tool]: Date.now(), ...c.compactSince }; });
  fs.writeFileSync(file, after);
  if (value === null) changeConfig(CONFIG, c => { delete c.compactBefore[tool]; if (!Object.keys(c.compactBefore).length) delete c.compactBefore; if (c.compactSince) delete c.compactSince[tool]; if (c.compactSince && !Object.keys(c.compactSince).length) delete c.compactSince; });
}

module.exports = { status, setCompact, fileOf, variable, VARIABLE };
