'use strict';
const vscode = acquireVsCodeApi();
const app = document.getElementById('app');
const saved = vscode.getState() || {};
let withCache = Boolean(saved.withCache);
let showTable = Boolean(saved.showTable);
let allFolders = false;
let allSessions = false;
let openFolder = null;
let only = saved.only || null; // tool id when filtered, otherwise null
let last = null;
let view = saved.view && saved.view !== 'home' ? saved.view : 'overview'; // a tab, or 'cleanup'
const remember = () => vscode.setState({ withCache, showTable, only, celebrated, view });
const go = to => { view = to; openFolder = null; remember(); render(); scrollTo(0, 0); };

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'style') Object.assign(e.style, v);
    else if (k.startsWith('on') || k === 'className' || k === 'tabIndex') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.filter(k => k !== null && k !== undefined && k !== false));
  return e;
}
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const fmt = n => compact.format(n);
const total = u => u.input + u.output + (withCache ? u.cached : 0);
const color = id => `var(--${id})`;
const key = id => el('span', { className: 'key', style: { background: color(id) } });

// Buddy arrives as a drawing made by the collector.
let celebrated = saved.celebrated || null;
function buddy(b) {
  const art = document.importNode(new DOMParser().parseFromString(b.svg, 'image/svg+xml').documentElement, true);
  const box = el('div', { className: `buddy ${b.mood}`, role: 'img', 'aria-label': `Buddy is ${b.mood}: ${b.text}` });
  box.append(art);
  return box;
}

function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['var(--claude)', 'var(--codex)', 'var(--grok)', 'var(--warn)'];
  const box = el('div', { className: 'confetti', 'aria-hidden': 'true' }, ...Array.from({ length: 70 }, (_, i) =>
    el('i', { style: { left: `${Math.random() * 100}%`, background: colors[i % 4], animationDelay: `${Math.random() * 0.9}s`, animationDuration: `${2 + Math.random() * 1.6}s` } })));
  document.body.append(box);
  setTimeout(() => box.remove(), 5000);
}

