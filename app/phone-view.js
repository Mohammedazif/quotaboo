'use strict';
// The Phone page, over the dashboard. It shows what phone.js says and sends back which button was pressed.
const api = acquireVsCodeApi();
const head = document.querySelector('header');
const main = document.querySelector('main');
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false)); return e; };
const p = (text, className = '') => el('p', { className, textContent: text });
const h = (text, tag = 'h2') => el(tag, { textContent: text });
const send = (what, more = {}) => () => api.postMessage({ do: what, ...more });
const button = (text, onclick, className = '') => el('button', { type: 'button', className, textContent: text, onclick });
const ago = at => { const m = Math.floor((Date.now() - at) / 60000); return !at ? 'Not used yet' : m < 1 ? 'Used just now' : m < 60 ? `Used ${m} min ago` : m < 1440 ? `Used ${Math.floor(m / 60)} h ago` : `Used ${Math.floor(m / 1440)} d ago`; };

function drawing(paths, size, box = 24, props = {}) {
  const make = (name, set) => { const e = document.createElementNS('http://www.w3.org/2000/svg', name); for (const [k, v] of Object.entries(set)) e.setAttribute(k, v); return e; };
  const svg = make('svg', { viewBox: `0 0 ${box} ${box}`, width: size, height: size, 'aria-hidden': 'true', class: 'art', ...props });
  svg.append(make('path', { d: paths }));
  return svg;
}
const PHONE = 'M8 2.5H16Q18 2.5 18 4.5V19.5Q18 21.5 16 21.5H8Q6 21.5 6 19.5V4.5Q6 2.5 8 2.5ZM10.8 18.8H13.2';
const LINKED = 'M4 14V6Q4 4.5 5.5 4.5H14M2 17H11M16 8H20.5Q22 8 22 9.5V18.5Q22 20 20.5 20H16Q14.5 20 14.5 18.5V9.5Q14.5 8 16 8ZM17.6 17.6H18.9';
const code = ({ size, shape }, label) => el('div', { className: 'qr' }, drawing(shape, 224, size, { class: '', role: 'img', 'aria-hidden': 'false', 'aria-label': label, 'shape-rendering': 'crispEdges' }));
const command = text => el('div', { className: 'row' }, el('code', { className: 'print grow', textContent: text }), button('Copy', send('copy', { text })));

function header(s) {
  const n = s.phones.length;
  const [dot, text] = !s.wanted ? ['', 'Off'] : !s.on ? ['wait', s.starting ? 'Starting…' : s.problem?.elsewhere ? 'Paused, another network' : 'Waiting for your network'] : ['on', n ? `On, ${n} phone${n === 1 ? '' : 's'} allowed` : 'On, ready to connect'];
  const flip = button('', send(s.wanted ? 'stop' : 'start'), 'switch');
  flip.setAttribute('role', 'switch');
  flip.setAttribute('aria-checked', String(s.wanted));
  flip.setAttribute('aria-label', 'Phone access');
  const back = button('‹', send('back'), 'back');
  back.setAttribute('aria-label', 'Back to the dashboard');
  back.title = 'Back to the dashboard';
  return [back, el('img', { src: new URL('/media/logo.png', document.querySelector('script').src).href, alt: '' }),
    el('div', { className: 'grow' }, h('Phone', 'h1'), el('div', { className: 'state soft' }, el('i', { className: `dot ${dot}` }), text)), flip];
}

const trouble = s => s.problem && el('section', { className: `card ${s.problem.waiting ? '' : 'warn'}` }, p(s.problem.text), s.problem.command && command(s.problem.command),
  s.problem.choose && el('div', { className: 'row' }, s.problem.choose.map(a => button(`${a.ip} (${a.name})`, send('start', { ip: a.ip })))));

function off(s) {
  const about = (title, text) => el('div', { className: 'card' }, h(title, 'h3'), p(text, 'soft small'));
  return [
    el('section', { className: 'hero' }, drawing(LINKED, 74), h('Use QuotaBoo on your phone'), p('For iPhone and Android, on the same network as this computer.', 'soft'),
      (!s.wanted && !s.problem?.choose || s.problem?.elsewhere) && button(s.problem?.elsewhere ? 'Turn on here' : s.problem ? 'Try again' : 'Turn on', send('start'), 'first big')),
    trouble(s),
    !s.problem && el('section', { className: 'three' }, about('Limits', 'What is left, and when it resets.'), about('Chats', 'Who is working, and who waits for you.'), about('Terminals', 'Type to your AIs from the phone.')),
    p('Your phone connects straight to this computer. Only phones you allow can connect.', 'soft small'),
  ];
}

