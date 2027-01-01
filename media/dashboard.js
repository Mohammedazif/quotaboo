'use strict';
const vscode = acquireVsCodeApi();
const app = document.getElementById('app');
const saved = vscode.getState() || {};
let withCache = Boolean(saved.withCache);
let showTable = Boolean(saved.showTable);
let allFolders = false;
let allSessions = false;
let arranging = false; // the order of the accounts is being changed
let only = saved.only || null; // tool id when filtered, otherwise null
let last = null;
let view = saved.view && saved.view !== 'home' ? saved.view : 'overview'; // a tab, or 'cleanup'
let chapter = saved.chapter || 'accounts'; // of the Settings
const remember = () => vscode.setState({ withCache, showTable, only, view, chapter });
const go = (to, of) => { view = to; chapter = of || chapter; arranging = false; closeFloat(); remember(); render(); scrollTo(0, 0); };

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
// An AI's other accounts have its colour too, each mixed with more or less of the text colour.
const SHADES = [58, 30, 78, 44, 88, 20, 68, 36];
const color = id => { const [ai, n] = id.split('-'); return n ? `color-mix(in srgb, var(--${ai}) ${SHADES[n - 2]}%, var(--fg))` : `var(--${ai})`; };
const aiOf = id => id.split('-')[0];
const key = id => el('span', { className: 'key', style: { background: color(id) } });

// Buddy arrives as a drawing made by the collector.
let celebrated = null; // QuotaBoo keeps it too, so every reset is celebrated once, however often a page is opened
let cheeredAt = 0; // when this page threw its confetti
// Shapes are in dashboard.css. An icon alone is for what everybody knows, and has its name as a tooltip.
const icon = name => el('span', { className: `icon i-${name}`, 'aria-hidden': 'true' });
const iconText = (name, text) => [icon(name), el('span', { className: 'text' }, text)];
const iconButton = (name, label, onclick, props = {}) => el('button', { title: label, 'aria-label': label, ...props, className: `only ${props.className || ''}`.trim(), onclick }, icon(name));

