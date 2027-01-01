'use strict';
// The accounts of each AI. An account is a folder of its own, where the AI's program keeps its sign-in, settings and chats.
// QuotaBoo only tells the program which folder to use. It never reads, copies or moves a sign-in.
// An AI's first account has the AI's own key, like "claude". Others are "claude-2" and so on. A name can change, but a key
// never does and is never used twice, because totals, alerts and settings are saved by it.
const fs = require('fs');
const os = require('os');
const path = require('path');

const AIS = {
  claude: { name: 'Claude', variable: 'CLAUDE_CONFIG_DIR', folder: '.claude', files: ['.claude.json', '.credentials.json', 'settings.json', 'projects'] },
  codex: { name: 'Codex', variable: 'CODEX_HOME', folder: '.codex', files: ['auth.json', 'config.toml', 'sessions'] },
  grok: { name: 'Grok', variable: 'GROK_HOME', folder: '.grok', files: ['auth.json', 'config.toml', 'sessions'] },
  antigravity: { name: 'Antigravity' }, // keeps one sign-in for the whole computer
};
const EXTRA = /^(claude|codex|grok)-[2-9]$/;
const CONFIG = path.join(process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo'), 'config.json');
const savedConfig = () => { try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')) || {}; } catch { return {}; } };

// Which AI an account belongs to.
const aiOf = key => (EXTRA.test(key) ? key.slice(0, -2) : key);
// What its settings end with: "Claude", or "Claude-2".
const ownOf = key => (AIS[aiOf(key)] ? AIS[aiOf(key)].name + key.slice(aiOf(key).length) : key);

// A name that gives nothing away, for Privacy mode: "Claude 2".
const plainName = key => ownOf(key).replace('-', ' ');

const real = dir => { try { return fs.realpathSync(dir); } catch { return path.resolve(dir); } };
const sameFolder = (a, b) => real(a) === real(b);
const cleanName = v => (typeof v === 'string' ? v.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 30) : '');

// The saved ones that can be used. Those that were removed keep their key, so it isn't given to another folder.
function entries(config) {
  const seen = new Set();
  return (Array.isArray(config.accounts) ? config.accounts : []).filter(a => a && typeof a.key === 'string' && !seen.has(a.key) && seen.add(a.key));
}
const everAdded = config => entries(config).filter(a => EXTRA.test(a.key) && typeof a.home === 'string' && path.isAbsolute(a.home));
const extrasOf = config => everAdded(config).filter(a => !a.removed);

// The folder of an AI's first account: the usual one, or where you moved it to. A window that was started inside another
// account has that one's folder in its environment, which says nothing about the first, also after it was removed.
function firstHome(ai, config, env = process.env) {
  if (ai === 'antigravity') return path.resolve(env.QUOTABOO_GEMINI_DIR || path.join(os.homedir(), '.gemini'));
  const { variable, folder } = AIS[ai];
  const given = env[variable];
  return given && !everAdded(config).some(a => aiOf(a.key) === ai && sameFolder(a.home, given)) ? given : path.join(os.homedir(), folder);
}

// Every account, those of one AI together. name: what is shown, like "Claude · Work".
function list(config = savedConfig()) {
  const saved = entries(config);
  const extras = extrasOf(config).sort((a, b) => (a.key < b.key ? -1 : 1));
  return Object.entries(AIS).flatMap(([ai, { name }]) => [{ key: ai, home: firstHome(ai, config), label: cleanName((saved.find(a => a.key === ai) || {}).name) },
    ...extras.filter(a => aiOf(a.key) === ai).map(a => ({ key: a.key, home: a.home, label: cleanName(a.name) || a.key.slice(-1) }))]
    .map(a => ({ ...a, ai, first: a.key === ai, own: ownOf(a.key), name: config.privacy === true ? plainName(a.key) : a.label ? `${name} · ${a.label}` : name })));
}
const find = (key, config) => list(config).find(a => a.key === key) || null;
const homeOf = (key, config) => (find(key, config) || {}).home;
const nameOf = (key, config) => (find(key, config) || AIS[aiOf(key)] || { name: key }).name;
const accountsOf = (ai, config) => list(config).filter(a => a.ai === ai);
// Every folder that an AI has or had here, also those of accounts that were removed: each can hold a sign-in and open chats.
const foldersOf = (ai, config = savedConfig()) => [...new Set([...accountsOf(ai, config).map(a => a.home), ...entries(config).filter(a => aiOf(a.key) === ai && typeof a.home === 'string' && path.isAbsolute(a.home)).map(a => a.home)])];

// What a program needs in its environment to use an account: { variable: folder }, or null for one that must not be there.
// The usual folder is only named where you do that yourself: Claude Code then looks for its settings and sign-in in another
// place than without it.
// Nothing at all with one account, so a terminal then uses whatever it always used.
function change(key, config = savedConfig()) {
  const a = find(key, config);
  const { variable } = AIS[aiOf(key)] || {};
  if (!a || !variable) return {};
  if (!a.first) return { [variable]: a.home };
  const given = process.env[variable];
  const several = accountsOf(a.ai, config).length > 1;
  if (a.home === given) return several ? { [variable]: given } : {};
  return given || several ? { [variable]: null } : {};
}
function envOf(key, env = process.env, config) {
  const out = { ...env };
  for (const [k, v] of Object.entries(change(key, config))) if (v === null) delete out[k]; else out[k] = v;
  return out;
}

// Starts a command, as it is typed in a terminal, in an account. WIN: for PowerShell.
function inAccount(key, call, { WIN, quote }, config) {
  const vars = Object.entries(change(key, config));
  if (WIN) return vars.map(([k, v]) => `$env:${k}=${v === null ? '$null' : quote(v)}; `).join('') + call;
  return vars.length ? `env ${vars.map(([k, v]) => (v === null ? `-u ${k}` : `${k}=${quote(v)}`)).join(' ')} ${call}` : call;
}
// The account that a program was started in, from its environment.
function current(ai, config = savedConfig(), env = process.env) {
  const { variable } = AIS[ai] || {};
  const given = variable && env[variable];
  return ((given && list(config).find(a => a.ai === ai && sameFolder(a.home, given))) || { key: ai }).key;
}

// ---- Changing the list. Each takes the settings that are being saved, and gives a reason when it can't be done.

const wrongName = (config, ai, name, key) => (!cleanName(name) ? 'Enter a name' : accountsOf(ai, config).some(a => a.key !== key && a.label.toLowerCase() === cleanName(name).toLowerCase()) ? 'This name is already used' : null);
function wrongFolder(config, ai, home) {
  if (typeof home !== 'string' || !path.isAbsolute(home)) return 'Choose a folder';
  // A window that was started in this folder takes it for the first account's, until it is added.
  const mine = unlisted(config).some(u => u.ai === ai && sameFolder(u.home, home));
  const others = list(config).filter(a => !(mine && a.key === ai));
  if (others.some(a => a.ai === ai && sameFolder(a.home, home)) || sameFolder(path.join(os.homedir(), AIS[ai].folder), home)) return 'This folder already belongs to an account';
  if (others.some(a => sameFolder(a.home, home)) || [os.homedir(), path.parse(home).root].some(d => sameFolder(d, home))) return 'Choose another folder';
  let names = [];
  try { names = fs.readdirSync(home); } catch (e) { if (e.code !== 'ENOENT') return 'This folder can\'t be used'; }
  return names.length && !names.some(n => AIS[ai].files.includes(n)) ? `This folder has other files in it, not ${AIS[ai].name}'s` : null;
}
// Where a new account goes: ~/.claude-work.
function suggestHome(ai, name, config = savedConfig()) {
  const word = cleanName(name).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'account';
  for (let n = 1; ; n++) {
    const home = path.join(os.homedir(), `${AIS[ai].folder}-${word}${n > 1 ? `-${n}` : ''}`);
    if (n > 50 || !wrongFolder(config, ai, home)) return home;
  }
}
function add(config, ai, name, home) {
  if (!AIS[ai] || !AIS[ai].variable) throw new Error('This AI keeps one account');
  const wrong = wrongName(config, ai, name) || wrongFolder(config, ai, home);
  if (wrong) throw new Error(wrong);
  const saved = entries(config);
  const back = saved.find(a => EXTRA.test(a.key) && aiOf(a.key) === ai && a.removed && typeof a.home === 'string' && sameFolder(a.home, home)); // its totals are still there
  const key = back ? back.key : [2, 3, 4, 5, 6, 7, 8, 9].map(n => `${ai}-${n}`).find(k => !saved.some(a => a.key === k));
  if (!key) throw new Error(`${AIS[ai].name} can't have more accounts here`);
  config.accounts = [...saved.filter(a => a.key !== key), { key, name: cleanName(name), home: path.resolve(home) }];
  return key;
}
function rename(config, key, name) {
  if (!find(key, config)) throw new Error('This account is gone');
  const wrong = key === aiOf(key) && !cleanName(name) ? null : wrongName(config, aiOf(key), name, key); // the first one needs no name
  if (wrong) throw new Error(wrong);
  const saved = entries(config);
  config.accounts = [...saved.filter(a => a.key !== key), { ...saved.find(a => a.key === key), key, name: cleanName(name) }];
}
// Its folder stays, with the sign-in and the chats.
function remove(config, key) {
  if (!EXTRA.test(key)) throw new Error('The first account can\'t be removed');
  config.accounts = entries(config).map(a => (a.key === key ? { ...a, removed: true } : a));
}
// AIs whose folder in this window's environment is another one than the usual, while the usual one is in use too. Its usage
// is then mixed up with the first account's, so the settings offer to add it.
const unlisted = (config = savedConfig(), env = process.env) => Object.entries(AIS).filter(([ai, { variable, folder, files }]) => {
  const usual = variable && path.join(os.homedir(), folder);
  return variable && env[variable] && firstHome(ai, config, env) === env[variable] && !sameFolder(env[variable], usual) && files.some(f => fs.existsSync(path.join(usual, f)));
}).map(([ai, { variable }]) => ({ ai, home: env[variable] }));

// Whether another account of the same AI uses this very file too, through a link. A change to it is then a change for both.
const isShared = (key, file, config = savedConfig()) => {
  const a = find(key, config);
  return Boolean(a) && accountsOf(a.ai, config).some(o => o.key !== key && sameFolder(path.join(o.home, path.relative(a.home, file)), file));
};

// Display order is a preference. Account IDs and the collector's account checks keep their original order.
const sorts = ['custom', 'name', 'most', 'least', 'reset', 'recent'];
const keys = values => Array.isArray(values) && values.length <= 28 && new Set(values).size === values.length &&
  values.every(key => typeof key === 'string' && (Object.hasOwn(AIS, key) || EXTRA.test(key)));
const at = (list, key) => { const n = list?.indexOf(key) ?? -1; return n < 0 ? Infinity : n; };
const prefer = (settings, ai) => settings.accountDefaults?.find(id => aiOf(id) === ai) || ai;
function ordered(tools, settings, sessions = [], now = Date.now()) {
  const recent = new Map();
  for (const s of sessions) recent.set(s.tool, Math.max(recent.get(s.tool) || 0, s.last || 0));
  const providers = Object.keys(AIS);
  const remaining = t => {
    const live = (t.limits || []).filter(l => l.short && !l.expired && (!l.resetsAt || l.resetsAt > now) && Number.isFinite(l.percent));
    live.sort((a, b) => (a.minutes || Infinity) - (b.minutes || Infinity));
    return live.length ? 100 - live[0].percent : null;
  };
  const reset = t => Math.min(Infinity, ...(t.limits || []).filter(l => !l.expired && l.resetsAt > now).map(l => l.resetsAt));
  const rows = Object.entries(tools);
  rows.sort(([id, t], [other, u]) => {
    const ai = aiOf(id), bi = aiOf(other);
    if (ai !== bi) return at(settings.providerOrder, ai) - at(settings.providerOrder, bi) || at(providers, ai) - at(providers, bi) || ai.localeCompare(bi);
    const first = Number(Boolean(t.signedOut)) - Number(Boolean(u.signedOut)) ||
      Number(Boolean(settings.accountPins?.includes(other))) - Number(Boolean(settings.accountPins?.includes(id))) ||
      Number(other === prefer(settings, ai)) - Number(id === prefer(settings, ai));
    if (first) return first;
    const mode = settings.accountSort;
    let by = 0;
    if (mode === 'custom') by = at(settings.accountOrder, id) - at(settings.accountOrder, other);
    if (mode === 'most' || mode === 'least') {
      const a = remaining(t), b = remaining(u);
      by = a === null || b === null ? Number(a === null) - Number(b === null) : (a - b) * (mode === 'most' ? -1 : 1);
    }
    if (mode === 'reset') by = reset(t) - reset(u);
    if (mode === 'recent') by = Math.max(u.last || 0, recent.get(other) || 0) - Math.max(t.last || 0, recent.get(id) || 0);
    return by || (t.name || id).localeCompare(u.name || other, undefined, { numeric: true, sensitivity: 'base' }) || id.localeCompare(other);
  });
  return Object.fromEntries(rows);
}

// When the primary account is hidden, display one visible alias as the quota owner.
function displayLimits(rows) {
  const primary = new Map(rows.filter(([, t]) => !t.sameAs).map(([id, t]) => [aiOf(id) + ':' + t.name, id]));
  return rows.map(([id, t]) => {
    if (!t.sameAs) return [id, t];
    const key = aiOf(id) + ':' + t.sameAs;
    if (primary.has(key)) {
      const name = rows.find(([k]) => k === primary.get(key))?.[1].name;
      return [id, name === t.sameAs ? t : { ...t, sameAs: name }];
    }
    primary.set(key, id);
    return [id, { ...t, sameAs: undefined }];
  });
}

module.exports = { displayLimits, sorts, keys, prefer, ordered, AIS, EXTRA, aiOf, ownOf, plainName, list, find, homeOf, nameOf, accountsOf, foldersOf, change, envOf, inAccount, current, wrongName, wrongFolder, suggestHome, add, rename, remove, unlisted, isShared };
