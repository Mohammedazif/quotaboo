'use strict';
// Works out where usage went, what to spend today, and how Buddy feels about it.
const pad = n => String(n).padStart(2, '0');
const KEEP_MS = 35 * 864e5;

// Input-token equivalents, from the usual price ratios. The real limit formula isn't published,
// so everything built on this is shown as an estimate.
const weigh = (input, written, cached, output) => input + 1.25 * written + 0.1 * cached + 5 * output;

const SIZES = [[50e3, 'Under 50K'], [100e3, '50K to 100K'], [200e3, '100K to 200K'], [Infinity, 'Over 200K']];
const sizeOf = n => SIZES.find(([max]) => n < max)[1];

// st.why: "day|kind|value" -> weight. st.hours: "day hour|folder" -> weight. Local time.
function note(st, ts, folder, weight, kinds) {
  const d = new Date(ts);
  if (!(Date.now() - d < KEEP_MS)) return;
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const bump = (o, k) => { o[k] = Math.round((o[k] || 0) + weight); };
  st.why = st.why || {};
  st.hours = st.hours || {};
  for (const [kind, value] of Object.entries(kinds)) if (value) bump(st.why, `${day}|${kind}|${value}`);
  bump(st.hours, `${day} ${pad(d.getHours())}|${folder || ''}`);
}

// st.own: day -> [replies, weight] for the user's own chats, kept longer so that savings can be compared.
const OWN_MS = 90 * 864e5;
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
function noteOwn(st, ts, weight) {
  if (!(Date.now() - new Date(ts) < OWN_MS)) return;
  st.own = st.own || {};
  const o = st.own[dayKey(ts)] = st.own[dayKey(ts)] || [0, 0];
  o[0] += 1; o[1] = Math.round(o[1] + weight);
}

// Use per reply in the 14 days before automatic compacting was turned on, and in the latest 14 days since.
// The day it was turned on belongs to neither. `since` is null while it is off.
const ENOUGH = 50; // replies on each side, below which a difference means little
function savings(files, tool, since, now = Date.now()) {
  const back = (t, days) => { const d = new Date(t); d.setDate(d.getDate() - days); return dayKey(d); };
  const sum = (from, to) => {
    let replies = 0;
    let weight = 0;
    for (const [key, st] of Object.entries(files)) {
      if (!key.startsWith(`${tool}:`)) continue;
      for (const [day, [n, w]] of Object.entries(st.own || {})) if (day >= from && day <= to) { replies += n; weight += w; }
    }
    return { replies, each: replies ? Math.round(weight / replies) : 0 };
  };
  if (!since) return { on: false, before: sum(back(now, 13), dayKey(now)) };
  const first = back(since, -1);
  const recent = back(now, 13);
  const before = sum(back(since, 14), back(since, 1));
  const after = sum(first > recent ? first : recent, dayKey(now));
  const ready = before.replies >= ENOUGH && after.replies >= ENOUGH;
  return { on: true, before, after, need: ENOUGH, change: ready ? Math.round((after.each / before.each - 1) * 100) : null };
}

// Drops detail that is too old to be shown.
function prune(st, now = Date.now()) {
  const d = new Date(now - KEEP_MS);
  const first = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  for (const o of [st.why, st.hours]) for (const k of Object.keys(o || {})) if (k < first) delete o[k];
  for (const k of Object.keys(st.own || {})) if (k < dayKey(now - OWN_MS)) delete st.own[k];
}

function whereItWent(files, tool, firstDay) {
  const why = { size: {}, effort: {}, source: {}, branch: {} };
  const hours = Array(24).fill(0);
  for (const [key, st] of Object.entries(files)) {
    if (!key.startsWith(`${tool}:`)) continue;
    for (const [k, w] of Object.entries(st.why || {})) {
      const [day, kind, ...rest] = k.split('|');
      const value = rest.join('|');
      if (day >= firstDay && why[kind]) why[kind][value] = (why[kind][value] || 0) + w;
    }
    for (const [k, w] of Object.entries(st.hours || {})) if (k.slice(0, 10) >= firstDay) hours[Number(k.slice(11, 13))] += w;
  }
  return { why, hours };
}

// Splits the used part of a weekly limit between projects, by each one's share of the weight since it began.
function folderShares(files, tool, from, percent, projectOf) {
  const start = new Date(from).setMinutes(0, 0, 0);
  const by = {};
  let all = 0;
  for (const [key, st] of Object.entries(files)) {
    if (!key.startsWith(`${tool}:`)) continue;
    for (const [k, w] of Object.entries(st.hours || {})) {
      const [y, m, d] = k.slice(0, 10).split('-').map(Number);
      if (new Date(y, m - 1, d, Number(k.slice(11, 13))).getTime() < start) continue;
      all += w;
      const folder = k.slice(14);
      if (folder) { const p = projectOf(folder); by[p] = (by[p] || 0) + w; }
    }
  }
  return Object.fromEntries(Object.entries(by).map(([p, w]) => [p, all ? w / all * percent : 0]));
}

// An even share of what was left when today began. `h` is the remembered limit, see track().
// With `fixed`, the user chose the percentage for a day.
function dailyBudget(l, h, now = Date.now(), fixed = null) {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const tomorrow = new Date(midnight).setDate(new Date(midnight).getDate() + 1);
  const start = l.resetsAt - l.minutes * 60e3;
  // A new day, or a reset part-way through this one, starts the count again.
  if (!h.day || h.day.midnight !== midnight || l.percent < h.day.percent) h.day = { midnight, percent: l.percent, since: h.day && h.day.midnight !== midnight ? midnight : Math.max(midnight, start, h.from || 0, h.day ? 0 : now) };
  const { percent, since } = h.day;
  if (l.resetsAt <= since || since >= tomorrow || percent >= 100) return null; // no part of this window is today
  const budget = fixed || Math.max(1, Math.round((100 - percent) * (Math.min(tomorrow, l.resetsAt) - since) / (l.resetsAt - since)));
  const used = Math.max(0, Math.round(l.percent - percent));
  return { budget, used, over: used > budget, text: `Today: ${used}% used of ${fixed ? 'your' : 'a'} ${budget}% daily budget` };
}