// A small window over the page, for a menu or details, so that nothing below it moves. Escape, a click elsewhere, another
// page or a second click on its button closes it.
let float = null; // { place: the data-place of its button, box }
const anchorOf = place => [...app.querySelectorAll('[data-place]')].find(e => e.dataset.place === place);
function closeFloat(back) {
  if (!float) return;
  const { box, place } = float;
  float = null;
  box.remove();
  const button = anchorOf(place);
  if (button) { button.setAttribute('aria-expanded', 'false'); if (back === true) button.focus(); }
}
function placeFloat() {
  if (!float) return;
  const button = anchorOf(float.place);
  const at = button?.getBoundingClientRect(), list = button?.closest('[data-list]')?.getBoundingClientRect();
  if (!at || list && (at.bottom < list.top || at.top > list.bottom)) { closeFloat(); return; } // gone, or scrolled away
  button.setAttribute('aria-expanded', 'true');
  const { box } = float, { offsetWidth: w, offsetHeight: h } = box;
  const left = box.getAttribute('role') === 'menu' ? at.right - w : at.left;
  const top = at.bottom + 4 + h <= innerHeight - 8 ? at.bottom + 4 : at.top - 4 - h;
  Object.assign(box.style, { left: `${Math.max(8, Math.min(left, innerWidth - w - 8))}px`, top: `${Math.max(8, Math.min(top, innerHeight - h - 8))}px` });
}
function openFloat(place, role, label, ...body) {
  const again = float?.place === place;
  closeFloat();
  if (again) return;
  const box = el('div', { className: 'float', role, 'aria-label': label, tabIndex: -1, onkeydown: e => {
    if (e.key === 'Escape') { e.stopPropagation(); closeFloat(true); return; }
    const step = role === 'menu' && { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const items = [...box.querySelectorAll('button:not(:disabled)')];
    items[(items.indexOf(document.activeElement) + step + items.length) % items.length]?.focus();
  } }, ...body);
  float = { place, box };
  document.body.append(box);
  placeFloat();
  (role === 'menu' && box.querySelector('button:not(:disabled)') || box).focus();
}
const openDetails = (place, title, ...body) => openFloat(place, 'dialog', title, el('div', { className: 'row head' }, el('h2', {}, title), iconButton('close', 'Close', () => closeFloat(true))), ...body);
// items: [icon, text, what it does, more attributes]
const menuButton = (place, label, items) => iconButton('more', label, () => openFloat(place, 'menu', label, ...items.map(([name, text, run, props = {}]) =>
  el('button', { role: 'menuitem', ...props, onclick: () => { closeFloat(true); run(); } }, ...iconText(name, text)))), { 'data-place': place, 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
addEventListener('pointerdown', e => { if (float && !float.box.contains(e.target) && anchorOf(float.place)?.contains(e.target) !== true) closeFloat(); });
addEventListener('keydown', e => { if (float && e.key === 'Escape') closeFloat(true); });
addEventListener('scroll', e => { if (float && e.target !== float.box) placeFloat(); }, true);
addEventListener('resize', () => placeFloat());

function buddy(b) {
  const art = document.importNode(new DOMParser().parseFromString(b.svg, 'image/svg+xml').documentElement, true);
  const box = el('div', { className: `buddy ${b.mood}`, role: 'img', 'aria-label': `Buddy is ${b.mood}: ${b.text}` });
  box.append(art);
  return box;
}

const isNews = party => Boolean(party) && !party.seen && party.key !== celebrated;
function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['var(--claude)', 'var(--codex)', 'var(--grok)', 'var(--warn)'];
  const box = el('div', { className: 'confetti', 'aria-hidden': 'true' }, ...Array.from({ length: 70 }, (_, i) =>
    el('i', { style: { left: `${Math.random() * 100}%`, background: colors[i % 4], animationDelay: `${Math.random() * 0.9}s`, animationDuration: `${2 + Math.random() * 1.6}s` } })));
  document.body.append(box);
  setTimeout(() => box.remove(), 5000);
}

function limitRow(id, l) {
  const head = right => el('div', { className: 'row' }, el('span', {}, l.name || l.label), right);
  if (l.expired) return el('div', {}, head(el('span', { className: 'muted' }, 'no current reading')), el('p', { className: 'muted small' }, `Last window ended ${l.resetLabel}`));
  if (l.idle) return el('div', {}, head(el('b', { className: 'num' }, '0% used')), el('div', { className: 'track' }), el('p', { className: 'muted small' }, 'Starts when you next use it'));
  const p = Math.min(100, l.percent);
  const level = l.level === 'urgent' ? ['var(--crit)', 'Critical · '] : l.level ? ['var(--warn)', 'Low · '] : [color(id), ''];
  return el('div', {}, head(el('b', { className: 'num' }, `${level[1]}${Math.round(l.percent)}% used`)),
    el('div', { className: 'track', role: 'meter', 'aria-valuenow': p, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': `${l.name || l.label} used` },
      el('div', { className: 'fill', style: { width: `${p}%`, background: level[0] } })),
    ...[l.resetLabel && `Resets ${l.resetLabel}`, l.lastReset, l.forecast && l.forecast.text, l.budget && l.budget.text].filter(Boolean).map(x => el('p', { className: 'muted small' }, x)));
}

const planName = t => (t.plan ? `${t.plan[0].toUpperCase()}${t.plan.slice(1)} plan` : '');
function planRow(id, t) {
  if (t.free && !t.planEnds) return null; // a free plan doesn't end
  const edit = label => el('button', { className: 'link', onclick: () => vscode.postMessage({ setPlanDate: id }) }, label);
  if (!t.planEnds) return el('div', { className: 'row' }, el('span', { className: 'muted' }, 'Plan period ends'), edit('Set date'));
  const n = t.planDaysLeft;
  return el('div', { className: 'row' }, el('span', { className: 'muted' }, n < 0 ? 'Plan period ended' : 'Plan period ends'),
    el('span', {}, `${t.planEndsLabel}${n < 0 ? '' : ` (${n ? `${n} day${n === 1 ? '' : 's'}` : 'today'})`} `, t.planEndsManual ? edit('Edit') : null));
}

function change(t) {
  const before = total(t.prev7);
  if (!before) return '';
  const p = Math.round((total(t.d7) - before) / before * 100);
  return p ? `${p > 0 ? '▲' : '▼'} ${Math.abs(p)}%` : 'No change';
}

function toolCard(id, t, preferred = false) {
  return el('section', { className: 'card stack' },
    el('div', { className: 'row' }, el('h2', {}, key(id), t.name), el('span', { className: 'muted small' }, [planName(t), preferred && 'Default'].filter(Boolean).join(' · '))),
    ...(t.signedOut ? [el('p', {}, 'Signed out. '), commandButton('Sign in', { signIn: id })] : t.sameAs ? [el('p', { className: 'muted' }, `Same account as ${t.sameAs}, so its limits are shown there.`)]
      : t.limits.length ? t.limits.map(l => limitRow(id, l)) : [el('p', { className: 'muted' }, 'No limit data yet.')]),
    el('div', { className: 'facts' }, ...t.extras.filter(x => !x.none).flatMap(x => [
      el('div', { className: 'row' }, el('span', { className: 'muted' }, x.label), el(x.good ? 'b' : 'span', {}, x.value)),
      x.tip || x.hint ? el('div', { className: 'row small even' }, el('span', { className: 'muted' }, [x.tip, x.hint].filter(Boolean).join(' ')),
        x.canDismiss ? el('button', { className: 'link', onclick: () => vscode.postMessage({ resetUsed: x.key }) }, 'I used it') : null) : null]), planRow(id, t)),
    t.bin && !t.signedOut && !last.data.settings.privacy && commandButton(iconText('newchat', 'New chat'), { newChat: id }),
    el('p', { className: 'muted small foot' }, [t.service && t.service.ok && (id === 'antigravity' ? 'No outage reported' : 'Service: working'), t.limitsAtLabel && `Checked ${t.limitsAtLabel}${t.limitsFrom ? ` on ${t.limitsFrom}` : ''}`, !t.signedOut && t.limitsError].filter(Boolean).join(' · ')));
}

// Everything that needs a decision, in one place, newest first. What came up together is in the order of urgency.
const SOON = 3 * 864e5;
function attention(data, shown, sessions) {
  const tools = shown.filter(([, t]) => !t.sameAs); // one account in two folders has one limit
  const found = [];
  const since = (kind, id) => data.since?.[id ? `${kind}-${id}` : kind] || 0;
  const of = (id, l) => `${id}-${l.short || l.label}`;
  const open = !data.settings.privacy; // cleaning up lists paths, and continuing a chat shows what is in it
  const add = (at, text, label, onclick, kind = 'warning') => found.push({ at: at || 0, row: el('li', {}, el('span', { className: 'sign alert-' + kind, 'aria-hidden': 'true' }), el('span', {}, text), label ? el('button', { className: 'link', onclick }, label) : null) });
  for (const c of conflictsFor(data, sessions)) add(c.at, 'Possible edit conflict in ' + c.file, 'Sessions', () => go('sessions'));
  for (const s of sessions) if (s.stall) add(s.stalledAt, cutName(s.name) + ' · ' + s.stall, 'Sessions', () => go('sessions'));
  for (const [id, t] of tools) {
    if (t.reserve && t.limits.some(l => l.short && !l.expired && 100 - (l.exact ?? l.percent) <= t.reserve)) add(since('reserve', id), t.name + ' reached your ' + t.reserve + '% reserve.', 'Planner', () => go('planner'));
    for (const l of t.limits) if (l.unusual) add(since('unusual', of(id, l)), t.name + ' · ' + l.unusual);
  }
  const down = new Map(tools.filter(([, t]) => t.service && !t.service.ok).map(([id, t]) => [aiOf(id), t])); // once for each AI
  for (const [, t] of down) add(t.service.since, `${t.name.split(' · ')[0]} is ${t.service.text}.`, null, null, t.service.down ? 'critical' : 'warning');
  for (const s of sessions) if (s.waiting) add(s.waiting, `${data.tools[s.tool].name} is waiting for you · ${cutName(s.name)} (${cutName(s.folder)})`, open && 'Open chat', () => vscode.postMessage({ jump: s.id, tool: s.tool }));
  for (const [id, t] of shown) {
    const n = sessions.filter(s => s.tool === id && s.stopped?.ready).length;
    if (n) add(since('back', id), `${t.name} is back. ${countOf(n, 'chat')} stopped at the limit.`, open && 'Continue', () => vscode.postMessage({ goOn: 'all', tool: id }), 'success');
  }
  const limits = tools.flatMap(([id, t]) => t.limits.filter(l => !l.expired && !l.idle).map(l => [t, l, `${t.name} ${(l.name || l.label).toLowerCase()}`, of(id, l)]));
  for (const [, l, name, key] of limits) {
    if (l.forecast && l.forecast.over) add(since('forecast', key), `${name}: ${l.forecast.text.replace(/^R/, 'r')}`);
    else if (l.level) add(since(l.level, key), `${name} · ${Math.max(0, 100 - Math.round(l.percent))}% left`, 'View usage', () => go('usage'), l.level === 'urgent' ? 'critical' : 'warning');
  }
  for (const [t, l, , key] of limits) if (l.budget && l.budget.over) add(since('budget', key), `${t.name} today: ${l.budget.used}% used, daily budget is ${l.budget.budget}%`, 'Change', () => go('settings', 'accounts'));
  if (data.move && tools.some(([id]) => id === data.move.from)) add(since('move', data.move.from), `${data.tools[data.move.from].name} is nearly used up. ${data.move.name} has ${data.move.left}% left${data.move.lasts ? `, ${data.move.lasts}` : ''}.`, open && `Continue in ${data.move.name}`, () => vscode.postMessage('move'));
  if (data.left && !only && data.left.note) add(since('left'), `${data.left.note}.`);
  if (data.storage && data.storage.disk && data.storage.disk.low) add(since('disk'), `Disk almost full: ${freeText(data.storage.disk)}`, open && 'Clean up', openCleanup);
  const old = sessions.filter(s => s.old);
  if (old.length) add(since('old'), oldText(old, data.settings), open && 'Review', () => { spared.clear(); noticed.clear(); go('close'); }, 'info');
  const long = sessions.filter(s => s.long).length;
  if (long) add(Math.max(...shown.map(([id]) => since('long', id))), `${long} long chat${long === 1 ? '' : 's'} using extra tokens`, 'See chats', () => go('chats'));
  for (const [, t] of tools) for (const x of t.extras) if (x.canDismiss && x.expiresAt - Date.now() < SOON) add(x.expiresAt - SOON, `${t.name} free reset: ${x.value}`, null, null, 'success');
  const out = found.sort((a, b) => b.at - a.at).map(f => f.row);
  // It is as high as what is left beside it, and a longer list scrolls inside.
  const card = section('Needs attention', out.length > 4 ? el('span', { className: 'muted small' }, `${out.length} in total`) : null,
    out.length ? el('ul', { className: 'todo', 'data-list': 'attention' }, ...out) : el('p', { className: 'muted' }, 'All good.'));
  card.className += ' needs';
  return card;
}

// Suggestions with the largest saving first, each with a way to act on it.
function coachSection(data, tools) {
  const tips = data.tips.filter(t => tools.some(([id]) => id === t.tool));
  if (!tips.length || !data.settings.coach) return null;
  const effort = { claude: '/effort high', grok: '/effort high', codex: '/model' };
  const act = { compact: t => [`Turn on at ${t.value}${t.unit}`, () => vscode.postMessage({ autoCompact: t.tool, value: t.value })], chats: () => ['See chats', () => go('chats')], effort: t => (effort[aiOf(t.tool)] ? [`Copy ${effort[aiOf(t.tool)]}`, () => vscode.postMessage({ copyEffort: t.tool })] : null) };
  return section('Saving tips', null, el('ul', { className: 'coach' }, ...tips.map(t => {
    const button = act[t.action](t);
    return el('li', {}, el('div', { className: 'row' }, el('b', {}, key(t.tool), t.title), el('span', { className: 'num' }, t.save ? `saves about ${t.save}%` : '')),
      el('p', { className: 'muted small' }, t.text),
      el('span', { className: 'links' }, button && el('button', { className: 'link', onclick: button[1] }, button[0]), iconButton('close', `Hide: ${t.title}`, () => vscode.postMessage({ hideTip: t.id }), { className: 'link' })));
  })), el('p', { className: 'muted small note' }, 'Estimates from your last 14 days.'));
}

const working = f => f.working.length > 0; // an AI is replying there at this moment
function workingNow(sessions, folders) {
  // The same folders as in the status bar popup, the panel and the widget: used in the last 10 minutes.
  const active = folders.filter(f => f.activeTools.length).sort((a, b) => working(b) - working(a));
  return section(active.length && !active.some(working) ? 'Used recently' : 'Working now', sessions.length ? el('button', { className: 'link', onclick: () => go('chats') }, sessions.length === 1 ? '1 open chat' : `All ${sessions.length} open chats`) : null,
    active.length ? table(['Folder', 'AI', 'Status'], active.slice(0, 4).map(f => [el('span', { className: 'clip', title: f.path || '' }, f.name), el('span', { className: 'who' }, ...f.activeTools.map(who)), working(f) ? el('b', {}, '● Working now') : f.agoLabel]), 3)
      : el('p', { className: 'muted' }, folders.length ? `No recent activity. Last folder: ${folders[0].name}, ${folders[0].lastLabel}.` : 'No recent activity.'),
    active.length > 4 ? el('p', { className: 'small note' }, el('button', { className: 'link', onclick: () => go('folders') }, `${active.length - 4} more in Folders`)) : null);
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
  const busiest = Math.max(...days.map((_, i) => tools.reduce((s, [, t]) => s + total(t.daily[i]), 0)));
  if (!busiest) return [el('p', { className: 'muted' }, 'No usage.')];
  const max = niceMax(busiest);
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
const table = (head, rows, texts = 1) => el('div', { className: 'scroll', 'data-list': head.join('|') }, el('table', { className: `num t${texts}` },
  el('thead', {}, el('tr', {}, ...head.map(h => el('th', {}, h)))),
  el('tbody', {}, ...rows.map(r => el('tr', {}, ...(Array.isArray(r) ? r.map(c => el('td', {}, c)) : [el('td', { colspan: head.length }, r)]))))));

const ROWS = 15;
const section = (title, button, ...body) => el('section', { className: 'card' }, el('div', { className: 'row head' }, el('h2', {}, title), button || null), ...body);
const showAll = (n, on, fn, place) => (n > ROWS ? el('button', { 'data-place': `all-${place}`, onclick: () => { fn(); render(); } }, on ? 'Show fewer' : `Show all ${n}`) : null);
const who = id => el('span', {}, key(id), last.data.tools[id].name);

// Search in every chat on this computer, newest first. Chats show up as they are found.
let query = '';
let results = null; // { query, items, total, searching } or { query, error }, null before the first search
let searching = false;
function searchSection(data) {
  const start = () => { if (query.trim().length < 2) return; searching = query.trim(); results = null; vscode.postMessage({ search: query.trim() }); render(); };
  const items = results && results.items ? results.items.filter(c => !only || c.tool === only) : [];
  const status = searching ? `Searching…${items.length ? ` ${items.length} found` : ''}` : !results ? 'Searches on this computer only.'
    : results.error ? results.error : !items.length ? 'No matching chats.' : results.total > results.items.length ? `${results.items.length} best of ${results.total} chats:` : `${items.length} chat${items.length === 1 ? '' : 's'}:`;
  return section('Search chats', null,
    el('form', { className: 'line', role: 'search', onsubmit: e => { e.preventDefault(); start(); } },
      el('input', { type: 'search', 'data-place': 'search', placeholder: 'Search, e.g. login page', 'aria-label': 'Words to find', value: query, oninput: e => { query = e.currentTarget.value; } }),
      el('button', { type: 'submit', className: 'only framed', title: 'Search', 'aria-label': 'Search' }, icon('search'))),
    el('p', { className: 'muted small note', role: 'status' }, status),
    items.length ? el('ul', { className: 'found', 'data-list': 'found' }, ...items.map(c => {
      const open = data.sessions.some(s => s.id === c.id);
      return el('li', {}, el('div', { className: 'row' }, el('b', {}, key(c.tool), c.name), el('span', { className: 'muted small' }, [c.folder, c.label].filter(Boolean).join(' · '))),
        el('p', { className: 'muted small' }, c.text),
        el('span', { className: 'links' }, open ? el('span', { className: 'muted' }, 'Open now') : el('button', { className: 'link', onclick: () => vscode.postMessage({ reopen: c.id, tool: c.tool }) }, c.notes ? 'Show notes' : 'Open again'),
          el('button', { className: 'link', onclick: () => vscode.postMessage({ continueChat: c.id, tool: c.tool }) }, 'Continue in…'),
          c.notes ? null : el('button', { className: 'link', onclick: () => vscode.postMessage({ exportChat: c.id, tool: c.tool }) }, 'Export…')));
    })) : null);
}

const moveSection = () => section('Export and import', null,
  el('p', { className: 'muted small' }, 'Move chats and projects to another folder or computer.'),
  el('div', { className: 'filter' }, el('button', { onclick: () => vscode.postMessage('exportChats') }, ...iconText('download', 'Export…')), el('button', { onclick: () => vscode.postMessage('importChats') }, ...iconText('upload', 'Import…'))));

// What single chats took from this week's limit, closed ones included.
function costSection(data, tools) {
  const shown = tools.filter(([id]) => (data.costs[id] || []).length);
  if (!shown.length) return null;
  return section('Usage by chat', null, el('div', { className: 'split' }, ...shown.map(([id, t]) => el('div', { className: 'where' }, el('p', { className: 'small' }, key(id), `${t.name}, this ${t.period}`),
    ...data.costs[id].slice(0, 6).map(c => el('div', {}, el('div', { className: 'row small' }, el('span', { className: 'clip', title: `${c.name}${c.last ? `, last active ${c.last}` : ''}` }, c.name, c.folder ? el('span', { className: 'muted' }, ` ${c.folder}`) : null), el('b', { className: 'num' }, `${c.share}%`)),
      el('div', { className: 'track thin' }, el('div', { className: 'fill', style: { width: `${Math.min(100, c.share)}%`, background: color(id) } }))))))),
  el('p', { className: 'muted small note' }, 'Estimated share of the limit.'));
}

function sessionSection(sessions) {
  if (!sessions.length) return section('Open chats', null, el('p', { className: 'muted' }, 'No chats are open.'));
  const big = sessions.filter(s => s.long).length;
  const rows = (allSessions ? sessions : sessions.slice(0, ROWS)).map(s => {
    const full = s.contextMax ? s.context / s.contextMax : 0;
    const warn = s.long;
    return [el('span', { className: 'clip', title: s.name }, s.name), who(s.tool), el('span', { title: s.path || '' }, s.folder),
      s.context ? el(warn ? 'b' : 'span', {}, `${fmt(s.context)}${full ? ` (${Math.round(full * 100)}%)` : ''}`) : '–',
      s.share === undefined ? '–' : s.share ? `${s.share}%` : '0%',
      s.waiting ? el('b', {}, 'Needs your input') : s.busy ? el('b', {}, '● Working') : s.lastLabel,
      el('span', { className: 'links' },
        canCompact(s) && iconButton('compact', 'Compact', () => vscode.postMessage({ compact: s.id, tool: s.tool }), { className: 'link', title: 'Compact: shorten this chat with a summary' }),
        iconButton('swap', 'Continue in…', () => vscode.postMessage({ continueChat: s.id, tool: s.tool }), { className: 'link', title: 'Continue in a new chat, with notes from this one' }))];
  });
  return section(`Open chats (${sessions.length})`, showAll(sessions.length, allSessions, () => { allSessions = !allSessions; }, 'sessions'),
    table(['Chat', 'AI', 'Folder', 'Size', Object.values(last.data.tools).some(t => t.period === 'month') ? 'Of your limit' : 'Of your week', 'Last active', ''], rows, 3),
    big ? el('p', { className: 'muted small note' }, `${big} long chat${big === 1 ? '' : 's'}. Compact or continue in a new chat to save tokens.`) : null);
}

function folderDetail(f) {
  const busiest = Math.max(0, ...f.daily.map(total));
  const max = busiest || 1;
  const days = Object.values(last.data.tools)[0].daily.map(d => d.label);
  const models = Object.entries(f.models).filter(([, u]) => total(u)).sort((a, b) => total(b[1]) - total(a[1]));
  const weekly = f.tools.filter(id => f.by[id] && f.by[id].weekShare !== undefined); // AIs with a weekly limit
  return el('div', { className: 'detail' },
    el('div', { className: 'mini', role: 'img', 'aria-label': `Tokens per day in ${f.name}, highest ${fmt(busiest)}` }, ...f.daily.map((u, i) =>
      el('div', { className: 'col', title: `${days[i]}: ${fmt(total(u))}` }, total(u) ? el('div', { className: 'seg', style: { height: `${total(u) / max * 100}%`, background: 'var(--fg)', opacity: 0.55 } }) : ''))),
    el('div', { className: 'row muted small' }, el('span', {}, days[0]), el('span', {}, `Busiest day ${fmt(busiest)}`), el('span', {}, 'Today')),
    el('p', { className: 'small' }, models.map(([m, u]) => `${m} ${fmt(total(u))}`).join(' · ')),
    ...weekly.map(id => {
      const { weekShare, limit } = f.by[id];
      return el('p', { className: `small ${limit && limit.reached ? 'over' : ''}` }, key(id), `${limit && limit.reached ? 'Limit reached · ' : ''}About ${weekShare}% of your ${last.data.tools[id].name} ${last.data.tools[id].period}${limit ? `, limit ${limit.percent}% (${!limit.stop ? 'warning only' : last.data.setup[id] ? 'blocks new prompts' : 'only warns: add-on is off'})` : ''}`);
    }),
    last.data.settings.privacy ? null : el('div', { className: 'filter' },
      commandButton(iconText('note', 'Create project notes'), { projectNotes: f.path }),
      el('button', { onclick: () => vscode.postMessage({ openFolder: f.path }) }, ...iconText('open', 'Open in new window')),
      f.name === 'Temporary files' ? null : el('button', { onclick: () => vscode.postMessage({ exportFolder: f.path }) }, ...iconText('download', 'Export…')),
      weekly.length ? el('button', { onclick: () => vscode.postMessage({ folderLimit: f.path, ...(weekly.length === 1 ? { tool: weekly[0] } : {}) }) }, ...iconText('gauge', weekly.some(id => f.by[id].limit) ? 'Change limit' : 'Set limit')) : null));
}

function folderSection(folders) {
  if (!folders.length) return section('Folders', null, el('p', { className: 'muted' }, 'No folders used in the last 30 days.'));
  const body = [];
  for (const f of allFolders ? folders : folders.slice(0, ROWS)) {
    const place = `folder-${f.path}`;
    body.push([el('button', { className: 'link name', title: f.path, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-place': place, onclick: () => openDetails(place, f.name, folderDetail(f)) }, `${f.name} `, el('span', { className: 'muted small' }, f.parent)),
      el('span', { className: 'who' }, ...f.tools.map(who)), fmt(total(f.today)), fmt(total(f.d7)), fmt(total(f.d30)),
      working(f) ? el('b', {}, '● Working now') : f.activeTools.length ? f.agoLabel : f.lastLabel]);
  }
  return section('Folders, last 30 days', showAll(folders.length, allFolders, () => { allFolders = !allFolders; }, 'folders'),
    table(['Folder', 'Used by', 'Today', '7 days', '30 days', 'Last active'], body, 2),
    el('p', { className: 'muted small note' }, 'Token counts. Click a folder for details.'));
}

function weekSection(tools, weeks) {
  const shown = tools.filter(([id]) => (weeks[id] || []).length);
  if (!shown.length) return '';
  return section('Weekly peaks', null, el('div', { className: 'split' }, ...shown.map(([id, t]) => el('div', {},
    el('p', { className: 'small' }, key(id), t.name),
    el('div', { className: 'weeks' }, ...weeks[id].map(w => el('div', { className: 'week small', title: `Week ending ${w.label}: ${w.peak}%${w.current ? ' so far' : ''}` },
      el('span', { className: 'num' }, `${w.peak}%`), el('div', { className: 'slot' }, el('div', { style: { height: `${Math.min(100, w.peak)}%`, background: color(id) } })),
      el('span', { className: 'muted' }, w.current ? 'Now' : w.label)))),
    weeks[id].length < 3 ? el('p', { className: 'muted small' }, 'More weeks will appear over time.') : null,
    t.fit ? el('p', { className: 'small note' }, t.fit.text) : el('p', { className: 'muted small note' }, 'Plan check needs 4 full weeks.')))));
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
  return section('Usage breakdown, last 30 days', null,
    long >= 0.4 ? el('p', { className: 'note' }, el('b', {}, `${Math.round(long * 100)}% of usage came from chats over 100K tokens.`), ' Start a new chat for each task.') : null,
    el('div', { className: 'split' }, ...KINDS.map(block)),
    el('p', { className: 'muted small note' }, 'Estimates.'));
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
    el('p', { className: 'note' }, `Busiest: ${hourName(best)} to ${hourName((best + 4) % 24)}: ${Math.round(run(best) / all * 100)}% of usage.`),
    // A 5-hour window starts with the first message, so its reset can be placed in the middle of the busy hours.
    tools.some(([, t]) => t.limits.some(l => l.short === '5h')) ? el('p', { className: 'small' }, el('b', {}, `Best time to start: about ${hourName((best + 21) % 24)}.`), ` Your 5-hour limit then resets around ${hourName((best + 2) % 24)}.`) : null,
    el('div', { className: 'hours', role: 'img', 'aria-label': `Use by hour of the day, busiest from ${hourName(best)} to ${hourName((best + 4) % 24)}` }, ...sums.map((v, h) =>
      el('div', { className: 'col', title: `${hourName(h)} to ${hourName((h + 1) % 24)}: ${Math.round(v / all * 100)}%` },
        ...tools.filter(([, t]) => t.hours[h]).map(([id, t]) => el('div', { className: 'seg', style: { height: `${t.hours[h] / max * 100}%`, background: color(id) } }))))),
    el('div', { className: 'row muted small' }, ...[0, 6, 12, 18].map(h => el('span', {}, hourName(h))), el('span', {}, '12 am')));
}

const save = (key, value) => vscode.postMessage({ set: key, value });
// Moving or folding a card, and snoozing, show at once. Saving takes a whole reading, and one that was already under way
// still brings the old choice, so for up to a minute the new one goes before what arrives.
const chosen = {};
function choose(key, value) {
  chosen[key] = { value, until: Date.now() + 60e3 };
  save(key, value);
  keepChosen(last.data.settings);
  render();
}
function keepChosen(settings) {
  for (const [key, { value, until }] of Object.entries(chosen)) if (Date.now() < until) settings[key] = value; else delete chosen[key];
}
const freeText = disk => (disk.free > 0 ? `${bytes(disk.free)} free` : 'nothing free');
const bytes = n => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)} MB` : n > 0 ? 'under 1 MB' : '–');
// No tool lets other programs read how much it keeps in the cloud. These are the rules the companies publish.
const CLOUD = {
  claude: ['Not shown by Anthropic', '30 days, or up to 5 years if training is allowed', 'https://claude.ai/settings/data-privacy-controls', 'Privacy settings'],
  codex: ['Shown only in ChatGPT', 'Until you delete them', 'https://chatgpt.com', 'ChatGPT > Settings > Storage'],
  grok: ['Not known', 'Not known', 'https://grok.com', 'Grok settings'],
  antigravity: ['Not known', 'Not known', 'https://myactivity.google.com/product/gemini', 'Google activity'],
};
// The clean-up page: what can be deleted, what is in it, and what is still in use.
let cleanup = null; // { items } or { error }, or null while looking
let deleting = false;
const picked = new Set();
function lookAgain() { cleanup = null; vscode.postMessage('cleanup'); }
function openCleanup() { picked.clear(); lookAgain(); go('cleanup'); }
function cleanupPage() {
  const page = (...body) => section('Clean up', el('div', { className: 'row' },
    el('button', { onclick: () => { lookAgain(); render(); } }, 'Check again'), el('button', { onclick: () => go('storage') }, ...iconText('back', 'Back'))), ...body);
  if (!cleanup) return [page(el('p', { className: 'muted' }, 'Checking files…'))];
  if (cleanup.error) return [page(el('p', {}, `Could not check: ${cleanup.error}`))];
  const { items } = cleanup;
  const free = items.filter(i => !i.inUse);
  const size = list => list.reduce((n, i) => n + i.bytes, 0);
  for (const id of [...picked]) if (!free.some(i => i.id === id)) picked.delete(id);
  const chosen = free.filter(i => picked.has(i.id));
  const pick = (i, on) => { if (on) picked.add(i.id); else picked.delete(i.id); render(); };
  const rows = list => list.flatMap(i => [
    [i.inUse ? el('span', { className: 'muted', title: 'In use' }, '–') : el('input', { type: 'checkbox', 'aria-label': `Delete ${i.name}`, ...(picked.has(i.id) ? { checked: '' } : {}), ...(deleting ? { disabled: '' } : {}), onchange: e => pick(i, e.currentTarget.checked) }),
      el('button', { className: 'link', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-place': `open-${i.id}`, onclick: () => openDetails(`open-${i.id}`, i.name, inside(i)) }, i.name),
      bytes(i.bytes), i.when, i.inUse ? el('span', { className: 'muted' }, i.inUse) : el('b', {}, 'No')],
  ]);
  const inside = i => el('div', { className: 'inside small' },
      ...i.paths.slice(0, 5).map(p => el('p', {}, el('code', {}, p))),
      i.paths.length > 5 ? el('p', { className: 'muted' }, `and ${i.paths.length - 5} more place${i.paths.length === 6 ? '' : 's'}`) : null,
      el('p', {}, `${i.files.toLocaleString()} file${i.files === 1 ? '' : 's'}: ${i.parts.map(p => `${p.name} (${bytes(p.bytes)})`).join(', ')}${i.more ? `, and ${i.more} more` : ''}`),
      i.repo ? el('p', { className: 'over' }, 'Contains a Git repository. Check for unsaved work.') : null,
      el('button', { className: 'link', onclick: () => vscode.postMessage({ reveal: i.id }) }, ...iconText('folder', 'Show in file manager')));
  const group = (title, kind, hint) => {
    const list = items.filter(i => i.kind === kind && (!only || i.tool === only));
    return section(title, null, el('p', { className: 'muted small' }, hint),
      list.length ? el('div', { className: 'words clean' }, table(['', 'What', 'Size', 'Age', 'In use?'], rows(list))) : el('p', { className: 'muted' }, 'Nothing to clean up.'));
  };
  const all = free.filter(i => !only || i.tool === only);
  const busy = size(items.filter(i => i.inUse && (!only || i.tool === only)));
  const waiting = items.filter(i => /^Maybe\. Reload/.test(i.inUse || '') && (!only || i.tool === only));
  return [page(
    el('p', {}, el('b', {}, all.length ? `${bytes(size(all))} can be deleted now.` : 'Nothing to delete right now.'), busy ? ` ${bytes(busy)} in use.` : null),
    waiting.length ? el('p', { className: 'note' }, el('b', {}, `Reload all VS Code windows to free ${bytes(size(waiting))}.`), ' ', el('button', { className: 'link', onclick: () => vscode.postMessage('reloadWindow') }, 'Reload this window')) : null,
    el('div', { className: 'row start' },
      el('button', { ...(chosen.length && !deleting ? {} : { disabled: '' }), onclick: () => { deleting = true; vscode.postMessage({ cleanup: chosen.map(i => i.id) }); render(); } }, deleting ? 'Waiting…' : chosen.length ? `Delete ${chosen.length} selected (${bytes(size(chosen))})…` : 'Delete selected…'),
      all.length ? el('button', { ...(deleting ? { disabled: '' } : {}), 'data-place': 'select-all', onclick: () => { const on = all.some(i => !picked.has(i.id)); for (const i of all) if (on) picked.add(i.id); else picked.delete(i.id); render(); } }, all.every(i => picked.has(i.id)) ? 'Select none' : 'Select all') : null)),
    group('Old versions', 'old', 'The latest versions are kept.'),
    group('Temporary files', 'temp', 'Your chats are kept.'),
    el('p', { className: 'muted small note' }, 'Chats, settings and projects are never deleted. Items under 1 MB are hidden.')];
}

// The open chats that you may be done with. Nothing is closed until you say so.
const spared = new Set(); // the ones without a tick
const noticed = new Set(); // the ones that lost their tick, because something still runs in them. You can tick them again
let closing = false;
const chatKey = s => `${s.tool}:${s.id}`;
function oldText(old, settings) {
  const moved = old.filter(s => s.old.to).length, unused = old.length - moved;
  const days = Number(settings.closeAfter);
  return [unused && `${unused} chat${unused === 1 ? '' : 's'} not used for ${days === 1 ? 'a day' : `${days} days`}`, moved && `${moved}${unused ? '' : ` chat${moved === 1 ? '' : 's'}`} continued in a new chat`].filter(Boolean).join(', ');
}
function closePage(sessions) {
  const old = sessions.filter(s => s.old).sort((a, b) => a.last - b.last);
  const page = (...body) => [section('Close old chats', el('button', { onclick: () => go('overview') }, ...iconText('back', 'Back')), ...body)];
  if (!old.length) return page(el('p', { className: 'muted' }, 'No old chats are open.'));
  // What a chat started would stop with it, so those are left out until you tick them.
  for (const s of old) if (s.old.command && !noticed.has(chatKey(s))) { spared.add(chatKey(s)); noticed.add(chatKey(s)); }
  const chosen = old.filter(s => !spared.has(chatKey(s)));
  const send = (chats, close) => vscode.postMessage({ oldChats: chats.map(({ id, tool }) => ({ id, tool })), close });
  const off = closing ? { disabled: '' } : {};
  const days = s => Math.floor((Date.now() - s.last) / 864e5);
  const ago = s => (days(s) < 1 ? 'Today' : days(s) === 1 ? '1 day ago' : `${days(s)} days ago`);
  return page(
    el('div', { className: 'row start' },
      el('button', { ...(chosen.length ? off : { disabled: '' }), 'data-place': 'close-old', onclick: () => { closing = true; send(chosen, true); render(); } }, closing ? 'Closing…' : chosen.length ? `Close ${chosen.length}` : 'Close'),
      el('button', { ...off, onclick: () => { send(old, false); go('overview'); } }, 'Keep all')),
    el('div', { className: 'words clean tall' }, table(['', 'Chat', 'Last used', 'AI', 'Folder'], old.map(s => [
      el('input', { type: 'checkbox', 'aria-label': `Close ${s.name}`, ...(spared.has(chatKey(s)) ? {} : { checked: '' }), ...off, onchange: e => { if (e.currentTarget.checked) spared.delete(chatKey(s)); else spared.add(chatKey(s)); render(); } }),
      el('div', {}, el('span', { className: 'clip', title: s.name }, s.name), ...[s.old.to && `Continued in ${last.data.tools[s.old.to]?.name || 'another AI'}`, s.old.command && 'Something it started is still running'].filter(Boolean).map(t => el('div', { className: 'muted small' }, t))),
      ago(s), who(s.tool), s.folder]))),
    el('p', { className: 'muted small note' }, 'The chats are kept. You can open them again from Chats. Text that you typed but didn\'t send is lost.'));
}

function storageTab({ tools, otherTemp, disk }) {
  const rows = Object.entries(tools).filter(([id]) => !only || id === only).sort(([, a], [, b]) => b.total - a.total);
  const sum = kind => rows.reduce((n, [, t]) => n + t[kind], 0);
  const kinds = ['temp', 'chats', 'programs', 'old', 'other', 'total'];
  const share = n => `${n / disk.total * 100}%`;
  const cleanUp = () => (last.data.settings.privacy ? null : el('button', { onclick: openCleanup }, 'Clean up…')); // it lists paths
  return [
    disk ? section('Your disk', cleanUp(),
      el('p', {}, el('b', {}, `${disk.low ? 'Almost full: ' : ''}${freeText(disk)}`), ` of ${bytes(disk.total)}`),
      el('div', { className: 'track disk', role: 'img', 'aria-label': `${rows.length === 1 ? `${last.data.tools[rows[0][0]].name} uses` : 'AI tools use'} ${bytes(sum('total'))}, other files ${bytes(disk.total - disk.free - sum('total'))}` },
        ...rows.map(([id, t]) => el('div', { style: { width: share(t.total), background: color(id) } })), el('div', { className: 'rest', style: { width: share(Math.max(0, disk.total - disk.free - sum('total'))) } })),
      el('div', { className: 'legend small' }, ...rows.map(([id, t]) => el('span', {}, key(id), `${last.data.tools[id].name} ${bytes(t.total)}`)), el('span', {}, el('span', { className: 'key rest' }), `Other files ${bytes(disk.total - disk.free - sum('total'))}`))) : null,
    rows.length ? section('On this computer', disk ? null : cleanUp(),
      table(['AI', 'Temporary', 'Chats', 'Program', 'Old versions', 'Other', 'Total'], [
        ...rows.map(([id, t]) => [who(id), ...kinds.map(k => (k === 'total' ? el('b', {}, bytes(t[k])) : bytes(t[k])))]),
        ...(rows.length > 1 ? [['All', ...kinds.map(k => el('b', {}, bytes(sum(k))))]] : [])]),
      el('p', { className: 'muted small note' }, otherTemp && !only ? `Other temporary files: ${bytes(otherTemp)}` : '')) : null,
    rows.length ? section('In the cloud', null,
      el('div', { className: 'words' }, table(['AI', 'Size', 'Kept for', 'See or delete'], rows.map(([id]) => [who(id), CLOUD[aiOf(id)]]).map(([ai, [size, kept, page, name]]) => [ai, size, kept, el('a', { href: page }, name)]))),
      el('p', { className: 'muted small note' }, 'Cloud size isn\'t available to apps. Rules checked December 2026.')) : null];
}

// Shown once on a new computer, with a welcome, and later from the settings.
const ADDS = {
  claude: '/continue-in. Edits settings.json and saves a backup.', codex: 'continue-in. Edits hooks.json and config.toml and saves a backup. Codex will ask for approval.',
  grok: 'continue-in. Adds a hooks file, edits config.toml and saves a backup.', antigravity: 'continue-in. Edits hooks.json and settings.json and saves a backup.',
};
function setupPage(data) {
  const first = !data.setup.done;
  const s = data.settings;
  const found = Object.entries(data.tools);
  const pick = (on, change, title, text) => el('label', {}, el('input', { type: 'checkbox', ...(on ? { checked: '' } : {}), onchange: e => change(e.currentTarget.checked) }), el('span', {}, el('b', {}, title), el('br'), el('span', { className: 'muted small' }, text)));
  const hook = id => on => vscode.postMessage({ setUp: id, on });
  const top = section(first ? 'Welcome to QuotaBoo' : 'Setup', el('button', { className: 'main', onclick: () => { vscode.postMessage('setupDone'); go(first ? 'overview' : 'settings'); } }, 'Done'),
    el('p', {}, first ? 'Ready to use. The options below are optional.' : 'Add QuotaBoo to your AIs, or remove it.'));
  const about = [
    section('Detected tools', null, table(['AI', 'Used here', 'Program'], found.map(([id, t]) => [who(id), t.installed ? 'Yes' : 'No', t.bin === true ? 'Found' : t.bin ? el('code', {}, t.bin) : el('span', { className: 'muted' }, 'Not found')]), 3),
      found.some(([, t]) => t.installed && !t.bin) ? el('p', { className: 'muted small note' }, 'Live limits need the command-line program.') : null),
    section('Privacy', null, el('ul', { className: 'plain' },
      el('li', {}, 'Saves token counts, limits, dates, and model, folder and chat names on this computer.'),
      el('li', {}, 'Checks limits with your existing Claude, Codex and Antigravity logins. Uses no tokens.'),
      el('li', {}, 'Chat notes are sent to another AI only when you choose Continue in…'))),
  ];
  const options = el('section', { className: 'card settings' }, el('h2', {}, 'Options'),
      ...Object.entries(data.tools).filter(([, t]) => t.installed).map(([id, t]) => pick(data.setup[id], hook(id), `Add to ${t.name === 'Claude' ? 'Claude Code' : t.name}`, `Alerts, status line, folder limits and ${ADDS[aiOf(id)]}`)),
      pick(s.status, v => save('status', v), 'Service status', 'Checks the public status pages every 5 minutes.'),
      pick(s.keepNotes, v => save('keepNotes', v), 'Save notes from expiring Claude chats', 'Claude deletes chats after about 30 days. Notes include parts of the chat and stay on this computer.'));
  return first ? [top, ...about, options] : [top, options, ...about];
}

// The accounts of an AI that has more than one, and how to add one. The sign-in itself is the AI's own, in a terminal.
const providerNames = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity' };
const providerOf = id => id.replace(/-[2-9]$/, '');
const accountSorts = [['custom', 'Custom order'], ['name', 'Alphabetical'], ['most', 'Most remaining'],
  ['least', 'Least remaining'], ['reset', 'Resetting soon'], ['recent', 'Recently used']];
function moveAccount(order, id, direction, label, setting, all = order) {
  const i = order.indexOf(id) + direction;
  const text = `Move ${label} ${direction < 0 ? 'up' : 'down'}`;
  return el('button', { className: 'only framed', title: text, 'aria-label': text,
    ...(i < 0 || i >= order.length ? { disabled: '' } : {}), onclick: () => {
      const next = [...order];
      const from = next.indexOf(id);
      [next[i], next[from]] = [next[from], next[i]];
      save(setting, [...next, ...all.filter(k => !next.includes(k))]);
    } }, icon(direction < 0 ? 'up' : 'down'));
}
// A line for each account. With many of them it scrolls inside its card.
const scrolling = (name, ...lines) => el('div', { className: 'scrolling', 'data-list': name }, ...lines);
function accountLines({ accounts = [], foundAccounts = [], tools, settings }, { line, hint, select }) {
  const open = !settings.privacy;
  const providers = [...new Set([...Object.keys(tools).map(providerOf), ...Object.keys(providerNames)])];
  const custom = settings.accountSort === 'custom';
  const defaults = settings.accountDefaults || [], pins = settings.accountPins || [];
  const ids = [...new Set([...Object.keys(tools), ...accounts.map(a => a.key)])];
  const pinned = id => pins.includes(id);
  const preferred = (id, ai) => id === (defaults.find(k => providerOf(k) === ai) || ai);
  const several = providers.some(ai => ids.filter(id => providerOf(id) === ai).length > 1);
  const arrows = (...of) => [moveAccount(...of.toSpliced(2, 0, -1)), moveAccount(...of.toSpliced(2, 0, 1))];
  return [
    arranging && several && line('Sort accounts', select('Sort accounts', settings.accountSort || 'custom', accountSorts, mode => save('accountSort', mode))),
    arranging && several && !custom && hint('Choose Custom order to move the accounts of one AI.'),
    scrolling('accounts', ...providers.map(ai => {
      const siblings = ids.filter(id => {
        const t = tools[id], a = accounts.find(o => o.key === id);
        return providerOf(id) === ai && (t?.installed || t?.bin || a && !a.first);
      });
      const order = arranging ? arrows(providers, ai, providerNames[ai], 'providerOrder') : [];
      const rows = siblings.map(id => {
        const t = tools[id], a = accounts.find(a => a.key === id);
        const name = t?.name || a?.name || providerNames[ai];
        const movable = siblings.filter(k => Boolean(tools[k]?.signedOut) === Boolean(t?.signedOut) &&
          pinned(k) === pinned(id) && preferred(k, ai) === preferred(id, ai));
        const hidden = t?.own && settings[`show${t.own}`] === false;
        const more = open ? [
          a && ['edit', 'Rename…', () => vscode.postMessage({ renameAccount: id })],
          siblings.length > 1 && ['star', preferred(id, ai) ? 'Default' : 'Set as default', () => save('accountDefaults', [...defaults.filter(k => providerOf(k) !== ai), id]),
            { title: 'Shown in the status bar, and before the others', ...(preferred(id, ai) ? { disabled: '' } : {}) }],
          siblings.length > 1 && ['pin', pinned(id) ? 'Unpin' : 'Pin', () => save('accountPins', pinned(id) ? pins.filter(k => k !== id) : [...pins, id]), { title: 'A pinned account stays at the top, however they are sorted' }],
          a && !a.first && ['trash', 'Remove…', () => vscode.postMessage({ removeAccount: id }), { className: 'danger' }],
        ].filter(Boolean) : [];
        // One line for each account, so that the card stays low: the two columns can't split it.
        return line(el('span', { className: `who-is${hidden ? ' off' : ''}` }, el('span', { className: 'name' }, key(id), name), pinned(id) && el('span', { className: 'muted', title: 'Pinned' }, icon('pin')),
          t?.sameAs ? el('span', { className: 'muted small' }, `Same account as ${t.sameAs}`) : siblings.length > 1 && preferred(id, ai) ? el('span', { className: 'muted small' }, 'Default') : null), ...(arranging ? [
          ...(custom && movable.length > 1 ? arrows(movable, id, name, 'accountOrder', ids) : [])] : [
          open && t?.bin && (t.signedOut ? commandButton('Sign in', { signIn: id }) : iconButton('newchat', 'New chat', () => vscode.postMessage({ newChat: id }))),
          t?.installed && t.own && iconButton(hidden ? 'eyeoff' : 'eye', `${hidden ? 'Show' : 'Hide'} ${name}`, () => { save(`show${t.own}`, hidden); render(); }, { 'data-place': `show-${id}` }),
          more.length ? menuButton(`more-${id}`, `More for ${name}`, more) : null]));
      });
      // The only account of an AI needs no heading above it.
      if (rows.length === 1) rows[0].append(...order);
      else rows.unshift(line(el('h3', {}, providerNames[ai]), ...order));
      return el('div', { className: 'accounts' }, ...rows);
    })),
    ...foundAccounts.map(f => line(el('span', {}, `${f.name} uses ${f.home} in this window.`), commandButton('Add as an account', { addFound: f.ai }))),
    hint(open ? 'A hidden AI keeps its alerts, but is never suggested.' : 'Turn off Privacy mode to change accounts.'),
  ];
}

function settingsPage(data) {
  const { settings: s, folderLimits, tools, autoCompact, hiddenTips, setup, backup, sync, warnsBeforeClose, startup } = data;
  const check = (key, ...label) => el('label', {}, el('input', { type: 'checkbox', ...(s[key] ? { checked: '' } : {}), onchange: e => save(key, e.currentTarget.checked) }), el('span', {}, ...label));
  // Once it is changed, a field counts as done, so the answer may redraw it. See the message handler.
  const typed = send => e => { const field = e.currentTarget; field.defaultValue = field.value; send(field.value); };
  const number = (key, name, unit = '%') => el('span', { className: 'field' }, el('input', { type: 'number', value: s[key] ?? '', 'aria-label': name, onchange: typed(v => save(key, v === '' ? null : Number(v))) }), unit);
  const select = (name, value, options, onchange) => el('select', { 'aria-label': name, onchange: e => onchange(e.currentTarget.value) }, ...options.map(([v, label]) => el('option', { value: v, ...(v === value ? { selected: '' } : {}) }, label)));
  const line = (...kids) => el('div', { className: 'line' }, ...kids);
  const hint = text => el('p', { className: 'muted small' }, text);
  // icons: buttons beside the title.
  const group = (title, ...kids) => el('section', { className: 'card settings' }, el('h2', {}, title), ...kids);
  const headed = (title, icons, ...kids) => el('section', { className: 'card settings' }, el('div', { className: 'row head' }, el('h2', {}, title), el('span', { className: 'icons' }, ...icons)), ...kids);
  const part = title => el('h3', {}, title);
  const installed = Object.entries(tools).filter(([, t]) => t.installed);
  const budget = (id, name) => {
    const k = `budget${tools[id].own}`;
    const week = tools[id].limits.find(l => l.budget);
    const live = tools[id].limits.filter(l => l.short && !l.expired);
    if (live.length && !live.some(l => l.short === 'wk' || l.short === 'mo')) return line(el('span', { className: 'name' }, key(id), name), el('span', { className: 'muted' }, 'No weekly limit on this plan'));
    return line(el('span', { className: 'name' }, key(id), name),
      select(`${name} daily budget`, s[`budgetOff${tools[id].own}`] ? 'off' : s[k] === null ? 'auto' : 'own',
        [['off', 'Off'], ['auto', 'Automatic'], ['own', 'Manual']], mode => vscode.postMessage({ budgetMode: id, mode })),
      s[`budgetOff${tools[id].own}`] ? null : s[k] === null ? el('span', { className: 'muted' }, week ? `${week.budget.budget}% today` : 'No data yet') : el('span', {}, number(k, `${name} percent per day`), el('span', { className: 'muted' }, ` of ${live.some(l => l.short === 'mo') ? 'monthly' : 'weekly'} limit per day`)));
  };
  const shorten = (id, name) => {
    const a = autoCompact[id];
    if (!a || !tools[id].bin) return null;
    const send = value => vscode.postMessage({ autoCompact: id, value });
    return line(el('span', { className: 'name' }, key(id), name),
      select(`${name} automatic compacting`, a.at === null ? 'tool' : 'own', [['tool', 'Default'], ['own', 'At my own size']], v => send(v === 'tool' ? null : a.suggest || 200)),
      a.at !== null && el('span', { className: 'field' }, el('input', { type: 'number', value: a.at, 'aria-label': `${name} compacts at, in ${a.unit ? 'percent of the maximum chat size' : 'thousands of tokens'}`, onchange: typed(v => send(Number(v))) }), a.unit ? `% of the maximum${a.max ? `, about ${fmt(Math.round(a.max * a.at / 1e5) * 1e3)} tokens` : ''}` : 'K tokens'),
      a.now && el('span', { className: 'muted small' }, a.now));
  };
  const parts = {
    // In an order that fills both columns about equally.
    accounts: () => [
      headed('Accounts', s.privacy ? [] : arranging ? [el('button', { 'data-place': 'arrange', onclick: () => { arranging = false; render(); } }, ...iconText('check', 'Done'))]
        : [iconButton('plus', 'Add account…', () => vscode.postMessage('addAccount')), iconButton('edit', 'Change the order', () => { arranging = true; closeFloat(); render(); }, { 'data-place': 'arrange' })],
      ...accountLines(data, { line, hint, select })),
      !s.privacy && headed('Folder limits', [iconButton('plus', 'Add folder limit', () => vscode.postMessage('addFolderLimit'))], folderLimits.length ? table(['Folder', 'AI', 'Limit', 'Used', 'At the limit', ''], folderLimits.map(f => [el('span', { title: f.path }, f.name), who(f.tool), `${f.percent}%`, `${f.used}%`, !f.stop ? 'Warns' : setup[f.tool] ? 'Blocks new prompts' : 'Only warns: add-on is off',
        iconButton('edit', 'Change', () => vscode.postMessage({ folderLimit: f.path, tool: f.tool }), { className: 'link' })]), 2) : hint('A share of one AI\'s weekly limit for a folder.')),
      group('Daily budget', scrolling('budget', ...installed.map(([id, t]) => budget(id, t.name))),
        hint('Automatic splits the remaining weekly limit across the days left.')),
    ],
    alerts: () => [
      group('Limits', check('limits', 'Limit is running low or has reset'),
        line('First at', number('warnAt', 'First alert percent'), 'and again at', number('urgentAt', 'Second alert percent')), hint('Also sets the yellow and red bar levels.'),
        check('budget', 'Daily budget exceeded'),
        check('unusual', 'Unexpected usage or rapid quota drops'),
        check('unused', 'Unused weekly limit before reset'), line('Alert when unused is at least', number('unusedLeft', 'Unused percent')),
        check('resetReminders', 'Free reset expiring'),
        check('switch', 'Suggest another AI when one runs low'),
        check('coach', 'Saving tips'), check('planCheck', 'Monthly plan check')),
      group('Chats', check('done', 'Reply finished'), line('Only if it took at least', number('doneMinutes', 'Shortest reply in minutes', 'min')),
        check('ask', 'An AI needs your input'),
        check('longChat', 'Long chat'), line('Alert from', number('longChatAt', 'Long chat size in thousands of tokens', 'K tokens')),
        check('sessionAlerts', 'Possible edit conflict or stalled reply'), line('A reply is stalled after', number('stallMinutes', 'Long reply in minutes', 'min'))),
      group('Other', check('status', 'Service outage'), check('weekly', 'Weekly summary'),
        action('Alert history and quiet hours', () => go('alerts'))),
    ],
    chats: () => [
      group('Long chats', part('Auto-compact'), scrolling('compact', ...installed.map(([id, t]) => shorten(id, t.name))),
        hint('Replaces older messages with a summary, so some detail is lost. About 200K tokens is recommended. Applies to new and resumed chats.')),
      group('Old chats', line('Suggest closing after', select('Suggest closing old chats after', s.closeAfter, [['1', '1 day'], ['3', '3 days'], ['7', '7 days'], ['off', 'Off']], v => save('closeAfter', v))),
        hint('Also asks when you continue a chat in a new one. QuotaBoo never closes a chat by itself.')),
      group('When a limit resets', line('Continue stopped chats', select('Continue stopped chats', s.continueAfter, [['ask', 'Ask me'], ['always', 'Automatically'], ['off', 'Off']], v => save('continueAfter', v))),
        hint('Sends "continue" to open Claude and Codex chats in terminals. Claude often continues by itself, and those chats are left alone.'),
        s.continueAfter === 'always' && hint('Chats can use up the new limit while you\'re away. Each one continues at most three times a day.')),
      warnsBeforeClose !== undefined && group('When VS Code closes', line('Reopen its chats', select('Reopen chats', s.reopen, [['ask', 'Ask me'], ['always', 'Always'], ['off', 'Off']], v => save('reopen', v))),
        hint('Chats in terminals and side panels end with the window. QuotaBoo remembers which were open.'),
        warnsBeforeClose ? hint('VS Code asks before it closes with programs in its terminals.') : commandButton('Ask before closing', 'warnBeforeClose'),
        !warnsBeforeClose && hint('Changes the VS Code setting "Confirm On Exit".')),
      group('Continue in a new chat', line('Notes size', select('Size of the notes', s.notesSize, [['short', 'Short, up to 6K tokens'], ['normal', 'Normal, up to 15K tokens'], ['long', 'Long, up to 22K tokens']], v => save('notesSize', v))),
        hint('Notes are sent to the AI you choose. In a chat, type /continue-in (Claude) or continue-in (Codex, Grok and Antigravity).')),
    ],
    general: () => [
      group('Appearance', line('Popup size', select('Popup size', s.popup, [['normal', 'Normal'], ['compact', 'Compact']], v => save('popup', v))),
        hint('Compact shows only limits and warnings.'),
        line('Limits in the status bar', select('Limits in the status bar', s.barLimits, [['both', '5-hour and weekly'], ['5h', '5-hour only'], ['wk', 'Weekly only']], v => save('barLimits', v))),
        commandButton('Open desktop monitor', 'desktop'),
        startup !== undefined && el('label', {}, el('input', { type: 'checkbox', ...(startup ? { checked: '' } : {}), onchange: e => vscode.postMessage({ startup: e.currentTarget.checked }) }), el('span', {}, 'Start with the computer')),
        check('privacy', 'Privacy mode'),
        check('party', 'Confetti on weekly reset'),
        hint('Desktop widget and panel: right-click > Configure.')),
      group('Several computers', ...syncLines(sync, { line, hint })),
      group('Extras', check('keepNotes', 'Save notes from expiring Claude chats'), hint('Saved on this computer before Claude deletes the chat.'),
        check('recovery', 'Save chat checkpoints for 7 days'), hint('Recent messages, kept on this computer. Turning this off deletes them.'),
        el('div', { className: 'filter' }, el('button', { onclick: () => go('setup') }, 'Open setup'), hiddenTips ? el('button', { onclick: () => vscode.postMessage('showTips') }, `Restore hidden tips (${hiddenTips})`) : null)),
      group('Backups', ...backupLines(s, backup, { line, hint, number, select })),
    ],
  };
  if (!parts[chapter]) chapter = 'accounts';
  return [
    el('div', { className: 'row' }, el('div', { className: 'filter', role: 'group', 'aria-label': 'Settings for' },
      ...[['accounts', 'Accounts', 'person'], ['alerts', 'Alerts', 'bell'], ['chats', 'Chats', 'chat'], ['general', 'General', 'sliders']].map(([id, name, shape]) => toggle(iconText(shape, name), chapter === id, () => { chapter = id; arranging = false; closeFloat(); }, `settings-${id}`))),
    hint('Changes save automatically.')),
    el('div', { className: 'flow' }, ...parts[chapter]()),
  ];
}

function toggle(label, on, fn, place) {
  return el('button', { 'aria-pressed': String(on), ...(place ? { 'data-place': place } : {}), onclick: () => { fn(); remember(); render(); } }, ...[label].flat());
}

// A folder's figures for some of its AIs only.
function folderFor(f, ids) {
  const parts = ids.map(id => f.by[id]).filter(Boolean);
  if (!parts.length) return null;
  const sum = list => list.reduce((a, b) => ({ input: a.input + b.input, cached: a.cached + b.cached, output: a.output + b.output }), { input: 0, cached: 0, output: 0 });
  const models = {};
  for (const p of parts) for (const [m, n] of Object.entries(p.models)) models[m] = sum([n, ...(models[m] ? [models[m]] : [])]);
  const latest = parts.reduce((a, b) => (b.last > a.last ? b : a));
  return { ...f, ...Object.fromEntries(['today', 'd7', 'd30'].map(k => [k, sum(parts.map(p => p[k]))])), daily: parts[0].daily.map((_, i) => sum(parts.map(p => p.daily[i]))), models,
    last: latest.last, lastLabel: latest.lastLabel, agoLabel: latest.agoLabel, tools: f.tools.filter(id => ids.includes(id)), activeTools: f.activeTools.filter(id => ids.includes(id)), working: f.working.filter(id => ids.includes(id)) };
}
// The data without the AIs that are switched off in the settings.
function withoutHidden(data) {
  const ids = Object.keys(data.tools).filter(id => data.settings[`show${data.tools[id].own}`] !== false);
  if (ids.length === Object.keys(data.tools).length) return data;
  const names = ids.map(id => data.tools[id].name);
  return { ...data,
    folders: data.folders.map(f => folderFor(f, ids)).filter(Boolean).sort((a, b) => b.last - a.last),
    sessions: data.sessions.filter(s => ids.includes(s.tool)),
    left: data.left && { ...data.left, note: (data.left.note || '').split('. ').filter(n => names.some(x => n.startsWith(`${x} `))).join('. ') },
    move: data.move && ids.includes(data.move.from) && ids.includes(data.move.to) ? data.move : null,
    party: data.party && names.includes(data.party.name) ? data.party : null,
    buddy: { ...data.buddy, all: data.buddy[ids.filter(id => data.buddy[id]).join('+')] || data.buddy.all } };
}

let hidesNames = false;
function render() {
  if (!last) return;
  const { error } = last;
  const hides = Boolean(last.data?.settings.privacy);
  if (hides !== hidesNames) { hidesNames = hides; arranging = false; closeFloat(); } // an open window can show names
  if (hides) {
    if (view === 'cleanup') view = 'storage';
    if (view === 'close') view = 'overview';
    query = ''; searching = false; results = null; cleanup = null;
  }
  const data = last.data && withoutHidden(last.data);
  hideTip();
  if (!data) {
    if (error) app.replaceChildren(el('p', {}, `Couldn't load usage: ${error}`));
    return;
  }
  if (isNews(data.party) && !document.hidden) {
    celebrated = data.party.key;
    cheeredAt = Date.now();
    vscode.postMessage({ celebrated });
    confetti();
  }
  const installed = Object.entries(data.tools).filter(([, t]) => t.installed);
  if (!installed.length) { app.replaceChildren(el('p', {}, 'No Claude, Codex, Grok or Antigravity data found.')); return; }
  const chosen = installed.filter(([, t]) => data.settings[`show${t.own}`] !== false);
  const shown = installed.some(([, t]) => !t.dormant) ? chosen.filter(([, t]) => !t.dormant) : chosen;
  const nothing = () => [section('Nothing to show', null, el('p', {}, 'Every AI is switched off.'), el('button', { onclick: () => go('settings', 'accounts') }, 'Choose AIs'))];
  if (only && !shown.some(([id]) => id === only)) only = null;
  const tools = only ? shown.filter(([id]) => id === only) : shown;
  const folders = (only ? data.folders.filter(f => f.by[only]).map(f => ({
    ...f, ...f.by[only], tools: [only], activeTools: f.activeTools.filter(id => id === only), working: f.working.filter(id => id === only),
  })) : [...data.folders]).sort((a, b) => Number(Boolean(b.working.length)) - Number(Boolean(a.working.length)) || b.last - a.last);
  const sessions = (only ? data.sessions.filter(s => s.tool === only) : [...data.sessions])
    .sort((a, b) => Number(Boolean(b.waiting)) - Number(Boolean(a.waiting)) || Number(Boolean(b.busy)) - Number(Boolean(a.busy)) || b.last - a.last);
  const pages = {
    planner: () => plannerPage(data, only ? tools : chosen),
    alerts: () => alertsPage(data),
    sessions: () => [liveSessions(data, sessions), closedSection(data, tools), ...continuity(data, tools)].filter(Boolean),
    focus: () => projectPage(data, sessions, folders),
    overview: () => overviewTab(data, tools, sessions, folders),
    chats: () => data.settings.privacy ? [liveSessions(data, sessions)] : [sessionSection(sessions), costSection(data, tools), diagnostics(data, tools), searchSection(data), moveSection()].filter(Boolean),
    setup: () => setupPage(data),
    folders: () => [folderSection(folders)],
    usage: () => usageTab(data, tools),
    storage: () => (data.storage ? storageTab(data.storage) : [section('Storage', null, el('p', { className: 'muted' }, 'Adding up sizes…'))]),
    settings: () => settingsPage(data),
    cleanup: cleanupPage,
    close: () => closePage(sessions),
  };
  if (!shown.length) for (const p of ['overview', 'planner', 'sessions', 'focus', 'chats', 'folders', 'usage']) pages[p] = nothing;
  if (!pages[view]) view = 'overview';
  const putBack = listPlaces();
  const refocus = keyboardPlace();
  app.replaceChildren(header(data, error, shown), tabs(sessions.length, data.storage && data.storage.disk && data.storage.disk.low),
    el('div', { className: 'page', role: 'tabpanel', 'aria-label': view }, ...pages[view]()));
  putBack();
  placeFloat();
  refocus();
}

// Long lists scroll inside their cards. A new reading leaves them where they were, and another page starts at the top.
function listPlaces() {
  if (drawn !== view) return () => {};
  const all = () => [...app.querySelectorAll('[data-list]')];
  const named = (list, name) => list.filter(l => l.getAttribute('data-list') === name);
  const before = all();
  const places = before.filter(l => l.scrollTop || l.scrollLeft).map(l => { const name = l.getAttribute('data-list'); return [name, named(before, name).indexOf(l), l.scrollTop, l.scrollLeft]; });
  return () => { for (const [name, n, top, left] of places) { const list = named(all(), name)[n]; if (list) { list.scrollTop = top; list.scrollLeft = left; } } };
}

// Redrawing must not lose the keyboard's place. The same control has the same name, and the same number among those with that
// name. After going to another page, its tab gets the focus.
let drawn = null; // the page that is on the screen
function keyboardPlace() {
  const from = document.activeElement;
  const moved = drawn !== view;
  drawn = view;
  if (!from || !app.contains(from)) return () => {};
  const nameOf = e => e.dataset.place || e.getAttribute('aria-label') || e.textContent;
  const name = nameOf(from);
  const same = () => [...app.querySelectorAll('button, input, select, a, [tabindex]')].filter(e => nameOf(e) === name);
  const nth = moved && !from.dataset.place ? -1 : same().indexOf(from);
  return () => {
    const to = (nth >= 0 && same()[nth]) || (moved && app.querySelector('[role=tab][aria-selected=true]'));
    if (!to) return;
    to.focus({ preventScroll: true });
    if (to.type === 'search') to.setSelectionRange(to.value.length, to.value.length); else if (to.type === 'number' || to.type === 'text') to.select();
  };
}

const TABS = [['overview', 'Overview', 'grid'], ['planner', 'Planner', 'calendar'], ['sessions', 'Sessions', 'terminal'], ['focus', 'Focus', 'target'], ['chats', 'Chats', 'chat'], ['folders', 'Folders', 'folder'], ['usage', 'Usage', 'chart'], ['storage', 'Storage', 'drive'], ['alerts', 'Alerts', 'bell'], ['settings', 'Settings', 'sliders']];
function tabs(chats, diskLow) {
  const current = { cleanup: 'storage', setup: 'settings', close: 'overview' }[view] || view;
  const move = e => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const to = TABS[(TABS.findIndex(([id]) => id === current) + step + TABS.length) % TABS.length][0];
    go(to);
    app.querySelector(`[data-place="tab-${to}"]`).focus();
  };
  return el('div', { className: 'tabs', role: 'tablist', 'aria-label': 'Dashboard', onkeydown: move }, ...TABS.map(([id, name, shape]) =>
    el('button', { role: 'tab', 'aria-selected': String(id === current), 'data-place': `tab-${id}`, title: name, tabIndex: id === current ? 0 : -1, onclick: () => go(id) },
      ...iconText(shape, name), id === 'sessions' && chats ? el('span', { className: 'muted' }, ` ${chats}`) : null, id === 'storage' && diskLow ? el('span', { title: 'Disk almost full' }, ' (low)') : null)));
}

