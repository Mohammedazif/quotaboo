'use strict';
// Usage on your other computers, through a folder that you already sync. There is no server.
// Each computer writes one file of its own: tokens per day and per model for each AI, and its latest limits. No chat,
// folder or project names, and no messages. Files of the others are only read, and nothing in them is trusted.
const fs = require('fs');
const path = require('path');
const { aiOf } = require('./accounts.js');

const FILE = /^quotaboo-usage-([0-9a-f]{16})\.json$/;
const AIS = ['claude', 'codex', 'grok', 'antigravity'];
const BIGGEST = 512 << 10;
const MOST = 20; // computers
const DAY = 864e5;
const [SOON, LATE] = [5 * 60e3, 3600e3]; // a file is written again when something changed, or to show that this computer still runs

const count = n => (Number.isFinite(n) && n >= 0 && n <= 1e15 ? Math.round(n) : 0);
const three = v => (Array.isArray(v) ? [0, 1, 2].map(i => count(v[i])) : [0, 0, 0]);
const plainText = (v, most) => (typeof v === 'string' ? v.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').trim().slice(0, most) : '');
const listOf = o => [o.input, o.cached, o.output];
const used = o => o.input + o.cached + o.output;
const zero = () => ({ input: 0, cached: 0, output: 0 });
const add = (o, [input, cached, output]) => { o.input += input; o.cached += cached; o.output += output; };
const fileOf = s => path.join(s.folder, `quotaboo-usage-${s.id}.json`);
const valid = s => Boolean(s) && typeof s.folder === 'string' && path.isAbsolute(s.folder) && /^[0-9a-f]{16}$/.test(s.id);

// The accounts of one AI, the first one first.
const accountsIn = (tools, ai) => Object.entries(tools).filter(([key]) => aiOf(key) === ai).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, t]) => t);
const limitsOf = t => ({ limitsAt: t.limitsAt || null, limits: t.limits.filter(l => l.main && l.resetsAt && !l.expired).map(l => ({ label: l.label, percent: l.percent, minutes: l.minutes, resetsAt: l.resetsAt })) });
// The same day or model of several accounts, added up.
function together(rows) {
  const out = new Map();
  for (const [k, n] of rows) out.set(k, out.has(k) ? out.get(k).map((x, i) => x + n[i]) : n);
  return Object.fromEntries(out);
}

// What this computer shares. Made before readings of the others are taken over, so nothing goes around in circles.
// An AI's accounts are one total, because another computer can have others. `more` has the limits of all but the first.
function record(s, tools, now = Date.now()) {
  const out = {};
  for (const id of AIS) {
    const all = accountsIn(tools, id);
    const [t, ...rest] = all;
    if (!t || !all.some(x => used(x.all))) continue;
    const more = rest.map(x => ({ plan: x.plan || '', ...limitsOf(x) })).filter(x => x.limits.length);
    out[id] = {
      plan: t.plan || '', all: all.reduce((n, x) => n + used(x.all), 0), days: together(all.flatMap(x => x.daily.filter(used).map(d => [d.date, listOf(d)]))), models: together(all.flatMap(x => Object.entries(x.models).map(([m, u]) => [m, listOf(u)]))),
      ...limitsOf(t), ...(more.length ? { more } : {}),
    };
  }
  return { quotaboo: 'usage', version: 1, name: s.name, at: now, tools: out };
}

function parse(text, now) {
  const r = JSON.parse(text);
  if (!r || r.quotaboo !== 'usage' || r.version !== 1 || !Number.isFinite(r.at) || !r.tools || typeof r.tools !== 'object') return null;
  if (now - r.at > 35 * DAY) return null; // nothing in it counts any more
  const tools = {};
  for (const id of AIS) {
    const t = Object.hasOwn(r.tools, id) && r.tools[id];
    if (!t || typeof t !== 'object') continue;
    const rows = (o, key, most) => Object.entries(o && typeof o === 'object' ? o : {}).filter(([k]) => key.test(k)).slice(0, most).map(([k, v]) => [k, three(v)]);
    const reading = x => {
      const at = Date.parse(x.limitsAt);
      return {
        limitsAt: at <= now + 60e3 ? at : 0, // a clock that runs ahead would win every time
        limits: (Array.isArray(x.limits) ? x.limits.slice(0, 10) : []).filter(l => l && typeof l.label === 'string' && Number.isFinite(l.percent) && l.percent >= 0 && l.percent <= 100 && Number.isFinite(l.resetsAt) && Number.isFinite(l.minutes))
          .map(({ label, percent, minutes, resetsAt }) => ({ label, percent, minutes, resetsAt })),
      };
    };
    const more = (Array.isArray(t.more) ? t.more.slice(0, 8) : []).filter(x => x && typeof x === 'object').map(x => ({ plan: plainText(x.plan, 40), ...reading(x) }));
    tools[id] = {
      plan: plainText(t.plan, 40), all: count(t.all), days: rows(t.days, /^\d{4}-\d\d-\d\d$/, 40), models: rows(t.models, /^[\w .:/()@+-]{1,80}$/, 60),
      ...reading(t), ...(more.length ? { more } : {}),
    };
  }
  return { name: plainText(r.name, 40) || 'Computer', at: Math.min(r.at, now), tools };
}