const roomIn = t => {
  const live = t.limits.filter(l => !l.expired && l.short);
  return live.length ? Math.max(0, Math.round(100 - Math.max(...live.map(l => l.percent)))) : null;
};

// Buddy's tank holds what is left in the tool with the most room. He only sleeps when every tool is used up.
function mood(tools, warnAt = 80) {
  const known = tools.map(t => ({ t, room: roomIn(t) })).filter(x => x.room !== null);
  if (!known.length) return { level: 100, mood: 'happy', text: 'No limits in use' };
  const best = known.reduce((a, b) => (b.room > a.room ? b : a));
  const worst = known.reduce((a, b) => (b.room < a.room ? b : a));
  if (!best.room) return { level: 0, mood: 'asleep', text: 'Everything is used up. Buddy is asleep.' };
  if (worst.room <= 100 - warnAt) return { level: best.room, mood: 'worried', text: worst.room ? `${worst.t.name} is running low: ${worst.room}% left` : `${worst.t.name} is used up. ${best.t.name} has ${best.room}% left` };
  return { level: best.room, mood: 'happy', text: best.room >= 50 ? 'Plenty left' : 'Getting lower, but fine' };
}

// The logo's shapes, with the liquid at `level` percent and a face to match.
function buddySvg({ level, mood: m }) {
  const body = 'M128 44C176 44 204 76 204 122V190C204 206 190 216 176 208L164 200C156 195 148 196 142 202L138 206C132 212 124 212 118 206L114 202C108 196 100 195 92 200L80 208C66 216 52 206 52 190V122C52 76 80 44 128 44Z';
  const top = 206 - level * 1.5; // the surface, from the feet to the crown
  const mid = top + (212 - top) * 0.5;
  const wave = (y, a) => `M40 ${y + a * 0.2}C70 ${y - a} 98 ${y - a} 128 ${y}S188 ${y + a} 216 ${y - a * 0.2}V230H40Z`;
  const eyes = m === 'asleep'
    ? '<g fill="none" stroke="white" stroke-width="7" stroke-linecap="round"><path d="M89 114Q102 126 115 114"/><path d="M141 114Q154 126 167 114"/></g><g fill="none" stroke="white" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><path d="M150 66H166L150 84H166"/><path d="M174 80H184L174 92H184" stroke-width="5"/></g>'
    : `<g fill="white"><ellipse cx="102" cy="112" rx="13" ry="18"/><ellipse cx="154" cy="112" rx="13" ry="18"/></g><g fill="#14102b"><circle cx="${m === 'worried' ? 102 : 106}" cy="${m === 'worried' ? 119 : 116}" r="7.5"/><circle cx="${m === 'worried' ? 154 : 158}" cy="${m === 'worried' ? 119 : 116}" r="7.5"/></g>`
      + (m === 'worried' ? '<g fill="none" stroke="white" stroke-width="7" stroke-linecap="round"><path d="M86 88L108 80"/><path d="M170 88L148 80"/><path d="M118 152Q128 142 138 152"/></g><path d="M184 84C190 94 192 98 188 103C184 107 177 104 177 98C177 94 181 90 184 84Z" fill="#8fdcff"/>' : '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="28 27 200 200" width="200" height="200"><defs>`
    + '<linearGradient id="qb-glass" x1="0" y1="0" x2=".8" y2="1"><stop offset="0" stop-color="#5a5083"/><stop offset=".64" stop-color="#3d355f"/></linearGradient>'
    + '<linearGradient id="qb-blue" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3bbfff"/><stop offset="1" stop-color="#1787fa"/></linearGradient>'
    + '<linearGradient id="qb-orange" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffb450"/><stop offset="1" stop-color="#ff731c"/></linearGradient>'
    + `<clipPath id="qb-tank"><path d="${body}"/></clipPath></defs>`
    + `<path d="${body}" fill="url(#qb-glass)" stroke="#27194c" stroke-width="17" stroke-linejoin="round"/>`
    + (level > 0 ? `<g clip-path="url(#qb-tank)"><path d="${wave(top, 12)}" fill="url(#qb-blue)"/><path d="${wave(mid, -10)}" fill="url(#qb-orange)"/></g>` : '')
    + `<path d="${body}" fill="none" stroke="white" stroke-width="9" stroke-linejoin="round"/>${eyes}</svg>`;
}

// Statuspage words, mildest first.
const STATES = ['operational', 'under_maintenance', 'degraded_performance', 'partial_outage', 'major_outage'];
const STATE_TEXT = { operational: 'working normally', under_maintenance: 'under maintenance', degraded_performance: 'slower than usual', partial_outage: 'partly down', major_outage: 'down' };
const PARTS = { claude: ['Claude Code'], codex: ['Codex API', 'CLI', 'VS Code extension'] };
function serviceState(tool, summary) {
  const found = (summary.components || []).filter(c => PARTS[tool].includes(c.name) && STATES.includes(c.status));
  if (!found.length) return null;
  const state = found.map(c => c.status).sort((a, b) => STATES.indexOf(b) - STATES.indexOf(a))[0];
  return { state, text: STATE_TEXT[state], ok: state === 'operational', down: STATES.indexOf(state) >= 3 };
}

module.exports = { weigh, sizeOf, note, noteOwn, savings, prune, whereItWent, folderShares, dailyBudget, mood, buddySvg, serviceState };