function header(data, error, shown) {
  const pick = id => { only = id || null; closeFloat(); };
  const filters = [[null, 'All'], ...shown.map(([id, t]) => [id, t.name])];
  const several = shown.some(([id]) => providerOf(id) !== id);
  const picker = several ? el('select', { className: 'account-select', 'aria-label': 'Filter by account', onchange: e => {
    pick(e.currentTarget.value); remember(); render();
  } }, ...filters.map(([id, name]) => el('option', { value: id || '', ...(only === id ? { selected: '' } : {}) }, id ? name : 'All accounts'))) :
    el('div', { className: 'filter', role: 'group', 'aria-label': 'Show' }, ...filters.map(([id, name]) => toggle(name, only === id, () => pick(id))));
  return el('div', { className: 'row top' },
    el('div', {}, el('h1', {}, 'QuotaBoo'), el('p', { className: 'muted small' }, `Updated ${data.updatedLabel}${last.old ? ' · refreshing…' : error ? ` · last refresh failed: ${error}` : ''}`)),
    el('div', { className: 'row' },
      shown.length > 1 && view !== 'settings' && view !== 'setup' ? picker : null,
      data.phone && iconButton('phone', 'Phone', () => vscode.postMessage('phone'), { className: 'framed' }), // only in the app
      iconButton('shield', data.settings.privacy ? 'Privacy mode is on' : 'Privacy mode', () => { save('privacy', !data.settings.privacy); render(); }, { className: 'framed', 'aria-pressed': String(data.settings.privacy), 'data-place': 'privacy' }),
      iconButton('refresh', 'Refresh', e => { e.currentTarget.className += ' busy'; vscode.postMessage('refresh'); }, { className: 'framed' })));
}