function limitRow(id, l) {
  const head = right => el('div', { className: 'row' }, el('span', {}, l.label), right);
  if (l.expired) return el('div', {}, head(el('span', { className: 'muted' }, 'no current reading')), el('p', { className: 'muted small' }, `Last window ended ${l.resetLabel}`));
  if (l.idle) return el('div', {}, head(el('b', { className: 'num' }, '0% used')), el('div', { className: 'track' }), el('p', { className: 'muted small' }, 'Not started. The clock starts when you next use it.'));
  const p = Math.min(100, l.percent);
  const level = l.level === 'urgent' ? ['var(--crit)', '⛔ '] : l.level ? ['var(--warn)', '⚠ '] : [color(id), ''];
  return el('div', {}, head(el('b', { className: 'num' }, `${level[1]}${Math.round(l.percent)}% used`)),
    el('div', { className: 'track', role: 'meter', 'aria-valuenow': p, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': `${l.label} limit used` },
      el('div', { className: 'fill', style: { width: `${p}%`, background: level[0] } })),
    ...[l.resetLabel && `Resets ${l.resetLabel}`, l.forecast && l.forecast.text, l.budget && l.budget.text].filter(Boolean).map(x => el('p', { className: 'muted small' }, x)));
}

function planRow(id, t) {
  const edit = label => el('button', { className: 'link', onclick: () => vscode.postMessage({ setPlanDate: id }) }, label);
  if (!t.planEnds) return el('div', { className: 'row' }, el('span', { className: 'muted' }, 'Plan period ends'), edit('Set date'));
  const n = t.planDaysLeft;
  return el('div', { className: 'row' }, el('span', { className: 'muted' }, n < 0 ? 'Plan period ended' : 'Plan period ends'),
    el('span', {}, `${t.planEndsLabel}${n < 0 ? '' : ` (${n} day${n === 1 ? '' : 's'})`} `, t.planEndsManual ? edit('Edit') : null));
}

function change(t) {
  const before = total(t.prev7);
  if (!before) return '';
  const p = Math.round((total(t.d7) - before) / before * 100);
  return p ? `${p > 0 ? '▲' : '▼'} ${Math.abs(p)}% on previous 7` : 'same as previous 7';
}

function toolCard(id, t) {
  return el('section', { className: 'card stack' },
    el('div', { className: 'row' }, el('h2', {}, key(id), t.name), el('span', { className: 'muted small' }, t.plan ? `${t.plan[0].toUpperCase()}${t.plan.slice(1)} plan` : '')),
    ...(t.limits.length ? t.limits.map(l => limitRow(id, l)) : [el('p', { className: 'muted' }, 'No limit data yet.')]),
    el('div', { className: 'facts' }, ...t.extras.filter(x => !x.none).flatMap(x => [
      el('div', { className: 'row' }, el('span', { className: 'muted' }, x.label), el(x.good ? 'b' : 'span', {}, x.value)),
      x.tip || x.hint ? el('div', { className: 'row small even' }, el('span', { className: 'muted' }, [x.tip, x.hint].filter(Boolean).join(' ')),
        x.canDismiss ? el('button', { className: 'link', onclick: () => vscode.postMessage({ resetUsed: x.key }) }, 'I used it') : null) : null]), planRow(id, t)),
    el('p', { className: 'muted small foot' }, [t.service && t.service.ok && 'Service working normally', t.limitsAtLabel && `Limits checked ${t.limitsAtLabel}`, t.limitsError].filter(Boolean).join(' · ')));
}

// Everything that needs a decision, in one place, most urgent first.
const SOON = 3 * 864e5;
function attention(data, tools, sessions) {
  const out = [];
  const add = (text, label, onclick, kind = '⚠') => out.push(el('li', {}, el('span', { className: kind === '⚠' ? 'sign' : 'sign good', 'aria-hidden': 'true' }, kind), el('span', {}, text), label ? el('button', { className: 'link', onclick }, label) : null));
  for (const [, t] of tools) if (t.service && !t.service.ok) add(`${t.name} is ${t.service.text}. This isn't your limit.`);
  const limits = tools.flatMap(([, t]) => t.limits.filter(l => !l.expired && !l.idle).map(l => [t, l, `${t.name} ${l.short === '5h' ? '5h limit' : l.label.toLowerCase()}`]));
  for (const [, l, name] of limits) {
    if (l.forecast && l.forecast.over) add(`${name}: ${l.forecast.text.replace(/^At this pace, /, '')} at this pace`);
    else if (l.level) add(`${name} is ${Math.round(l.percent)}% used`);
  }
  for (const [t, l] of limits) if (l.budget && l.budget.over) add(`${t.name} today: ${l.budget.used}% used, over the ${l.budget.budget}% daily budget`, 'Change', () => go('settings'));
  if (data.left && !only && data.left.note) add(`${data.left.note}.`);
  if (data.storage.disk && data.storage.disk.low) add(`Your disk is almost full: ${bytes(data.storage.disk.free)} free`, 'Clean up', openCleanup);
  const long = sessions.filter(s => s.long).length;
  if (long) add(`${long} open chat${long === 1 ? ' is' : 's are'} very long, which uses up limits faster`, 'See chats', () => go('chats'));
  for (const [, t] of tools) for (const x of t.extras) if (x.canDismiss && x.expiresAt - Date.now() < SOON) add(`${t.name} free reset: ${x.value}`, null, null, '★');
  return section('Needs attention', null, out.length ? el('ul', { className: 'todo' }, ...out) : el('p', { className: 'muted' }, 'Nothing right now.'));
}

function workingNow(sessions, folders) {
  const busy = sessions.filter(s => s.busy);
  return section('Working now', sessions.length ? el('button', { className: 'link', onclick: () => go('chats') }, `All ${sessions.length} open chats`) : null,
    busy.length ? table(['Chat', 'AI', 'Folder'], busy.slice(0, 5).map(s => [el('span', { className: 'clip', title: s.name }, s.name), who(s.tool), el('span', { title: s.path || '' }, s.folder)]), 3)
      : el('p', { className: 'muted' }, folders.length ? `No chat is replying. Last worked in ${folders[0].name}, ${folders[0].lastLabel}.` : 'No chat is replying.'));
}

const tip = el('div', { className: 'tip small', hidden: '' });
document.body.append(tip);
function showTip(e, day, tools, i) {
  tip.replaceChildren(el('b', {}, day), ...tools.map(([id, t]) =>
    el('div', {}, el('span', {}, key(id), t.name), el('span', { className: 'num' }, fmt(total(t.daily[i]))))));
  tip.hidden = false;
  const r = e.currentTarget.getBoundingClientRect();
  tip.style.left = `${Math.max(4, Math.min(r.right + 6, innerWidth - tip.offsetWidth - 4))}px`;
  tip.style.top = `${Math.max(4, r.top)}px`;
}
const hideTip = () => { tip.hidden = true; };

function niceMax(v) {
  if (!v) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 3, 4, 5, 10].map(m => m * p).find(m => m >= v);
}

function chart(tools) {
  const days = tools[0][1].daily.map(d => d.label);
  const max = niceMax(Math.max(...days.map((_, i) => tools.reduce((s, [, t]) => s + total(t.daily[i]), 0))));
  return [
    el('div', { className: 'legend small' }, ...tools.map(([id, t]) => el('span', {}, key(id), t.name))),
    el('div', { className: 'chart' },
      ...[1, 0.5].map(f => el('div', { className: 'grid', style: { bottom: `${f * 100}%` } }, el('span', {}, fmt(max * f)))),
      el('div', { className: 'cols' }, ...days.map((day, i) => {
        const label = `${day}: ${tools.map(([, t]) => `${t.name} ${fmt(total(t.daily[i]))}`).join(', ')}`;
        const show = e => showTip(e, day, tools, i);
        return el('div', { className: 'col', tabIndex: 0, role: 'img', 'aria-label': label, onmouseenter: show, onfocus: show, onmouseleave: hideTip, onblur: hideTip },
          ...tools.filter(([, t]) => total(t.daily[i])).map(([id, t]) =>
            el('div', { className: 'seg', style: { height: `${total(t.daily[i]) / max * 100}%`, background: color(id) } })));
      }))),
    el('div', { className: 'axis muted small' }, el('span', {}, days[0]), el('span', {}, days[14]), el('span', {}, 'Today')),
  ];
}

// A row that is an element instead of a list of cells spans the whole table.
// texts: how many of the first columns are words, which line up on the left. Numbers line up on the right.
const table = (head, rows, texts = 1) => el('div', { className: 'scroll' }, el('table', { className: `num t${texts}` },
  el('thead', {}, el('tr', {}, ...head.map(h => el('th', {}, h)))),
  el('tbody', {}, ...rows.map(r => el('tr', {}, ...(Array.isArray(r) ? r.map(c => el('td', {}, c)) : [el('td', { colspan: head.length }, r)]))))));

