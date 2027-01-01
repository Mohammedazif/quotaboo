'use strict';
// Works out where usage went, what to spend today, and how Buddy feels about it.
const pad = n => String(n).padStart(2, '0');
const KEEP_MS = 35 * 864e5;
const { aiOf } = require('./accounts.js');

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
function noteOwn(st, ts, weight, replies = 1) {
  if (!(Date.now() - new Date(ts) < OWN_MS)) return;
  st.own = st.own || {};
  const o = st.own[dayKey(ts)] = st.own[dayKey(ts)] || [0, 0];
  o[0] += replies; o[1] = Math.round(o[1] + weight);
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

// What could have been saved, per day: st.coach day -> [all weight, long chats, deep effort's output, returns after a break].
// Where each tool acts when 200K is set: Claude Code does it about 33K early.
const COMPACT_AT = { claude: 167e3, codex: 200e3, grok: 200e3, antigravity: 200e3 };
// replies: Grok only records whole turns, so one entry can stand for many replies of this average size.
// began: when the reply was asked for. rewritten: what then had to be read again in full; Claude charges more for that.
function noteCoach(st, ts, { tool, weight, size, output, effort, rewritten = 0, replies = 1, began = ts }) {
  if (!(Date.now() - new Date(ts) < KEEP_MS)) return;
  st.coach = st.coach || {};
  const c = st.coach[dayKey(ts)] = st.coach[dayKey(ts)] || [0, 0, 0, 0];
  const t = Date.parse(ts);
  c[0] += weight;
  // After a summary a chat grows again from about 30K, so on average it would have been half-way. Making summaries costs
  // about 1K a reply. A fifth is taken off, because replaying real chats gave a little less.
  if (size > COMPACT_AT[tool]) c[1] += replies * Math.max(0, 0.8 * (0.1 * (size - (COMPACT_AT[tool] + 30e3) / 2) - 1e3));
  if (/^(xhigh|max)$/.test(effort || '')) c[2] += 5 * output;
  // After an hour the cached chat is gone and all of it is written again. Notes for a new chat are about 15K.
  if (st.at && Date.parse(began) - st.at > 3600e3 && rewritten > 50e3) c[3] += (tool === 'claude' ? 1.25 : 1) * (rewritten - 15e3);
  st.at = Math.max(st.at || 0, t);
  st.coach[dayKey(ts)] = c.map(Math.round);
}

// Suggestions from the last 14 days, the largest saving first. `save` is a percentage, or null when it can't be estimated.
function tips(files, tools, autoCompact, now = Date.now()) {
  const first = new Date(now); first.setDate(first.getDate() - 13);
  const out = [];
  for (const [tool, t] of Object.entries(tools)) {
    const sum = [0, 0, 0, 0];
    let replies = 0;
    for (const [key, st] of Object.entries(files)) {
      if (!key.startsWith(`${tool}:`)) continue;
      for (const [d, c] of Object.entries(st.coach || {})) if (d >= dayKey(first)) c.forEach((n, i) => { sum[i] += n; });
      for (const [d, [n]] of Object.entries(st.own || {})) if (d >= dayKey(first)) replies += n;
    }
    if (replies < 100 || !sum[0] || !t.bin) continue;
    const part = i => Math.round(sum[i] / sum[0] * 100);
    const set = autoCompact[tool];
    if (part(1) >= 5 && set && set.at === null) out.push({ id: `compact-${tool}`, tool, save: part(1), title: 'Turn on auto-compact', text: `Auto-compact ${t.name} chats at ${set.unit ? `${set.suggest}% of the maximum, about ` : ''}200K tokens.`, action: 'compact', value: set.suggest || 200, unit: set.unit || 'K' });
    if (part(3) >= 5) out.push({ id: `return-${tool}`, tool, save: part(3), title: 'Start fresh after a break', text: `Reopening a long ${t.name} chat costs more. Continue in a new one.`, action: 'chats' });
    if (part(2) >= 10) out.push({ id: `effort-${tool}`, tool, save: null, share: part(2), title: 'Lower effort for simple tasks', text: `Highest effort levels made up ${part(2)}% of usage.`, action: 'effort' });
  }
  return out.sort((a, b) => (b.save || 0) - (a.save || 0) || (b.share || 0) - (a.share || 0));
}

// The chat a log belongs to. Claude keeps the logs of subagents in a folder named after their chat.
const chatOf = key => { const f = key.slice(key.indexOf(':') + 1).split('/'); return /^claude(-\d)?:/.test(key) ? (f[1] || f[0]).replace(/\.jsonl$/, '') : f[f.length - 1].replace(/\.jsonl$/, '').slice(-36); };

// Splits the used part of a weekly limit between chats, like folderShares does between projects.
function chatShares(files, tool, from, percent) {
  const start = new Date(from).setMinutes(0, 0, 0);
  const by = {};
  let all = 0;
  for (const [key, st] of Object.entries(files)) {
    if (!key.startsWith(`${tool}:`)) continue;
    for (const [k, w] of Object.entries(st.hours || {})) {
      const [y, m, d] = k.slice(0, 10).split('-').map(Number);
      if (new Date(y, m - 1, d, Number(k.slice(11, 13))).getTime() < start) continue;
      all += w;
      const id = st.sub ? 'subagents' : chatOf(key);
      const c = by[id] = by[id] || { weight: 0, folder: k.slice(14), last: 0 };
      c.weight += w;
      c.last = Math.max(c.last, ...Object.values(st.last || {}));
    }
  }
  return Object.entries(by).map(([id, c]) => ({ id, ...c, share: all ? Math.round(c.weight / all * percent * 10) / 10 : 0 })).sort((a, b) => b.weight - a.weight);
}

// Whether the plan suits the way it is used, from the highest point of each finished week.
function planFit(weeks, name, free) {
  const done = weeks.filter(w => !w.current);
  if (done.length < 4) return null;
  const full = done.filter(w => w.peak >= 95).length;
  const top = Math.max(...done.map(w => w.peak));
  const count = `${full} of the last ${done.length} weeks`;
  if (full / done.length >= 0.4) return { fit: 'tight', text: `${name}: ${count} reached 95%. A bigger plan may suit you.` };
  if (top < 50 && !free) return { fit: 'roomy', text: `${name}: peak was ${top}% in ${done.length} weeks. A smaller plan may be enough.` };
  return { fit: 'good', text: `${name}: your plan fits. ${full ? `${count} reached 95%.` : `Peak was ${top}%.`}` };
}

// When a tool is nearly used up and another has room: where the work could go. Never to another account of the same AI,
// because accounts are for keeping things apart, and the AIs don't allow using them to get around a limit. Nor to one that
// you have switched off in the settings or don't use: Antigravity reports its limits as soon as it is installed.
function switchTo(tools, id, urgentAt, settings = {}) {
  const live = t => t.limits.filter(l => l.short && !l.expired);
  const full = live(tools[id]).filter(l => l.percent >= urgentAt).sort((a, b) => b.resetsAt - a.resetsAt)[0];
  if (!full) return null;
  // The one that lasts longest. Where that isn't known yet, a paid plan counts as two hours and a free one as half an hour.
  const hours = t => (t.lasts ? t.lasts.hours : t.free ? 0.5 : 2);
  const best = Object.entries(tools).filter(([k, t]) => aiOf(k) !== aiOf(id) && t.bin && !t.dormant && settings[`show${t.own}`] !== false && live(t).length && !(t.service && t.service.down) && roomIn(t) >= 20 && roomIn(t) > (t.reserve || 0) && hours(t) >= 0.5)
    .sort(([, a], [, b]) => hours(b) - hours(a) || roomIn(b) - roomIn(a)).map(([k, t]) => ({ to: k, name: t.name, left: roomIn(t), lasts: t.lasts ? t.lasts.text : null }))[0];
  return best ? { from: id, limit: { '5h': '5h limit', wk: 'week', mo: 'month' }[full.short] || 'limit', percent: Math.round(full.percent), resetsAt: full.resetsAt, ...best } : null;
}

// Drops detail that is too old to be shown.
function prune(st, now = Date.now()) {
  const d = new Date(now - KEEP_MS);
  const first = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  for (const o of [st.why, st.hours, st.coach]) for (const k of Object.keys(o || {})) if (k < first) delete o[k];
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
  return { budget, used, over: used > budget, text: `Today: ${used}% of ${budget}% daily budget used` };
}

// ---- How long what is left would last.
// A percentage alone says little: 90% of a small plan can be less than 30% of a big one. So what 1% is worth is measured
// from your own use, and compared with what you usually use in an hour of work.

const hourKey = t => `${dayKey(t)} ${pad(new Date(t).getHours())}`;
// All use per hour: tool -> 'day hour' -> weight.
function hourly(files) {
  const out = {};
  for (const [key, st] of Object.entries(files)) {
    const tool = key.slice(0, key.indexOf(':'));
    const by = out[tool] = out[tool] || {};
    for (const [k, w] of Object.entries(st.hours || {})) by[k.slice(0, 13)] = (by[k.slice(0, 13)] || 0) + w;
  }
  return out;
}

// What an hour of work usually takes: the middle of the last two weeks. An AI you rarely use gets the pace of the others.
function usualPace(hours, now = Date.now()) {
  const first = hourKey(now - 14 * 864e5);
  const lately = by => Object.entries(by).filter(([h]) => h >= first).map(([, w]) => w);
  const middle = list => (list.length >= 10 ? list.sort((a, b) => a - b)[list.length >> 1] : null);
  const all = middle(Object.values(hours).flatMap(lately));
  const own = Object.fromEntries(Object.entries(hours).map(([id, by]) => [id, middle(lately(by))]));
  return id => own[id] || all;
}

function workText(h) {
  if (h >= 100) return { text: 'over 100 h of work', short: '100+ h' };
  if (h < 0.05) return { text: 'a few minutes of work', short: '<5 min' };
  const n = h < 0.95 ? `${Math.max(1, Math.round(h * 12)) * 5} min` : `${h < 3 ? Math.round(h * 2) / 2 : h < 10 ? Math.round(h) : Math.round(h / 5) * 5} h`;
  return { text: `about ${n} of work`, short: `~${n}` };
}

// l: a limit. h: what is remembered about its window, see track(); null when it hasn't started. by: this AI's use per hour.
// pace: see usualPace. seen: what 1% was worth in earlier windows on the same plan, by the time they ended.
function lasting(l, h, by, pace, seen, now = Date.now()) {
  const percent = l.exact ?? l.percent;
  const enough = l.exact === undefined ? 5 : 1; // whole percents say little until some are used
  let each = 0;
  let fast = 0;
  if (h) {
    const start = Math.max(l.resetsAt - l.minutes * 60e3, h.from);
    const used = Object.entries(by).filter(([k]) => k >= hourKey(start));
    const weight = used.reduce((n, [, w]) => n + w, 0);
    const part = percent - h.base;
    // Exact from the first reading on. Until that says enough, everything since the hour it began in counts.
    h.mark = h.mark || { percent, weight };
    const more = percent - h.mark.percent;
    each = more >= enough ? (weight - h.mark.weight) / more : part >= enough ? weight / part : 0;
    if (part >= enough * 2) {
      if (each > 0) seen[h.resetsAt] = Math.round(each);
      for (const k of Object.keys(seen).sort().slice(0, -6)) delete seen[k];
    }
    if (part >= 10) {
      fast = weight / Math.max(1, Math.min(used.length, (now - start) / 3600e3)); // you may be going faster than usual
    }
  }
  const earlier = Object.values(seen).sort((a, b) => a - b);
  const worth = each > 0 ? each : earlier[earlier.length >> 1];
  if (!worth || !pace) return null;
  l.perPercent = Math.round(worth / Math.max(pace, fast) * 1e4) / 1e4; // hours of work in 1% of it, for the time after a reset
  if (percent >= 100) return null;
  const hours = worth * (100 - percent) / Math.max(pace, fast);
  return { hours: Math.round(hours * 100) / 100, ...workText(hours) };
}

// How long you can go on with an AI: until the first limit that is used up before it resets.
function staying(t, now = Date.now()) {
  const known = t.limits.filter(l => l.short && !l.expired && l.lasts);
  const stops = known.filter(l => l.resetsAt && l.lasts.hours * 3600e3 < l.resetsAt - now);
  const by = (a, b) => a.lasts.hours - b.lasts.hours;
  const l = stops.sort(by)[0] || known.sort(by).pop();
  return l ? l.lasts : null;
}

const roomIn = t => {
  const live = t.limits.filter(l => !l.expired && l.short);
  return live.length ? Math.max(0, Math.round(100 - Math.max(...live.map(l => l.percent)))) : null;
};

// Buddy's tank holds what is left in the AI that would last you the longest. He only sleeps when every AI is used up.
// "Plenty" and "enough" are about hours of your work, never about a percentage, which means little without the plan.
function mood(tools, warnAt = 80) {
  const known = tools.map(t => ({ name: t.name, ai: t.ai, room: roomIn(t), lasts: t.lasts || null, early: t.limits.some(l => l.short && !l.expired && l.forecast && l.forecast.over) })).filter(x => x.room !== null);
  if (!known.length) return { level: 100, mood: 'happy', text: 'No limits in use', alerts: [] };
  const hours = x => (!x.room ? -2 : x.lasts ? x.lasts.hours : -1);
  const best = known.reduce((a, b) => ((hours(b) - hours(a) || b.room - a.room) > 0 ? b : a));
  const worst = known.reduce((a, b) => (b.room < a.room ? b : a));
  if (!best.room) return { level: 0, mood: 'asleep', text: 'All limits used up', alerts: ['All limits used up'] };
  // Every warning that is true now, the most serious first. The dashboard lists them all, and small displays show the first.
  const low = known.filter(x => x.room <= 100 - warnAt).sort((a, b) => a.room - b.room);
  // Another account of the same AI is no way around its limit, so only another AI is named.
  const other = known.filter(x => x.room && (!x.ai || x.ai !== worst.ai)).sort((a, b) => hours(b) - hours(a) || b.room - a.room)[0];
  const alerts = low.map(x => (x.room ? `${x.name} is running low: ${x.room}% left` : `${x.name} is used up${other && x === low[0] ? `. ${other.name} has ${other.room}% left` : ''}`));
  const early = known.filter(x => x.early && !low.includes(x)).map(x => x.name);
  if (early.length) alerts.push(`${early.length > 2 ? `${early.length} AIs` : early.join(' and ')} may run out early`);
  const say = (text, feeling = 'happy') => ({ level: best.room, mood: feeling, text, alerts });
  if (alerts.length) return say(alerts[0], low.length ? 'worried' : 'happy');
  if (!best.lasts) return say(`${known.length > 1 ? `${best.name} has ` : ''}${best.room}% left`);
  if (best.lasts.hours >= 3) return say(best.lasts.hours >= 10 ? 'Plenty left' : 'Enough left');
  return say(`${known.length > 1 ? `${best.name} has ${best.lasts.text}` : `${best.lasts.text[0].toUpperCase()}${best.lasts.text.slice(1)}`} left`);
}

// The logo's shapes, with the liquid at `level` percent and a face to match.
function buddySvg({ level, mood: m }) {
  const body = 'M128 44C176 44 204 76 204 122V190C204 206 190 216 176 208L164 200C156 195 148 196 142 202L138 206C132 212 124 212 118 206L114 202C108 196 100 195 92 200L80 208C66 216 52 206 52 190V122C52 76 80 44 128 44Z';
  const top = 206 - level * 1.5; // the surface, from the feet to the crown
  const mid = top + (212 - top) * 0.5;
  const wave = (y, a) => `M40 ${y + a * 0.2}C70 ${y - a} 98 ${y - a} 128 ${y}S188 ${y + a} 216 ${y - a * 0.2}V230H40Z`;
  // Signs have a dark edge and sit on the corner, so they can be read at every level, on dark and light backgrounds.
  const edge = 'stroke="#27194c" stroke-width="7" stroke-linejoin="round"';
  const badge = (fill, sign) => `<circle cx="200" cy="55" r="22" fill="${fill}" ${edge}/><path d="${sign}" fill="none" stroke="#27194c" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`;
  const expression = {
    waiting: `<circle cx="128" cy="149" r="7" fill="white"/>${badge('#ffce57', 'M192 50q0-8 8-8t8 7q0 5-5 8-3 2-3 5M200 69v.1')}`,
    working: `<path d="M118 147q10 8 20 0" fill="none" stroke="white" stroke-width="6" stroke-linecap="round"/>${badge('white', 'M190 55v.1M200 55v.1M210 55v.1')}`,
    celebrating: `<path d="M108 143q20 30 40 0Z" fill="white"/><g fill="#ffce57" paint-order="stroke" ${edge}><path d="M200 32l6.5 17 17 6.5-17 6.5-6.5 17-6.5-17-17-6.5 17-6.5Z"/><path d="M50 40l4 10 10 4-10 4-4 10-4-10-10-4 10-4Z"/></g>`,
  }[m] || '';
  const eyes = m === 'asleep'
    ? '<g fill="none" stroke="white" stroke-width="7" stroke-linecap="round"><path d="M89 114Q102 126 115 114"/><path d="M141 114Q154 126 167 114"/></g><g fill="none" stroke="white" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><path d="M150 66H166L150 84H166"/><path d="M174 80H184L174 92H184" stroke-width="5"/></g>'
    : `<g class="eyes"><g fill="white"><ellipse cx="102" cy="112" rx="13" ry="18"/><ellipse cx="154" cy="112" rx="13" ry="18"/></g><g class="look" fill="#14102b"><circle cx="${m === 'worried' ? 102 : 106}" cy="${m === 'worried' ? 119 : 116}" r="7.5"/><circle cx="${m === 'worried' ? 154 : 158}" cy="${m === 'worried' ? 119 : 116}" r="7.5"/></g></g>`
      + (m === 'worried' ? '<g fill="none" stroke="white" stroke-width="7" stroke-linecap="round"><path d="M86 88L108 80"/><path d="M170 88L148 80"/><path d="M118 152Q128 142 138 152"/></g><path d="M183 82C189 93 191 97 187 102C183 107 176 104 176 97C176 93 179 89 183 82Z" fill="#d6f3ff" stroke="#27194c" stroke-width="5" stroke-linejoin="round" paint-order="stroke"/>' : '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="28 27 200 200" width="200" height="200"><defs>`
    + '<linearGradient id="qb-glass" x1="0" y1="0" x2=".8" y2="1"><stop offset="0" stop-color="#5a5083"/><stop offset=".64" stop-color="#3d355f"/></linearGradient>'
    + '<linearGradient id="qb-blue" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3bbfff"/><stop offset="1" stop-color="#1787fa"/></linearGradient>'
    + '<linearGradient id="qb-orange" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffb450"/><stop offset="1" stop-color="#ff731c"/></linearGradient>'
    + `<clipPath id="qb-tank"><path d="${body}"/></clipPath></defs>`
    + `<path d="${body}" fill="url(#qb-glass)" stroke="#27194c" stroke-width="17" stroke-linejoin="round"/>`
    + (level > 0 ? `<g clip-path="url(#qb-tank)"><path d="${wave(top, 12)}" fill="url(#qb-blue)"/><path d="${wave(mid, -10)}" fill="url(#qb-orange)"/></g>` : '')
    + `<path d="${body}" fill="none" stroke="white" stroke-width="9" stroke-linejoin="round"/>${eyes}${expression}</svg>`;
}

// Statuspage words, mildest first.
const STATES = ['operational', 'under_maintenance', 'degraded_performance', 'partial_outage', 'major_outage'];
const STATE_TEXT = { operational: 'working normally', under_maintenance: 'under maintenance', degraded_performance: 'slower than usual', partial_outage: 'partly down', major_outage: 'down' };
const PARTS = { claude: ['Claude Code'], codex: ['Codex API', 'CLI', 'VS Code extension'] };
// xAI and Google publish lists of incidents instead. What is still open there and touches the tool counts.
// Google's list is only about its Cloud products, so what it says about Antigravity is a hint.
const FEEDS = {
  grok: text => (/<rss[\s>]/.test(text) ? [...text.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => m[1]).filter(i => /<title>(?:<!\[CDATA\[)?\[Grok (?:Build: Terminal UI|API: Chat)/.test(i))
    .map(i => [...i.matchAll(/<category[^>]*>([^<]*)</g)].map(m => m[1].trim().toLowerCase())).filter(c => c.length && !c.includes('resolved')).map(c => c.find(x => x === 'outage' || x === 'disruption')) : null),
  antigravity: list => (Array.isArray(list) ? list.filter(i => !i.end && (i.affected_products || []).some(p => /antigravity|gemini api/i.test(p.title))).map(i => ({ SERVICE_OUTAGE: 'outage', SERVICE_DISRUPTION: 'disruption' })[i.status_impact]) : null),
};
const FEED_TEXT = { grok: { outage: 'down', disruption: 'having problems' }, antigravity: { outage: 'possibly down (Google Cloud reports an outage)', disruption: 'possibly having problems (Google Cloud reports some)' } };
function serviceState(tool, summary) {
  if (FEEDS[tool]) {
    const open = FEEDS[tool](summary);
    if (!open) return null;
    const state = ['outage', 'disruption'].find(s => open.includes(s));
    return { state: state || 'operational', text: state ? FEED_TEXT[tool][state] : STATE_TEXT.operational, ok: !state, down: state === 'outage' };
  }
  const found = (summary.components || []).filter(c => PARTS[tool].includes(c.name) && STATES.includes(c.status));
  if (!found.length) return null;
  const state = found.map(c => c.status).sort((a, b) => STATES.indexOf(b) - STATES.indexOf(a))[0];
  return { state, text: STATE_TEXT[state], ok: state === 'operational', down: STATES.indexOf(state) >= 3 };
}

module.exports = { hourly, usualPace, lasting, staying, weigh, sizeOf, note, noteOwn, noteCoach, tips, chatOf, chatShares, planFit, switchTo, savings, prune, whereItWent, folderShares, dailyBudget, mood, buddySvg, serviceState };