function overviewTab(data, tools, sessions, folders) {
  const names = new Map(tools.filter(([, t]) => !t.sameAs).map(([id, t]) => [providerOf(id) + ':' + t.name, t.name]));
  tools = tools.map(([id, t]) => {
    if (!t.sameAs) return [id, t];
    const key = providerOf(id) + ':' + t.sameAs;
    const sameAs = names.get(key);
    if (!sameAs) names.set(key, t.name);
    return [id, { ...t, sameAs }];
  });
  const b = data.buddy[only || 'all'] || data.buddy.all;
  // What is left, one row per AI, with how long that lasts. Which limits there are depends on the plan. A dash means no current reading.
  const kinds = [['5h', '5-hour left'], ['day', 'Daily left'], ['wk', 'Weekly left'], ['mo', 'Monthly left']];
  for (const [, t] of tools) for (const l of t.limits) if (l.short && !kinds.some(([k]) => k === l.short)) kinds.push([l.short, `${l.short} left`]);
  const shown = kinds.filter(([k]) => tools.some(([, t]) => t.limits.some(l => l.short === k)));
  const left = (t, short) => {
    const l = t.limits.find(x => x.short === short);
    if (!l) return el('span', { className: 'muted small' }, t.limits.some(x => x.short && !x.expired) ? 'no limit' : '–');
    if (l.expired) return '–';
    return el('span', { className: 'amount' }, el('b', { className: 'big' }, `${Math.max(0, 100 - Math.round(l.percent))}%`), el('span', l.lasts ? { className: 'muted small', title: 'Estimate, at your usual pace' } : { className: 'muted small', title: 'Needs a little more use' }, l.lasts ? l.lasts.text : l.percent < 100 ? 'no estimate yet' : 'used up'));
  };
  const whose = (id, t) => el('span', { className: 'amount' }, who(id), t.signedOut || t.plan ? el('span', { className: 'muted small plan' }, t.signedOut ? 'Signed out' : planName(t)) : null);
  // Every message that matters now. A warning always comes first, and a reset is news for ten minutes, like Buddy's party hat.
  const reset = data.party && (!only || data.tools[only].name === data.party.name) && data.party;
  const period = reset && Object.values(data.tools).find(t => t.name === reset.name)?.period;
  const news = reset && Date.now() - Math.max(reset.at, cheeredAt) < 10 * 60e3 && `${reset.name} ${period ? `${period}ly ` : ''}limit was reset${reset.early ? ' early' : ''}!`;
  const [first, ...others] = (b.alerts?.length ? [...b.alerts, news] : [news, b.text]).filter(Boolean);
  const hero = el('section', { className: 'card hero' }, buddy(b), el('div', { className: 'left' },
        el('h2', {}, first), ...others.map(text => el('p', { className: 'muted small also' }, text)),
        shown.length ? table(['', ...shown.map(([, name]) => name)], tools.filter(([, t]) => !t.sameAs).map(([id, t]) => [whose(id, t), ...shown.map(([k]) => left(t, k))])) : el('p', { className: 'muted' }, 'No current limit data.')));
  // Side by side only what is about equally high: what is left and what needs you, and the AIs. The rest has the whole width.
  const groups = [...new Set(tools.map(([id]) => providerOf(id)))].map(ai => [ai, tools.filter(([id]) => providerOf(id) === ai)]);
  const cards = rows => el('div', { className: `ais by${rows.length === 1 ? 1 : rows.length % 3 && rows.length !== 5 ? 2 : 3}` },
    ...rows.map(([id, t]) => {
      const ai = providerOf(id);
      const preferred = data.settings.accountDefaults?.find(k => providerOf(k) === ai) || ai;
      return toolCard(id, t, rows.filter(([key]) => providerOf(key) === ai).length > 1 && id === preferred);
    }));
  return [
    el('div', { className: 'lookout' }, hero, attention(data, tools, sessions)),
    ...(groups.some(([, rows]) => rows.length > 1) ? groups.map(([ai, rows]) => el('section', { className: 'account-group stack' }, el('h2', {}, providerNames[ai]), cards(rows))) : [cards(tools)]),
    workingNow(sessions, folders),
    coachSection(data, tools),
  ];
}