const ROWS = 15;
const section = (title, button, ...body) => el('section', { className: 'card' }, el('div', { className: 'row head' }, el('h2', {}, title), button || null), ...body);
const showAll = (n, on, fn) => (n > ROWS ? el('button', { onclick: () => { fn(); render(); } }, on ? 'Show fewer' : `Show all ${n}`) : null);
const who = id => el('span', {}, key(id), last.data.tools[id].name);

function sessionSection(sessions) {
  if (!sessions.length) return section('Open chats', null, el('p', { className: 'muted' }, 'No chats are open.'));
  const big = sessions.filter(s => s.long).length;
  const rows = (allSessions ? sessions : sessions.slice(0, ROWS)).map(s => {
    const full = s.contextMax ? s.context / s.contextMax : 0;
    const warn = s.long;
    return [el('span', { className: 'clip', title: s.name }, s.name), who(s.tool), el('span', { title: s.path || '' }, s.folder),
      s.context ? el(warn ? 'b' : 'span', {}, `${warn ? '⚠ ' : ''}${fmt(s.context)}${full ? ` (${Math.round(full * 100)}%)` : ''}`) : '–',
      s.busy ? el('b', {}, '● Working') : s.lastLabel,
      el('span', { className: 'links' },
        // Only Claude tells us which terminal a chat is in, and a short chat gains nothing.
        s.pid && s.context >= 50e3 && el('button', { className: 'link', title: 'Stay in this chat, with its history replaced by a summary', onclick: () => vscode.postMessage({ compact: s.id }) }, 'Compact'),
        el('button', { className: 'link', title: 'Start a new chat with notes from this one, in any tool or model', onclick: () => vscode.postMessage({ continueChat: s.id }) }, 'Continue in…'))];
  });
  return section(`Open chats (${sessions.length})`, showAll(sessions.length, allSessions, () => { allSessions = !allSessions; }),
    table(['Chat', 'AI', 'Folder', 'Size', 'Last active', ''], rows, 3),
    big ? el('p', { className: 'muted small note' }, `⚠ ${big} chat${big === 1 ? ' is' : 's are'} very long. Compact shortens the same chat; Continue in… moves the work to a new one. Both make your limits last longer.`) : null);
}

function folderDetail(f) {
  const max = Math.max(1, ...f.daily.map(total));
  const days = Object.values(last.data.tools)[0].daily.map(d => d.label);
  const models = Object.entries(f.models).filter(([, u]) => total(u)).sort((a, b) => total(b[1]) - total(a[1]));
  return el('div', { className: 'detail' },
    el('div', { className: 'mini', role: 'img', 'aria-label': `Tokens per day in ${f.name}, highest ${fmt(max)}` }, ...f.daily.map((u, i) =>
      el('div', { className: 'col', title: `${days[i]}: ${fmt(total(u))}` }, total(u) ? el('div', { className: 'seg', style: { height: `${total(u) / max * 100}%`, background: 'var(--fg)', opacity: 0.55 } }) : ''))),
    el('div', { className: 'row muted small' }, el('span', {}, days[0]), el('span', {}, `Busiest day ${fmt(max)}`), el('span', {}, 'Today')),
    el('p', { className: 'small' }, models.map(([m, u]) => `${m} ${fmt(total(u))}`).join(' · ')),
    f.weekShare !== undefined && (!only || only === 'claude') ? el('p', { className: `small ${f.limit && f.limit.reached ? 'over' : ''}` },
      `${f.limit && f.limit.reached ? '⚠ ' : ''}About ${f.weekShare}% of your Claude week${f.limit ? `, limit ${f.limit.percent}% (${f.limit.stop ? 'stops new prompts' : 'warns only'})` : ''}`) : null,
    el('div', { className: 'filter' },
      el('button', { onclick: () => vscode.postMessage({ openFolder: f.path }) }, 'Open in new window'),
      f.weekShare !== undefined && (!only || only === 'claude') ? el('button', { onclick: () => vscode.postMessage({ folderLimit: f.path }) }, f.limit ? 'Change weekly limit' : 'Set weekly limit') : null));
}

function folderSection(folders) {
  if (!folders.length) return section('Folders', null, el('p', { className: 'muted' }, 'No folders used in the last 30 days.'));
  const body = [];
  for (const f of allFolders ? folders : folders.slice(0, ROWS)) {
    const open = openFolder === f.path;
    body.push([el('button', { className: 'link name', title: f.path, 'aria-expanded': String(open), onclick: () => { openFolder = open ? null : f.path; render(); } }, `${open ? '▾' : '▸'} ${f.name} `, el('span', { className: 'muted small' }, f.parent)),
      el('span', { className: 'who' }, ...f.tools.map(who)), fmt(total(f.today)), fmt(total(f.d7)), fmt(total(f.d30)),
      f.activeTools.length ? el('b', {}, '● Working now') : f.lastLabel]);
    if (open) body.push(folderDetail(f));
  }
  return section('Folders, last 30 days', showAll(folders.length, allFolders, () => { allFolders = !allFolders; }),
    table(['Folder', 'Used by', 'Today', '7 days', '30 days', 'Last active'], body, 2),
    el('p', { className: 'muted small note' }, 'Numbers are tokens. Click a folder for its days, models and weekly limit.'));
}