function steps(s) {
  const at = s.waiting ? 2 : s.step === 'prepare' ? 0 : 1;
  return el('ol', { className: 'steps' }, ['Set up', 'Connect', 'Allow'].map((name, i) => {
    const done = i < at;
    const li = el('li', { className: done ? 'done' : i === at ? 'now' : '' }, el('i', { textContent: done ? '✓' : String(i + 1) }), el('span', { textContent: name }));
    if (i === at) li.setAttribute('aria-current', 'step');
    return li;
  }));
}

function question(s) {
  const choice = (title, text, role) => el('button', { type: 'button', onclick: send(role, { id: s.waiting }) }, el('b', { textContent: title }), el('span', { className: 'soft small', textContent: text }));
  return el('section', { className: 'card ask' }, drawing(PHONE, 46), h(`${s.waitingName || 'A phone'} wants to connect`), el('div', { className: 'number', textContent: s.waiting }),
    p('Does your phone show this same number? Then choose what it can do.', 'soft'),
    el('div', { className: 'choices' }, choice('Allow full access', 'See everything, read chats, and run commands on this computer as you.', 'control'), choice('Allow only the dashboard', 'See limits, usage, and the names of chats and projects.', 'view')),
    button('Not my phone', send('remove', { id: s.waiting }), 'link'));
}

// What is left to do, for the kind of phone that scanned the code. Whether the certificate is installed can't be seen from
// here, only that it was downloaded, and in the end that the phone trusts it.
function prepare(s) {
  if (!s.setup?.qr) return el('section', { className: 'card' }, el('div', { className: 'wait', textContent: 'Getting ready…' }));
  const { kind, seen, loaded, refused, name } = s.setup;
  const item = (done, now, title, text) => el('li', { className: done ? 'done' : now ? 'now' : '' }, el('i', { textContent: done ? '✓' : '' }), el('div', {}, h(title, 'h3'), !done && p(text, 'soft small')));
  const scan = item(seen, !seen, 'Scan the code', 'With the camera of your iPhone or Android phone.');
  const load = item(loaded, seen && !loaded, 'Download the certificate', 'Tap Download on the phone.');
  const list = !seen ? [scan, item(false, false, 'Follow the steps on the phone', 'Only needed once.'), item(false, false, 'Allow it here', 'You choose what the phone can do.')]
    : kind === 'android' ? [scan, load, item(false, loaded, 'Install it', 'In the phone\'s Settings, search for CA certificate. Choose Install anyway, then QuotaBoo.cer.')]
      : [scan, load, item(false, loaded, 'Install it', 'On the phone: Settings, General, VPN & Device Management. Tap the profile, then Install.'),
        item(false, loaded, 'Turn on trust', `Settings, General, About, then Certificate Trust Settings at the very bottom. Turn on ${name}.`)];
  const more = seen && el('details', {}, el('summary', { textContent: 'Details' }), p('To be sure the certificate is yours, compare this SHA-256 fingerprint with the one the phone shows:', 'soft small'), el('code', { className: 'print', textContent: s.setup.fingerprint }),
    refused && p(`The phone's last answer: ${refused}.`, 'soft small'));
  return [
    el('section', { className: 'card pair' }, code(s.setup.qr, 'Code that opens the setup page'),
      el('div', { className: 'side' }, h('Connect your phone'), el('ol', { className: 'todo' }, list),
        refused && el('p', { className: 'miss', textContent: `Your phone doesn't trust this computer yet. ${kind === 'android' ? 'The last step is' : 'One of the last two steps is'} missing.` }),
        more, seen && el('div', { className: 'wait', textContent: 'Goes on by itself when the phone is ready.' }))),
    el('section', { className: 'card other' }, el('div', {}, h('Set up before, or no certificate?', 'h3'), p('It also works without. The browser then warns you first.', 'soft small')), button('Skip this step', send('connect'))),
  ];
}