// What compacting automatically really changes, per reply.
function savingsSection({ autoCompact }, tools) {
  const list = tools.filter(([id, t]) => t.bin && autoCompact[id] && autoCompact[id].savings);
  if (!list.length) return null;
  const each = x => (x && x.replies ? fmt(x.each) : '–');
  const rows = list.map(([id]) => {
    const { at, savings: s } = autoCompact[id];
    const result = !s.on ? el('button', { className: 'link', onclick: () => go('settings', 'chats') }, 'Turn on')
      : s.change === null ? (s.before.replies < s.need ? 'Not enough earlier data' : `Collecting data (${s.after.replies} of ${s.need})`)
        : el('b', {}, s.change < 0 ? `${-s.change}% less` : s.change > 0 ? `${s.change}% more` : 'No change');
    return [who(id), at === null ? 'Off' : `${at}${autoCompact[id].unit || 'K'}`, each(s.before), s.on ? each(s.after) : '–', result];
  });
  return section('Auto-compact savings', null, table(['AI', 'Compacts at', 'Before', 'After', 'Result'], rows),
    el('p', { className: 'muted small note' }, 'Estimated tokens per reply, 14 days before and after turning it on.'));
}

// A picture of the last 7 days to share. It holds totals only: no folder, chat or account names.
const HEX = { claude: '#f07a3a', codex: '#4a9df5', grok: '#1fc09a', antigravity: '#a987f5' };
function drawPicture(data, tools) {
  const text = s => String(s).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  const sum = u => u.input + u.output;
  // One row for each AI, whatever the accounts are called.
  const list = [...new Set(tools.map(([id]) => aiOf(id)))].map(ai => {
    const own = tools.filter(([id]) => aiOf(id) === ai).map(([, t]) => t);
    return [ai, { name: own[0].name.split(' · ')[0].replace(/ \d$/, ''), d7: addUp(own, t => t.d7), daily: own[0].daily.map((_, i) => addUp(own, t => t.daily[i])) }];
  }).filter(([, t]) => sum(t.d7));
  const days = tools[0][1].daily.slice(-7).map((d, i) => ({ label: d.label, parts: list.map(([id, t]) => [id, sum(t.daily.slice(-7)[i])]) }));
  const top = Math.max(1, ...days.map(d => d.parts.reduce((n, [, v]) => n + v, 0)));
  const all = list.reduce((n, [, t]) => n + sum(t.d7), 0);
  const best = days.reduce((a, b) => (b.parts.reduce((n, [, v]) => n + v, 0) > a.parts.reduce((n, [, v]) => n + v, 0) ? b : a));
  const bars = days.map((d, i) => {
    let y = 500;
    return d.parts.map(([id, v]) => { const h = v / top * 250; y -= h; return `<rect x="${600 + i * 76}" y="${y}" width="46" height="${Math.max(0, h - 2)}" rx="5" fill="${HEX[id]}"/>`; }).join('') + `<text x="${623 + i * 76}" y="532" font-size="18" fill="#a9a2cf" text-anchor="middle">${text(d.label)}</text>`;
  }).join('');
  const rows = list.map(([id, t], i) => `<rect x="70" y="${392 + i * 48}" width="20" height="20" rx="6" fill="${HEX[id]}"/><text x="104" y="${410 + i * 48}" font-size="26" fill="#fff">${text(t.name)}</text><text x="480" y="${410 + i * 48}" font-size="26" font-weight="700" fill="#fff" text-anchor="end">${fmt(sum(t.d7))}</text>`).join('');
  const face = data.buddy.all.svg.replace('width="200" height="200"', 'x="60" y="50" width="150" height="150"');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675" viewBox="0 0 1200 675" font-family="system-ui, -apple-system, 'Segoe UI', Ubuntu, sans-serif"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2c2358"/><stop offset="1" stop-color="#110d24"/></linearGradient></defs><rect width="1200" height="675" fill="url(#bg)"/>${face}`
    + `<text x="235" y="118" font-size="44" font-weight="700" fill="#fff">My AI week</text><text x="235" y="160" font-size="24" fill="#a9a2cf">${text(days[0].label)} to ${text(days[6].label)}</text>`
    + `<text x="70" y="310" font-size="92" font-weight="800" fill="#fff">${fmt(all)}</text><text x="70" y="350" font-size="24" fill="#a9a2cf">tokens, busiest on ${text(best.label)}</text>${rows}${bars}<text x="70" y="630" font-size="22" font-weight="700" fill="#fff">QuotaBoo</text><text x="185" y="630" font-size="22" fill="#a9a2cf">Know what's left</text></svg>`;
  const img = new Image();
  img.onload = () => {
    const c = el('canvas', { width: 1200, height: 675 });
    c.getContext('2d').drawImage(img, 0, 0);
    const picture = c.toDataURL('image/png');
    openDetails('picture', 'Weekly picture', el('img', { className: 'picture', src: picture, alt: 'Your token use in the last 7 days, with Buddy' }),
      el('div', { className: 'row' }, el('span', { className: 'muted small' }, 'Totals only. No folder, chat or account names.'),
        el('button', { onclick: () => vscode.postMessage({ picture: picture.split(',')[1] }) }, ...iconText('download', 'Save picture'))));
  };
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
function replyTime(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${Math.round(ms / 100) / 10} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : minutesText(s / 60);
}

function usageTab(data, own) {
  const others = data.sync?.computers || [];
  const tools = others.length && allComputers ? everywhere(own, others) : own;
  const models = tools.flatMap(([id, t]) => Object.entries(t.models).map(([m, u]) => ({ id, m, u }))).sort((a, b) => total(b.u) - total(a.u));
  const days = tools[0][1].daily.map((d, i) => [d.label, i]).reverse();
  const from = t => {
    const src = Object.entries(t.sources);
    const all = src.reduce((n, [, u]) => n + total(u), 0);
    return src.map(([n, u]) => `${n === 'cli' ? 'CLI' : 'Extension'} ${all ? Math.round(total(u) / all * 100) : 0}%`).join(', ') || '–';
  };
  return [
    section('Tokens', el('div', { className: 'row' }, others.length ? toggle('All computers', allComputers, () => { allComputers = !allComputers; }) : null, toggle('Include cached tokens', withCache, () => { withCache = !withCache; }), el('button', { onclick: () => vscode.postMessage('export') }, ...iconText('download', 'Export CSV')), el('button', { 'data-place': 'picture', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => drawPicture(data, own) }, ...iconText('image', 'Weekly picture'))),
      table(['AI', 'Today', '7 days', 'Change', '30 days', ...(tools === own ? ['Used in'] : [])], tools.map(([id, t]) => [who(id), el('b', {}, fmt(total(t.today))), el('b', {}, fmt(total(t.d7))), el('span', { className: 'muted' }, change(t)), el('b', {}, fmt(total(t.d30))), ...(tools === own ? [from(t)] : [])])),
      el('p', { className: 'muted small note' }, `${tools === own ? 'This computer only.' : 'All your computers. The export and the picture hold this one only.'} The change compares 7 days with the 7 before.`)),
    others.length ? computersSection(data.sync, own) : null,
    section('Tokens per day', toggle(iconText('table', 'Table'), showTable, () => { showTable = !showTable; }),
      ...(showTable ? [table(['Day', ...tools.map(([, t]) => t.name)], days.map(([d, i]) => [d, ...tools.map(([, t]) => fmt(total(t.daily[i])))]))] : chart(tools))),
    whereSection(own),
    savingsSection(data, tools),
    hourSection(tools), weekSection(tools, data.limitWeeks),
    section('Models, last 30 days', null,
      models.length ? table(['Model', 'Input', 'Cached', 'Output', 'Timed replies', 'Usual duration'], models.map(({ id, m, u }) => {
        const timing = data.analysis.models[id]?.[m];
        return [el('span', {}, key(id), m), fmt(u.input), fmt(u.cached), fmt(u.output), timing?.count || '–', timing?.count ? replyTime(timing.ms) : '–'];
      })) : el('p', { className: 'muted' }, 'No usage.')),
  ].filter(Boolean);
}

// Until there is something to show, Buddy fills up with what has been read.
function loading(percent) {
  const box = document.querySelector('.loading');
  if (!box) return;
  box.style.setProperty('--empty', 100 - percent);
  setTimeout(() => box.classList.add('filling'), 50); // he starts empty, without a move
  box.querySelector('p').textContent = percent < 100 ? `Reading your usage… ${percent}%` : 'Checking your limits…';
}

// The field that is being typed in, until its value is taken. "23." still reads as 23, so the value alone doesn't tell.
let typing = null;
app.oninput = e => { typing = e.target; };
app.onchange = () => { typing = null; };
let answered = false;
addEventListener('visibilitychange', () => { if (!document.hidden && isNews(last?.data?.party)) render(); }); // it waited for you
addEventListener('message', e => {
  answered = true;
  if (e.data.view) { view = e.data.view; arranging = false; remember(); }
  if ('progress' in e.data) { loading(e.data.progress); return; }
  if (e.data.search) { if (e.data.search.query !== searching) return; results = e.data.search; if (!results.searching) searching = false; }
  if (e.data.cleanup) { cleanup = e.data.cleanup; deleting = false; }
  if (e.data.closed) closing = false;
  if ('data' in e.data) { last = e.data; if (last.data) keepChosen(last.data.settings); }
  // A refresh must not wipe what is being typed. A saved choice only redraws a field that is done.
  const field = document.activeElement;
  if (!e.data.view && field?.matches('input:not([type=checkbox]):not([type=search])') && (!e.data.saved || field === typing || field.value !== field.defaultValue || field.validity.badInput)) return;
  render();
});
vscode.postMessage('ready');
setTimeout(() => {
  const text = document.querySelector('.loading p');
  if (!answered && text) text.textContent = `QuotaBoo isn't running. Check that the extension is enabled.`;
}, 5000);
if (view === 'cleanup') lookAgain();
