'use strict';
// The page of the Phone window. It shows what phone.js says and sends back which button was pressed.
const api = acquireVsCodeApi();
const main = document.querySelector('main');
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children.filter(c => c !== null && c !== undefined && c !== false)); return e; };
const p = (text, className = '') => el('p', { className, textContent: text });
const send = (what, more = {}) => () => api.postMessage({ do: what, ...more });
const button = (text, onclick, className = '') => el('button', { type: 'button', className, textContent: text, onclick });
const time = at => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase(); // like the dashboard

function picture({ size, shape }, label) {
  const make = (name, props) => { const e = document.createElementNS('http://www.w3.org/2000/svg', name); for (const [k, v] of Object.entries(props)) e.setAttribute(k, v); return e; };
  const svg = make('svg', { viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': label, 'shape-rendering': 'crispEdges' });
  svg.append(make('path', { d: shape }));
  return svg;
}
const command = text => el('div', { className: 'row' }, el('code', { className: 'print grow', textContent: text }), button('Copy', send('copy', { text })));

function off(s) {
  const again = s.problem ? 'Try again' : 'Turn on';
  return [
    p('See your limits and chats on your iPhone, and type in shared terminals, while both are on the same Wi-Fi.'),
    s.problem && el('section', { className: 'card warn' }, p(s.problem.text), s.problem.command && command(s.problem.command),
      s.problem.choose && el('div', { className: 'row' }, ...s.problem.choose.map(a => button(`${a.ip} (${a.name})`, send('start', { ip: a.ip }))))),
    s.problem?.choose ? null : el('div', { className: 'row' }, button(s.starting ? 'Starting…' : again, send('start'), 'first')),
    p('It stays off until you turn it on, and ends when you quit QuotaBoo. Nothing goes through the internet.', 'muted small'),
  ];
}

function question(s) {
  return el('section', { className: 'card center warn' }, el('h2', { textContent: 'A phone wants to connect' }), el('div', { className: 'number', textContent: s.waiting }),
    p('Allow it only if your phone shows this same number.'),
    el('div', { className: 'row' }, button('Allow everything', send('control', { id: s.waiting }), 'first'), button('Only the dashboard', send('view', { id: s.waiting })), button('Refuse', send('remove', { id: s.waiting }))),
    p('Everything includes reading your chats and running commands on this computer as you.', 'muted small'));
}

function prepare(s) {
  if (!s.setup?.qr) return el('section', { className: 'card' }, p('Getting ready…'));
  return el('section', { className: 'card' }, el('h2', { textContent: 'Step 1 of 2: set up your iPhone, once' }),
    el('div', { className: 'center' }, picture(s.setup.qr, 'Code that opens the setup page')),
    el('ol', {}, el('li', {}, 'Scan this with the iPhone\'s camera and open it in Safari.'), el('li', {}, 'Follow the steps on the phone. They install a certificate, so the phone knows this computer.'),
      el('li', {}, 'Before you install it, compare its SHA-256 fingerprint with this one:', el('code', { className: 'print', textContent: s.setup.fingerprint }))),
    p('Remove the certificate from the phone when you stop using this. Until then the phone trusts what this computer signs.', 'muted small'),
    el('div', { className: 'row' }, button('Next', send('connect'), 'first')));
}

function connect(s) {
  if (!s.invite) return el('section', { className: 'card' }, p('Getting a code…'));
  const left = Math.max(0, Math.ceil((s.invite.until - Date.now()) / 1000));
  return el('section', { className: 'card center' }, el('h2', { textContent: 'Scan this with your iPhone\'s camera' }),
    picture(s.invite.qr, 'Code that connects the phone'),
    p(`New code in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`, 'muted small count'),
    el('div', {}, p('Or open this address and type the number:', 'muted small'), el('code', { textContent: s.origin }), el('div', { className: 'pin', textContent: s.invite.pin })),
    button('First time with this phone, or Safari shows a warning?', send('prepare'), 'link'),
    s.phones.length ? button('Back', send('done'), 'link') : null);
}

function phones(s) {
  if (!s.phones.length) return null;
  return el('section', { className: 'card' }, el('h2', { textContent: s.phones.length === 1 ? 'Connected' : `${s.phones.length} phones connected` }),
    ...s.phones.map(d => el('div', { className: 'row' }, el('span', { className: 'grow' }, `Phone ${d.id}`, el('br'), el('span', { className: 'muted small', textContent: `${d.control ? 'Everything' : 'Only the dashboard'}, until ${time(d.until)}` })), button('Disconnect', send('remove', { id: d.id })))),
    s.step === 'done' && el('div', { className: 'row' }, button('Connect another phone', send('connect'), 'link')),
    p('For an icon on the phone: in Safari, choose Share > Add to Home Screen. The icon asks for a number once more.', 'muted small'));
}

function on(s) {
  return [
    s.problem && el('section', { className: 'card warn' }, p(s.problem.text)),
    s.waiting ? question(s) : s.step === 'prepare' ? prepare(s) : s.step === 'connect' ? connect(s) : null,
    phones(s),
    s.phones.length > 0 && el('section', { className: 'card' }, el('h2', { textContent: 'Terminals on your phone' }),
      ...(s.terminals.no ? [p(s.terminals.no), s.terminals.command && command(s.terminals.command)]
        : [p('Start one here or on the phone, then run Claude, Codex or another AI in it. Terminals that are already open can\'t be controlled from the phone.'), el('div', { className: 'row' }, button('Open shared terminal…', send('terminal')))])),
    el('div', { className: 'row between' }, el('span', { className: 'muted small grow', textContent: 'You can close this window. Keep the laptop awake.' }), button('Turn off', send('stop'))),
  ];
}

let drawn = '', now;
function draw(s) {
  now = s;
  // The time left changes every second. Drawing everything again would take the focus from a button.
  const count = main.querySelector('.count');
  const same = JSON.stringify(s);
  if (same === drawn && count) { count.textContent = connect(s).querySelector('.count').textContent; return; }
  if (same === drawn) return;
  drawn = same;
  const focused = document.activeElement?.textContent;
  main.replaceChildren(...[el('h1', { textContent: 'QuotaBoo on your phone' }), ...(s.on ? on(s) : off(s))].flat().filter(Boolean));
  if (focused) [...main.querySelectorAll('button')].find(b => b.textContent === focused)?.focus();
}
addEventListener('message', e => draw(e.data));
setInterval(() => { if (now) draw(now); }, 1000);
api.postMessage({ do: 'ready' });