// The other computers' files. One that can't be used is left out: it may be half synced, and is whole the next time.
function read(s, now = Date.now()) {
  const others = [];
  for (const name of fs.readdirSync(s.folder).sort()) {
    const m = FILE.exec(name);
    if (!m || m[1] === s.id || others.length >= MOST) continue;
    try {
      const file = path.join(s.folder, name);
      const about = fs.lstatSync(file);
      if (!about.isFile() || about.size > BIGGEST) continue;
      const r = parse(fs.readFileSync(file, 'utf8'), now);
      if (r) others.push({ id: m[1], ...r });
    } catch { /* see above */ }
  }
  return others;
}

function write(s, mine, now = Date.now()) {
  const file = fileOf(s);
  const same = o => JSON.stringify({ ...o, at: 0 });
  try {
    const old = JSON.parse(fs.readFileSync(file, 'utf8'));
    const age = Math.abs(now - old.at);
    if (age < (same(old) === same(mine) ? LATE : SOON)) return;
  } catch { /* the first time, or damaged */ }
  // Most sync programs skip names that begin with a dot, and none sees half a file under the real name.
  const temp = path.join(s.folder, `.quotaboo-usage-${s.id}.${process.pid}`);
  try { fs.writeFileSync(temp, JSON.stringify(mine)); fs.renameSync(temp, file); } finally { fs.rmSync(temp, { force: true }); }
}

// A limit belongs to an account. A newer reading from another computer counts only when it is clearly the same one: the
// same plan, and every main limit there with the same reset time. The accounts can be in another order there.
function newerLimits(tools, others) {
  for (const [id, t] of Object.entries(tools)) {
    const main = t.limits.filter(l => l.main && !l.expired);
    if (!main.length || !t.plan || main.some(l => !l.resetsAt)) continue;
    let at = Date.parse(t.limitsAt);
    for (const [o, r] of others.flatMap(x => { const there = x.tools[aiOf(id)]; return there ? [there, ...(there.more || [])].map(y => [x, y]) : []; })) {
      if (!(r.limitsAt > at) || r.plan.toLowerCase() !== t.plan.toLowerCase()) continue;
      const pairs = main.map(l => [l, r.limits.find(x => x.label === l.label && x.minutes === l.minutes && Math.abs(x.resetsAt - l.resetsAt) <= 120e3)]);
      if (!pairs.every(([l, x]) => x && x.percent >= l.percent)) continue;
      for (const [l, x] of pairs) if (x.percent !== l.percent) { l.percent = x.percent; delete l.exact; }
      at = r.limitsAt;
      Object.assign(t, { limitsAt: new Date(at).toISOString(), limitsFrom: o.name });
    }
  }
}

// What the dashboard shows of the others: their days in the same order as this computer's. By AI, so it goes with the first
// account in use here and counts once.
function shown(others, tools, label) {
  return others.map(o => ({ name: o.name, at: o.at, label: label(o.at), tools: Object.fromEntries(Object.entries(o.tools).filter(([ai]) => tools[ai]).map(([ai, r]) => {
    const id = Object.keys(tools).find(k => aiOf(k) === ai && !tools[k].dormant) || ai;
    const daily = tools[id].daily.map(() => zero());
    const place = new Map(tools[id].daily.map((d, i) => [d.date, i]));
    for (const [date, n] of r.days) if (place.has(date)) add(daily[place.get(date)], n);
    return [id, { daily, models: Object.fromEntries(r.models.map(([m, [input, cached, output]]) => [m, { input, cached, output }])) }];
  })) }));
}

// Both directions. Returns null when it isn't set up. A problem, such as a missing folder, is only shown in the settings.
function exchange(s, tools, now = Date.now()) {
  if (!valid(s)) return null;
  const mine = record(s, tools, now);
  let others = [], error = null;
  try { others = read(s, now); write(s, mine, now); } catch (e) { error = e.code === 'ENOENT' ? `The folder ${s.folder} is missing.` : e.message; }
  newerLimits(tools, others);
  // all: how much one AI was used there, in any account.
  return { others, error, all: id => others.reduce((n, o) => n + (o.tools[id]?.all || 0), 0) };
}

// No longer shares: the file of this computer goes, the others stay.
function leave(s) { if (valid(s)) fs.rmSync(fileOf(s), { force: true }); }

module.exports = { exchange, shown, leave, record, read, write, newerLimits, valid };
