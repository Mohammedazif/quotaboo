'use strict';
const root = document.querySelector('#app');
const notice = document.querySelector('#notice');
const given = new URLSearchParams(location.hash.slice(1));
const code = given.get('pair');
// The icon on the home screen starts at an address with a key that works once, see homeKey().
let once = given.get('app') || new URLSearchParams(location.search).get('app');
const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
if (location.hash || location.search) history.replaceState(null, '', '/');
const fmt = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const num = n => fmt.format(n || 0);
const age = at => {
  const m = Math.max(0, Math.floor((Date.now() - new Date(at)) / 60000));
  return m < 1 ? 'just now' : m < 60 ? m + 'm ago' : m < 1440 ? Math.floor(m / 60) + 'h ago' : Math.floor(m / 1440) + 'd ago';
};
function reset(l) {
  if (l.expired) return 'Out of date';
  if (l.idle) return 'Starts on next use';
  if (!l.resetsAt) return l.resetLabel ? 'Resets ' + l.resetLabel : 'Reset time unknown';
  const m = Math.ceil((l.resetsAt - Date.now()) / 60000);
  return m <= 0 ? 'Just reset' : 'Resets in ' + (m >= 1440 ? Math.floor(m / 1440) + 'd ' + Math.floor(m % 1440 / 60) + 'h' :
    (m >= 60 ? Math.floor(m / 60) + 'h ' : '') + m % 60 + 'm');
}