function connect(s) {
  if (!s.invite) return el('section', { className: 'card' }, el('div', { className: 'wait', textContent: 'Getting a code…' }));
  const left = Math.max(0, Math.ceil((s.invite.until - Date.now()) / 1000));
  const warns = !s.trusted && el('div', { className: 'miss' }, p('“Not private”? The certificate is missing. On your own network you can go on:'),
    el('ul', {}, el('li', { textContent: 'iPhone: Show Details, then visit this website' }), el('li', { textContent: 'Android: Advanced, then Proceed' })));
  return el('section', { className: 'card pair' }, code(s.invite.qr, 'Code that connects the phone'),
    el('div', { className: 'side' }, h('Scan to connect'), s.opening ? el('div', { className: 'wait', textContent: 'Your phone is opening QuotaBoo. If it doesn\'t, scan this code.' }) : p('Point the phone\'s camera at the code and tap the link.', 'soft'),
      el('div', {}, p('Or type this number in QuotaBoo on the phone:', 'soft small'), el('div', { className: 'pin', textContent: s.invite.pin }), p(`New number in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`, 'soft small count')),
      warns, el('div', { className: 'row' }, button(s.trusted ? 'Browser says “not private”?' : 'Set up the certificate', send('prepare'), 'link'), s.phones.length > 0 && button('Cancel', send('done'), 'link'))));
}

function phones(s) {
  if (!s.phones.length) return null;
  return el('section', { className: 'card' }, s.phones.map(d => {
    const role = el('select', { ariaLabel: `What ${d.name} can do` }, el('option', { value: 'control', textContent: 'Full access' }), el('option', { value: 'view', textContent: 'Only the dashboard' }));
    role.value = d.control ? 'control' : 'view';
    role.onchange = () => send('access', { id: d.id, role: role.value })();
    const rename = button('Rename', send('rename', { id: d.id }), 'link small');
    rename.setAttribute('aria-label', `Rename ${d.name}`);
    rename.id = 'rename-' + d.id;
    return el('div', { className: 'phone' }, drawing(PHONE, 32), el('div', { className: 'grow' },
      el('div', { className: 'row device-name' }, h(d.name, 'h3'), rename),
      el('div', { className: 'state soft small' }, el('i', { className: `dot ${d.active ? 'on' : ''}` }), d.active ? 'Connected' : ago(d.seen))),
    role, button('Remove', send('remove', { id: d.id })));
  }), s.step === 'done' && el('div', { className: 'row' }, button('Add another phone', send('connect'), 'link')));
}

const terminal = t => el('div', { className: 'phone' }, drawing('M3 5H21V19H3ZM7 10 10 12.5 7 15M12.5 15H16', 26), el('div', { className: 'grow' }, h(t.folder || 'Terminal', 'h3'), el('div', { className: 'soft small', textContent: t.program })),
  button('Open here', send('show', { id: t.id })), button('Close', send('close', { id: t.id })));

function on(s) {
  const calm = !s.waiting && s.step === 'done';
  return [
    trouble(s),
    calm ? null : steps(s),
    s.waiting ? question(s) : s.step === 'prepare' ? prepare(s) : s.step === 'connect' ? connect(s) : null,
    calm && phones(s),
    calm && el('section', { className: 'card' }, h('Terminals on your phone', 'h3'),
      s.terminals.no ? [p(s.terminals.no, 'soft'), s.terminals.command && command(s.terminals.command)]
        : [p('Open a chat on the phone and tap Continue here. It moves to a shared terminal, for both.', 'soft'), ...s.terminals.open.map(terminal), el('div', { className: 'row' }, button('New shared terminal…', send('terminal'), 'link'))]),
    calm && p('You can close this window. Phones stay connected while this computer is awake.', 'soft small'),
  ];
}

let drawn = '', now;
function draw(s) {
  now = s;
  const same = JSON.stringify(s);
  if (same === drawn) {
    // The time left changes every second. Drawing everything again would take the focus from a button.
    const count = main.querySelector('.count');
    if (count && s.invite) count.textContent = connect(s).querySelector('.count').textContent;
    return;
  }
  drawn = same;
  const place = () => [...document.querySelectorAll('button, select, summary')];
  const nameOf = e => e.id || e.getAttribute('aria-label') || e.textContent;
  const focused = document.activeElement && document.activeElement !== document.body ? nameOf(document.activeElement) : null;
  const open = main.querySelector('details')?.open;
  head.replaceChildren(...header(s));
  main.replaceChildren(...(s.on ? on(s) : off(s)).flat().filter(Boolean));
  if (open && main.querySelector('details')) main.querySelector('details').open = true;
  if (focused) place().find(e => nameOf(e) === focused)?.focus();
}
addEventListener('message', e => draw(e.data));
addEventListener('keydown', e => { if (e.key === 'Escape' && !e.repeat && !e.defaultPrevented) send('back')(); });
setInterval(() => { if (now) draw(now); }, 1000);
api.postMessage({ do: 'ready' });
