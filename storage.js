'use strict';
// How much of this computer's disk Claude, Codex and Grok take up. Only sizes are read, never contents.
// None of the three tells other programs how much it stores in the cloud, so that isn't guessed here.
const fs = require('fs');
const os = require('os');
const path = require('path');
const accounts = require('./accounts.js');

const HOME = os.homedir();
const DATA = process.env.QUOTABOO_DATA_DIR || path.join(HOME, '.local', 'share', 'quotaboo');
const FILE = path.join(DATA, 'storage.json');
const EVERY = 10 * 60e3;
const LOW = 5 * 1024 ** 3; // warn below 5 GB free, or below 5% of a small disk
const EXTENSIONS = ['.vscode', '.cursor'].map(d => path.join(HOME, d, 'extensions'));

const TOOLS = {
  claude: {
    temp: ['cache', 'shell-snapshots', 'session-env', 'debug', 'paste-cache'],
    chats: ['projects', 'file-history', 'history.jsonl', 'sessions', 'todos', 'plans'],
    programs: [],
    caches: ['claude', 'claude-cli-nodejs'],
    versions: () => [path.join(HOME, '.local', 'share', 'claude', 'versions')],
    extension: /^anthropic\./i,
  },
  codex: {
    temp: ['.tmp', 'tmp', 'cache'],
    chats: ['sessions', 'archived_sessions', 'generated_images', 'history.jsonl', 'session_index.jsonl', /^thread_history/],
    programs: ['packages'],
    caches: ['codex'],
    versions: homes => homes.map(h => path.join(h, 'packages', 'standalone', 'releases')),
    extension: /^openai\./i,
  },
  grok: {
    temp: ['marketplace-cache'],
    chats: ['sessions', 'agent-host'],
    programs: ['downloads', 'bundled', 'vendor'],
    caches: ['grok'],
    versions: homes => homes.map(h => path.join(h, 'downloads')),
    extension: /^xai\./i,
  },
  antigravity: {
    inner: /^antigravity(-|$)/, // folders with a mix of kinds in them
    temp: ['logs', 'log', 'cache', 'crashes', 'cli.log'],
    chats: ['conversations', 'brain', 'media_cas', 'presence', 'annotations', /^conversation_summaries/],
    programs: ['bin', 'builtin', 'updater'],
    caches: ['antigravity'],
    versions: () => [],
    extension: /^google\.google-antigravity-/i,
  },
};

// Every account has a folder of its own. versionsOf: where the versions of an AI's command-line program are.
const versionsOf = ai => TOOLS[ai].versions(accounts.accountsOf(ai).map(a => a.home));

const list = dir => { try { return fs.readdirSync(dir); } catch { return []; } };
const real = file => { try { return fs.realpathSync(file); } catch { return null; } };

// Disk space used by a file or folder. Links aren't followed, and a file with two names counts once.
function sizer() {
  const seen = new Set();
  return start => {
    let bytes = 0;
    const todo = [start];
    while (todo.length) {
      const file = todo.pop();
      let s;
      try { s = fs.lstatSync(file); } catch { continue; }
      const id = `${s.dev}:${s.ino}`;
      if (seen.has(id)) continue;
      if (s.nlink > 1 || s.isDirectory()) seen.add(id);
      bytes += (s.blocks || 0) * 512;
      if (s.isDirectory()) for (const name of list(file)) todo.push(path.join(file, name));
    }
    return bytes;
  };
}

// bins: { claude: '/path/to/claude', … }, to tell the version in use from older ones.
function measure(bins = {}) {
  const size = sizer();
  const tmp = os.tmpdir();
  const tools = {};
  let named = 0;
  const removed = Object.fromEntries(EXTENSIONS.map(d => { try { return [d, JSON.parse(fs.readFileSync(path.join(d, '.obsolete'), 'utf8')) || {}]; } catch { return [d, {}]; } }));
  for (const [id, t] of Object.entries(TOOLS)) {
    const sum = { temp: 0, chats: 0, programs: 0, old: 0, other: 0 };
    for (const name of list(tmp)) if (new RegExp(`^${id}(-|$)`).test(name)) { const n = size(path.join(tmp, name)); sum.temp += n; named += n; }
    for (const name of t.caches) sum.temp += size(path.join(HOME, '.cache', name));
    const current = bins[id] && real(bins[id]);
    // Of two folders that are the same, or one inside the other, only the outer one is added up.
    const all = accounts.accountsOf(id).map(a => ({ ...a, at: real(a.home) || a.home }));
    const homes = all.filter((a, i) => !all.some((o, j) => (o.at === a.at ? j < i : a.at.startsWith(o.at + path.sep))));
    const by = {};
    for (const dir of t.versions(homes.map(a => a.home))) {
      const names = list(dir);
      const inUse = name => { const p = real(path.join(dir, name)); return p && current && (current === p || current.startsWith(p + path.sep)); };
      const known = names.some(inUse); // without a known current version, nothing is called old
      for (const name of names) sum[known && !inUse(name) ? 'old' : 'programs'] += size(path.join(dir, name));
    }
    for (const dir of EXTENSIONS) for (const name of list(dir)) if (t.extension.test(name)) sum[removed[dir][name] ? 'old' : 'programs'] += size(path.join(dir, name));
    for (const { key, home } of homes) {
      for (const file of list(home).flatMap(n => (t.inner && t.inner.test(n) ? list(path.join(home, n)).map(x => path.join(n, x)) : [n]))) {
        const name = path.basename(file);
        const kind = ['temp', 'chats', 'programs'].find(k => t[k].some(x => (x instanceof RegExp ? x.test(name) : x === name))) || 'other';
        const n = size(path.join(home, file));
        sum[kind] += n;
        by[key] = (by[key] || 0) + n;
      }
    }
    const total = Object.values(sum).reduce((a, b) => a + b, 0);
    if (total) tools[id] = { ...sum, total, ...(all.length > 1 ? { accounts: by } : {}) }; // accounts: what is in each one's own folder
  }
  let disk = null;
  try {
    const d = fs.statfsSync(HOME);
    disk = { free: d.bavail * d.bsize, total: d.blocks * d.bsize };
    disk.low = disk.free < Math.min(LOW, disk.total * 0.05);
  } catch { /* not available here */ }
  return { at: Date.now(), tools, otherTemp: size(tmp), disk };
}

// Measuring reads every file's size, so the result is shared and kept for ten minutes.
function storage(bins, force) {
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* first time */ }
  const age = saved ? Date.now() - saved.at : Infinity;
  if (saved && saved.tools && age >= 0 && age < (force ? 15e3 : EVERY)) return saved;
  const now = measure(bins);
  try {
    fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${FILE}.${process.pid}`, JSON.stringify(now), { mode: 0o600 });
    fs.renameSync(`${FILE}.${process.pid}`, FILE);
  } catch { fs.rmSync(`${FILE}.${process.pid}`, { force: true }); /* the disk may be full: the sizes are still shown */ }
  return now;
}

module.exports = { TOOLS, versionsOf, FILE, measure, storage };