function weekSection(tools, weeks) {
  const shown = tools.filter(([id]) => (weeks[id] || []).length);
  if (!shown.length) return '';
  return section('Highest point of each week', null, el('div', { className: 'split' }, ...shown.map(([id, t]) => el('div', {},
    el('p', { className: 'small' }, key(id), t.name),
    el('div', { className: 'weeks' }, ...weeks[id].map(w => el('div', { className: 'week small', title: `Week ending ${w.label}: ${w.peak}%${w.current ? ' so far' : ''}` },
      el('span', { className: 'num' }, `${w.peak}%`), el('div', { className: 'slot' }, el('div', { style: { height: `${Math.min(100, w.peak)}%`, background: color(id) } })),
      el('span', { className: 'muted' }, w.current ? 'Now' : w.label)))),
    weeks[id].length < 3 ? el('p', { className: 'muted small' }, 'Builds up from now on.') : null))));
}

const KINDS = [['size', 'Chat length'], ['effort', 'Effort'], ['source', 'Started by'], ['branch', 'Git branch']];
const SIZE_ORDER = ['Under 50K', '50K to 100K', '100K to 200K', 'Over 200K'];
function whereSection(tools) {
  const merged = {};
  for (const [kind] of KINDS) {
    merged[kind] = {};
    for (const [, t] of tools) for (const [name, w] of Object.entries(t.why[kind])) merged[kind][name] = (merged[kind][name] || 0) + w;
  }
  const all = Object.values(merged.size).reduce((a, b) => a + b, 0);
  if (!all) return '';
  const long = ((merged.size['100K to 200K'] || 0) + (merged.size['Over 200K'] || 0)) / all;
  const part = share => (share && share < 0.01 ? 'under 1%' : `${Math.round(share * 100)}%`);
  const block = ([kind, title]) => {
    let rows = Object.entries(merged[kind]).sort((a, b) => b[1] - a[1]);
    if (kind === 'size') rows = SIZE_ORDER.filter(n => merged.size[n]).map(n => [n, merged.size[n]]);
    if (!rows.length) return null;
    return el('div', { className: 'where' }, el('p', { className: 'muted small' }, title), ...rows.slice(0, 5).map(([name, w]) =>
      el('div', {}, el('div', { className: 'row small' }, el('span', { className: 'clip', title: name }, name), el('b', { className: 'num' }, part(w / all))),
        el('div', { className: 'track thin' }, el('div', { className: 'fill', style: { width: `${w / all * 100}%`, background: 'var(--fg)', opacity: 0.55 } })))));
  };
  return section('Where it went, last 30 days', null,
    long >= 0.4 ? el('p', { className: 'note' }, el('b', {}, `${Math.round(long * 100)}% of your use came from chats over 100K tokens.`), ' Every reply reads the whole chat again, so starting a new chat for each task saves the most.') : null,
    el('div', { className: 'split' }, ...KINDS.map(block)),
    el('p', { className: 'muted small note' }, 'Estimated from token types. The exact formula behind the limits is not published.'));
}

const hourName = h => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;
function hourSection(tools) {
  const sums = Array.from({ length: 24 }, (_, h) => tools.reduce((s, [, t]) => s + t.hours[h], 0));
  const all = sums.reduce((a, b) => a + b, 0);
  if (!all) return '';
  const max = Math.max(...sums);
  // The busiest four hours in a row.
  const run = h => [0, 1, 2, 3].reduce((s, i) => s + sums[(h + i) % 24], 0);
  const best = sums.map((_, h) => h).reduce((a, b) => (run(b) > run(a) ? b : a));
  return section('Busy hours, last 30 days', null,
    el('p', { className: 'note' }, `Busiest from ${hourName(best)} to ${hourName((best + 4) % 24)}: ${Math.round(run(best) / all * 100)}% of your use.`),
    el('div', { className: 'hours', role: 'img', 'aria-label': `Use by hour of the day, busiest from ${hourName(best)} to ${hourName((best + 4) % 24)}` }, ...sums.map((v, h) =>
      el('div', { className: 'col', title: `${hourName(h)} to ${hourName((h + 1) % 24)}: ${Math.round(v / all * 100)}%` },
        ...tools.filter(([, t]) => t.hours[h]).map(([id, t]) => el('div', { className: 'seg', style: { height: `${t.hours[h] / max * 100}%`, background: color(id) } }))))),
    el('div', { className: 'row muted small' }, ...[0, 6, 12, 18].map(h => el('span', {}, hourName(h))), el('span', {}, '12 am')));
}

