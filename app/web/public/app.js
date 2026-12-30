'use strict';
const root = document.querySelector('#app');
const notice = document.querySelector('#notice');
const code = new URLSearchParams(location.hash.slice(1)).get('pair');
if (location.hash) history.replaceState(null, '', '/');
const fmt = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const num = n => fmt.format(n || 0);
const age = at => {
  const m = Math.max(0, Math.floor((Date.now() - new Date(at)) / 60000));
  return m < 1 ? 'just now' : m < 60 ? m + 'm ago' : m < 1440 ? Math.floor(m / 60) + 'h ago' : Math.floor(m / 1440) + 'd ago';
};
function reset(l) {
  if (l.expired) return 'Reading expired';
  if (l.idle) return 'Starts on next use';
  if (!l.resetsAt) return l.resetLabel ? 'Resets ' + l.resetLabel : 'Reset unknown';
  const m = Math.ceil((l.resetsAt - Date.now()) / 60000);
  return m <= 0 ? 'Awaiting refresh' : 'Resets in ' + (m >= 1440 ? Math.floor(m / 1440) + 'd ' + Math.floor(m % 1440 / 60) + 'h' :
    (m >= 60 ? Math.floor(m / 60) + 'h ' : '') + m % 60 + 'm');
}

// All text coming from the laptop is inserted as text, including terminal output and chat content.
function el(tag, cls, ...kids) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...kids.filter(k => k !== null && k !== undefined && k !== false));
  return n;
}
const div = (cls, ...kids) => el('div', cls, ...kids);
const small = s => el('small', '', s);
const text = s => el('p', 'muted', s);
const empty = s => div('panel empty', s);
const title = s => el('h1', '', s);
const heading = (s, action) => div('spread heading', el('h2', '', s), action);
const cell = item => typeof item === 'string' ? el('span', '', item) : item;
const row = (a, b) => div('spread', cell(a), cell(b));
const button = (label, onclick, cls = '') => Object.assign(el('button', cls, label), { type: 'button', onclick });
const link = (s, click) => button(s, click, 'link');
const logo = () => Object.assign(el('img'), { src: '/logo.png', alt: '' });
const svg = (tag, attrs) => {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};
const icons = {
  Home: 'M3 10 11 3.5Q12 2.7 13 3.5L21 10V19Q21 21 19 21H15V14H9V21H5Q3 21 3 19Z',
  Chats: 'M21 11.5a9 8.5 0 0 1-12.4 7.9L3 21l1.5-5A9 8.5 0 1 1 21 11.5ZM8 10H16M8 14H13',
  Terminals: 'M5 4H19Q22 4 22 7V17Q22 20 19 20H5Q2 20 2 17V7Q2 4 5 4ZM6 9 9 12 6 15M12 15H17',
  Usage: 'M4 20V12M12 20V4M20 20V9',
  Alerts: 'M5.5 10a6.5 6.5 0 1 1 13 0c0 5 2.5 5 2.5 7q0 1-2 1H5q-2 0-2-1c0-2 2.5-2 2.5-7ZM10 21Q12 23 14 21M12 3V2',
  laptop: 'M4 16V6Q4 4 6 4H18Q20 4 20 6V16ZM2 19H22',
  next: 'M9 6 15 12 9 18', back: 'M15 5 8 12 15 19', down: 'M6 9 12 15 18 9',
  send: 'M12 20V4M5 11 12 4 19 11', plus: 'M5 12H19M12 5V19', more: 'M4 12h.1M12 12h.1M20 12h.1',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 2V4M12 20V22M2 12H4M20 12H22M5 5 6.5 6.5M17.5 17.5 19 19M5 19 6.5 17.5M17.5 6.5 19 5',
  moon: 'M21 14A9 9 0 0 1 10 3 9.2 9.2 0 1 0 21 14Z',
  system: 'M21 12A9 9 0 1 1 3 12 9 9 0 1 1 21 12Z',
  check: 'M4 13 9 18 20 6', close: 'M6 6 18 18M6 18 18 6',
  search: 'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM16 16 21 21',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7V12L15 14',
  refresh: 'M20 9A8.5 8.5 0 1 0 20 15M20 4V9H15',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3M6 10H18Q20 10 20 12V19Q20 21 18 21H6Q4 21 4 19V12Q4 10 6 10ZM12 14V17',
};
function icon(name, size = 22) {
  const s = svg('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  if (name === 'system') s.append(svg('path', { d: 'M12 3a9 9 0 0 1 0 18Z', fill: 'currentColor' }));
  const weight = { more: 3.4, Usage: 2.8, send: 2.3 };
  s.append(svg('path', { d: icons[name] || icons.Chats, fill: 'none', stroke: 'currentColor', 'stroke-width': weight[name] || 1.85, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  return s;
}
const chev = () => el('span', 'chev', icon('next', 16));
function named(b, name) {
  b.setAttribute('aria-label', name);
  b.title = name;
  return b;
}
const iconButton = (img, name, click, cls = 'round') => named(button(icon(img, 20), click, cls), name);
const tool = id => data.tools.find(t => t.id === id)?.name || id;
// Account suffixes share one provider logo. Never construct a URL from laptop data.
const logos = new Map([
  ['claude', '/providers/claude.svg'],
  ['codex', '/providers/codex.png'],
  ['grok', '/providers/grok.svg'],
  ['antigravity', '/providers/antigravity.png'],
]);
function providerLogo(id) {
  const provider = id.split('-')[0];
  const src = logos.get(provider);
  return src && Object.assign(el('img', 'provider-logo ' + provider), { src, alt: '' });
}
const badge = id => div('badge ' + id.split('-')[0], providerLogo(id) || icon('Chats', 22));
function programProvider(program) {
  if (program === 'agy') return 'antigravity';
  return logos.has(program) ? program : undefined;
}
const label = (a, b) => div('grow', el('h3', 'cut', a), b && el('small', 'cut', b));
const grouped = (items, hint) => items.length ? div('panel group', ...items) : empty(hint);
let data, page = 'Home', chat, pane, results, query = '', selectedProject = 0, epoch = 0;
let timer, toastTimer, polling = false, previous = '', sending = false;
let dialScroll = 0, selectedDay;
let filter = 'All', period = 7, restore, sheet, returnScroll = 0;
const systemDark = matchMedia('(prefers-color-scheme: dark)');
const schemes = ['System', 'Light', 'Dark'];
let scheme = 'System';
try {
  const saved = localStorage.getItem('quotaboo-theme');
  if (schemes.includes(saved)) scheme = saved;
} catch { /* Browser storage is optional. */ }
function appearance() {
  const dark = scheme === 'Dark' || (scheme === 'System' && systemDark.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]').content = pane || chat ? (dark ? '#1c1e24' : '#ffffff') : (dark ? '#101114' : '#f5f6fa');
}
systemDark.addEventListener('change', appearance);
appearance();
function dismiss() {
  if (!sheet) return;
  sheet.close();
  sheet.remove();
  sheet = null;
}
function showSheet(title, ...items) {
  dismiss();
  const close = iconButton('close', 'Close', dismiss);
  const dialog = el('dialog', 'sheet', div('handle'), row(el('h2', '', title), close), ...items);
  dialog.setAttribute('aria-label', title);
  dialog.oncancel = e => { e.preventDefault(); dismiss(); };
  dialog.onclick = e => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dismiss();
  };
  let touch;
  dialog.ontouchstart = e => {
    touch = dialog.scrollTop === 0 && e.touches.length === 1 ? e.touches[0] : null;
  };
  dialog.ontouchend = e => {
    if (!touch || !e.changedTouches.length) return;
    const end = e.changedTouches[0];
    if (end.clientY - touch.clientY > 75 && Math.abs(end.clientX - touch.clientX) < 50) dismiss();
  };
  document.body.append(dialog);
  sheet = dialog;
  dialog.showModal();
}
function themes() {
  const buttons = schemes.map(name => {
    const b = button(name, () => {
      scheme = name;
      try { localStorage.setItem('quotaboo-theme', scheme); } catch { /* session only */ }
      appearance();
      buttons.forEach((a, i) => a.setAttribute('aria-pressed', String(schemes[i] === scheme)));
    });
    b.prepend(icon(name === 'Dark' ? 'moon' : name === 'Light' ? 'sun' : 'system', 17));
    b.setAttribute('aria-pressed', String(name === scheme));
    return b;
  });
  return div('segments themes', ...buttons);
}
function device() {
  showSheet('Connection',
    div('line equipment', div('badge online', icon('laptop', 25)), label(data.host, data.demo ? 'Demo · Simulated activity' : location.protocol === 'https:' ? 'Connected over HTTPS' : 'Local connection')),
    div('panel stack', row('Access', el('b', '', data.control ? 'Control' : 'Dashboard')),
      text(data.control ? 'You can read chats and run commands as the laptop user.' : 'You can see usage, project names and chat activity.'),
      row('Last reading', data.generatedAt ? age(data.generatedAt) : 'Unavailable')),
    el('h3', '', 'Appearance'), themes(),
    data.demo ? text('This demo has no access to a laptop.') : button('Disconnect this device', logout, 'danger'));
}
function toast(message) {
  clearTimeout(toastTimer);
  notice.textContent = message;
  notice.hidden = false;
  toastTimer = setTimeout(() => { notice.hidden = true; }, 4500);
}
async function api(route, body = {}) {
  const response = await fetch('/api/' + route, {
    method: 'POST', cache: 'no-store', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-QuotaBoo': '1' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(route === 'search' ? 35000 : 12000),
  });
  const value = await response.json();
  if (!response.ok) throw Object.assign(Error(value.error), { status: response.status });
  return value;
}
function forget() {
  clearTimeout(timer);
  dismiss();
  epoch++;
  data = chat = pane = results = restore = undefined;
  query = previous = '';
  page = 'Home';
  filter = 'All';
  returnScroll = dialScroll = selectedProject = 0;
  selectedDay = undefined;
  notice.hidden = true;
  notice.textContent = '';
  appearance();
}
const center = (...items) => root.replaceChildren(el('main', 'center', div('welcome', logo(), ...items)));
function signIn(message) {
  forget();
  const input = Object.assign(el('input', 'code'), { type: 'text', inputMode: 'numeric', placeholder: '00000 00000', maxLength: 11, required: true, autocomplete: 'one-time-code' });
  input.setAttribute('aria-label', 'Pairing code');
  const submit = el('button', 'primary', 'Pair this device', icon('next', 16));
  const form = el('form', 'pin', input, submit);
  form.onsubmit = e => {
    e.preventDefault();
    const pin = input.value.replace(/\s/g, '');
    if (!/^\d{10}$/.test(pin)) return toast('Enter the 10 digits shown on your laptop.');
    pair(pin);
  };
  center(title('Pair with your laptop'), el('p', '', 'Enter the 10-digit code that QuotaBoo shows on your laptop.'), form,
    message && el('p', 'warn', message), small('Codes last two minutes. Get a new one in QuotaBoo on the laptop.'));
}
async function pair(value) {
  center(title('Connecting…'));
  try { const r = await api('pair', { code: value }); waiting(r.waiting); }
  catch (e) { signIn(e.status ? e.message : 'Cannot reach your laptop.'); }
}
function waiting(number) {
  center(title('Confirm on your laptop'), div('panel code', number), el('p', '', 'Check that the laptop shows this number too. Then choose there what this phone may do.'), link('Cancel', logout));
  schedule(1200);
}
async function logout() {
  forget();
  center(title('Disconnecting…'));
  try { await api('logout'); signIn(); }
  catch { center(title('Sign-out incomplete'), text('Revoke this device on your laptop or retry.'), button('Retry', logout)); }
}
function schedule(ms) { clearTimeout(timer); timer = setTimeout(refresh, ms); }
function failure(e) {
  if (e.status === 401) return signIn();
  if (e.status === 423) { forget(); center(title('Privacy mode')); schedule(1000); return; }
  toast(e.status ? e.message : 'Connection lost. Check the laptop before retrying.');
}
async function refresh() {
  if (polling) return schedule(500);
  if (document.hidden) return;
  const stamp = epoch;
  polling = true;
  try {
    const r = await api('state');
    if (stamp !== epoch) return;
    if (r.waiting) return waiting(r.waiting);
    if (r.locked) {
      forget();
      center(title('Privacy mode'), text('Sharing is paused. Check Privacy mode and refresh QuotaBoo on the laptop.'), link('Disconnect', logout));
      return schedule(3000);
    }
    const signature = Math.floor(Date.now() / 60000) + JSON.stringify(r);
    data = r;
    if (restore) {
      const last = restore;
      restore = undefined;
      page = last.page;
      const active = last.chat && data.control && data.sessions.find(s => s.id === last.chat && s.tool === last.tool);
      const terminal = last.pane && byID(last.pane);
      if (terminal) { chat = active; return openPane(terminal, true); }
      if (active) return openChat(active, true);
    }
    if (!sheet && !pane && !chat && !['INPUT', 'SELECT'].includes(document.activeElement?.tagName) &&
        signature !== previous) {
      previous = signature;
      render();
    }
    schedule(5000);
  } catch (e) {
    if (stamp !== epoch) return;
    if (e.status === 401) return signIn();
    forget();
    center(title('Laptop unavailable'), text('Check that phone access is on in QuotaBoo, the laptop is awake, and both are on the same network.'), button('Reconnect', refresh));
    schedule(5000);
  } finally {
    polling = false;
    if (epoch !== stamp && data) schedule(1000);
  }
}


// Quota dials and detailed reset windows use the same reading.
const left = l => !l || l.expired || !Number.isFinite(l.percent) || (l.resetsAt && l.resetsAt <= Date.now()) ? null :
  Math.max(0, Math.min(100, 100 - Math.round(l.percent)));
const firstLimit = t => t.signedOut || t.sameAs ? null : t.limits.find(l => left(l) !== null);
function meter(n) {
  const s = svg('svg', { class: 'meter', 'aria-hidden': 'true' });
  s.append(svg('rect', { width: n + '%', height: '100%', rx: 3 }));
  return s;
}
function dial(t) {
  const l = firstLimit(t);
  const value = left(l);
  const hint = t.signedOut ? 'Signed out' : t.sameAs ? 'Shared' : !l ? 'No reading' : l.idle ? 'Idle' :
    l.resetsAt ? reset(l).replace('Resets in ', '') : l.resetLabel || 'No reset';
  const ring = svg('svg', { viewBox: '0 0 84 84', 'aria-hidden': 'true' });
  const shape = { cx: 42, cy: 42, r: 36, 'stroke-width': 7, fill: 'none' };
  ring.append(svg('circle', { ...shape, class: 'track' }));
  if (value) ring.append(svg('circle', { ...shape, class: 'progress', pathLength: 100, 'stroke-linecap': 'round',
    'stroke-dasharray': value + ' 100', transform: 'rotate(-90 42 42)' }));
  const percent = el('strong', '', value ?? '—', value !== null && el('span', '', '%'));
  const b = button(div('ring', ring, providerLogo(t.id), percent), () => limits(t.id), 'dial ' + t.id.split('-')[0]);
  if (l?.level) b.classList.add('low');
  b.append(el('b', 'cut', t.name), el('small', 'reset', l?.resetsAt && !l.idle && icon('clock', 12), hint));
  return named(b, t.name + (value === null ? ', ' + hint : ', ' + value + '% left. ' + reset(l)));
}
function limits(id) {
  const tools = id ? data.tools.filter(t => t.id === id) : data.tools;
  const cards = tools.map(t => {
    const lines = t.limits.map(l => div('window', row(l.name || l.label, el('b', '', left(l) === null ? '—' : left(l) + '% left')),
      left(l) !== null && meter(left(l)), text([reset(l), l.forecast, l.budget].filter(Boolean).join(' · '))));
    return div('panel limit ' + t.id.split('-')[0], div('line', badge(t.id), label(t.name, [t.plan, t.planEndsLabel && 'Ends ' + t.planEndsLabel].filter(Boolean).join(' · '))),
      ...(t.signedOut ? [text('Signed out')] : t.sameAs ? [text('Shares quota with ' + tool(t.sameAs))] : lines.length ? lines : [text('No current reading')]),
      row('Tokens today', num(t.today)), !!t.reserve && row('Reserve', t.reserve + '%'), t.room && text(t.room), t.limitsAt && text('Limit reading ' + age(t.limitsAt)));
  });
  showSheet('Quota details', ...cards, id && data.tools.length > 1 && link('View all limits', () => limits()));
}
function quotaPanel() {
  if (!data.tools.length) return empty(data.generatedAt ? 'No limits available.' : 'Open QuotaBoo on the laptop for the first reading.');
  const all = link('Details', () => limits());
  all.append(icon('next', 15));
  const strip = div('dials', ...data.tools.map(dial));
  strip.onscroll = () => { dialScroll = strip.scrollLeft; };
  return el('section', 'quota panel', row(el('h2', '', 'Quota remaining'), all), strip);
}
const total = k => data.tools.reduce((n, t) => n + t[k], 0);
const daysOf = days => Array.from({ length: days }, (_, i) => {
  const samples = data.tools.map(t => t.daily.at(i - days)).filter(Boolean);
  return { date: samples[0]?.date, tokens: samples.reduce((n, entry) => n + entry.tokens, 0) };
});
function sparkline(days) {
  const top = Math.max(1, ...days.map(d => d.tokens));
  const graph = svg('svg', { viewBox: '0 0 144 42', role: 'img', 'aria-label': 'Daily token usage over 14 days' });
  const line = days.map(({ tokens }, i) => (i ? 'L' : 'M') + (3 + i * 10.45) + ' ' + (37 - 31 * tokens / top)).join(' ');
  const gradient = svg('linearGradient', { id: 'fade', x2: '0%', y2: '100%' });
  gradient.append(svg('stop', { 'stop-color': 'currentColor', 'stop-opacity': .25 }), svg('stop', { offset: 1, 'stop-color': 'currentColor', 'stop-opacity': 0 }));
  graph.append(gradient, svg('path', { d: line + ' V42 H3 Z', fill: 'url(#fade)' }),
    svg('path', { d: line, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }),
    svg('circle', { cx: 138.85, cy: 37 - 31 * days.at(-1).tokens / top, r: 3.4, fill: 'currentColor' }));
  return graph;
}
function usagePreview() {
  const b = button(div('grow', small('Tokens today'), el('strong', '', num(total('today')))), () => go('Usage'), 'panel preview');
  b.append(sparkline(daysOf(14)), chev());
  return b;
}
const stateOf = s => s.waiting ? 'Needs input' : s.busy ? 'Working' : 'Idle';
function status(s) {
  const cls = s.waiting ? 'wait' : s.busy ? 'busy' : 'idle';
  return el('span', 'status ' + cls, el('i', 'dot'), stateOf(s));
}
const sessionFor = p => data.sessions.find(s => s.terminal === p.id);
const paneLabel = p => 'Pane ' + p.target.replace(/^%/, '');
const byID = id => data.control && data.terminal?.shared.find(p => p.id === id);
const sorted = () => [...data.sessions].sort((a, b) => Number(!!b.waiting) - Number(!!a.waiting) || Number(!!b.busy) - Number(!!a.busy) || b.last - a.last);
function chatRow(s) {
  const active = s.last !== undefined;
  const canOpen = data.control && !s.notes;
  const terminal = byID(s.terminal);
  const r = canOpen ? button(null, () => openChat(s), 'row') : div('row');
  const name = el('h3', 'cut', s.name);
  const meta = div('meta', el('span', 'cut', [tool(s.tool), s.folder].filter(Boolean).join(' · ')));
  const content = div('grow', name, meta);
  if (active) content.append(div('line state-line', status(s), s.last ? small(age(s.last)) : null));
  if (s.text) content.append(el('p', 'excerpt', s.text));
  r.append(badge(s.tool), content);
  if (canOpen && !terminal) r.append(chev());
  const shortcut = terminal && iconButton('Terminals', 'Open terminal for ' + s.name, () => openPane(terminal), 'term-shortcut');
  return div('chat-row', r, shortcut);
}
function home() {
  const all = link('View all', () => { results = undefined; query = ''; filter = 'All'; go('Chats'); });
  all.append(icon('next', 15));
  const count = el('span', 'count', data.sessions.length);
  const sessions = div('block', row(el('h2', 'line', 'Open chats', count), all),
    grouped(sorted().slice(0, 4).map(chatRow), 'No open chats on this laptop.'));
  const status = div('line freshness', data.generatedAt && el('small', Date.now() - Date.parse(data.generatedAt) > 180000 ? 'warn' : '', 'Updated ' + age(data.generatedAt)),
    iconButton('refresh', 'Refresh dashboard', manualRefresh, 'quiet'));
  const side = div('overview-side', data.generatedAt && usagePreview(),
    data.control && data.terminal?.shared.length > 0 && div('block', heading('Shared terminals', link('View all', () => go('Terminals'))),
      grouped(data.terminal.shared.slice(0, 4).map(terminalRow))),
    data.alerts.length > 0 && div('block', heading('Latest alerts', link('View all', () => go('Alerts'))), grouped(data.alerts.slice(0, 3).map(alertRow))));
  return [div('spread overview-title', title('Overview'), status),
    div('overview-grid', div('overview-main', quotaPanel(), sessions), side)];
}
function choices(options, current, click) {
  return div('segments', ...options.map(name => {
    const b = button(name, () => click(name));
    b.setAttribute('aria-pressed', String(name === current));
    return b;
  }));
}
function chats() {
  const input = Object.assign(el('input'), { type: 'search', placeholder: data.control ? 'Search chats and projects' : 'Filter open chats', value: query, maxLength: 150 });
  input.setAttribute('aria-label', 'Search chats');
  const submit = named(el('button', 'search-go', icon('send', 18)), 'Search');
  const form = el('form', 'search', icon('search', 20), input, data.control && submit);
  const list = div('block');
  const filters = choices(['All', 'Needs input', 'Working', 'Idle'], filter, value => { filter = value; render(); });
  function update() {
    const q = query.trim().toLowerCase();
    const rows = sorted().filter(s => (filter === 'All' || stateOf(s) === filter) &&
      [s.name, s.folder, tool(s.tool)].some(v => v?.toLowerCase().includes(q)));
    submit.disabled = q.length < 2;
    const current = [filters, grouped(rows.map(chatRow), 'No matching open chats.')];
    if (results) {
      list.replaceChildren(heading('Search results', link('Clear', () => { results = null; query = ''; render(); })),
        grouped(results.map(s => chatRow({ ...s, ...data.sessions.find(r => s.id === r.id && s.tool === r.tool) })), 'No conversations found.'));
    } else {
      list.replaceChildren(...current);
      if (q.length >= 2 && data.control) list.append(link('Search saved messages', () => form.requestSubmit()));
    }
  }
  update();
  input.oninput = () => { query = input.value; results = null; update(); };
  form.onsubmit = async e => {
    e.preventDefault();
    if (!data.control || query.trim().length < 2) return;
    const stamp = epoch, submitted = query;
    submit.disabled = true;
    list.replaceChildren(empty('Searching saved messages…'));
    try {
      const r = await api('search', { query: submitted });
      if (stamp === epoch && submitted === query) { results = r.items; update(); input.blur(); }
    } catch (err) { if (stamp === epoch) { update(); failure(err); } }
    finally { submit.disabled = query.trim().length < 2; }
  };
  return [title('Chats'), form, list, !data.control && text('Your dashboard permission shows titles and activity only.')];
}

function detailHeader(backTo, center, right) {
  return el('header', 'detail-head', iconButton('back', backTo, leaveDetail), center, right);
}
// History holds only a depth marker. Never put names, IDs or messages in a URL.
function enterDetail() {
  history.pushState({ depth: chat ? 2 : 1 }, '');
}
function leaveDetail() {
  if (history.state?.depth) history.back();
  else showParent();
}
function showParent() {
  dismiss();
  if (pane && chat) openChat(chat, true);
  else {
    go(page);
    window.scrollTo(0, returnScroll);
  }
}
window.addEventListener('popstate', () => {
  if (data && (chat || pane)) showParent();
});
async function openChat(s, restoring = false) {
  if (!chat && !pane) {
    returnScroll = window.scrollY;
    if (!restoring) enterDetail();
  }
  chat = s;
  pane = undefined;
  schedule(2500);
  const stamp = ++epoch;
  render();
  const refresh = root.querySelector('.refresh-chat');
  if (refresh) refresh.disabled = true;
  try {
    const r = await api('chat', { id: s.id, tool: s.tool });
    if (stamp !== epoch) return;
    chat = { ...s, turns: r.turns };
    render();
    const list = root.querySelector('.messages');
    list.scrollTop = list.scrollHeight;
  } catch (e) {
    if (stamp === epoch) { chat = { ...s, turns: [] }; render(); failure(e); }
  }
}
function conversation() {
  const p = byID(chat.terminal);
  const heading = detailHeader(page, div('detail-title', el('h3', 'cut', chat.name), el('small', 'cut', [tool(chat.tool), chat.folder].filter(Boolean).join(' · '))),
    iconButton('refresh', 'Refresh conversation', () => openChat(chat), 'round refresh-chat'));
  const stats = [chat.tokens && num(chat.tokens) + ' tokens', chat.contextMax && num(chat.context) + ' / ' + num(chat.contextMax) + ' context'].filter(Boolean);
  const turns = !chat.turns ? [empty('Loading recent messages…')] : !chat.turns.length ? [empty('No recent messages available.')] :
    chat.turns.flatMap(t => [div('message own', el('b', '', 'You'), div('bubble', t.ask)),
      t.reply && div('message', div('line', badge(chat.tool), el('b', '', tool(chat.tool))), div('bubble', t.reply))]);
  const reply = button('Open terminal to reply', () => openPane(p), 'primary');
  reply.prepend(icon('Terminals', 19));
  return [heading, div('messages', (stats.length || chat.last) ? div('conversation-stats', chat.last && status(chat), small(stats.join(' · '))) : null, ...turns),
    div('reply', p ? reply : text('No shared terminal is linked to this chat. Reply on your laptop.'))];
}
function terminalRow(p) {
  const s = sessionFor(p);
  const heading = p.folder || p.program || 'Shell';
  const info = [s ? tool(s.tool) : p.program, paneLabel(p)].filter(Boolean).join(' · ');
  const b = button(null, () => openPane(p), 'row terminal-row');
  const provider = s?.tool || programProvider(p.program);
  b.append(provider ? badge(provider) : div('badge', icon('Terminals')), label(heading, info));
  if (s) b.append(status(s));
  b.append(chev());
  return b;
}
function newTerminal() {
  const options = data.terminal.projects.map((name, i) => Object.assign(el('option', '', name), { value: String(i), selected: i === selectedProject }));
  const select = Object.assign(el('select', '', ...options), { id: 'project' });
  select.onchange = () => { selectedProject = Number(select.value); };
  const add = button('Start shell', async () => {
    const stamp = epoch;
    const current = sheet;
    add.disabled = select.disabled = true;
    add.textContent = 'Starting…';
    try {
      const { id } = await api('create', { project: selectedProject });
      const r = await api('state');
      if (stamp !== epoch || sheet !== current) return;
      dismiss();
      if (r.locked) return refresh();
      data = r;
      const p = byID(id);
      if (p) openPane(p);
      else { render(); toast('Shell closed. Check tmux on the laptop.'); }
    } catch (e) { if (stamp === epoch) { dismiss(); failure(e); } }
  }, 'primary');
  showSheet('New terminal', Object.assign(el('label', 'stack', 'Starting folder', select), { htmlFor: select.id }),
    text('The shell runs on ' + data.host + ' and stays open after you disconnect.'), add);
}
function terminals() {
  const t = data.terminal;
  if (!data.control || !t) return [title('Terminals'), empty('Dashboard access only. Pair again with control permission to use terminals.')];
  const add = button('New shell', newTerminal, 'primary compact');
  add.prepend(icon('plus', 18));
  return [row(title('Terminals'), t.available && add),
    !t.available && empty('Install tmux on your laptop. Then turn phone access off and on again to share terminals.'),
    t.available && div('block', heading('Shared terminals', small(t.shared.length + ' open')),
      grouped(t.shared.map(terminalRow), t.error || 'Open a shared terminal on the laptop or start a new shell here.')),
    t.local.length > 0 && div('block', heading('On laptop only', icon('lock', 16)),
      grouped(t.local.map(p => div('line', div('badge', icon('Terminals')), label(p.program, p.tty)))),
      text('To control a new session here, use Open Shared Terminal in QuotaBoo.'))];
}
function openPane(p, restoring = false) {
  dismiss();
  if (!restoring && !pane) enterDetail();
  if (!chat && !pane) returnScroll = window.scrollY;
  pane = p;
  epoch++;
  schedule(2500);
  render();
  window.scrollTo(0, 0);
}
function switchTerminal() {
  const panes = data.terminal?.shared || [];
  showSheet('Switch terminal', grouped(panes.map(p => {
    const b = terminalRow(p);
    if (p.id === pane.id) b.lastChild.replaceWith(icon('check', 18));
    b.onclick = () => {
      if (p.id === pane.id) return dismiss();
      openPane(p);
    };
    return b;
  }), 'No shared terminals available.'));
}
function consoleView() {
  const current = pane;
  const stamp = epoch;
  const screen = el('pre', '', 'Reading terminal…');
  screen.tabIndex = 0;
  screen.setAttribute('aria-label', 'Terminal output');
  const name = el('h2', 'cut');
  function showProgram(value) {
    const provider = programProvider(value);
    name.textContent = value || 'Shell';
    if (provider) name.prepend(providerLogo(provider));
  }
  showProgram(current.program);
  const input = Object.assign(el('input'), { type: 'text', placeholder: 'Command or prompt', maxLength: 8192, spellcheck: false, autocomplete: 'off', autocapitalize: 'off' });
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('aria-label', 'Command or message');
  let program, reading = false, ready = false, nextScreen;
  const controls = [];
  function enable(value) {
    ready = value;
    for (const b of controls) b.disabled = !value;
    insert.disabled = submit.disabled = !value || !input.value;
  }
  async function read() {
    if (epoch !== stamp || reading || document.hidden) return;
    reading = true;
    try {
      const r = await api('screen', { id: current.id });
      if (epoch !== stamp) return;
      const stick = !program || screen.scrollHeight - screen.scrollTop - screen.clientHeight < 36;
      if (screen.textContent !== r.text) screen.textContent = r.text;
      if (stick) screen.scrollTop = screen.scrollHeight;
      if (program !== undefined && program !== r.program && input.value) {
        input.value = '';
        toast('The foreground program changed. Draft cleared to prevent accidental input.');
      }
      live.classList.add('on');
      live.textContent = data.demo ? 'Demo' : 'Live';
      if (program !== r.program) showProgram(r.program);
      program = r.program;
      enable(!sending);
    } catch (e) {
      if (epoch !== stamp) return;
      enable(false);
      live.classList.remove('on');
      live.textContent = 'Paused';
      screen.textContent = e.status ? e.message : 'Disconnected. Reconnecting…';
      if (e.status === 401 || e.status === 423) return failure(e);
      if (e.status === 409) { input.value = ''; return; }
    } finally { reading = false; }
    if (epoch === stamp) nextScreen = setTimeout(read, ready || sending ? 850 : 2500);
  }
  async function send(body) {
    if (!ready || sending || stamp !== epoch) return;
    if (body.key === 'C-c' && !confirm('Interrupt the current task in ' + program + '?')) return;
    sending = true;
    enable(false);
    live.textContent = 'Sending';
    try {
      await api('input', { ...body, id: current.id, program });
      if (epoch === stamp && body.text && input.value === body.text) input.value = '';
    } catch (e) { if (epoch === stamp) failure(e); }
    finally {
      sending = false;
      clearTimeout(nextScreen);
      if (epoch === stamp && !reading) nextScreen = setTimeout(read, 100);
    }
  }
  const keys = [['Esc', 'Escape'], ['Tab', 'Tab'], ['↑', 'Up'], ['↓', 'Down'], ['Ctrl C', 'C-c']];
  const extra = [['←', 'Left'], ['→', 'Right'], ['Space', 'Space'], ['⌫', 'BSpace'], ['Ctrl U', 'C-u']];
  const keyNames = { BSpace: 'Backspace', 'C-c': 'Control C', 'C-u': 'Control U' };
  const keyButton = ([label, key]) => named(button(label, () => send({ key }), key === 'C-c' ? 'danger' : ''), keyNames[key] || key);
  const buttons = keys.map(keyButton), more = extra.map(keyButton);
  const extraKeys = div('extra', div('keys', ...more), text('Insert types the text. The arrow also presses Enter.'));
  extraKeys.hidden = true;
  const expand = iconButton('more', 'More keys', () => {
    extraKeys.hidden = !extraKeys.hidden;
    expand.setAttribute('aria-expanded', String(!extraKeys.hidden));
  }, 'expand');
  expand.setAttribute('aria-expanded', 'false');
  const insert = named(button('Insert', () => input.value && send({ text: input.value, submit: false })), 'Insert without pressing Enter');
  const submit = named(el('button', 'primary', icon('send', 22)), 'Send and press Enter');
  const enter = keyButton(['Enter', 'Enter']);
  const form = el('form', 'composer', input, insert, submit);
  input.oninput = () => enable(ready);
  form.onsubmit = e => { e.preventDefault(); if (input.value) send({ text: input.value, submit: true }); };
  controls.push(...buttons, ...more, enter, insert, submit);
  const pick = button(div('detail-title', div('line', name, icon('down', 15)), el('small', 'cut', [current.folder, paneLabel(current)].filter(Boolean).join(' · '))), switchTerminal, 'pick-terminal');
  const live = div('live', 'Syncing');
  enable(false);
  read();
  return [detailHeader(chat ? 'Chat' : page, named(pick, 'Switch terminal'), live),
    screen, div('keyboard', extraKeys, div('keys', ...buttons, expand, enter), form)];
}

function usageChart() {
  const days = daysOf(period);
  const max = Math.max(1, ...days.map(d => d.tokens));
  const sum = days.reduce((n, d) => n + d.tokens, 0);
  const date = d => d.date ? new Date(d.date + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
  const chart = div('bars');
  const value = el('strong', '', num(sum));
  const key = small('Tokens in ' + period + ' days');
  const tabs = choices(['7D', '14D', '30D'], period + 'D', s => { selectedDay = undefined; period = parseInt(s); render(); });
  for (const d of days) {
    const bar = named(button(null, () => {
      const select = !bar.hasAttribute('aria-current');
      for (const b of chart.children) b.removeAttribute('aria-current');
      if (select) bar.setAttribute('aria-current', 'true');
      selectedDay = select ? d.date : undefined;
      value.textContent = num(select ? d.tokens : sum);
      key.textContent = select ? 'Tokens on ' + date(d) : 'Tokens in ' + period + ' days';
    }), date(d) + ' · ' + d.tokens.toLocaleString() + ' tokens');
    const graphic = svg('svg', { 'aria-hidden': 'true' });
    const h = Math.max(2, d.tokens / max * 98);
    graphic.append(svg('rect', { width: '100%', height: h + '%', y: (100 - h) + '%', rx: 3 }));
    bar.append(graphic);
    chart.append(bar);
    if (d.date && selectedDay === d.date) bar.click();
  }
  return div('panel chart', row(div('stack', key, value), tabs), chart, row(small(date(days[0])), small('Today')));
}
function usage() {
  const gb = n => (n / 1e9).toFixed(2) + ' GB';
  return [title('Usage'), usageChart(),
    div('columns', div('block', heading('Models', small('30 days')),
      grouped(data.tools.flatMap(t => t.models.map(m => div('line', badge(t.id), label(m.name, t.name), el('b', '', num(m.tokens))))), 'No model activity.'),
      text('Totals exclude ' + num(total('cached')) + ' cached tokens.')),
    div('block', heading('Projects', small('30 days')),
      grouped(data.folders.map(f => row(label(f.name, f.tools.map(tool).join(' · ')), label(num(f.month), num(f.today) + ' today'))), 'No recent projects.'))),
    div('block', heading('Local storage'), grouped(data.storage.map(s => row(tool(s.id), gb(s.total))), 'Storage has not been measured.'),
      data.disk.free !== undefined && text(gb(data.disk.free) + ' free on laptop')),
    ...data.tips.map(t => div('panel stack', el('h3', '', t.title), text(t.text)))];
}
function alertRow(a) {
  return div('line alert', div('badge', icon(a.muted ? 'moon' : 'Alerts', 20)), div('grow', row(el('h3', '', a.title), small(age(a.at))), text(a.body), a.muted && small('Muted')));
}
function alerts() {
  const items = data.alerts;
  if (!items.length) return [title('Alerts'), empty('No alerts in the last 30 days.')];
  const today = new Date().setHours(0, 0, 0, 0);
  return [title('Alerts'), ...['Today', 'Earlier'].flatMap((s, i) => {
    const group = items.filter(a => i ? a.at < today : a.at >= today);
    return group.length ? [div('block', heading(s), grouped(group.map(alertRow)))] : [];
  })];
}

const tabs = { Home: home, Chats: chats, Terminals: terminals, Usage: usage, Alerts: alerts };
function go(tab) {
  dismiss();
  epoch++;
  page = tab;
  chat = pane = undefined;
  render();
  window.scrollTo(0, 0);
  schedule(100);
}
async function manualRefresh(e) {
  const button = e.currentTarget;
  button.disabled = true;
  previous = '';
  await refresh();
  button.disabled = false;
  if (data && !sheet && !pane && !chat && page === 'Home') toast('Showing the latest laptop reading.');
}
function render() {
  appearance();
  if (pane || chat) {
    const screen = el('main', pane ? 'detail console' : 'detail conversation', ...(pane ? consoleView() : conversation()));
    root.replaceChildren(screen);
    return;
  }
  const host = button(el('span', 'cut', data.host), device, 'host');
  host.title = 'Connection and appearance';
  host.prepend(el('i', 'dot'));
  host.append(icon('down', 15));
  const theme = iconButton('system', 'Appearance', () => showSheet('Appearance', themes()));
  const brand = div('line brand', logo(), 'QuotaBoo', data.demo && el('span', 'demo', 'Demo'));
  const head = el('header', 'mast', brand, div('line device', host, theme));
  const main = el('main', 'page ' + page.toLowerCase(), ...tabs[page]());
  const nav = el('nav', '', ...Object.keys(tabs).map(tab => {
    const b = button(tab, () => go(tab));
    b.prepend(icon(tab, 23));
    if (page === tab) b.setAttribute('aria-current', 'page');
    if (tab === 'Chats' && data.sessions.some(s => s.waiting)) b.className = 'attention';
    return b;
  }));
  root.replaceChildren(head, main, nav);
  const strip = main.querySelector('.dials');
  if (strip) strip.scrollLeft = dialScroll;
}

// Keep a route in memory while the app is backgrounded. Drop all rendered content,
// drafts and search results, and check the grant and pane identity again on return.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    const route = data && { page, pane: pane?.id, chat: chat?.id, tool: chat?.tool };
    forget();
    restore = route;
    center(title('QuotaBoo'));
  } else refresh();
});
window.addEventListener('pageshow', e => { if (e.persisted) refresh(); });
function sizeViewport() {
  if (!window.visualViewport) return;
  document.documentElement.style.setProperty('--visible-height', window.visualViewport.height + 'px');
  document.documentElement.style.setProperty('--visible-top', window.visualViewport.offsetTop + 'px');
}
window.visualViewport?.addEventListener('resize', sizeViewport);
window.visualViewport?.addEventListener('scroll', sizeViewport);
sizeViewport();
if (code) pair(code); else refresh();