// All text coming from the computer is inserted as text, including terminal output and chat content.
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
  folder: 'M3 7V5Q3 4 5 4H10L12 7H20Q21 7 21 9V18Q21 20 19 20H5Q3 20 3 18V7ZM3 9H21',
  computer: 'M5 4H19Q21 4 21 6V14Q21 16 19 16H5Q3 16 3 14V6Q3 4 5 4ZM12 16V20M8 20H16',
  next: 'M9 6 15 12 9 18', back: 'M15 5 8 12 15 19', down: 'M6 9 12 15 18 9',
  send: 'M12 20V4M5 11 12 4 19 11', plus: 'M5 12H19M12 5V19', more: 'M4 12h.1M12 12h.1M20 12h.1',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 2V4M12 20V22M2 12H4M20 12H22M5 5 6.5 6.5M17.5 17.5 19 19M5 19 6.5 17.5M17.5 6.5 19 5',
  moon: 'M21 14A9 9 0 0 1 10 3 9.2 9.2 0 1 0 21 14Z',
  system: 'M21 12A9 9 0 1 1 3 12 9 9 0 1 1 21 12Z',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4', check: 'M4 13 9 18 20 6', close: 'M6 6 18 18M6 18 18 6',
  scan: 'M4 8V5.5Q4 4 5.5 4H8M16 4H18.5Q20 4 20 5.5V8M20 16V18.5Q20 20 18.5 20H16M8 20H5.5Q4 20 4 18.5V16M8 8H11V11H8ZM13.5 13.5H16V16H13.5Z',
  plus: 'M12 5V19M5 12H19',
  read: 'M6 3H15L19 7V21H6Q5 21 5 20V4Q5 3 6 3ZM9 9H13M9 13H15M9 17H15',
  mic: 'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0ZM5 10v1a7 7 0 0 0 14 0v-1M12 18v4M9 22h6',
  speaker: 'M3 9H7L12 5V19L7 15H3ZM16 9Q19 12 16 15M19 6Q25 12 19 18',
  stop: 'M8 7H16Q17 7 17 8V16Q17 17 16 17H8Q7 17 7 16V8Q7 7 8 7Z', // filled, or it looks like a missing picture
  search: 'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM16 16 21 21',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7V12L15 14',
  refresh: 'M20 9A8.5 8.5 0 1 0 20 15M20 4V9H15',
  share: 'M12 15V3M8 6.5 12 3 16 6.5M8 10H6V21H18V10H16',
  shield: 'M12 3 20 6V11Q20 18 12 21 4 18 4 11V6ZM8.5 12 11 14.5 15.5 9.5',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3M6 10H18Q20 10 20 12V19Q20 21 18 21H6Q4 21 4 19V12Q4 10 6 10ZM12 14V17',
};
function icon(name, size = 22) {
  const s = svg('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  if (name === 'system') s.append(svg('path', { d: 'M12 3a9 9 0 0 1 0 18Z', fill: 'currentColor' }));
  const weight = { more: 3.4, Usage: 2.8, send: 2.3 };
  s.append(svg('path', { d: icons[name] || icons.Chats, fill: name === 'stop' ? 'currentColor' : 'none', stroke: 'currentColor', 'stroke-width': weight[name] || 1.85, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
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
// Account suffixes share one provider logo. Never construct a URL from computer data.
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
let data, page = given.get('view') === 'alerts' ? 'Alerts' : 'Home', chat, pane, results, query = '', selectedProject = 0, epoch = 0;
let timer, toastTimer, polling = null, previous = '', sending = false;
const dialScroll = new Map();
let selectedDay;
let filter = 'All', period = 7, restore, unheard = null, sheet, returnScroll = 0; // unheard: the answer that voice chat waits for
const systemDark = matchMedia('(prefers-color-scheme: dark)');
const schemes = ['System', 'Light', 'Dark'];
let scheme = 'System';
try {
  const saved = localStorage.getItem('quotaboo-theme');
  if (schemes.includes(saved)) scheme = saved;
} catch { /* Browser storage is optional. */ }
let shown; // the colour that the strip behind the time should have now
function appearance(again) {
  const dark = scheme === 'Dark' || (scheme === 'System' && systemDark.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const [light, night] = root.querySelector('.center') ? ['#eef2fd', '#1c273f'] : root.querySelector('.detail') ? ['#ffffff', '#1c1e24'] : ['#f5f6fa', '#101114'];
  const color = dark ? night : light;
  // New elements, because the iPhone tries both looks while the app is closed and may keep the wrong colour behind the time.
  for (const m of document.querySelectorAll('meta[name=theme-color]')) {
    const copy = m.cloneNode();
    copy.content = color;
    m.replaceWith(copy);
  }
  if (color === shown && again !== true) return;
  shown = color;
  // Since iOS 26 the iPhone takes that colour from what lies at the top of the page, and looks again only when something
  // appears or goes there. So something does, in the same colour. An open sheet covers all else, so it goes in there.
  const strip = el('div', 'strip');
  strip.style.background = color;
  (sheet || document.body).append(strip);
  requestAnimationFrame(() => requestAnimationFrame(() => strip.remove()));
}
systemDark.addEventListener('change', () => appearance());
new MutationObserver(() => appearance()).observe(root, { childList: true }); // another page may have another colour at its top
appearance();
// Where you are, to come back to it after a break.
const spot = () => restore || (data && { page, pane: pane?.id, chat: chat?.id, tool: chat?.tool, voice: sheet?.unheard?.() });
function dismiss() {
  if (!sheet) return;
  sheet.ended?.();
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
  dialog.tabIndex = -1;
  dialog.showModal();
  dialog.focus({ preventScroll: true }); // not the Close button, which would stand out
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
// Which AIs are shown is one setting for the computer and the phone.
function aiSwitches() {
  if (!data.ais?.length) return [];
  const rows = data.ais.map(ai => {
    const b = named(button(null, async () => {
      const on = b.getAttribute('aria-checked') !== 'true';
      const mark = v => { b.setAttribute('aria-checked', String(v)); b.lastChild.textContent = v ? 'On' : 'Off'; };
      mark(on);
      b.disabled = true;
      try {
        await api('show', { id: ai.id, on });
        const r = await api('state');
        if (r.locked || r.waiting) return refresh();
        data = r;
        render();
      } catch (e) { mark(!on); failure(e); }
      finally { b.disabled = false; }
    }, 'ai ' + ai.id.split('-')[0]), 'Show ' + ai.name);
    // The logo says which AI it is, so a further account only needs its own name.
    const provider = providerNames[providerOf(ai.id)] + ' · ';
    b.append(providerLogo(ai.id) || icon('Chats', 22), el('span', 'cut', ai.name.startsWith(provider) ? ai.name.slice(provider.length) : ai.name), el('small', '', ai.on ? 'On' : 'Off'));
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-checked', String(ai.on));
    b.disabled = !data.control;
    return b;
  });
  return [row(el('h3', '', 'AIs'), small(data.control ? 'Same as on your computer' : 'Change these on your computer')), div(rows.length % 4 === 1 && rows.length > 4 || rows.length === 6 ? 'ais three' : 'ais', ...rows)];
}
// Another computer in the same app. The main one looks for it and asks it. You compare the number on both screens, and allow
// it over there.
async function addComputer() {
  const box = div('adding');
  showSheet('Add a computer', box);
  const mine = sheet, before = new Set(all.filter(c => !c.gone).map(c => c.id));
  let now = {}, drawn = '', typing = false;
  const show = r => {
    if (sheet !== mine) return;
    now = r;
    const fresh = r.there.find(c => !before.has(c.id));
    if (fresh) { now = {}; dismiss(); toast(fresh.name + ' was added. ' + (fresh.note || 'Tap ' + (nameOf(place) || data?.host || 'the name') + ' at the top to switch.')); schedule(0); return; }
    const { joining: j, looking: l } = r;
    if (j) typing = false;
    const same = typing ? 'typing' : JSON.stringify([j, l]);
    if (same === drawn) return;
    drawn = same;
    const wait = s => el('p', 'muted busy', s);
    if (typing) {
      const input = Object.assign(el('input'), { type: 'text', inputMode: 'decimal', placeholder: '192.168.1.20', maxLength: 21, required: true, autocomplete: 'off' });
      input.setAttribute('aria-label', 'Address of the other computer');
      input.oninput = () => { input.value = input.value.replace(/,/g, '.'); }; // some keyboards only have that
      const form = el('form', '', input, Object.assign(button('Add', null, 'primary'), { type: 'submit' }));
      form.onsubmit = e => { e.preventDefault(); ask('join', { at: input.value.trim() }); };
      box.replaceChildren(text('Open Phone on the other computer. Its address is at the bottom of that page.'), form, link('Back', () => { typing = false; show(now); }));
      input.focus();
    } else if (j?.problem) box.replaceChildren(el('p', 'warn', j.problem), button('Try again', () => ask('join', { at: j.at }), 'primary'), link('Cancel', () => ask('find')));
    else if (j && !j.number) box.replaceChildren(wait('Asking ' + (j.name || j.at) + '…'), link('Cancel', () => ask('find')));
    else if (j) box.replaceChildren(el('p', '', j.agreed ? 'Now allow it on ' + j.name + '.' : 'Does ' + j.name + ' show this same number?'), div('panel code', j.number.slice(0, 3) + ' ' + j.number.slice(3)),
      ...(j.agreed ? [wait('Waiting for ' + j.name + '…')] : j.known ? [button('Yes, the same', () => ask('agree'), 'primary')]
        : [button('Yes, both ways', () => ask('agree', { both: true }), 'primary'), button('Yes, one way', () => ask('agree')), el('p', 'muted', 'Both ways: phones connected to ' + j.name + ' can use ' + (all.find(c => !c.id)?.name || data?.host || 'your main computer') + ' too, with full access.')]), link('Cancel', () => ask('find')));
    else {
      const found = (l?.found || []).map(f => {
        const b = button(null, () => ask('join', { at: f.at }), 'row terminal-row computer-row');
        b.append(div('badge', icon('computer', 24)), label(f.name || f.at, f.old ? 'Update QuotaBoo there first' : f.at), f.old ? '' : el('span', 'go', 'Add'));
        b.disabled = f.old;
        return b;
      });
      box.replaceChildren(...(found.length ? [div('panel group', ...found)] : []),
        l?.busy ? wait('Looking on your network…') : found.length ? '' : text('None found. Open QuotaBoo on the other computer and turn on Phone there.'),
        row(l?.busy ? '' : link('Look again', () => ask('find')), link('Type an address', () => { typing = true; show(now); })));
    }
  };
  let changing = false, revision = 0;
  const ask = async (what, more = {}) => {
    const action = what !== 'look';
    if (!action && changing) return;
    const version = action ? ++revision : revision;
    if (action) changing = true;
    try {
      const result = await api('computers', { do: what, ...more });
      if (version === revision) show(result);
    } catch (e) {
      if (version === revision && sheet === mine && (e.status || action)) {
        if (e.status) dismiss();
        failure(e);
      }
    } finally { if (action && version === revision) changing = false; }
  };
  // Closed by you. The other computer doesn't have to go on asking.
  mine.ended = () => { if (!document.hidden && (now.joining || now.looking)) api('computers', { do: 'leave' }).catch(() => {}); };
  await ask('look'); // it may be waiting for the other one still
  if (sheet === mine && !now.joining) await ask('find');
  while (sheet === mine) {
    await new Promise(ok => setTimeout(ok, 1000));
    if (sheet === mine) await ask('look');
  }
}
const adder = () => {
  if (!data.add) return [];
  const b = button('Add a computer', addComputer, 'second');
  b.prepend(icon('plus', 19));
  return [b];
};
// Takes another computer away again, for every phone. The other one hears about it.
function removeComputer() {
  const main = all[0].name;
  const sure = c => showSheet('Remove ' + c.name + '?', text('It goes away from this app, on every phone that uses ' + main + '. Nothing on ' + c.name + ' is deleted. You can add it again.'),
    button('Remove', async () => {
      try { await api('computers', { do: 'remove', id: c.id }); } catch (e) { return failure(e); }
      dismiss();
      all = all.filter(x => x.id !== c.id);
      if (c.id === place) change(''); else schedule(0);
      toast(c.name + ' was removed.');
    }, 'danger leave wide'), button('Cancel', settings, 'second'));
  const others = all.filter(c => c.id);
  if (others.length === 1) return sure(others[0]);
  showSheet('Remove a computer', grouped(others.map(c => {
    const b = button(null, () => sure(c), 'row terminal-row computer-row');
    b.append(div('badge', icon('computer', 24)), label(c.name, c.gone || !c.on ? 'Not reachable' : 'Connected'), el('span', 'go', 'Remove'));
    return b;
  })));
}
const providerNames = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity' };
const providerOf = id => id.split('-')[0];
const displaySorts = [['custom', 'Custom order'], ['name', 'Alphabetical'], ['most', 'Most remaining'],
  ['least', 'Least remaining'], ['reset', 'Resetting soon'], ['recent', 'Recently used']];
const option = (value, label, selected) => Object.assign(el('option', '', label), { value, selected: value === selected });
const accountRows = () => data.accounts || [];
const accountKey = () => 'quotaboo-account:' + place;
function selectedAccount() {
  try {
    const id = localStorage.getItem(accountKey());
    return data.tools.some(t => t.id === id) ? id : '';
  } catch { return ''; }
}
function accountTools() {
  const id = selectedAccount();
  return id ? data.tools.filter(t => t.id === id) : data.tools;
}
function accountPicker() {
  if (!data.tools.some(t => data.tools.filter(o => providerOf(o.id) === providerOf(t.id)).length > 1) && !selectedAccount()) return null;
  const id = selectedAccount();
  const select = named(el('select', 'account-picker', option('', 'All accounts', id),
    ...data.tools.map(t => option(t.id, t.name, id))), 'Filter by account');
  select.onchange = () => {
    try { localStorage.setItem(accountKey(), select.value); } catch { /* until reload */ }
    selectedDay = undefined;
    dialScroll.clear();
    results = undefined;
    render();
  };
  return select;
}
// arranging: after a tap on the pencil. Only then are there arrows, and a choice how to sort.
function accountSettings(arranging) {
  arranging = arranging === true;
  const rows = accountRows();
  const providers = data.accountProviders || [...new Set(rows.map(a => a.ai))];
  showSheet('Accounts');
  const dialog = sheet, at = place;
  dialog.classList.add('account-settings');
  const close = dialog.querySelector('.spread > .round'), corner = div('line');
  close.replaceWith(corner);
  corner.append(arranging ? button('Done', () => accountSettings(), 'second compact') : iconButton('edit', 'Change the order', () => accountSettings(true)), close);
  // The same list again, where it was.
  const again = () => {
    const top = dialog.scrollTop;
    accountSettings(true);
    sheet.classList.add('still');
    sheet.scrollTop = top;
  };
  async function changeAccount(body, back = accountSettings) {
    const controls = [...dialog.querySelectorAll('button,select,input')].filter(n => n.getAttribute('aria-label') !== 'Close' && !n.disabled);
    for (const control of controls) control.disabled = true;
    try {
      const result = await api('account', body, at);
      if (sheet !== dialog || place !== at) return;
      const state = await api('state', {}, at);
      if (sheet !== dialog || place !== at) return;
      data = state;
      if (data.locked || !data.control) { dismiss(); return refresh(); }
      render();
      back(result);
    } catch (e) { if (sheet === dialog) failure(e); }
    finally { for (const control of controls) control.disabled = false; }
  }
  const set = (key, value) => changeAccount({ do: 'setting', key, value }, arranging ? again : accountSettings);
  const sort = named(el('select', '', ...displaySorts.map(([id, text]) => option(id, text, data.accountSort))), 'Sort accounts');
  sort.onchange = () => set('accountSort', sort.value);
  function movement(order, id, key, name, rest = []) {
    return [-1, 1].map(by => {
      const i = order.indexOf(id), target = i + by;
      const move = named(button(by < 0 ? '↑' : '↓', () => {
        const next = [...order];
        [next[i], next[target]] = [next[target], next[i]];
        set(key, [...next, ...rest.filter(k => !next.includes(k))]);
      }, 'round'), 'Move ' + name + (by < 0 ? ' up' : ' down'));
      move.disabled = target < 0 || target >= order.length;
      return move;
    });
  }
  const movable = (a, siblings) => siblings.filter(o => Boolean(o.signedOut) === Boolean(a.signedOut) &&
    Boolean(o.pinned) === Boolean(a.pinned) && Boolean(o.preferred) === Boolean(a.preferred)).map(o => o.id);
  function details(a, siblings) {
    const field = named(Object.assign(el('input'), { value: a.label, maxLength: 30, placeholder: 'Account name' }), 'Account name');
    const pin = rows.filter(o => o.pinned && o.id !== a.id).map(o => o.id);
    dialog.replaceChildren(div('stack', row(el('h2', '', a.name), iconButton('close', 'Close', dismiss)), link('All accounts', accountSettings),
      field, button('Save name', () => changeAccount({ do: 'rename', id: a.id, name: field.value }), 'primary'),
      siblings.length > 1 && div('line account-actions', Object.assign(button(a.preferred ? 'Default' : 'Set as default', () =>
        set('accountDefaults', [...rows.filter(o => o.preferred && o.ai !== a.ai).map(o => o.id), a.id]), 'second'), { disabled: a.preferred }),
        button(a.pinned ? 'Unpin' : 'Pin', () => set('accountPins', a.pinned ? pin : [...pin, a.id]), 'second')),
      button(a.on ? 'Hide account' : 'Show account', () => changeAccount({ do: 'visible', id: a.id, on: !a.on }), 'second'),
      data.terminal?.available && (a.canStart || !a.first) && button('Sign in', () => newTerminal(a.id, true), 'second')));
  }
  function add() {
    const ai = named(el('select', '', ...data.addAccounts.map(id => option(id, providerNames[id]))), 'Provider');
    const name = named(Object.assign(el('input'), { placeholder: 'Account name', maxLength: 30 }), 'Account name');
    dialog.replaceChildren(div('stack', row(el('h2', '', 'Add account'), iconButton('close', 'Close', dismiss)), link('All accounts', accountSettings),
      ai, name, button('Add and sign in', () => changeAccount({ do: 'add', ai: ai.value, name: name.value }, result => newTerminal(result.id, true)), 'primary')));
  }
  const several = providers.some(ai => rows.filter(a => a.ai === ai).length > 1), custom = data.accountSort === 'custom';
  dialog.append(...[arranging && several && sort, arranging && several && !custom && text('Choose Custom order to move the accounts of one AI.'), ...providers.map(ai => {
    const siblings = rows.filter(a => a.ai === ai), name = providerNames[ai] || ai;
    const line = a => [badge(a.id), label(a.name, [a.signedOut && 'Signed out', !a.on && 'Hidden',
      siblings.length > 1 && a.preferred && 'Default', a.pinned && 'Pinned'].filter(Boolean).join(' · '))];
    return div('block', row(el('h3', '', name), arranging ? div('line', ...movement(providers, ai, 'providerOrder', name)) : ''),
      siblings.length > 0 && grouped(siblings.map(a => {
        if (!arranging) return button(div('row', ...line(a), chev()), () => details(a, siblings), 'row');
        const order = movable(a, siblings);
        return div('row', ...line(a), custom && order.length > 1 && div('line', ...movement(order, a.id, 'accountOrder', a.name, rows.map(o => o.id))));
      })));
  }), !arranging && data.addAccounts?.length > 0 && button('Add account', add, 'primary')].filter(Boolean));
}

function settings() {
  if (all.length > 1) {
    return showSheet('Computers', grouped(all.map(computerRow)), ...adder(), data.add && button('Remove a computer', removeComputer, 'link'), small('Connected ' + roadName()), ...aiSwitches(), data.control && data.accounts && button('Accounts', accountSettings, 'second'), el('h3', '', 'Appearance'), themes(),
      button('Disconnect this phone', logout, 'danger leave wide'));
  }
  showSheet('Connection',
    div('line panel equipment', div('badge online', icon('computer', 25)),
      label(data.host, data.demo ? 'Demo · Simulated activity' : (data.control ? 'Full access' : 'Only the dashboard') + ' · Connected ' + roadName()),
      !data.demo && named(button('Disconnect', logout, 'danger leave'), 'Disconnect this phone')),
    ...adder(), ...aiSwitches(), data.control && data.accounts && button('Accounts', accountSettings, 'second'), el('h3', '', 'Appearance'), themes());
}
function toast(message) {
  clearTimeout(toastTimer);
  notice.textContent = message;
  notice.hidden = false;
  toastTimer = setTimeout(() => { notice.hidden = true; }, 4500);
}
// Connected through Tailscale, from anywhere. Those are its addresses.
// Which computer is on the screen, when the one this phone is connected to has others. Every request names it, so what is
// typed can't reach another one. Pairing and alerts are always about the main one.
let place = '', all = [];
try { place = given.get('computer') ?? (localStorage.getItem('quotaboo-computer') || ''); } catch { /* session only */ }
const always = ['pair', 'ask', 'resume', 'logout', 'home', 'setup', 'alerts', 'computers', 'way', 'here', 'direct'];
// ---- One app, every way to the computer: over the home network and with Tailscale. A browser sees two addresses there, and this
// app belongs to the one it was opened from. So it knows the other ones, and has a key for them, see way() in pairing.js.
const own = location.origin, onlyOwn = ['pair', 'ask', 'resume', 'home', 'setup', 'way'];
const tailnet = at => /^https:\/\/100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(at);
let roads = { key: '', others: [] }, road = own, looked = 0, looking = null;
try {
  const kept = JSON.parse(localStorage.getItem('quotaboo-roads'));
  if (typeof kept?.key === 'string' && Array.isArray(kept.others)) roads = kept;
} catch { /* only this one then */ }
function keepRoads(more) {
  roads = { ...roads, ...more };
  try { localStorage.setItem('quotaboo-roads', JSON.stringify(roads)); } catch { /* session only */ }
}
const post = (at, route, { headers, ...more } = {}) => fetch(at + '/api/' + route, {
  method: 'POST', cache: 'no-store', credentials: at === own ? 'same-origin' : 'omit', ...more,
  headers: { 'Content-Type': 'application/json', 'X-QuotaBoo': '1', ...(roads.key ? { Authorization: 'Bearer ' + roads.key } : {}), ...headers },
});
// Asks at every address at once. The home network wins when it answers too: it is faster, and works without Tailscale.
const quickest = (all, headers) => new Promise(done => {
  const better = (a, b) => Number(tailnet(a)) < Number(tailnet(b));
  let best, refused, left = all.length, wait;
  for (const at of all) {
    post(at, 'here', { body: '{}', signal: AbortSignal.timeout(6000), headers }).then(r => {
      if (r.ok) { if (!best || better(at, best)) best = at; }
      else if (at === own) refused = own; // it is there, and says why itself
    }, () => {}).then(() => {
      if (!--left || (best && !tailnet(best))) done(best || refused);
      else if (best) wait ??= setTimeout(() => done(best), 900);
    });
  }
});
const findRoad = () => looking ||= quickest([own, ...roads.others.filter(o => o !== own)])
  .then(best => { looking = null; looked = best ? Date.now() : 0; road = best || own; if (best) bypass = null; return Boolean(best); });
// ---- Straight to another computer, while the main one is off. That one gave this phone a key for it, see guests.js there.
// lines: by computer. names: every computer, as the main one last said it. bypass: the line in use now.
let lines = {}, names = [], bypass = null, seeking = null;
try {
  const kept = JSON.parse(localStorage.getItem('quotaboo-lines'));
  if (kept && typeof kept.lines === 'object' && kept.lines && Array.isArray(kept.names)) ({ lines, names } = kept);
} catch { /* only through the main one then */ }
const keepLines = () => { try { localStorage.setItem('quotaboo-lines', JSON.stringify({ lines, names })); } catch { /* session only */ } };
const straight = id => Boolean(id && lines[id]?.key && lines[id].at?.length);
const offline = () => names.map(c => ({ ...c, on: straight(c.id), gone: false, needs: false, latest: null }));
if (names.length) all = offline();
// The main computer goes first when it answers as well: it knows all the others, and has their alerts.
const seek = id => seeking ||= (async () => {
  const main = findRoad(), there = quickest(lines[id].at, { Authorization: 'Bearer ' + lines[id].key });
  const first = await Promise.race([main.then(ok => ok || there), there.then(async at => { if (at) await new Promise(ok => setTimeout(ok, 900)); return at && !looked ? at : main.then(ok => ok || at); })]);
  if (first && first !== true) bypass = { id, at: first, since: Date.now() };
  // This page was loaded before it could talk to that address. The copy on the phone may be newer.
  else if (!first && outdated && !sessionStorage.getItem('quotaboo-again')) { sessionStorage.setItem('quotaboo-again', '1'); location.reload(); }
  return Boolean(first);
})().finally(() => { seeking = null; });
async function along(id, route, { headers: { 'X-Computer': _, ...headers }, ...more }) {
  if (Date.now() - bypass.since > 20000) { bypass.since = Date.now(); findRoad(); } // the main one can be back
  let r;
  try { r = await post(bypass.at, route, { ...more, headers: { ...headers, Authorization: 'Bearer ' + lines[id].key } }); } catch (e) { bypass = null; throw e; }
  if (r.status === 401) { // not any more
    lines[id] = { ...lines[id], key: '' };
    keepLines();
    bypass = null;
    throw new TypeError('Not allowed');
  }
  r.straight = id;
  return r;
}
async function toComputer(route, options) {
  const id = options.headers['X-Computer'];
  if (straight(id)) {
    if (!looked && bypass?.id !== id && !await seek(id)) throw new TypeError('Not reachable');
    if (!looked && bypass?.id === id) return along(id, route, options);
  }
  const many = (straight(id) || roads.key && roads.others.length) && !onlyOwn.includes(route);
  if (many && !looked && !await findRoad()) throw new TypeError('Not reachable'); // before anything goes out, so nothing goes out twice
  if (many && Date.now() - looked > 60000) findRoad(); // you can be home again. This request doesn't wait for it.
  const at = many ? road : own;
  try {
    const r = await post(at, route, options);
    if (r.status !== 401 || at === own) return r;
    keepRoads({ key: '' }); // that key doesn't count any more. The app's own address knows whether the phone is still allowed.
    road = own;
    return await post(own, route, options).catch(() => r);
  } catch (e) {
    looked = 0;
    // Only what changes nothing is asked a second time.
    if (straight(id) && ['state', 'screen', 'chat'].includes(route) && !options.signal?.aborted) return toComputer(route, options);
    throw e;
  }
}
const roadName = () => (tailnet(bypass?.at || road) ? 'with Tailscale' : 'over your network') + (bypass ? '. ' + nameOf('') + ' is off' : '');
function where() {
  const all = [own, ...roads.others], away = all.some(tailnet), near = all.some(at => !tailnet(at));
  return away && near ? 'Are you on the same network, or is Tailscale connected on both?' : away ? 'Is Tailscale connected on both?' : 'Are both on the same network?';
}
// What the computer says about its addresses. This page may only talk to those it was loaded with. So for a new one it is loaded
// again, the next time you open it, and the copy on the phone is renewed now, while the computer is there.
let asking = false, outdated = false;
document.addEventListener('securitypolicyviolation', e => { if (e.effectiveDirective === 'connect-src') outdated = true; });
async function learn(r) {
  if (r.ways && JSON.stringify(r.ways) !== JSON.stringify(roads.others)) {
    keepRoads({ others: r.ways });
    looked = 0;
    if (road === own) fetch('/').catch(() => {});
  }
  if (!r.ways?.length || r.way || road !== own || asking) return;
  asking = true;
  try { keepRoads({ key: (await api('way')).key }); looked = 0; } catch { /* with the next reading */ } finally { asking = false; }
}
// Which computers can be reached without the main one, and a key for each. Where they are changes with their network.
let vouching = false;
async function vouch(r) {
  if (r.straight || r.locked || vouching) return;
  vouching = true;
  try {
    const before = JSON.stringify(lines), list = (r.computers || []).filter(c => c.id && c.direct && !c.gone), next = {};
    for (const c of list) {
      const key = c.pass && lines[c.id]?.key || (await api('direct', { id: c.id }, '')).key;
      next[c.id] = { key, at: c.direct };
    }
    const places = l => JSON.stringify(Object.values(l).flatMap(x => x.at).sort()), moved = places(next) !== places(lines);
    const said = (r.computers || []).map(({ id, name, control }) => ({ id, name, control }));
    if (JSON.stringify([next, said]) === JSON.stringify([lines, names])) return;
    lines = next;
    names = said;
    keepLines();
    if (JSON.stringify(lines) !== before) sessionStorage.removeItem('quotaboo-again');
    // The copy on the phone says where the app may connect, so it is renewed while the main computer is there.
    if (moved && list.length) { outdated = true; if (road === own) await fetch('/').catch(() => {}); }
  } catch { /* with the next reading */ } finally { vouching = false; }
}
const toPlace = (at, route) => at && !always.includes(route) ? { 'X-Computer': at } : {};
const nameOf = id => all.find(c => c.id === id)?.name;
async function api(route, body = {}, at = place) {
  const response = await toComputer(route, {
    headers: toPlace(at, route), body: JSON.stringify(body), signal: AbortSignal.timeout(route === 'files' || route === 'create' ? 25000 : route === 'search' ? 35000 : route === 'continue' ? 25000 : route === 'tidy' ? 45000 : 12000),
  });
  const value = await response.json();
  if (!response.ok) throw Object.assign(Error(value.error), { status: response.status });
  if (response.straight && route === 'state') Object.assign(value, { straight: true, computer: at, computers: offline() });
  return value;
}
// Another computer in the same app. What was on the screen goes away first.
function change(id, view) {
  const from = nameOf(id) || 'your main computer';
  forget();
  place = id;
  try { if (id) localStorage.setItem('quotaboo-computer', id); else localStorage.removeItem('quotaboo-computer'); } catch { /* session only */ }
  heard = undefined;
  known = Infinity;
  if (view) page = view;
  loading(title('Opening ' + from + '…'));
  schedule(0);
}
// Every computer, for a page that has nothing else to show.
const ways = (only = () => true) => all.length ? all.filter(c => c.id !== place && only(c)).map(c => button('Go to ' + c.name, () => change(c.id), 'second')) : place ? [button('Go to your main computer', () => change(''), 'second')] : [];
function computerRow(c) {
  const here = c.id === place;
  const state = c.gone ? 'Add it again on ' + all[0].name : !c.on ? 'Not reachable' : c.needs ? 'A chat needs you' : c.control ? 'Full access' : 'Only the dashboard';
  const b = button(null, () => { if (here) dismiss(); else change(c.id); }, 'row terminal-row computer-row');
  b.append(div('badge ' + (c.gone || !c.on ? 'away' : 'online'), icon('computer', 24)), label(c.name, state), here ? icon('check', 19) : chev());
  if (here) b.setAttribute('aria-current', 'true');
  if (c.needs && !here) b.classList.add('attention');
  b.disabled = c.gone && !here;
  return b;
}
function forget() {
  clearTimeout(timer);
  dismiss();
  epoch++;
  data = chat = pane = results = restore = undefined;
  query = previous = '';
  page = 'Home';
  filter = 'All';
  returnScroll = selectedProject = 0;
  dialScroll.clear();
  selectedDay = undefined;
  notice.hidden = true;
  notice.textContent = '';
  clean();
  appearance();
}
const center = (...items) => { began.wait = 0; root.replaceChildren(el('main', 'center', div('welcome', logo(), ...items))); };

// ---- What moves. A page is drawn again with every new reading, so an animation is told how long ago it began, and goes on
// from there instead of starting over. style.css has the movements, and turns all of them off with Reduce Motion.
const quiet = matchMedia('(prefers-reduced-motion: reduce)');
const began = { wait: 0, home: 0, turn: 0, alert: 0, party: 0 };
const ago = what => Date.now() - began[what];
function from(node, ms) { node.style.setProperty('--at', -ms + 'ms'); return node; }
let ghosts = 0;
function ghost(mood, level, cls = '') {
  // Each one gets its own names for its colors. With two on a page, an iPhone takes them from the first, even from a hidden one.
  const art = new DOMParser().parseFromString(ghostSvg({ mood, level }).replaceAll('qb-', 'qb' + ++ghosts + '-'), 'image/svg+xml').documentElement;
  return div(('ghost ' + mood + ' ' + cls).trim(), document.importNode(art, true));
}
// Fills up while the phone waits for the computer.
function loading(...items) {
  began.wait ||= Date.now();
  root.replaceChildren(el('main', 'center waiting', from(div('welcome', ghost('happy', 92, 'filling'), ...items), ago('wait'))));
}
// The one in the corner, with the same mood as on the computer. All his movements fit into 96 seconds.
function face() {
  if (!data.buddy) return logo();
  const g = from(ghost(ago('party') < 7000 ? 'celebrating' : data.buddy.mood, data.buddy.level), Date.now() % 96000);
  g.setAttribute('role', 'img');
  g.setAttribute('aria-label', data.buddy.text);
  return g;
}
// Counts up to a number, together with the ring around it.
function count(text, to, start) {
  const show = () => {
    const t = Math.min(1, Math.max(0, (Date.now() - start) / 900));
    text.data = String(Math.round(to * (1 - (1 - t) ** 3)));
    return t < 1;
  };
  const step = () => { if (show() && text.isConnected) requestAnimationFrame(step); };
  if (show()) requestAnimationFrame(step);
}
// A weekly limit that is back is celebrated once on this phone, when you look at Home.
let cheered;
try { cheered = localStorage.getItem('quotaboo-party'); } catch { /* Browser storage is optional. */ }
function cheer() {
  const { party } = data;
  if (page !== 'Home' || !party || party.key === cheered) return;
  cheered = party.key;
  try { localStorage.setItem('quotaboo-party', cheered); } catch { /* session only */ }
  began.party = Date.now();
  toast(tool(party.tool) + '’s weekly limit is back.');
  setTimeout(() => { if (data) root.querySelector('.brand .ghost')?.replaceWith(face()); }, 7000);
  if (quiet.matches) return;
  const paper = div('confetti', ...Array.from({ length: 36 }, (_, i) => {
    const bit = el('i', 'c' + i % 5);
    bit.style.left = (i * 37) % 100 + '%';
    bit.style.setProperty('--x', (i % 7 - 3) * 12 + 'px');
    bit.style.animationDelay = (i * 53) % 700 + 'ms';
    bit.style.animationDuration = 1700 + (i * 97) % 1100 + 'ms';
    return bit;
  }));
  paper.setAttribute('aria-hidden', 'true');
  document.body.append(paper);
  setTimeout(() => paper.remove(), 4000);
}
const clean = () => document.querySelector('.confetti')?.remove();
function signIn(message) {
  forget();
  keepRoads({ key: '' });
  lines = {};
  names = [];
  bypass = null;
  keepLines();
  road = own;
  const input = Object.assign(el('input', 'code'), { type: 'text', inputMode: 'numeric', placeholder: '000 000', maxLength: 7, required: true, autocomplete: 'one-time-code' });
  input.setAttribute('aria-label', 'Pairing code');
  const form = el('form', 'pin', input);
  // The sixth digit sends it.
  input.oninput = () => {
    const pin = input.value.replace(/\D/g, '').slice(0, 6);
    input.value = pin.length > 3 ? pin.slice(0, 3) + ' ' + pin.slice(3) : pin;
    if (pin.length === 6) pair(pin);
  };
  form.onsubmit = e => {
    e.preventDefault();
    const pin = input.value.replace(/\s/g, '');
    if (!/^\d{6}$/.test(pin)) return toast('Type all 6 digits.');
    pair(pin);
  };
  form.hidden = true;
  const type = link('Type a number', () => { type.hidden = true; form.hidden = false; input.focus(); });
  const look = button('Scan code', scan);
  look.prepend(icon('scan', 19));
  center(title('Connect to your computer'), message ? el('p', 'warn', message) : el('p', '', 'Allow this phone there when it asks.'),
    button('Connect', () => pair(), 'primary'), navigator.mediaDevices?.getUserMedia ? look : null, type, form);
}
// The camera of an iPhone always opens a code in Safari, never in the icon on the home screen. So the icon can scan it itself.
// The pictures stay on the phone.
function reader() {
  if (window.jsQR) return Promise.resolve();
  return new Promise((ok, no) => document.head.append(Object.assign(el('script'), { src: '/jsqr.js', onload: ok, onerror: no })));
}
async function scan() {
  const video = Object.assign(el('video', 'camera'), { muted: true, playsInline: true });
  showSheet('Scan code', video, text('On your computer, open Phone, then Add another phone.'));
  const mine = sheet;
  let stream;
  try {
    [stream] = await Promise.all([navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } }), reader()]);
    video.srcObject = stream;
    await video.play();
    const canvas = el('canvas'), picture = canvas.getContext('2d', { willReadFrequently: true });
    while (sheet === mine) {
      const small = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight, 1));
      canvas.width = video.videoWidth * small;
      canvas.height = video.videoHeight * small;
      if (canvas.width && canvas.height) {
        picture.drawImage(video, 0, 0, canvas.width, canvas.height);
        const found = window.jsQR(picture.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' })?.data;
        const url = found && URL.canParse(found) ? new URL(found) : null;
        const key = url && new URLSearchParams(url.hash.slice(1)).get('pair');
        if (key && url.origin === location.origin) { dismiss(); pair(key); return; }
        if (found) video.nextSibling.textContent = 'That is not the code for this computer.';
      }
      await new Promise(ok => setTimeout(ok, 150));
    }
  } catch { if (sheet === mine) { dismiss(); toast('The camera can’t be used. Allow it in the phone’s settings, or tap Connect.'); } }
  finally { stream?.getTracks().forEach(t => t.stop()); }
}
// Without a number, the computer asks whether this phone may connect.
async function pair(value) {
  loading(title('Connecting…'));
  try { const r = await api(value ? 'pair' : 'ask', value ? { code: value } : {}); waiting(r.waiting); }
  catch (e) { signIn(e.status ? e.message : 'Cannot reach your computer.'); }
}
function waiting(number) {
  loading(title('Allow it on your computer'), div('panel code', number), el('p', '', 'It shows this number too.'), link('Cancel', logout));
  schedule(1200);
}
async function logout() {
  forget();
  loading(title('Disconnecting…'));
  try { await api('logout'); signIn(); }
  catch { center(title('Not disconnected yet'), text('Try again, or remove it on your computer.'), button('Retry', logout)); }
}
async function resume(key) {
  try { await api('resume', { key }); schedule(50); }
  catch (e) { if (e.status) signIn(); else { once = key; schedule(3000); } }
}
// The home screen icon starts connected: the computer puts a key into the manifest, which is read again here now that this
// phone is connected. The address gets one too, for browsers that start the icon there.
let keyed = false;
async function homeKey() {
  if (keyed || installed || !/^https?:$/.test(location.protocol)) return;
  keyed = true;
  try {
    const { key } = await api('home');
    if (!key) return;
    history.replaceState(history.state, '', '/#app=' + key);
    const manifest = document.querySelector('link[rel=manifest]');
    const mine = manifest?.cloneNode();
    if (mine) { mine.href = '/manifest.webmanifest?app=' + key; manifest.replaceWith(mine); }
  } catch { /* the icon asks for a number then */ }
}
// You can pass the browser's warning by hand. Then the icon can stay empty and a new start can warn again, so say what is missing.
let untrusted = false, tried = false;
async function trust(check) {
  if (tried || !check) return;
  tried = true;
  try { await fetch(check + '/', { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(8000) }); }
  catch { untrusted = true; previous = ''; if (data && !sheet && !pane && !chat) render(); }
}
async function fixTrust() {
  try { location.href = (await api('setup')).url; } catch (e) { failure(e); }
}
// ---- Alerts. While the app is open it shows a new one itself. When it isn't, the phone gets it from the computer, if you turn
// that on. An iPhone allows that only for the icon on its home screen, and every phone only with the certificate.
let heard, known = Infinity, listening, asked = false; // listening: undefined until the phone has said it
const canListen = () => 'PushManager' in window && 'Notification' in window && 'serviceWorker' in navigator;
const keyOf = sub => { const k = sub?.options?.applicationServerKey; return k ? btoa(String.fromCharCode(...new Uint8Array(k))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : null; };
// The last alert that was looked at, on each computer.
let lastSeen = 0, seenOn;
const seenKey = () => 'quotaboo-alerts' + (place && '-' + place);
function recall() {
  if (seenOn === place) return;
  seenOn = place;
  try { lastSeen = Number(localStorage.getItem(seenKey())) || 0; } catch { lastSeen = 0; }
}
// What the other computers say meanwhile: a new alert there shows here too.
const told = new Map();
function others(r) {
  all = Array.isArray(r.computers) ? r.computers : [];
  for (const c of all) {
    const at = c.latest?.at || 0, before = told.get(c.id);
    told.set(c.id, Math.max(at, before || 0));
    if (c.id === (r.computer || '') || before === undefined || at <= before) continue;
    toast(c.name + ': ' + c.latest.title + (c.latest.body ? '. ' + c.latest.body : ''));
    notice.append(button('Open ' + c.name, () => { notice.hidden = true; change(c.id, 'Alerts'); }));
  }
}
const newest = () => Math.max(0, ...data.alerts.filter(a => !a.muted).map(a => a.at));
function hear() {
  recall();
  const loud = data.alerts.filter(a => !a.muted);
  const at = newest();
  if (heard !== undefined && at > heard) {
    known = heard; // those after it slide in
    began.alert = Date.now();
  }
  if (heard !== undefined && at > heard && page !== 'Alerts') {
    const [first] = loud.filter(a => a.at > heard).sort((a, b) => b.at - a.at);
    toast(first.title + '. ' + first.body);
    notice.append(button('View alerts', () => { notice.hidden = true; go('Alerts'); }));
  }
  heard = at;
  if (page !== 'Alerts' || pane || chat || document.hidden) return;
  tidy();
  if (at <= lastSeen) return;
  lastSeen = at;
  try { localStorage.setItem(seenKey(), String(at)); } catch { /* session only */ }
}
// Whoever looks at the alerts here doesn't need them in the phone's notification panel any more.
async function tidy() {
  try {
    const there = await navigator.serviceWorker?.getRegistration();
    for (const n of await there?.getNotifications() || []) n.close();
  } catch { /* this browser can't */ }
}
// What this phone said before, told to the computer again, which forgets it together with the phone.
async function listen() {
  if (asked || !data.alertKey || !canListen()) return;
  asked = true;
  try {
    const there = await navigator.serviceWorker.getRegistration();
    const sub = await there?.pushManager.getSubscription();
    listening = Boolean(sub && keyOf(sub) === data.alertKey && Notification.permission === 'granted');
    if (listening) await api('alerts', { push: sub });
  } catch { asked = false; }
  if (page === 'Alerts') { previous = ''; if (!sheet && !pane && !chat && data) render(); }
}
async function setListening(on) {
  try {
    if (on && await Notification.requestPermission() !== 'granted') return toast('Allow notifications for QuotaBoo in your phone’s settings.');
    const worker = await Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(() => no(Error('worker')), 6000))]);
    const old = await worker.pushManager.getSubscription();
    if (old && (!on || keyOf(old) !== data.alertKey)) await old.unsubscribe();
    if (on) {
      const sub = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(data.alertKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)) });
      await api('alerts', { push: sub });
    } else await api('alerts', {});
    listening = on;
  } catch (e) { toast(e.status ? e.message : on ? 'Alerts couldn’t be turned on. Try again.' : 'Try again.'); }
  finally { if (data && page === 'Alerts') render(); }
}
function alertSwitch() {
  if (data.demo || !data.alertKey) return null;
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent);
  if (!canListen()) return div('panel stack', el('h3', '', 'Alerts on this phone'), text(apple && !installed ? 'First add QuotaBoo to your Home Screen and open it there.' : 'Here they only show while QuotaBoo is open.'));
  const b = named(button(null, async () => { b.disabled = true; await setListening(!listening); }, 'toggle'), 'Alerts on this phone');
  b.append(icon('Alerts', 22), el('span', 'grow', 'Alerts on this phone'), el('i', 'knob'));
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-checked', String(Boolean(listening)));
  return b;
}
function schedule(ms) { clearTimeout(timer); timer = setTimeout(refresh, ms); }
function failure(e) {
  if (e.status === 401) return signIn();
  if (e.status === 423) { forget(); center(title('Privacy mode')); schedule(1000); return; }
  toast(e.status ? e.message : 'No answer from your computer. Try again.');
}
// Drawing the page again between finger down and finger up would lose the tap. It waits for the next reading then.
let pressed = false;
addEventListener('pointerdown', () => { pressed = true; }, true);
for (const end of ['pointerup', 'pointercancel']) addEventListener(end, () => setTimeout(() => { pressed = false; }), true);
async function refresh() {
  if (polling === place) return schedule(500); // another computer doesn't have to wait for this one's answer
  if (document.hidden) return;
  const stamp = epoch, at = place;
  polling = at;
  try {
    const r = await api('state');
    if (stamp !== epoch) return;
    if (r.waiting) return waiting(r.waiting);
    others(r);
    learn(r);
    vouch(r);
    once = null;
    homeKey();
    trust(r.check);
    if (r.locked) {
      forget();
      center(title('Privacy mode'), text('Turn it off on ' + (nameOf(place) || 'your computer') + ' to go on.'), ...ways(), link('Disconnect', logout));
      return schedule(3000);
    }
    const signature = Math.floor(Date.now() / 60000) + JSON.stringify(r);
    data = r;
    if (!data.control && (pane || chat)) {
      dismiss();
      return go('Home');
    }
    if (sheet?.classList.contains('account-settings') && !data.control) dismiss();
    if (sheet?.classList.contains('files') && (!data.control || !data.files)) dismiss();
    sheet?.checkVoice?.();
    const last = restore;
    restore = undefined;
    if (last) page = last.page;
    hear();
    listen();
    if (last) {
      const active = last.chat && data.control && data.sessions.find(s => s.id === last.chat && s.tool === last.tool);
      const terminal = last.pane && byID(last.pane);
      unheard = terminal && last.voice || null;
      if (terminal) { chat = active; return openPane(terminal, true, Boolean(unheard)); }
      if (active) return openChat(active, true);
    }
    if (!pressed && !sheet && !pane && !chat && !['INPUT', 'SELECT'].includes(document.activeElement?.tagName) &&
        signature !== previous) {
      previous = signature;
      render();
    }
    schedule(5000);
  } catch (e) {
    if (stamp !== epoch) return;
    if (e.status === 410 && place) { toast(e.message); return change(''); }
    if (e.status === 401) {
      if (!once) return signIn();
      const key = once;
      once = null;
      return resume(key);
    }
    const route = spot();
    forget();
    restore = route;
    if (e.status === 503 && place) loading(title('Waiting for ' + (nameOf(place) || 'the other computer')), el('p', '', 'Is it on, with QuotaBoo open and Phone turned on?'), ...ways());
    else if (straight(place)) loading(title('Waiting for ' + nameOf(place)), el('p', '', 'It doesn\'t answer, and ' + nameOf('') + ' doesn\'t either. ' + where()), ...ways(c => straight(c.id)));
    else loading(title('Waiting for ' + (nameOf('') || 'your computer')), el('p', '', 'Is QuotaBoo open there, with Phone on? ' + where()), ...ways(c => straight(c.id)));
    schedule(3000);
  } finally {
    if (polling === at) polling = null;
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
function dial(t, i, grouped = false) {
  const l = firstLimit(t);
  const value = left(l);
  const hint = t.signedOut ? 'Signed out' : t.sameAs ? 'Shared' : !l ? 'No reading' : l.idle ? 'Idle' :
    l.resetsAt ? reset(l).replace('Resets in ', '') : l.resetLabel || 'No reset';
  const ring = svg('svg', { viewBox: '0 0 84 84', 'aria-hidden': 'true' });
  const shape = { cx: 42, cy: 42, r: 36, 'stroke-width': 7, fill: 'none' };
  ring.append(svg('circle', { ...shape, class: 'track' }));
  const start = Math.max(began.home + i * 110, data.party?.tool === t.id ? began.party : 0);
  const filling = value && Date.now() - start < 900 && !quiet.matches;
  if (value) {
    const full = svg('circle', { ...shape, class: 'progress' + (filling ? ' fills' : ''), pathLength: 100, 'stroke-linecap': 'round',
      'stroke-dasharray': value + ' 100', transform: 'rotate(-90 42 42)' });
    full.style.setProperty('--full', value);
    ring.append(from(full, Date.now() - start));
  }
  const percent = el('strong', '', value ?? '—', value !== null && el('span', '', '%'));
  if (filling) count(percent.firstChild, value, start);
  const b = button(div('ring', ring, providerLogo(t.id), percent), () => limits(t.id), 'dial ' + t.id.split('-')[0]);
  if (l?.level) b.classList.add('low');
  const provider = providerNames[providerOf(t.id)];
  const name = grouped && t.name.startsWith(provider + ' · ') ? t.name.slice(provider.length + 3) : t.name;
  b.append(el('b', 'cut', name), el('small', 'reset', l?.resetsAt && !l.idle && icon('clock', 12), hint));
  return named(b, t.name + (value === null ? ', ' + hint : ', ' + value + '% left. ' + reset(l)));
}
function limits(id) {
  const tools = id ? data.tools.filter(t => t.id === id) : accountTools();
  const cards = tools.map(t => {
    const lines = t.limits.map(l => div('window', row(l.name || l.label, el('b', '', left(l) === null ? '—' : left(l) + '% left')),
      left(l) !== null && meter(left(l)), text([reset(l), l.forecast].filter(Boolean).join(' · ')),
      l.budget && text(l.budget)));
    return div('panel limit ' + t.id.split('-')[0], div('line', badge(t.id), label(t.name, [t.plan, t.planEndsLabel && 'Ends ' + t.planEndsLabel].filter(Boolean).join(' · '))),
      ...(t.signedOut ? [text('Signed out')] : t.sameAs ? [text('Shares limits with ' + tool(t.sameAs))] : lines.length ? lines : [text('Not known now')]),
      row('Tokens today', num(t.today)), !!t.reserve && row('Reserve', t.reserve + '%'), t.room && text(t.room), t.limitsAt && text('Updated ' + age(t.limitsAt)));
  });
  showSheet('Limits', ...cards, id && data.tools.length > 1 && link('All limits', () => limits()));
}
function quotaPanel() {
  if (!data.tools.length && data.ais?.some(a => !a.on)) return div('panel empty stack', 'Every AI is turned off.', button('Choose AIs', settings, 'primary compact'));
  if (!data.tools.length) return empty(data.generatedAt ? 'No limits yet.' : 'Open QuotaBoo on your computer first.');
  const all = link('Details', () => limits());
  all.append(icon('next', 15));
  const tools = accountTools();
  const strip = (rows, provider = '') => {
    const scroller = div('dials', ...rows.map((t, i) => dial(t, i, Boolean(provider))));
    scroller.dataset.provider = provider;
    scroller.onscroll = () => dialScroll.set(provider, scroller.scrollLeft);
    return scroller;
  };
  const providers = [...new Set(tools.map(t => providerOf(t.id)))];
  const grouped = providers.length < tools.length;
  const body = grouped ? providers.map(ai => div('account-quota', el('h3', '', providerNames[ai] || ai),
    strip(tools.filter(t => providerOf(t.id) === ai), ai))) : [strip(tools)];
  return el('section', 'quota panel', row(el('h2', '', 'Limits left'), all), ...body);
}
const total = k => accountTools().reduce((n, t) => n + t[k], 0);
const daysOf = days => Array.from({ length: days }, (_, i) => {
  const samples = accountTools().map(t => t.daily.at(i - days)).filter(Boolean);
  return { date: samples[0]?.date, tokens: samples.reduce((n, entry) => n + entry.tokens, 0) };
});
function sparkline(days) {
  const top = Math.max(1, ...days.map(d => d.tokens));
  const graph = svg('svg', { viewBox: '0 0 144 42', role: 'img', 'aria-label': 'Daily token usage over 14 days' });
  const line = days.map(({ tokens }, i) => (i ? 'L' : 'M') + (3 + i * 10.45) + ' ' + (37 - 31 * tokens / top)).join(' ');
  const gradient = svg('linearGradient', { id: 'fade', x2: '0%', y2: '100%' });
  gradient.append(svg('stop', { 'stop-color': 'currentColor', 'stop-opacity': .25 }), svg('stop', { offset: 1, 'stop-color': 'currentColor', 'stop-opacity': 0 }));
  graph.append(gradient, svg('path', { d: line + ' V42 H3 Z', fill: 'url(#fade)' }),
    svg('path', { d: line, class: 'line-of-days', pathLength: 100, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }),
    svg('circle', { cx: 138.85, cy: 37 - 31 * days.at(-1).tokens / top, r: 3.4, fill: 'currentColor' }));
  return graph;
}
function usagePreview() {
  const b = button(div('grow', small('Tokens today'), el('strong', '', num(total('today')))), () => go('Usage'), 'panel preview');
  const graph = from(sparkline(daysOf(14)), ago('home') - 250);
  if (ago('home') < 1500) graph.classList.add('draws');
  b.append(graph, chev());
  return b;
}
const stateOf = s => s.waiting ? 'Needs input' : s.busy ? 'Working' : 'Idle';
function status(s) {
  const cls = s.waiting ? 'wait' : s.busy ? 'busy' : 'idle';
  return el('span', 'status ' + cls, el('i', 'dot'), stateOf(s));
}
const sessionFor = p => data.sessions.find(s => s.terminal === p.id);
const paneLabel = p => 'Terminal ' + p.target.replace(/^%/, '');
const byID = id => data.control && data.terminal?.shared.find(p => p.id === id);
const matchesAccount = id => !selectedAccount() || id === selectedAccount();
const sorted = () => data.sessions.filter(s => matchesAccount(s.tool)).sort((a, b) => Number(!!b.waiting) - Number(!!a.waiting) || Number(!!b.busy) - Number(!!a.busy) || b.last - a.last);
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
const hidden = new Set(); // the notes you closed
for (const note of ['home-tip', 'trust-tip']) try { if (localStorage.getItem('quotaboo-' + note) === 'seen') hidden.add(note); } catch { /* shown again */ }
const hide = (note, label) => iconButton('close', label, () => {
  hidden.add(note);
  try { localStorage.setItem('quotaboo-' + note, 'seen'); } catch { /* until the next start */ }
  render();
}, 'quiet');
function notes() {
  if (untrusted) return hidden.has('trust-tip') ? null : div('panel note', div('badge', icon('shield')), div('grow', el('h3', '', 'Want it on your home screen?'),
    text('For an app icon, this phone needs your computer’s certificate.'), button('Set it up', fixTrust, 'primary compact')), hide('trust-tip', 'Hide this note'));
  const android = /Android/.test(navigator.userAgent);
  if (installed || data.demo || hidden.has('home-tip') || !(android || /iPhone|iPad/.test(navigator.userAgent))) return null;
  return div('panel note', div('badge', icon('share')), div('grow', el('h3', '', 'Keep QuotaBoo on your home screen'),
    text(android ? 'Tap the browser’s menu ⋮, then Add to Home screen.' : 'Tap Share, then Add to Home Screen.')), hide('home-tip', 'Hide this tip'));
}
function home() {
  const all = link('View all', () => { results = undefined; query = ''; filter = 'All'; go('Chats'); });
  all.append(icon('next', 15));
  const count = el('span', 'count', sorted().length);
  const sessions = div('block', row(el('h2', 'line', 'Open chats', count), all),
    grouped(sorted().slice(0, 4).map(chatRow), 'No open chats.'));
  const status = div('line freshness', data.generatedAt && el('small', Date.now() - Date.parse(data.generatedAt) > 180000 ? 'warn' : '', 'Updated ' + age(data.generatedAt)),
    iconButton('refresh', 'Refresh dashboard', manualRefresh, 'quiet'));
  const side = div('overview-side', data.generatedAt && usagePreview(),
    data.control && data.terminal?.shared.length > 0 && div('block', heading('Shared terminals', link('View all', () => go('Terminals'))),
      grouped(sortedTerminals().slice(0, 4).map(terminalRow))),
    data.alerts.some(a => matchesAccount(a.tool)) && div('block', heading('Latest alerts', link('View all', () => go('Alerts'))), grouped(data.alerts.filter(a => matchesAccount(a.tool)).slice(0, 3).map(alertRow))));
  return [div('spread overview-title', title('Overview'), status), accountPicker(), notes(),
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
    const current = [filters, grouped(rows.map(chatRow), 'No open chat matches.')];
    if (results) {
      list.replaceChildren(heading('Search results', link('Clear', () => { results = null; query = ''; render(); })),
        grouped(results.filter(s => matchesAccount(s.tool)).map(s => chatRow({ ...s, ...data.sessions.find(r => s.id === r.id && s.tool === r.tool) })), 'No chats found.'));
    } else {
      list.replaceChildren(...current);
      if (q.length >= 2 && data.control) list.append(link(selectedAccount() ? 'Search this account' : 'Search all chats', () => form.requestSubmit()));
    }
  }
  update();
  input.oninput = () => { query = input.value; results = null; update(); };
  form.onsubmit = async e => {
    e.preventDefault();
    if (!data.control || query.trim().length < 2) return;
    const stamp = epoch, submitted = query, tool = selectedAccount();
    submit.disabled = true;
    list.replaceChildren(empty('Searching…'));
    try {
      const r = await api('search', { query: submitted, ...(tool ? { tool } : {}) });
      if (stamp === epoch && submitted === query && list.isConnected && selectedAccount() === tool) { results = r.items; update(); input.blur(); }
    } catch (err) { if (stamp === epoch) { update(); failure(err); } }
    finally { submit.disabled = query.trim().length < 2; }
  };
  return [title('Chats'), accountPicker(), form, list, !data.control && text('Your dashboard permission shows titles and activity only.')];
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
    scroller()?.scrollTo(0, returnScroll);
  }
}
window.addEventListener('popstate', () => {
  if (data && (chat || pane)) showParent();
});
async function openChat(s, restoring = false) {
  if (!chat && !pane) {
    returnScroll = scroller()?.scrollTop || 0;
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
// Never interpret output as HTML or turn an arbitrary URI scheme into a navigation.
// File paths are buttons: their contents are fetched only on the paired connection.
function destination(value, ...children) {
  if (/^www\./i.test(value)) value = 'https://' + value;
  if (/^https?:\/\//i.test(value) && URL.canParse(value)) {
    const url = new URL(value);
    if (!url.username && !url.password) return Object.assign(el('a', '', ...children), { href: value, target: '_blank', rel: 'noreferrer' });
  }
  if (!data?.control || !data.files) return;
  if (/^file:\/\/\//i.test(value)) {
    try { value = decodeURIComponent(new URL(value).pathname).replace(/^\/(?=[a-z]:\/)/i, ''); }
    catch { return; }
  }
  if (!/^(?:[~.]?\/[^/]|[a-z]:[\\/]|\.\\|[\w-]+[\\/][^/]|[\w-]+\.[a-z\d]{1,10}$)/i.test(value)) return;
  const path = value.replace(/(?:#L\d+(?:-L?\d+)?|:\d+(?::\d+)?)$/, '');
  if (/^[\w-]+[\\/]/.test(path) && !/\.[a-z\d]{1,10}$/i.test(path)) return;
  const b = button(null, () => openFiles(path), 'file-link');
  b.append(...children);
  return b;
}
function targets(source, base = 0) {
  const out = [];
  const pattern = /(?:https?:\/\/|file:\/\/\/|\bwww\.)[^\s<>"'`]+|(["'`])((?:[a-z]:[\\/]|[~.]?\/|\.\\)[^"'\n`]+)\1|(?<![\w:/\\])(?:[a-z]:[\\/]|[~.]?\/(?!\/)|\.\\|[\w-]+[\\/])[^\s<>"'`]+/gi;
  for (const match of source.matchAll(pattern)) {
    const start = base + match.index + (match[1] ? 1 : 0);
    let value = match[2] || match[0].replace(/[.,;:!?]+$/, '');
    for (const [a, b] of [['(', ')'], ['[', ']'], ['{', '}']]) {
      if (value.endsWith(b) && value.split(b).length > value.split(a).length) value = value.slice(0, -1);
    }
    const node = destination(value);
    if (node) out.push({ start, end: start + value.length, node });
  }
  return out;
}
function linkedText(s = '') {
  const out = [];
  let pos = 0;
  for (const { start, end, node } of targets(s)) {
    node.append(s.slice(start, end));
    out.push(s.slice(pos, start), node);
    pos = end;
  }
  return [...out, s.slice(pos)].filter(Boolean);
}
// Match the visible string across ANSI style changes. Each link remains a single tap target.
function linkedRuns(runs, explicit) {
  const source = runs.textContent, links = [];
  let after = 0;
  for (const link of explicit) {
    links.push(...targets(source.slice(after, link.start), after), link);
    after = link.end;
  }
  links.push(...targets(source.slice(after), after));
  if (!links.length) return runs;
  const out = document.createDocumentFragment();
  let pos = 0, i = 0;
  for (const run of runs.childNodes) {
    const s = run.textContent;
    for (let from = 0; from < s.length;) {
      const link = links[i];
      const inside = link && pos >= link.start;
      if (inside && pos === link.start) out.append(link.node);
      const to = link ? Math.min(s.length, from + (inside ? link.end : link.start) - pos) : s.length;
      const piece = run.cloneNode(false);
      piece.textContent = s.slice(from, to);
      (inside ? link.node : out).append(piece);
      pos += to - from;
      from = to;
      if (link && pos === link.end) i++;
    }
  }
  return out;
}

// A reply as its AI meant it: headings, lists, code and tables. Built from text only, never from HTML.
function words(s) {
  const out = [];
  const mark = /(`+)([^]+?)\1|\*\*([^]+?)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)|(^|[\s(])\*([^*\s][^*\n]*)\*(?=$|[\s.,;:!?)])/;
  for (let m; (m = mark.exec(s)); s = s.slice(m.index + m[0].length)) {
    out.push(...linkedText(s.slice(0, m.index)));
    if (m[2]) out.push(el('code', '', ...linkedText(m[2].trim())));
    else if (m[3]) out.push(el('strong', '', ...words(m[3])));
    else if (m[4]) out.push(destination(m[5], m[4]) || el('span', '', m[4]));
    else out.push(m[6], el('em', '', m[7]));
  }
  return [...out, ...linkedText(s)].filter(Boolean);
}
const cells = line => line.trim().replace(/^\||\|$/g, '').replace(/\\\|/g, '\u0001').split('|').map(c => c.replace(/\u0001/g, '|').trim());
function written(source) {
  const lines = String(source).split('\n'), out = [];
  const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const table = i => lines[i].includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] || '') && lines[i + 1].includes('|');
  const other = i => !lines[i].trim() || /^\s*(```|#{1,6}\s|>)/.test(lines[i]) || item.test(lines[i]) || table(i);
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (/^\s*```/.test(line)) {
      const code = [];
      for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      out.push(el('pre', '', ...linkedText(code.join('\n'))));
    } else if (table(i)) {
      const [head, ...rows] = [cells(line)];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cells(lines[i]));
      out.push(div('wide', el('table', '', el('thead', '', el('tr', '', ...head.map(c => el('th', '', ...words(c))))),
        el('tbody', '', ...rows.map(r => el('tr', '', ...head.map((_, n) => el('td', '', ...words(r[n] || '')))))))));
    } else if (item.test(line)) {
      const m = item.exec(line), more = [m[3]];
      for (i++; i < lines.length && /^\s{2,}/.test(lines[i]) && !other(i); i++) more.push(lines[i].trim());
      const point = div('point', el('span', '', /\d/.test(m[2]) ? m[2] : '•'), div('', ...words(more.join('\n'))));
      point.classList.toggle('deep', m[1].length > 1);
      out.push(point);
    } else if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push(el('hr'));
      i++;
    } else if (/^#{1,6}\s/.test(line)) {
      out.push(el('h3', '', ...words(line.replace(/^#+\s+/, ''))));
      i++;
    } else {
      const quote = /^\s*>/.test(line), part = [];
      do part.push(lines[i++].replace(quote ? /^\s*>\s?/ : /^$/, '')); while (i < lines.length && (quote ? /^\s*>/.test(lines[i]) : !other(i)));
      out.push(el(quote ? 'blockquote' : 'p', '', ...words(part.join('\n'))));
    }
  }
  return out;
}
function conversation() {
  const p = byID(chat.terminal);
  const heading = detailHeader(page, div('detail-title', el('h3', 'cut', chat.name), el('small', 'cut', [tool(chat.tool), chat.folder].filter(Boolean).join(' · '))),
    iconButton('refresh', 'Refresh chat', () => openChat(chat), 'round refresh-chat'));
  const stats = [chat.tokens && num(chat.tokens) + ' tokens', chat.contextMax && num(chat.context) + ' / ' + num(chat.contextMax) + ' context'].filter(Boolean);
  const turns = !chat.turns ? [empty('Loading…')] : !chat.turns.length ? [empty('No messages yet.')] :
    chat.turns.flatMap(t => [div('message own', el('b', '', 'You'), div('bubble', ...linkedText(t.ask))),
      t.reply && div('message', div('line', badge(chat.tool), el('b', '', tool(chat.tool))), div('bubble written', ...written(t.reply)))]);
  const go = !p && wayOf(chat);
  const reply = p ? button('Reply in terminal', () => openPane(p), 'primary') : button('Continue here', () => continueSheet(chat), 'primary');
  reply.prepend(icon('Terminals', 19));
  const mic = p && programProvider(p.program) && iconButton('mic', 'Voice chat', () => openPane(p, false, true), 'voice-shortcut');
  return [heading, div('messages', (stats.length || chat.last) ? div('conversation-stats', chat.last && status(chat), small(stats.join(' · '))) : null, ...turns),
    div('reply', p || go ? div('line', reply, mic) : text(data.terminal?.available ? 'Close this chat on your computer to continue it here.' : 'To reply here, open Phone on your computer. It says what to install for terminals.'))];
}
// How this chat can go on in a shared terminal. One that is closed on the computer just opens again.
function wayOf(c) {
  if (!data.control || !data.terminal?.available || c.notes) return null;
  const open = data.sessions.find(s => s.id === c.id && s.tool === c.tool);
  return open ? open.go : 'open';
}
function continueSheet(c) {
  const s = data.sessions.find(x => x.id === c.id && x.tool === c.tool) || c;
  const how = wayOf(c);
  const wait = how === 'move' && s.busy;
  const about = wait ? 'It is still working. You can continue once it has finished.'
    : how === 'move' ? 'The chat moves to a shared terminal, for your computer and this phone. Its background tasks stop.'
    : how === 'join' ? 'It stays open on the computer too.'
    : how === 'copy' ? 'You get a copy with everything said so far.'
    : 'It opens in a shared terminal, for your computer and this phone.';
  const start = button(how === 'copy' ? 'Continue in a copy' : 'Continue here', () => enter(start, 'Opening…', () => api('continue', { id: c.id, tool: c.tool })), 'primary');
  start.disabled = wait;
  showSheet('Continue here', div('line', badge(c.tool), label(c.name, [tool(c.tool), c.folder].filter(Boolean).join(' · '))), text(about),
    how === 'move' && s.waiting && !wait && text('Its question is dropped. Tell it here how to go on.'), start);
}
// Runs something that gives a shared terminal, and shows that.
async function enter(b, busy, run, label = b.textContent) {
  const stamp = epoch, current = sheet;
  const controls = [...sheet.querySelectorAll('select, .primary')].filter(e => !e.disabled);
  for (const e of controls) e.disabled = true;
  b.textContent = busy;
  try {
    const { id } = await run();
    const r = await api('state');
    if (stamp !== epoch || sheet !== current) return;
    dismiss();
    if (r.locked) return refresh();
    data = r;
    const p = byID(id);
    if (p) openPane(p);
    else { render(); toast('That terminal closed again. Look at your computer.'); }
  } catch (e) {
    if (stamp === epoch && sheet === current) { b.textContent = label; failure(e); }
  } finally {
    for (const e of controls) e.disabled = false;
  }
}
function closeSheet(p) {
  const s = sessionFor(p);
  const end = button('Close terminal', async () => {
    end.disabled = true;
    try {
      await api('close', { id: p.id, program: p.program });
      const r = await api('state');
      dismiss();
      if (r.locked) return refresh();
      data = r;
      if (pane) leaveDetail(); else render();
      toast('Terminal closed.');
    } catch (e) { dismiss(); failure(e); }
  }, 'danger');
  showSheet('Close this terminal?', div('line', programBadge(p, s), label(s?.name || p.folder || 'Shell', [p.tool ? tool(p.tool) : p.program, paneLabel(p)].join(' · '))),
    text((s?.busy ? 'It is still working, and that stops. ' : '') + (s || programProvider(p.program) ? 'The chat is kept. ' : 'What runs in it stops. ') + 'It closes on the computer too.'), end);
}
function programBadge(p, s) {
  const provider = s?.tool || programProvider(p.program);
  return provider ? badge(provider) : div('badge', icon('Terminals'));
}
function terminalRow(p, arrow = true) {
  const s = sessionFor(p);
  const heading = s?.name || p.folder || p.program || 'Shell';
  const info = (s ? [tool(s.tool), s.folder] : [p.tool ? tool(p.tool) : p.program, paneLabel(p)]).filter(Boolean).join(' · ');
  const b = button(null, () => openPane(p), 'row terminal-row');
  b.append(programBadge(p, s), label(heading, info));
  if (s) b.append(status(s));
  if (arrow) b.append(chev());
  return b;
}
function newTerminal(account = selectedAccount(), signIn = false) {
  const projects = data.terminal?.projects || [];
  if (!data.terminal?.available || !projects.length) return toast('Open Phone on the computer to set up shared terminals.');
  const optionList = projects.map((name, i) => option(String(i), name, String(selectedProject)));
  const folder = Object.assign(el('select', '', ...optionList), { id: 'project' });
  const rows = accountRows().filter(a => a.canStart);
  const ai = named(el('select', '', option('', 'Shell', account), ...rows.map(a => option(a.id,
    a.name + (a.signedOut ? ' · Signed out' : a.preferred && rows.some(o => o.ai === a.ai && o.id !== a.id) ? ' · Default' : ''), account))), 'AI account');
  // A stale selection must be changed explicitly before opening a different program.
  if (account && !rows.some(a => a.id === account) && !signIn) ai.selectedIndex = -1;
  const info = text('');
  const login = () => signIn || Boolean(rows.find(a => a.id === ai.value)?.signedOut);
  const caption = () => login() ? 'Open sign-in terminal' : 'Open terminal';
  const add = button(caption(), () => {
    selectedProject = Number(folder.value);
    return enter(add, 'Opening…', () => api('create', { project: selectedProject, tool: signIn ? account : ai.value, signIn: login() }), caption());
  }, 'primary');
  const update = () => {
    add.textContent = caption();
    add.disabled = !signIn && ai.selectedIndex < 0;
    info.textContent = add.disabled ? 'This account cannot start a terminal. Choose another account or Shell.' :
      login() ? 'Sign in using the AI’s own prompt on the computer.' : '';
    info.hidden = !info.textContent;
  };
  ai.onchange = update;
  update();
  showSheet(signIn ? 'Sign in' : 'New terminal', el('label', 'stack', 'Folder', folder),
    !signIn && (rows.length || account) && el('label', 'stack', 'AI account', ai), info, add);
}
const elsewhere = () => sorted().filter(s => !byID(s.terminal) && s.go);
function elsewhereRow(s) {
  const b = button(null, () => continueSheet(s), 'row terminal-row');
  b.append(badge(s.tool), label(s.name, [tool(s.tool), s.folder].filter(Boolean).join(' · ')), status(s), chev());
  return b;
}
// Open chats that you may be done with, see markOld() in QuotaBoo's collector.js. Nothing is closed until you say so.
const oldChats = () => data.sessions.filter(s => s.old && matchesAccount(s.tool)).sort((a, b) => a.last - b.last);
function oldSheet() {
  const list = oldChats();
  const chosen = new Set(list.filter(s => !s.old.command)); // what a chat started would stop with it
  const count = n => n + (n === 1 ? ' chat' : ' chats');
  const send = async (b, busy, body, said) => {
    const controls = [...sheet.querySelectorAll('.old-chats button, .primary, .second')], label = b.textContent, current = sheet, stamp = epoch;
    for (const e of controls) e.disabled = true;
    b.textContent = busy;
    try {
      const r = await api('tidy', { ...body, chats: body.chats.map(({ tool, id }) => ({ tool, id })) });
      const next = await api('state');
      if (stamp !== epoch) return;
      if (sheet === current) dismiss();
      if (next.locked) return refresh();
      data = next;
      render();
      toast(said(r));
    } catch (e) {
      if (stamp !== epoch) return;
      for (const c of controls) c.disabled = false;
      b.textContent = label;
      failure(e);
    }
  };
  const close = button('', () => send(close, 'Closing…', { do: 'close', chats: [...chosen] },
    r => [r.closed && 'Closed ' + count(r.closed) + '.', r.open && count(r.open) + (r.open === 1 ? ' stays' : ' stay') + ' open. ' + r.why].filter(Boolean).join(' ') || 'They were closed already.'), 'primary');
  const keep = button('Keep all', () => send(keep, 'Keeping…', { do: 'keep', chats: list }, () => 'They stay open.'), 'second');
  const draw = () => { close.textContent = chosen.size ? 'Close ' + chosen.size : 'Close'; close.disabled = !chosen.size; };
  const rows = list.map(s => {
    // A chat that was continued is listed at once, so the reason comes before its age.
    const why = s.old.to ? 'Continued in ' + tool(s.old.to) : s.old.command ? 'Something it started is still running' : s.folder;
    const b = button(null, () => {
      if (!chosen.delete(s)) chosen.add(s);
      b.setAttribute('aria-checked', String(chosen.has(s)));
      draw();
    }, 'row');
    b.setAttribute('role', 'checkbox');
    b.setAttribute('aria-checked', String(chosen.has(s)));
    b.append(badge(s.tool), label(s.name, (s.old.to ? [why, age(s.last)] : [age(s.last), why]).filter(Boolean).join(' · ')), div('tick', icon('check', 17)));
    return b;
  });
  draw();
  showSheet('Close old chats', text('The chats are kept. Text that you typed but didn\'t send is lost.'), div('panel group old-chats', ...rows), close, keep);
}
function oldRow() {
  const n = oldChats().length;
  return n > 0 && button(div('row', icon('check'), label(n === 1 ? '1 old chat can be closed' : n + ' old chats can be closed', 'Choose which ones'), chev()), oldSheet, 'row panel old-row');
}
function sortedTerminals() {
  const shared = data.terminal?.shared || [];
  const account = p => sessionFor(p)?.tool || p.tool;
  const rank = p => {
    const s = sessionFor(p);
    return s?.waiting ? 2 : s?.busy ? 1 : 0;
  };
  return shared.filter(p => matchesAccount(account(p))).sort((a, b) =>
    rank(b) - rank(a) || (sessionFor(b)?.last || 0) - (sessionFor(a)?.last || 0));
}
function terminals() {
  const t = data.terminal;
  if (!data.control || !t) return [title('Terminals'), empty('This phone can only see the dashboard. To change that, open Phone on your computer.')];
  const add = button('New terminal', () => newTerminal(), 'primary compact');
  add.prepend(icon('plus', 18));
  const shared = sortedTerminals();
  return [row(title('Terminals'), t.available && add), accountPicker(),
    data.files && button(div('row', icon('folder'), label('Files', 'View files and images on this computer'), chev()), () => openFiles(), 'row panel file-row'),
    oldRow(),
    !t.available && empty('Terminals need one more program. Open Phone on your computer to see which.'),
    t.available && div('block', heading('Shared terminals', small(shared.length + ' open')),
      grouped(shared.map(p => div('chat-row', terminalRow(p, false), iconButton('close', 'Close ' + (p.folder || p.program) + ', ' + paneLabel(p), () => closeSheet(p), 'term-shortcut'))), t.error || 'None open yet.')),
    t.available && elsewhere().length > 0 && div('block', heading('Open on your computer'), grouped(elsewhere().map(elsewhereRow)),
      text('Tap one to continue it here.'))];
}
function openPane(p, restoring = false, voice = false) {
  dismiss();
  if (!voice) unheard = null;
  if (!restoring && !pane) enterDetail();
  if (!chat && !pane) returnScroll = scroller()?.scrollTop || 0;
  pane = p;
  epoch++;
  schedule(2500);
  render(voice);
}
function switchTerminal() {
  const panes = sortedTerminals();
  showSheet('Switch terminal', grouped(panes.map(p => {
    const b = terminalRow(p);
    if (p.id === pane.id) b.lastChild.replaceWith(icon('check', 18));
    b.onclick = () => {
      if (p.id === pane.id) return dismiss();
      openPane(p);
    };
    return b;
  }), 'No other terminals.'));
}
// ---- What a terminal shows, with its colours. Everything goes in as text, and only colours and weights become styles.
const PALETTE = ['#5b6270', '#ff7b85', '#6fd08c', '#e8b75a', '#74a8ff', '#d38cf0', '#56c8d8', '#d8dce6',
  '#8b93a5', '#ff9aa2', '#93e2aa', '#ffd27d', '#9cc2ff', '#e4b0f8', '#86dfeb', '#ffffff'];
const LINES = { j: '┘', k: '┐', l: '┌', m: '└', n: '┼', q: '─', t: '├', u: '┤', v: '┴', w: '┬', x: '│', a: '▒' };
function shade(n) {
  if (!(n >= 0 && n <= 255)) return undefined;
  if (n < 16) return PALETTE[n];
  if (n > 231) return 'rgb(' + Array(3).fill(8 + (n - 232) * 10) + ')';
  const step = v => v ? 55 + v * 40 : 0;
  return 'rgb(' + [Math.floor((n - 16) / 36), Math.floor((n - 16) / 6) % 6, (n - 16) % 6].map(step) + ')';
}
function restyle(now, codes) {
  const list = codes.split(/[;:]/).map(Number);
  const marks = { 1: 'bold', 2: 'dim', 3: 'italic', 4: 'line', 7: 'swap', 9: 'strike' };
  const ends = { 22: ['bold', 'dim'], 23: ['italic'], 24: ['line'], 27: ['swap'], 29: ['strike'], 39: ['ink'], 49: ['back'] };
  while (list.length) {
    const n = list.shift();
    if (!n) now = {};
    else if (marks[n]) now = { ...now, [marks[n]]: true };
    else if (ends[n]) { now = { ...now }; for (const k of ends[n]) delete now[k]; }
    else if (n === 38 || n === 48 || n === 58) {
      const kind = list.shift();
      const rgb = kind === 2 ? list.splice(0, codes.includes(':') && list.length > 3 ? 4 : 3).slice(-3) : null;
      const to = rgb ? (rgb.every(v => v >= 0 && v <= 255) ? 'rgb(' + rgb + ')' : undefined) : kind === 5 ? shade(list.shift()) : undefined;
      if (n !== 58) now = { ...now, [n === 38 ? 'ink' : 'back']: to };
    }
    else if (n >= 30 && n <= 37) now = { ...now, ink: PALETTE[n - 30] };
    else if (n >= 40 && n <= 47) now = { ...now, back: PALETTE[n - 40] };
    else if (n >= 90 && n <= 97) now = { ...now, ink: PALETTE[n - 82] };
    else if (n >= 100 && n <= 107) now = { ...now, back: PALETTE[n - 92] };
  }
  return now;
}
function painted(raw, cols) {
  const out = document.createDocumentFragment();
  const explicit = [];
  let now = {}, drawing = false, active, length = 0;
  const put = s => {
    if (drawing) s = s.replace(/[a-x]/g, c => LINES[c] || c);
    // A line that only divides is as long as the screen, also where it was drawn for a wider one. Signs stay signs, not emoji.
    s = s.replace(/([─━═╌┄▔▁—])\1{9,}/g, (all, c) => c.repeat(Math.min(all.length, cols)))
      .replace(/(?!\p{Emoji_Presentation})\p{Extended_Pictographic}(?!\uFE0F)/gu, '$&\uFE0E');
    length += s.length;
    if (active) active.end = length;
    const { ink, back, bold, dim, italic, line, strike, swap } = now;
    if (!Object.values(now).some(Boolean)) { out.append(s); return; }
    const span = el('span', '', s);
    const style = span.style;
    const front = swap ? back || 'var(--screen)' : ink, behind = swap ? ink || 'var(--letters)' : back;
    if (front) style.color = front;
    if (behind) style.backgroundColor = behind;
    if (bold) style.fontWeight = '700';
    if (dim) style.opacity = '.7';
    if (italic) style.fontStyle = 'italic';
    if (line || strike) style.textDecoration = [line && 'underline', strike && 'line-through'].filter(Boolean).join(' ');
    out.append(span);
  };
  // eslint-disable-next-line no-control-regex
  for (const [, codes, other, s] of raw.matchAll(/\x1b\[([\d;:]*)m|(\x1b\[[\d;:?<=>]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[()][\s\S]|\x1b[^[\]()]?|[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f])|([^\x00-\x08\x0b-\x1f\x7f]+)/g)) {
    if (codes !== undefined) now = restyle(now, codes);
    else if (s) put(s);
    else if (other?.startsWith('\x1b]8;')) {
      const address = /^\x1b\]8;[^;]*;([^\x07\x1b]+)/.exec(other)?.[1];
      const node = address && destination(address);
      active = node ? { node, start: length, end: length } : null;
      if (active) explicit.push(active);
    }
    else if (other === '\x0e' || other === '\x0f') drawing = other === '\x0e';
  }
  return linkedRuns(out, explicit.filter(l => l.end > l.start));
}
// How many letters and lines fit. The keyboard covers a part, and that doesn't count, or the terminal would jump each time.
function measure(screen) {
  const probe = el('span', 'probe', 'x'.repeat(50)); // in one line, however narrow the phone is
  const style = getComputedStyle(screen);
  screen.append(probe);
  const { width } = probe.getBoundingClientRect();
  probe.remove();
  const inside = screen.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const tall = screen.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  return { cols: Math.max(30, Math.min(200, Math.floor(inside / (width / 50 || 8)) - 1)), rows: Math.max(10, Math.min(100, Math.floor(tall / parseFloat(style.lineHeight)))) };
}

// The viewer is a sheet over the current terminal. Only a tap requests file data.
// Keep paths out of browser history and release the local copy when leaving the file.
function openFiles(start = '') {
  const at = place, id = pane?.id || chat?.terminal;
  const body = div('stack');
  showSheet('Files', body);
  const dialog = sheet;
  dialog.classList.add('files');
  let url, version = 0;
  const release = () => { if (url) URL.revokeObjectURL(url); url = null; };
  dialog.ended = release;
  const home = () => load('');
  const back = parent => div('spread', button(div('line', icon('back', 16), 'Back'), () => load(parent), 'link'),
    parent && link('All folders', home));
  const shown = request => sheet === dialog && version === request && place === at && data?.control && data.files;
  const refused = e => [401, 403, 423].includes(e.status);
  const sized = n => (n < 1e6 ? Math.max(1, Math.round(n / 1e3)) + ' KB' : (n / 1e6).toFixed(n < 1e7 ? 1 : 0) + ' MB');
  const decoded = s => {
    const raw = atob(s), bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  };
  // A file comes in parts, as one answer can't be large. Up to 10 MB they follow by themselves, and a larger file waits for a tap.
  function preview(r) {
    const request = version, first = decoded(r.bytes);
    const whole = r.size ?? first.length; // an older QuotaBoo on another computer sends all of a small file at once
    const parts = [new Blob([first])]; // blobs, which the phone doesn't have to keep in memory
    let got = first.length;
    const ext = r.name.split('.').pop().toLowerCase();
    const image = /^(png|jpe?g|gif|webp|avif|heic|heif|bmp)$/.test(ext);
    const type = image ? 'image/' + (ext === 'jpg' ? 'jpeg' : ext) : 'application/octet-stream';
    const actions = div('line file-actions'), view = div('stack');
    const help = text('Download this file to open it in another app.');
    function complete() {
      const file = new File(parts, r.name, { type });
      url = URL.createObjectURL(file);
      const share = Boolean(navigator.canShare?.({ files: [file] })) && button('Share', async () => {
        try { await navigator.share({ files: [file] }); }
        catch (e) { if (e.name !== 'AbortError') body.append(text('Use Download to save a copy.')); }
      }, 'second');
      actions.replaceChildren(...[Object.assign(el('a', 'primary', 'Download'), { href: url, download: r.name }), share].filter(Boolean));
      if (image) view.replaceChildren(Object.assign(el('img', 'file-picture'), { alt: r.name, onerror: () => view.replaceChildren(help), src: url }));
    }
    const more = button('Get file · ' + sized(whole), async () => {
      more.disabled = true;
      let tries = 0;
      while (got < whole) {
        more.textContent = 'Getting file… ' + Math.floor(got / whole * 100) + '%';
        try {
          const next = decoded((await api('files', { path: r.path, from: got, stamp: r.stamp }, at)).bytes);
          if (!shown(request)) return;
          if (!next.length) throw Error('Empty part');
          parts.push(new Blob([next]));
          got += next.length;
          tries = 0;
        } catch (e) {
          if (!shown(request)) return;
          if (refused(e)) { dismiss(); return failure(e); }
          if (e.status) { actions.replaceChildren(text(e.message)); return; } // it changed, or is gone
          if (!tries++) { await new Promise(done => setTimeout(done, 1000)); if (shown(request)) continue; return; }
          more.disabled = false; // what arrived is kept
          more.textContent = 'Connection lost. Continue';
          return;
        }
      }
      complete();
    }, 'primary');
    actions.append(more);
    if (image) view.append(text(whole > 1e7 ? 'The picture shows when all of it is here.' : 'Opening…'));
    else {
      view.append(help);
      if (!first.includes(0) && ext !== 'pdf') {
        try {
          const part = first.subarray(0, 128 * 1024), clipped = whole > part.length;
          const content = new TextDecoder('utf-8', { fatal: true }).decode(part, { stream: clipped });
          view.replaceChildren(...[el('pre', 'file-text', content || 'Empty file'), clipped && text('Showing the first 128 KB.')].filter(Boolean));
        } catch { /* keep the download option for other formats */ }
      }
    }
    body.replaceChildren(back(r.parent), el('h3', '', r.name), small(r.path + ' · ' + sized(whole)), actions, view);
    if (got >= whole) complete();
    else if (whole <= 1e7) more.click();
  }
  async function load(path, offset = 0) {
    const request = ++version;
    const current = () => shown(request);
    release();
    if (!offset) { body.replaceChildren(text('Opening…')); dialog.scrollTop = 0; }
    try {
      const r = await api('files', { path, id, offset, from: 0 }, at);
      if (!current()) return;
      if (!r.entries) return preview(r);
      if (!offset) {
        const field = named(Object.assign(el('input'), { placeholder: 'File or folder path', autocapitalize: 'off', spellcheck: false,
          autocomplete: 'off', enterKeyHint: 'go', value: r.path || '' }), 'File or folder path');
        field.setAttribute('autocorrect', 'off');
        const form = el('form', '', field, Object.assign(button('Open', null, 'primary compact'), { type: 'submit' }));
        form.onsubmit = e => { e.preventDefault(); field.blur(); load(field.value.trim()); };
        body.replaceChildren(...[r.path && back(r.parent), form, small(r.path || 'Choose a folder on this computer. Files up to 100 MB.')].filter(Boolean));
      }
      const rows = r.entries.map(entry => button(div('row', icon(entry.directory ? 'folder' : 'read', 20),
        div('grow', el('b', '', entry.name), !r.path && el('small', 'cut', entry.path)), chev()), () => load(entry.path), 'row file-row'));
      body.append(grouped(rows, 'No visible files or folders.'));
      if (r.more) {
        const next = link('Show more', () => { next.remove(); load(r.path, offset + rows.length); });
        body.append(next);
      }
    } catch (e) {
      if (!current()) return;
      if (refused(e)) { dismiss(); return failure(e); }
      body.replaceChildren(text(e.status ? e.message : 'Couldn’t open this file. Try again.'), path ? link('All folders', home) : link('Try again', home));
    }
  }
  load(start);
}

// Photos and files from this phone. The computer keeps them, and their place there is typed into the terminal.
const MOST = 25e6;
let picker; // Android closes the page while somebody chooses, so this has to outlive it
// Smaller, in a format that every AI reads, and without the place where it was taken.
async function lighter(file) {
  if (!/^image\/(jpeg|heic|heif)$/.test(file.type)) return file;
  try {
    const img = await createImageBitmap(file);
    const k = Math.min(1, 2400 / Math.max(img.width, img.height));
    const c = Object.assign(el('canvas'), { width: Math.round(img.width * k), height: Math.round(img.height * k) });
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const jpeg = await new Promise(done => c.toBlob(done, 'image/jpeg', .88));
    if (jpeg) return new File([jpeg], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch { /* sent as it is */ }
  return file;
}
async function bring(files, id, program) {
  const at = place; // both steps are for the same computer, even if you switch meanwhile
  dismiss();
  if (data?.demo) return toast('This is only a demo.');
  try {
    for (const [i, original] of files.entries()) {
      toast('Sending ' + (files.length > 1 ? i + 1 + ' of ' + files.length : original.name) + '…');
      const file = await lighter(original);
      if (file.size > MOST) throw Error(original.name + ' is over 25 MB.');
      const response = await toComputer('file', {
        signal: AbortSignal.timeout(90000), headers: { 'Content-Type': 'application/octet-stream', 'X-Name': encodeURIComponent(file.name), ...toPlace(at, 'file') }, body: file,
      });
      const r = await response.json();
      if (!response.ok) throw Error(r.error);
      await api('input', { id, program, text: r.place + ' ', submit: false }, at);
    }
    toast('Added. Write your message and send it.');
  } catch (e) { toast(e.name === 'TimeoutError' || e.name === 'TypeError' ? 'That didn’t arrive. Try again.' : e.message); }
}
function addSheet(id, program) {
  const choose = button('Photo or file', () => {
    picker = Object.assign(el('input'), { type: 'file', multiple: true });
    picker.onchange = () => { const files = [...picker.files].slice(0, 10); if (files.length) bring(files, id, program); };
    picker.click();
  }, 'primary');
  const paste = button('Paste a picture', async () => {
    try {
      const files = [];
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find(t => t.startsWith('image/'));
        if (type) files.push(new File([await item.getType(type)], 'pasted.' + type.slice(6).replace('jpeg', 'jpg'), { type }));
      }
      if (files.length) bring(files, id, program); else toast('No picture is copied.');
    } catch { toast('That can’t be pasted. Use Photo or file.'); }
  }, 'second');
  showSheet('Add from this phone', choose, navigator.clipboard?.read && paste, text('Your computer keeps a copy for 30 days.'),
    data.files && button(div('line', icon('folder', 20), 'View computer files'), () => openFiles(), 'second'));
}
function consoleView(startVoice) {
  const current = pane, at = place;
  const stamp = epoch;
  const screen = el('pre', '', 'Reading terminal…');
  screen.tabIndex = 0;
  screen.setAttribute('aria-label', 'Terminal output');
  const name = el('h2', 'cut');
  function showProgram(value) {
    const provider = programProvider(value);
    const account = sessionFor(current)?.tool || current.tool;
    name.textContent = account && providerOf(account) === provider ? tool(account) : value || 'Shell';
    if (provider) name.prepend(providerLogo(provider));
  }
  showProgram(current.program);
  const input = Object.assign(el('textarea'), { rows: 1, enterKeyHint: 'enter', placeholder: 'Message or command', maxLength: 8192, spellcheck: false, autocomplete: 'off', autocapitalize: 'off' });
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('aria-label', 'Command or message');
  let program, reading = false, ready = false, nextScreen, shown, size;
  // Let the phone scroll captured output first. At an edge a program may have
  // its own scrollback, even when it isn't using the alternate screen.
  let mode = 'local', depth = 400, displayedDepth = 400, hasOlder = false, owed = 0, moving = false;
  let finger = null, speed = 0, paged = false, lastWheel = 0, lastMove = 0;
  const atEnd = () => screen.scrollHeight - screen.scrollTop - screen.clientHeight < 2;
  screen.addEventListener('scroll', () => {
    if (epoch !== stamp || !hasOlder || screen.scrollTop > 180 || atEnd()) return;
    hasOlder = false;
    depth += 400;
    if (!reading) { clearTimeout(nextScreen); read(); }
  }, { passive: true });
  async function turn() {
    if (moving || !ready || !program || epoch !== stamp || mode === 'local') return;
    const lines = Math.max(-40, Math.min(40, Math.trunc(owed)));
    if (!lines) return;
    owed -= lines;
    moving = true;
    try {
      await api('scroll', { id: current.id, program, lines, mode }, at);
      if (epoch === stamp && !reading) { clearTimeout(nextScreen); await read(); }
    } catch (e) {
      owed = 0;
      if (epoch === stamp && (e.status === 401 || e.status === 423)) failure(e);
    }
    moving = false;
    turn();
  }
  function drag(px) {
    if (mode === 'local' || !ready || !px || (px < 0 ? screen.scrollTop > 1 || hasOlder : !atEnd())) return false;
    if (mode === 'page' && paged) return true;
    owed += px / parseFloat(getComputedStyle(screen).lineHeight);
    if (mode === 'page' && Math.abs(owed) >= 1) { paged = true; owed = Math.sign(owed); }
    turn();
    return true;
  }
  screen.addEventListener('touchstart', e => {
    finger = e.touches.length === 1 ? e.touches[0] : null;
    owed = speed = 0;
    paged = false;
  }, { passive: true });
  screen.addEventListener('touchmove', e => {
    if (!finger || e.touches.length !== 1) return;
    const next = e.touches[0], px = finger.clientY - next.clientY;
    if (Math.abs(finger.clientX - next.clientX) > Math.max(6, Math.abs(px))) { finger = null; speed = 0; return; }
    finger = next;
    lastMove = e.timeStamp;
    if (drag(px)) { speed = speed * .6 + px * .4; if (e.cancelable) e.preventDefault(); } else speed = 0;
  }, { passive: false });
  screen.addEventListener('touchcancel', () => { finger = null; speed = owed = 0; }, { passive: true });
  screen.addEventListener('touchend', e => {
    if (finger && mode !== 'page' && e.timeStamp - lastMove < 100 && Math.abs(speed) > 6) drag(speed * 14);
    finger = null;
  }, { passive: true });
  screen.addEventListener('wheel', e => {
    if (e.ctrlKey) return; // pinch to zoom
    if (e.timeStamp - lastWheel > 180) paged = false;
    lastWheel = e.timeStamp;
    if (drag(e.deltaY * (e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? screen.clientHeight : 1))) e.preventDefault();
  }, { passive: false });
  // As high as its text, up to a few lines. The end of the terminal stays in view.
  function grow() {
    const end = atEnd();
    input.style.height = 'auto';
    input.style.height = input.scrollHeight + 'px';
    if (end) screen.scrollTop = screen.scrollHeight;
  }
  const typed = () => input.value.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/\s+$/, '');
  const clear = () => { input.value = ''; grow(); };
  const controls = [];
  function enable(value) {
    ready = value;
    for (const b of controls) b.disabled = !value;
    insert.disabled = submit.disabled = !value || !typed();
  }
  async function read() {
    if (epoch !== stamp || reading || document.hidden || !screen.isConnected) return;
    reading = true;
    try {
      const fresh = measure(screen);
      const opened = fresh.cols !== size?.cols;
      size = opened ? fresh : { cols: size.cols, rows: Math.max(size.rows, fresh.rows) };
      const history = depth;
      const r = await api('screen', { id: current.id, ...size, opened, history }, at);
      if (epoch !== stamp) return;
      const scroll = r.scroll || (r.own ? 'wheel' : 'local');
      const changed = program !== r.program || mode !== scroll;
      if (changed) { owed = speed = 0; finger = null; }
      mode = scroll;
      const stick = changed || shown === undefined || atEnd();
      const earlier = history > displayedDepth;
      hasOlder = r.more === true && history === depth;
      // Keep a stable view of inline output while reading back. When older lines
      // arrive above it, move down by exactly the height they added.
      if (shown !== r.text && (stick || earlier || mode !== 'local')) {
        const top = screen.scrollTop, height = screen.scrollHeight;
        shown = r.text;
        screen.replaceChildren(painted(r.text, size.cols));
        screen.scrollTop = stick ? screen.scrollHeight : top + (earlier ? screen.scrollHeight - height : 0);
      }
      displayedDepth = history;
      if (stick && depth > 400) depth = 400;
      screen.style.touchAction = mode !== 'local' && screen.scrollHeight <= screen.clientHeight + 1 ? 'pan-x pinch-zoom' : 'auto';
      if (program !== r.program && sheet?.checkVoice) dismiss();
      if (program !== undefined && program !== r.program && input.value) {
        clear();
        toast('Another program runs now, so your text was cleared.');
      }
      live.classList.add('on');
      live.textContent = data.demo ? 'Demo' : 'Live';
      if (program !== r.program) showProgram(r.program);
      asText.hidden = !programProvider(r.program) || !about();
      mic.hidden = !programProvider(r.program);
      program = r.program;
      enable(!sending);
      if (startVoice && !sheet && !mic.hidden && program === current.program) mic.click();
      startVoice = false;
    } catch (e) {
      if (epoch !== stamp) return;
      if (sheet?.checkVoice) dismiss();
      enable(false);
      live.classList.remove('on');
      live.textContent = 'Paused';
      shown = undefined;
      screen.textContent = e.status ? e.message : 'No answer. Trying again…';
      if (e.status === 401 || e.status === 423) return failure(e);
      if (e.status === 409) { clear(); return; }
    } finally { reading = false; }
    if (epoch === stamp) nextScreen = setTimeout(read, ready || sending ? 850 : 2500);
  }
  async function send(body) {
    if (!ready || sending || stamp !== epoch) return;
    if (body.key === 'C-c' && !confirm('Stop what ' + program + ' is doing?')) return;
    sending = true;
    enable(false);
    live.textContent = 'Sending';
    try {
      await api('input', { ...body, id: current.id, program }, at);
      if (epoch === stamp) {
        screen.scrollTop = screen.scrollHeight;
        if (body.text && (body.voice || typed() === body.text)) clear();
        return true;
      }
    } catch (e) {
      if (epoch === stamp) {
        if (body.voice && sheet?.checkVoice) dismiss();
        failure(e);
      }
    }
    finally {
      sending = false;
      clearTimeout(nextScreen);
      if (epoch === stamp && !reading) nextScreen = setTimeout(read, 100);
    }
  }
  const keys = [['Esc', 'Escape'], ['Tab', 'Tab'], ['↑', 'Up'], ['↓', 'Down'], ['Ctrl C', 'C-c']];
  const extra = [['←', 'Left'], ['→', 'Right'], ['Space', 'Space'], ['⌫', 'BSpace'], ['Clear', 'C-u']];
  const keyNames = { BSpace: 'Backspace', 'C-c': 'Control C', 'C-u': 'Clear the line' };
  const keyButton = ([label, key]) => named(button(label, () => send({ key }), key === 'C-c' ? 'danger' : ''), keyNames[key] || key);
  const buttons = keys.map(keyButton), more = extra.map(keyButton);
  const extraKeys = div('extra', div('keys', ...more));
  extraKeys.hidden = true;
  const expand = iconButton('more', 'More keys', () => {
    extraKeys.hidden = !extraKeys.hidden;
    expand.setAttribute('aria-expanded', String(!extraKeys.hidden));
  }, 'expand');
  expand.setAttribute('aria-expanded', 'false');
  const insert = named(button('Type', () => typed() && send({ text: typed(), submit: false })), 'Type without Enter');
  const submit = named(el('button', 'primary', icon('send', 22)), 'Send and press Enter');
  const enter = keyButton(['Enter', 'Enter']);
  const form = el('form', 'composer', input, insert, submit);
  input.oninput = () => { grow(); enable(ready); };
  form.onsubmit = e => { e.preventDefault(); if (typed()) send({ text: typed(), submit: true }); };
  // A phone's return key makes a new line, because the arrow sends. With a real keyboard Enter sends, and Shift+Enter doesn't.
  input.onkeydown = e => {
    if (e.key !== 'Enter' || e.isComposing || !(e.ctrlKey || e.metaKey) && (e.shiftKey || matchMedia('(pointer: coarse)').matches)) return;
    e.preventDefault();
    form.requestSubmit();
  };
  const add = iconButton('plus', 'Add a photo or file', () => addSheet(current.id, program), 'add');
  const mic = iconButton('mic', 'Voice chat', () => {
    if (!ready || !programProvider(program) || stamp !== epoch) return;
    openVoice({
      id: current.id, at, program, draft: input.value,
      save(value) { input.value = value; grow(); enable(ready); },
      send: (text, voice) => send({ text, voice, submit: true }), back: unheard,
    });
    unheard = null;
  }, 'voice-shortcut');
  mic.hidden = true;
  insert.before(mic);
  form.prepend(add);
  input.onpaste = e => {
    const files = [...e.clipboardData?.files || []];
    if (files.length && ready) { e.preventDefault(); bring(files, current.id, program); }
  };
  controls.push(...buttons, ...more, enter, insert, submit, add, mic);
  // The same chat as text that fits this phone. A terminal can't move its tables.
  const about = () => data?.sessions.find(s => s.terminal === current.id && s.id);
  const asText = iconButton('read', 'Read as text', () => {
    const s = about();
    if (!s) return toast('This chat can be read in a minute.');
    if (chat?.id === s.id && history.state?.depth > 1) { history.back(); return setTimeout(() => chat && !pane && openChat(chat), 60); }
    openChat(s);
  });
  const live = el('span', 'live', 'Syncing');
  const pick = button(div('detail-title', div('line', name, icon('down', 15)), el('small', 'line', live, el('span', 'cut', [all.length > 1 && nameOf(at), current.folder || paneLabel(current)].filter(Boolean).join(' · ')))), switchTerminal, 'pick-terminal');
  asText.hidden = true;
  enable(false);
  queueMicrotask(read); // once it is on the page, so that it can be measured
  return [detailHeader(chat ? 'Chat' : page, named(pick, 'Switch terminal'), div('line tight', asText, iconButton('close', 'Close terminal', () => closeSheet({ ...current, program: program || current.program })))),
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
  const id = selectedAccount();
  const models = accountTools().flatMap(t => t.models.map(m => ({ ...m, t }))).sort((a, b) => b.tokens - a.tokens);
  return [title('Usage'), accountPicker(), usageChart(),
    div('columns', div('block', heading('Models', small('30 days')),
      grouped(models.map(({ t, name, tokens }) => div('line', badge(t.id), label(name, t.name), el('b', '', num(tokens)))), 'Nothing yet.'),
      text('Without ' + num(total('cached')) + ' cached tokens.')),
    div('block', heading('Projects', small('30 days')),
      grouped(data.folders.filter(f => !id || f.by?.[id]).map(f => id ? { ...f, ...f.by[id], tools: [id] } : f).map(f => row(label(f.name, f.tools.map(tool).join(' · ')), label(num(f.month), num(f.today) + ' today'))), 'Nothing yet.'))),
    div('block', heading('Disk space'), grouped(data.storage.filter(s => matchesAccount(s.id)).map(s => row(tool(s.id), gb(s.total))), 'Not measured yet.'),
      data.disk.free !== undefined && text(gb(data.disk.free) + ' free')),
    savingTips()];
}
// The same tip for several AIs is shown once, with a line for each AI.
function savingTips() {
  const titles = [...new Set(data.tips.map(t => t.title))];
  return titles.length ? div('block', heading('Saving tips'), grouped(titles.map(name => div('tip', el('h3', '', name),
    ...data.tips.filter(t => t.title === name).map(t => div('line', t.tool && badge(t.tool),
      div('grow', row(el('b', '', tool(t.tool)), t.save ? small('saves about ' + t.save + '%') : ''), small(t.text)))))))) : null;
}
function alertRow(a) {
  const levels = { info: 'Info', success: 'Success', warning: 'Warning', critical: 'Critical' };
  const tone = Object.hasOwn(levels, a.severity) ? a.severity : 'info';
  const session = data.control && a.chat && data.sessions.find(s => s.id === a.chat && s.tool === a.tool);
  const action = session ? link('Open chat', () => openChat(session))
    : ['input', 'done', 'longChat', 'stall', 'conflict'].includes(a.kind) ? link('View chats', () => go('Chats'))
    : ['limit', 'unused', 'reset', 'budget', 'reserve', 'surge', 'summary', 'plan'].includes(a.kind) ? link('View usage', () => go('Usage')) : null;
  const label = [levels[tone], a.count > 1 && a.count + ' alerts', a.muted && 'Muted'].filter(Boolean).join(' · ');
  return div('line alert ' + tone + (!a.muted && a.at > known && ago('alert') < 2300 ? ' new' : ''), div('badge', icon(a.muted ? 'moon' : 'Alerts', 20)),
    div('grow', row(el('small', 'priority', label), small(age(a.at))), el('h3', '', a.title), text(a.body), action));
}
function alerts() {
  const items = data.alerts.filter(a => matchesAccount(a.tool)).sort((a, b) => b.at - a.at);
  if (!items.length) return [title('Alerts'), accountPicker(), alertSwitch(), empty('No alerts in the last 30 days.')];
  const today = new Date().setHours(0, 0, 0, 0);
  return [title('Alerts'), accountPicker(), alertSwitch(), ...['Today', 'Earlier'].flatMap((s, i) => {
    const group = items.filter(a => i ? a.at < today : a.at >= today);
    return group.length ? [div('block', heading(s), grouped(group.map(alertRow)))] : [];
  })];
}

let side = 1; // where the next page comes from
const tabs = { Home: home, Chats: chats, Terminals: terminals, Usage: usage, Alerts: alerts };
function go(tab) {
  dismiss();
  epoch++;
  if (tab !== page) {
    const order = Object.keys(tabs);
    side = Math.sign(order.indexOf(tab) - order.indexOf(page));
    began.turn = Date.now();
    if (tab === 'Home') began.home = Date.now();
  }
  page = tab;
  chat = pane = undefined;
  if (tab === 'Alerts') hear();
  render();
  scroller()?.scrollTo(0, 0);
  schedule(100);
}
async function manualRefresh(e) {
  const button = e.currentTarget;
  button.disabled = true;
  previous = '';
  await refresh();
  button.disabled = false;
  if (data && !sheet && !pane && !chat && page === 'Home') toast('Up to date.');
}
// The page itself never moves. Only what is between the top and the tabs scrolls.
const scroller = () => root.querySelector('.scroll');
function render(startVoice = false) {
  const at = scroller()?.scrollTop || 0;
  if (pane || chat) {
    const screen = el('main', pane ? 'detail console' : 'detail conversation', ...(pane ? consoleView(startVoice === true) : conversation()));
    clean();
    root.replaceChildren(screen);
    return;
  }
  if (root.querySelector('.center')) began.home = Date.now(); // just connected
  began.wait = 0;
  cheer();
  const host = button(el('span', 'cut', nameOf(place) || data.host), settings, 'host' + (all.some(c => c.needs && c.id !== place) ? ' attention' : ''));
  host.title = 'Connection and settings';
  host.prepend(el('i', 'dot'));
  host.append(icon('down', 15));
  const brand = div('line brand', face(), 'QuotaBoo', data.demo && el('span', 'demo', 'Demo'));
  const head = el('header', 'mast', brand, div('line device', host));
  const turning = ago('turn') < 350, ringing = ago('alert') < 900;
  const main = from(el('main', 'page ' + page.toLowerCase() + (turning ? ' slides' : ''), ...tabs[page]()), ago('turn'));
  main.style.setProperty('--side', side * 46 + 'px');
  const nav = el('nav', '', ...Object.keys(tabs).map(tab => {
    const b = button(tab, () => go(tab));
    b.prepend(icon(tab, 23));
    if (page === tab) b.setAttribute('aria-current', 'page');
    if (tab === 'Chats' && data.sessions.some(s => s.waiting) || tab === 'Alerts' && page !== tab && lastSeen && newest() > lastSeen) b.className = 'attention';
    if (turning && page === tab) from(b, ago('turn')).classList.add('hops');
    if (ringing && tab === 'Alerts') from(b, ago('alert')).classList.add('rings');
    return b;
  }));
  root.replaceChildren(head, div('scroll', main), nav);
  scroller().scrollTop = at;
  for (const strip of main.querySelectorAll('.dials')) strip.scrollLeft = dialScroll.get(strip.dataset.provider) || 0;
  // A new alert opens to its own height, which is only known now.
  for (const a of main.querySelectorAll('.alert.new')) {
    a.style.setProperty('--high', a.offsetHeight + 'px');
    from(a, ago('alert')).classList.add('opens', 'rings');
  }
}

// Keep a route in memory while the app is backgrounded. Drop all rendered content,
// drafts and search results, and check the grant and pane identity again on return.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && outdated) return location.reload();
  if (!document.hidden) appearance(true);
  if (!document.hidden && Date.now() - looked > 10000) looked = 0; // you can be on another network now
  if (document.hidden) {
    const route = spot();
    forget();
    restore = route;
    center(title('QuotaBoo'));
  } else {
    refresh();
    setTimeout(() => { if (!data && !document.hidden && root.querySelector('.center:not(.waiting) h1')?.textContent === 'QuotaBoo') loading(title('Connecting…')); }, 500);
  }
});
window.addEventListener('pageshow', e => { if (e.persisted) refresh(); });
window.addEventListener('online', () => { looked = 0; });
function sizeViewport() {
  if (!window.visualViewport) return;
  document.documentElement.style.setProperty('--visible-height', window.visualViewport.height + 'px');
  document.documentElement.style.setProperty('--visible-top', window.visualViewport.offsetTop + 'px');
}
window.visualViewport?.addEventListener('resize', sizeViewport);
window.visualViewport?.addEventListener('scroll', sizeViewport);
sizeViewport();
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data?.open !== 'alerts') return;
    const { of } = e.data;
    if (typeof of === 'string' && of !== place) { change(of, 'Alerts'); restore = { page: 'Alerts' }; }
    else if (data && !document.hidden) go('Alerts');
    else restore = { page: 'Alerts' };
  });
  navigator.serviceWorker.register('/sw.js').catch(() => { /* without it, the icon needs the computer to open */ });
}
if (code) pair(code); else { loading(title('Connecting…')); refresh(); }