const save = (key, value) => vscode.postMessage({ set: key, value });
const bytes = n => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)} MB` : n > 0 ? 'under 1 MB' : '–');
// No tool lets other programs read how much it keeps in the cloud. These are the rules the companies publish.
const CLOUD = {
  claude: ['Not shown by Anthropic', '30 days, or up to 5 years if you let Anthropic train on your chats', 'https://claude.ai/settings/data-privacy-controls', 'Privacy settings'],
  codex: ['Shown only in ChatGPT', 'ChatGPT chats and files: until you delete them', 'https://chatgpt.com', 'ChatGPT > Settings > Storage'],
  grok: ['Not known', 'Not known', 'https://grok.com', 'Grok settings'],
};
// The clean-up page: what can be deleted, what is in it, and what is still in use.
let cleanup = null; // { items } or { error }, or null while looking
let deleting = false;
const picked = new Set();
const opened = new Set();
function lookAgain() { cleanup = null; vscode.postMessage('cleanup'); }
function openCleanup() { picked.clear(); lookAgain(); go('cleanup'); }
function cleanupPage() {
  const page = (...body) => section('Clean up', el('div', { className: 'row' },
    el('button', { onclick: () => { lookAgain(); render(); } }, 'Check again'), el('button', { onclick: () => go('storage') }, 'Back to storage')), ...body);
  if (!cleanup) return [page(el('p', { className: 'muted' }, 'Looking for leftovers and checking what is in use…'))];
  if (cleanup.error) return [page(el('p', {}, `⚠ Could not check: ${cleanup.error}`))];
  const { items } = cleanup;
  const free = items.filter(i => !i.inUse);
  const size = list => list.reduce((n, i) => n + i.bytes, 0);
  for (const id of [...picked]) if (!free.some(i => i.id === id)) picked.delete(id);
  const chosen = free.filter(i => picked.has(i.id));
  const pick = (i, on) => { if (on) picked.add(i.id); else picked.delete(i.id); render(); };
  const rows = list => list.flatMap(i => [
    [i.inUse ? el('span', { className: 'muted', title: 'In use, so it can\'t be chosen' }, '–') : el('input', { type: 'checkbox', 'aria-label': `Delete ${i.name}`, ...(picked.has(i.id) ? { checked: '' } : {}), ...(deleting ? { disabled: '' } : {}), onchange: e => pick(i, e.currentTarget.checked) }),
      el('button', { className: 'link', 'aria-expanded': opened.has(i.id), onclick: () => { if (!opened.delete(i.id)) opened.add(i.id); render(); } }, `${opened.has(i.id) ? '▾' : '▸'} ${i.name}`),
      bytes(i.bytes), i.when, i.inUse ? el('span', { className: 'muted' }, i.inUse) : el('b', {}, 'No')],
    ...(opened.has(i.id) ? [el('div', { className: 'inside small' },
      ...i.paths.slice(0, 5).map(p => el('p', {}, el('code', {}, p))),
      i.paths.length > 5 ? el('p', { className: 'muted' }, `and ${i.paths.length - 5} more places`) : null,
      el('p', {}, `${i.files.toLocaleString()} file${i.files === 1 ? '' : 's'}: ${i.parts.map(p => `${p.name} (${bytes(p.bytes)})`).join(', ')}${i.more ? `, and ${i.more} more` : ''}`),
      i.repo ? el('p', { className: 'over' }, '⚠ Contains a code repository. Check it for work you haven\'t saved elsewhere.') : null,
      el('button', { className: 'link', onclick: () => vscode.postMessage({ reveal: i.id }) }, 'Show in file manager'))] : []),
  ]);
  const group = (title, kind, hint) => {
    const list = items.filter(i => i.kind === kind && (!only || i.tool === only));
    return section(title, null, el('p', { className: 'muted small' }, hint),
      list.length ? el('div', { className: 'words clean' }, table(['', 'What', 'Size', 'Age', 'In use?'], rows(list))) : el('p', { className: 'muted' }, 'Nothing to clean up.'));
  };
  const all = free.filter(i => !only || i.tool === only);
  return [page(
    el('p', {}, el('b', {}, `${bytes(size(all))} can be deleted now.`), ` Another ${bytes(size(items.filter(i => i.inUse && (!only || i.tool === only))))} is or may be in use, so it is kept.`),
    el('div', { className: 'row start' },
      el('button', { ...(chosen.length && !deleting ? {} : { disabled: '' }), onclick: () => { deleting = true; vscode.postMessage({ cleanup: chosen.map(i => i.id) }); render(); } }, deleting ? 'Waiting…' : chosen.length ? `Delete ${chosen.length} selected (${bytes(size(chosen))})…` : 'Delete selected…'),
      all.length ? el('button', { ...(deleting ? { disabled: '' } : {}), onclick: () => { const on = all.some(i => !picked.has(i.id)); for (const i of all) if (on) picked.add(i.id); else picked.delete(i.id); render(); } }, all.every(i => picked.has(i.id)) ? 'Select none' : 'Select all not in use') : null)),
    group('Old versions', 'old', 'Left behind by updates. The newest version of each program stays.'),
    group('Temporary files', 'temp', 'Made by the AI while it worked. If you reopen a chat later, its temporary files will be gone, but the chat itself stays.'),
    el('p', { className: 'muted small note' }, 'Your chats, settings and projects are never listed here. Leftovers under 1 MB are left out, and so is data the tools would download again.')];
}

function storageTab({ tools, otherTemp, disk }) {
  const rows = Object.entries(tools).filter(([id]) => !only || id === only).sort(([, a], [, b]) => b.total - a.total);
  const sum = kind => rows.reduce((n, [, t]) => n + t[kind], 0);
  const kinds = ['temp', 'chats', 'programs', 'old', 'other', 'total'];
  const share = n => `${n / disk.total * 100}%`;
  return [
    disk ? section('Your disk', el('button', { onclick: openCleanup }, 'Clean up…'),
      el('p', {}, el('b', {}, `${disk.low ? '⚠ Almost full: ' : ''}${bytes(disk.free)} free`), ` of ${bytes(disk.total)}`),
      el('div', { className: 'track disk', role: 'img', 'aria-label': `${rows.length === 1 ? rows[0][1] && last.data.tools[rows[0][0]].name : 'These AI tools'} use ${bytes(sum('total'))}, everything else ${bytes(disk.total - disk.free - sum('total'))}` },
        ...rows.map(([id, t]) => el('div', { style: { width: share(t.total), background: color(id) } })), el('div', { className: 'rest', style: { width: share(Math.max(0, disk.total - disk.free - sum('total'))) } })),
      el('div', { className: 'legend small' }, ...rows.map(([id, t]) => el('span', {}, key(id), `${last.data.tools[id].name} ${bytes(t.total)}`)), el('span', {}, el('span', { className: 'key rest' }), `Everything else ${bytes(disk.total - disk.free - sum('total'))}`))) : null,
    rows.length ? section('On this computer', disk ? null : el('button', { onclick: openCleanup }, 'Clean up…'),
      table(['AI', 'Temporary', 'Chats', 'Program', 'Old versions', 'Other', 'Total'], [
        ...rows.map(([id, t]) => [who(id), ...kinds.map(k => (k === 'total' ? el('b', {}, bytes(t[k])) : bytes(t[k])))]),
        ...(rows.length > 1 ? [['All', ...kinds.map(k => el('b', {}, bytes(sum(k))))]] : [])]),
      el('p', { className: 'muted small note' }, `Temporary files are made while the AI works.${otherTemp && !only ? ` Another ${bytes(otherTemp)} in the temporary folder isn't named after an AI, but some of it may come from AI chats.` : ''}`)) : null,
    rows.length ? section('In the cloud', null,
      el('div', { className: 'words' }, table(['AI', 'Size', 'Kept for', 'See or delete'], rows.map(([id]) => [who(id), CLOUD[id][0], CLOUD[id][1], el('a', { href: CLOUD[id][2] }, CLOUD[id][3])]))),
      el('p', { className: 'muted small note' }, 'None of these AIs gives other apps your cloud size, so QuotaBoo can\'t show it. Rules as published in December 2026.')) : null];
}

function settingsPage({ settings: s, folderLimits, tools, autoCompact }) {
  const check = (key, ...label) => el('label', {}, el('input', { type: 'checkbox', ...(s[key] ? { checked: '' } : {}), onchange: e => save(key, e.currentTarget.checked) }), el('span', {}, ...label));
  const number = (key, name, unit = '%') => el('span', { className: 'field' }, el('input', { type: 'number', value: s[key] ?? '', 'aria-label': name, onchange: e => save(key, e.currentTarget.value === '' ? null : Number(e.currentTarget.value)) }), unit);
  const select = (name, value, options, onchange) => el('select', { 'aria-label': name, onchange: e => onchange(e.currentTarget.value) }, ...options.map(([v, label]) => el('option', { value: v, ...(v === value ? { selected: '' } : {}) }, label)));
  const line = (...kids) => el('div', { className: 'line' }, ...kids);
  const hint = text => el('p', { className: 'muted small' }, text);
  const group = (title, ...kids) => el('section', { className: 'card settings' }, el('h2', {}, title), ...kids);
  const part = title => el('h3', {}, title);
  const budget = (id, name) => {
    const k = `budget${name}`;
    const week = tools[id].limits.find(l => l.budget);
    return line(el('span', { className: 'name' }, key(id), name),
      select(`${name} daily budget`, s[k] === null ? 'auto' : 'own', [['auto', 'Automatic'], ['own', 'My own']], v => save(k, v === 'auto' ? null : Math.max(1, week ? week.budget.budget : 10))),
      s[k] === null ? el('span', { className: 'muted' }, week ? `${week.budget.budget}% today` : 'No weekly limit reading yet') : el('span', {}, number(k, `${name} percent per day`), el('span', { className: 'muted' }, ' of the week, per day')));
  };
  const shorten = (id, name) => {
    const a = autoCompact[id];
    if (!a || !tools[id].bin) return null;
    const send = value => vscode.postMessage({ autoCompact: id, value });
    return line(el('span', { className: 'name' }, key(id), name),
      select(`${name} automatic compacting`, a.at === null ? 'tool' : 'own', [['tool', `As set in ${name}`], ['own', 'At my own size']], v => send(v === 'tool' ? null : 200)),
      a.at !== null && el('span', { className: 'field' }, el('input', { type: 'number', value: a.at, 'aria-label': `${name} compacts at, in thousands of tokens`, onchange: e => send(Number(e.currentTarget.value)) }), 'K tokens'),
      a.now && el('span', { className: 'muted small' }, a.now));
  };
  return [
    hint('Saved as you change them. They apply to VS Code, the widget, the panel and Claude Code.'),
    el('div', { className: 'split' },
      group('Alerts',
        part('Limits'), check('limits', 'A limit is filling up, or is back'),
        line('First at', number('warnAt', 'First alert percent'), 'and again at', number('urgentAt', 'Second alert percent')), hint('Bars turn yellow and red at the same points.'),
        check('budget', 'A day goes over its budget'),
        check('unused', 'A lot of my week is unused on its last day'), line('Counts as a lot from', number('unusedLeft', 'Unused percent')),
        check('resetReminders', 'A free reset is about to expire'),
        part('Chats'), check('done', 'A reply is finished'), line('Only for replies that took at least', number('doneMinutes', 'Shortest reply in minutes', 'min')),
        check('ask', 'Claude Code or Codex needs my answer'),
        check('longChat', 'A chat gets very long'), line('Counts as long from', number('longChatAt', 'Long chat size in thousands of tokens', 'K tokens')),
        part('Other'), check('status', 'Claude or Codex is down'), check('weekly', 'Summary of last week on Mondays')),
      el('div', { className: 'stack' },
        group('Daily budget', budget('claude', 'Claude'), budget('codex', 'Codex'),
          hint('Automatic shares what is left of your week evenly over the days until it resets.')),
        group('Folder limits', folderLimits.length ? table(['Folder', 'Limit', 'Used', 'At the limit', ''], folderLimits.map(f => [el('span', { title: f.path }, f.name), `${f.percent}%`, `${f.used}%`, f.stop ? 'Stops new prompts' : 'Warns',
          el('button', { className: 'link', onclick: () => vscode.postMessage({ folderLimit: f.path }) }, 'Change')])) : hint('No limits yet. A folder limit is a share of your Claude week.'),
          el('button', { onclick: () => vscode.postMessage('addFolderLimit') }, 'Add folder limit')),
        group('Appearance', line('Popup size', select('Popup size', s.popup, [['normal', 'Normal'], ['compact', 'Compact']], v => save('popup', v))),
          hint('For the card over the VS Code status bar and the one on the panel icon. Compact shows only the limits and warnings.'),
          check('party', 'Confetti when a new week starts'),
          hint('Widget and panel icon: right-click them and choose Configure.')))),
    group('Long chats', part('Shorten automatically'), shorten('claude', 'Claude'), shorten('codex', 'Codex'),
      hint('At this size the tool replaces the chat\'s history with a summary, which loses some detail. 200K is a good start. Claude begins about 33K before the size you set. Below 150K, the extra summaries can use more than they save. Applies to chats you start or resume afterwards.'),
      part('Continue in a new chat'), line('How much to bring along', select('Size of the notes', s.notesSize, [['short', 'Short, up to 6K tokens'], ['normal', 'Normal, up to 15K tokens'], ['long', 'Long, up to 22K tokens']], v => save('notesSize', v))),
      hint('Notes are made on this computer without using tokens, and deleted after a week when you next continue a chat. The new chat reads them, so they go to the company behind the tool you pick. You can also type /continue-in in Claude Code, or continue-in without the slash in Codex.')),
  ];
}

function toggle(label, on, fn) {
  return el('button', { 'aria-pressed': String(on), onclick: () => { fn(); remember(); render(); } }, label);
}

function render() {
  if (!last) return;
  const { data, error } = last;
  hideTip();
  if (!data) {
    if (error) app.replaceChildren(el('p', {}, `Could not read usage: ${error}`));
    return;
  }
  if (data.party && data.party.key !== celebrated) {
    celebrated = data.party.key;
    remember();
    confetti();
  }
  const installed = Object.entries(data.tools).filter(([, t]) => t.installed);
  if (!installed.length) { app.replaceChildren(el('p', {}, 'No Claude Code, Codex or Grok data found on this computer.')); return; }
  const shown = installed.some(([, t]) => !t.dormant) ? installed.filter(([, t]) => !t.dormant) : installed;
  if (only && !shown.some(([id]) => id === only)) only = null;
  const tools = only ? shown.filter(([id]) => id === only) : shown;
  const folders = only ? data.folders.filter(f => f.by[only]).map(f => ({ ...f, ...f.by[only], tools: [only], activeTools: f.activeTools.filter(id => id === only) })).sort((a, b) => b.last - a.last) : data.folders;
  const sessions = only ? data.sessions.filter(s => s.tool === only) : data.sessions;
  const pages = {
    overview: () => overviewTab(data, tools, sessions, folders),
    chats: () => [sessionSection(sessions)],
    folders: () => [folderSection(folders)],
    usage: () => usageTab(data, tools),
    storage: () => storageTab(data.storage),
    settings: () => settingsPage(data),
    cleanup: cleanupPage,
  };
  if (!pages[view]) view = 'overview';
  // Redrawing must not lose the keyboard's place in the tabs.
  const place = document.activeElement && document.activeElement.dataset.place;
  app.replaceChildren(header(data, error, shown), tabs(sessions.length, data.storage.disk && data.storage.disk.low),
    el('div', { className: 'page', role: 'tabpanel', 'aria-label': view }, ...pages[view]()));
  if (place) { const same = app.querySelector(`[data-place="${place}"]`); if (same) same.focus(); }
}

const TABS = [['overview', 'Overview'], ['chats', 'Chats'], ['folders', 'Folders'], ['usage', 'Usage'], ['storage', 'Storage'], ['settings', 'Settings']];
function tabs(chats, diskLow) {
  const current = view === 'cleanup' ? 'storage' : view;
  const move = e => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const to = TABS[(TABS.findIndex(([id]) => id === current) + step + TABS.length) % TABS.length][0];
    go(to);
    app.querySelector(`[data-place="tab-${to}"]`).focus();
  };
  return el('div', { className: 'tabs', role: 'tablist', 'aria-label': 'Dashboard', onkeydown: move }, ...TABS.map(([id, name]) =>
    el('button', { role: 'tab', 'aria-selected': String(id === current), 'data-place': `tab-${id}`, tabIndex: id === current ? 0 : -1, onclick: () => go(id) },
      name, id === 'chats' && chats ? el('span', { className: 'muted' }, ` ${chats}`) : null, id === 'storage' && diskLow ? el('span', { title: 'Your disk is almost full' }, ' ⚠') : null)));
}

function header(data, error, shown) {
  return el('div', { className: 'row top' },
    el('div', {}, el('h1', {}, 'QuotaBoo'), el('p', { className: 'muted small' }, `Updated ${data.updatedLabel}${error ? ` · last refresh failed: ${error}` : ''}`)),
    el('div', { className: 'row' },
      shown.length > 1 && view !== 'settings' ? el('div', { className: 'filter', role: 'group', 'aria-label': 'Show' },
        ...[[null, 'All'], ...shown.map(([id, t]) => [id, t.name])].map(([id, name]) => toggle(name, only === id, () => { only = id; openFolder = null; }))) : null,
      el('button', { onclick: e => { e.currentTarget.textContent = 'Refreshing…'; vscode.postMessage('refresh'); } }, 'Refresh')));
}

function overviewTab(data, tools, sessions, folders) {
  const b = data.buddy[only || 'all'] || data.buddy.all;
  // What is left, one row per AI. A limit without a current reading shows a dash.
  const left = (t, short) => {
    const l = t.limits.find(x => x.short === short && !x.expired);
    return l ? el('b', { className: 'big' }, `${Math.max(0, 100 - Math.round(l.percent))}%`) : '–';
  };
  return [
    el('div', { className: 'split lead' },
      el('section', { className: 'card hero' }, buddy(b), el('div', { className: 'left' },
        el('h2', {}, data.party ? `A fresh week for ${data.party.name}!` : b.text),
        table(['', '5h left', 'Week left'], tools.map(([id, t]) => [who(id), left(t, '5h'), left(t, 'wk')])))),
      attention(data, tools, sessions)),
    el('div', { className: 'split' }, ...tools.map(([id, t]) => toolCard(id, t))),
    workingNow(sessions, folders),
  ];
}

// What compacting automatically really changes, per reply.
function savingsSection({ autoCompact }, tools) {
  const list = tools.filter(([id, t]) => t.bin && autoCompact[id] && autoCompact[id].savings);
  if (!list.length) return null;
  const each = x => (x && x.replies ? fmt(x.each) : '–');
  const rows = list.map(([id]) => {
    const { at, savings: s } = autoCompact[id];
    const result = !s.on ? el('button', { className: 'link', onclick: () => go('settings') }, 'Turn on')
      : s.change === null ? (s.before.replies < s.need ? 'Too few replies before to compare' : `Not enough replies yet (${s.after.replies} of ${s.need})`)
        : el('b', {}, s.change < 0 ? `${-s.change}% less` : s.change > 0 ? `${s.change}% more` : 'No change');
    return [who(id), at === null ? 'Off' : `${at}K`, each(s.before), s.on ? each(s.after) : '–', result];
  });
  return section('Auto-compact savings', null, table(['AI', 'Compacts at', 'Before', 'After', 'Result'], rows),
    el('p', { className: 'muted small note' }, 'Estimated use per reply in your own chats, in input tokens: 14 days before you turned it on, and the latest 14 days since. While it is off, Before shows the last 14 days. Different work also changes these numbers.'));
}

function usageTab(data, tools) {
  const models = tools.flatMap(([id, t]) => Object.entries(t.models).map(([m, u]) => ({ id, m, u }))).sort((a, b) => total(b.u) - total(a.u));
  const days = tools[0][1].daily.map((d, i) => [d.label, i]).reverse();
  const from = t => {
    const src = Object.entries(t.sources);
    const all = src.reduce((n, [, u]) => n + total(u), 0);
    return src.map(([n, u]) => `${n === 'cli' ? 'CLI' : 'Extension'} ${all ? Math.round(total(u) / all * 100) : 0}%`).join(', ') || '–';
  };
  return [
    section('Tokens', el('div', { className: 'row' }, toggle('Include cached tokens', withCache, () => { withCache = !withCache; }), el('button', { onclick: () => vscode.postMessage('export') }, 'Export CSV')),
      table(['AI', 'Today', '7 days', 'Change', '30 days', 'Used in'], tools.map(([id, t]) => [who(id), el('b', {}, fmt(total(t.today))), el('b', {}, fmt(total(t.d7))), el('span', { className: 'muted' }, change(t).replace(' on previous 7', '')), el('b', {}, fmt(total(t.d30))), from(t)])),
      el('p', { className: 'muted small note' }, 'On this computer only. Change compares the last 7 days with the 7 before.')),
    section('Tokens per day', toggle('Table', showTable, () => { showTable = !showTable; }),
      ...(showTable ? [table(['Day', ...tools.map(([, t]) => t.name)], days.map(([d, i]) => [d, ...tools.map(([, t]) => fmt(total(t.daily[i])))]))] : chart(tools))),
    whereSection(tools),
    savingsSection(data, tools),
    el('div', { className: 'split' }, hourSection(tools), weekSection(tools, data.limitWeeks)),
    section('Models, last 30 days', null,
      models.length ? table(['Model', 'Input', 'Cached', 'Output'], models.map(({ id, m, u }) => [el('span', {}, key(id), m), fmt(u.input), fmt(u.cached), fmt(u.output)])) : el('p', { className: 'muted' }, 'No usage in this period.')),
    ...(only ? [] : data.others).map(o => el('p', { className: 'muted small' }, `${o.name}: ${o.conversations} conversation${o.conversations === 1 ? '' : 's'} in 30 days, last ${o.lastLabel}. It keeps no readable token counts here.`)),
  ];
}

addEventListener('message', e => {
  if (e.data.view) { view = e.data.view; remember(); }
  if (e.data.cleanup) { cleanup = e.data.cleanup; deleting = false; }
  if ('data' in e.data) last = e.data;
  // A refresh must not wipe a number that is being typed.
  if (view === 'settings' && !e.data.view && !e.data.saved && document.activeElement && document.activeElement.type === 'number') return;
  render();
});
vscode.postMessage('ready');
if (view === 'cleanup') lookAgain();
