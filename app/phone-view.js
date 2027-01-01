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
const COMPUTER = 'M4.5 4.5H19.5Q21 4.5 21 6V15Q21 16.5 19.5 16.5H4.5Q3 16.5 3 15V6Q3 4.5 4.5 4.5ZM8.5 20H15.5M12 16.5V20';
const AWAY = 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M3 12H21M12 3Q16.5 7 16.5 12T12 21Q7.5 17 7.5 12T12 3';
const code = ({ size, shape }, label) => el('div', { className: 'qr' }, drawing(shape, 224, size, { class: '', role: 'img', 'aria-hidden': 'false', 'aria-label': label, 'shape-rendering': 'crispEdges' }));
const command = text => el('div', { className: 'row' }, el('code', { className: 'print grow', textContent: text }), button('Copy', send('copy', { text })));

function toggle(name, on, onclick) {
  const flip = button('', onclick, 'switch');
  for (const [k, v] of Object.entries({ role: 'switch', 'aria-checked': String(on), 'aria-label': name })) flip.setAttribute(k, v);
  return flip;
}

// Another computer whose phones can use this one. They need no code here.
const linked = s => s.others.list.find(c => c.here);

function header(s) {
  const n = s.phones.length;
  const [dot, text] = !s.wanted ? ['', 'Off'] : !s.on ? ['wait', s.starting ? 'Starting…' : s.problem?.elsewhere ? 'Paused, another network' : 'Waiting for your network'] : ['on', n ? `On, ${n} phone${n === 1 ? '' : 's'} allowed` : linked(s)?.on || linked(s)?.here.active ? `On, connected to ${linked(s).name}` : 'On, ready to connect'];
  const flip = toggle('Phone access', s.wanted, send(s.wanted ? 'stop' : 'start'));
  const back = button('‹', send('back'), 'back');
  back.setAttribute('aria-label', 'Back to the dashboard');
  back.title = 'Back to the dashboard';
  return [back, el('img', { src: new URL('/media/logo.png', document.querySelector('script').src).href, alt: '' }),
    el('div', { className: 'grow' }, h('Phone', 'h1'), el('div', { className: 'state soft' }, el('i', { className: `dot ${dot}` }), text)), flip];
}

const trouble = s => s.problem && el('section', { className: `card ${s.problem.waiting ? '' : 'warn'}` }, p(s.problem.text), s.problem.command && command(s.problem.command),
  s.problem.choose && el('div', { className: 'row' }, s.problem.choose.map(a => button(`${a.name} (${a.ip})`, send('start', { ip: a.ip })))),
  s.on && !s.problem.choose && (s.problem.elsewhere || s.problem.again) && el('div', { className: 'row' }, button(s.problem.elsewhere ? 'Turn on here' : 'Try again', send('start'))));

function off(s) {
  const about = (title, text) => el('div', { className: 'card' }, h(title, 'h3'), p(text, 'soft small'));
  return [
    el('section', { className: 'hero' }, drawing(LINKED, 74), h('Use QuotaBoo on your phone'), p('For iPhone and Android, on the same network as this computer.', 'soft'),
      (!s.wanted && !s.problem?.choose || s.problem?.elsewhere || s.problem?.again && !s.problem.choose) && button(s.problem?.elsewhere ? 'Turn on here' : s.problem ? 'Try again' : 'Turn on', send('start'), 'first big')),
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
  if (s.question?.computer) {
    return el('section', { className: 'card ask' }, drawing(COMPUTER, 46), h(`${s.question.name} wants to add this computer`), el('div', { className: 'number six', textContent: `${s.question.number.slice(0, 3)} ${s.question.number.slice(3)}` }),
      p('Does the other computer show this same number? Its phones can then use this computer too.', 'soft'),
      el('div', { className: 'choices' }, choice('Allow full access', 'Its phones with full access can read chats and files and run commands on this computer as you.', 'control'), choice('Allow only the dashboard', 'Its phones see limits, usage, and the names of chats and projects.', 'view')),
      button('Not my computer', send('remove', { id: s.waiting }), 'link'));
  }
  // A phone that comes over the network and with Tailscale is two apps for the browser, but one phone for you.
  const like = (s.question?.like || []).map(d => el('button', { type: 'button', onclick: send('same', { id: s.waiting, as: d.id }) }, el('b', { textContent: `It's “${d.name}”, already in the list` }),
    el('span', { className: 'soft small', textContent: `The same phone, connected another way. It keeps ${d.control ? 'full access' : 'the dashboard only'}.` })));
  return el('section', { className: 'card ask' }, drawing(PHONE, 46), h(`${s.waitingName || 'A phone'} wants to connect`), el('div', { className: 'number', textContent: s.waiting }),
    p('Does your phone show this same number? Then choose what it can do.', 'soft'),
    like.length > 0 && el('div', { className: 'choices one' }, like),
    el('div', { className: 'choices' }, choice('Allow full access', 'Read chats and files, and run commands on this computer as you.', 'control'), choice('Allow only the dashboard', 'See limits, usage, and the names of chats and projects.', 'view')),
    button('Not my phone', send('remove', { id: s.waiting }), 'link'));
}

// Which address the code is for. Tailscale has to be on already on the phone, or its address leads nowhere.
function ways(s) {
  if (!s.both && s.way !== 'away') return null;
  const choice = (to, text) => { const b = button(text, send('way', { to })); b.setAttribute('aria-pressed', String(s.way === to)); return b; };
  return [s.both && el('div', { className: 'ways', role: 'group', ariaLabel: 'Where the phone can connect' }, choice('home', 'On this network'), choice('away', 'With Tailscale')),
    s.way === 'away' && p('First connect the phone in the Tailscale app.', 'soft center')];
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
    ways(s),
    el('section', { className: 'card pair' }, code(s.setup.qr, 'Code that opens the setup page'),
      el('div', { className: 'side' }, h('Connect your phone'), el('ol', { className: 'todo' }, list),
        refused && el('p', { className: 'miss', textContent: `Your phone doesn't trust this computer yet. ${kind === 'android' ? 'The last step is' : 'One of the last two steps is'} missing.` }),
        more, seen && el('div', { className: 'wait', textContent: 'Goes on by itself when the phone is ready.' }))),
    el('section', { className: 'card other' }, el('div', {}, h('Set up before, or no certificate?', 'h3'), p('It also works without. The browser then warns you first.', 'soft small')), button('Skip this step', send('connect'))),
    el('div', { className: 'row' }, button('Cancel', send('done'), 'link')),
  ];
}

function timeLeft(s) {
  const left = Math.max(0, Math.ceil((s.invite.until - Date.now()) / 1000));
  return `New number in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}
function connect(s) {
  if (!s.invite) return el('section', { className: 'card' }, el('div', { className: 'wait', textContent: 'Getting a code…' }));
  const warns = !s.trusted && el('div', { className: 'miss' }, p('“Not private”? The certificate is missing. On your own network you can go on:'),
    el('ul', {}, el('li', { textContent: 'iPhone: Show Details, then visit this website' }), el('li', { textContent: 'Android: Advanced, then Proceed' })));
  return [ways(s), el('section', { className: 'card pair' }, code(s.invite.qr, 'Code that connects the phone'),
    el('div', { className: 'side' }, h('Scan to connect'), s.opening ? el('div', { className: 'wait', textContent: 'Your phone is opening QuotaBoo. If it doesn\'t, scan this code.' }) : p('Point the phone\'s camera at the code and tap the link.', 'soft'),
      el('div', {}, p('Or type this number in QuotaBoo on the phone:', 'soft small'), el('div', { className: 'pin', textContent: s.invite.pin }), p(timeLeft(s), 'soft small count')),
      warns, el('div', { className: 'row' }, button(s.trusted ? 'Browser says “not private”?' : 'Set up the certificate', send('prepare'), 'link'), button('Cancel', send('done'), 'link'))))];
}

function access(d, label) {
  const role = el('select', { ariaLabel: label }, el('option', { value: 'control', textContent: 'Full access' }), el('option', { value: 'view', textContent: 'Only the dashboard' }));
  role.value = d.control ? 'control' : 'view';
  role.onchange = () => send('access', { id: d.id, role: role.value })();
  return role;
}
// What the phones of another computer can do here. You can give it without adding this one over there.
function itsPhones(c) {
  const label = `What the phones of ${c.name} can do here`;
  if (!c.id) return access(c.here, label);
  const role = access(c.here || {}, label);
  role.append(el('option', { value: 'none', textContent: 'No access' }));
  role.value = c.giving || (c.here ? c.here.control ? 'control' : 'view' : 'none');
  role.disabled = Boolean(c.giving) || !c.here && !c.on;
  role.onchange = () => send(c.here && role.value !== 'none' ? 'access' : 'give', { id: c.here && role.value !== 'none' ? c.here.id : c.id, device: c.here?.id, role: role.value })();
  return role;
}
function phones(s) {
  if (!s.phones.length) {
    const main = linked(s);
    return el('section', { className: 'card' }, p(main ? `Phones connected to ${main.name} can already use this computer. You don't need to connect them here.` : 'No phone is connected yet.', 'soft'),
      el('div', { className: 'row' }, button('Connect a phone', send('connect', { to: 'home' }), main ? 'link' : 'first')));
  }
  const two = s.twins && s.twins.map(id => s.phones.find(d => d.id === id));
  const names = two?.every(Boolean) && two.map(d => d.name);
  return el('section', { className: 'card' }, s.phones.map(d => {
    const rename = button('Rename', send('rename', { id: d.id }), 'link small');
    rename.setAttribute('aria-label', `Rename ${d.name}`);
    rename.id = 'rename-' + d.id;
    return el('div', { className: 'phone' }, drawing(PHONE, 32), el('div', { className: 'grow' },
      el('div', { className: 'row device-name' }, h(d.name, 'h3'), rename),
      el('div', { className: 'state soft small' }, el('i', { className: `dot ${d.active ? 'on' : ''}` }), d.active ? d.away ? 'Connected with Tailscale' : 'Connected' : ago(d.seen))),
    access(d, `What ${d.name} can do`), button('Remove', send('remove', { id: d.id })));
  }), names && el('div', { className: 'twins' }, p(names[0] === names[1] ? `Are these two “${names[0]}” the same phone?` : `Are “${names[0]}” and “${names[1]}” the same phone?`),
    button('Yes, show it once', send('combine', { id: s.twins[0], other: s.twins[1] })), button('No', send('apart', { id: s.twins[0], other: s.twins[1] }), 'link')),
  s.step === 'done' && el('div', { className: 'row' }, button('Add another phone', send('connect', { to: 'home' }), 'link')));
}

// Other computers for the same app on the phone. This one passes on what the phone wants from them.
function others({ others: o }) {
  // One row for each computer, for both directions: what this one can do there, and what its phones can do here.
  const row = c => {
    const { here } = c;
    const rename = button('Rename', c.id ? send('call', { id: c.id }) : send('rename', { id: here.id }), 'link small');
    rename.setAttribute('aria-label', `Rename ${c.name}`);
    const remove = button('Remove', send('drop', { id: c.id, device: here?.id }));
    remove.setAttribute('aria-label', `Remove ${c.name}`);
    const [on, text] = here?.visited && !(c.id ? c.on : here.active) ? [true, 'It\'s off. Its phone is connected here directly.'] : !c.id ? [here.active, here.active ? 'Connected. Its phones can use this computer.' : ago(here.seen)] : c.gone ? [false, 'Doesn\'t allow this computer any more. Add it again.']
      : !c.on ? [false, 'Not reachable'] : [true, c.control ? 'Connected, you have full access there' : 'Connected, you only see its dashboard'];
    return el('div', { className: 'phone' }, drawing(COMPUTER, 32), el('div', { className: 'grow' }, el('div', { className: 'row device-name' }, h(c.name, 'h3'), rename),
      el('div', { className: 'state soft small' }, el('i', { className: `dot ${on ? 'on' : ''}` }), text),
      (here || !c.gone) && el('label', { className: 'row soft small its' }, 'Its phones here:', itsPhones(c)), c.note && p(c.note, 'miss small')), remove);
  };
  const found = f => {
    const add = !f.old && button('Add', send('join', { at: f.at }));
    if (add) add.setAttribute('aria-label', `Add ${f.name}`);
    return el('div', { className: 'phone' }, drawing(COMPUTER, 28), el('div', { className: 'grow' }, h(f.name || f.at, 'h3'), p(f.old ? 'Update QuotaBoo there first.' : f.known ? 'Its phones can use this computer already. Add it to use it from phones here too.' : f.at, 'soft small')), add);
  };
  const { joining: j, looking: l } = o;
  const type = button('Type an address', send('address'), 'link'), cancel = button('Cancel', send('leave'), 'link');
  const adding = j ? j.problem ? [p(j.problem, 'miss'), el('div', { className: 'row' }, button('Try again', send('join', { at: j.at })), cancel)]
    : !j.number ? [el('div', { className: 'wait', textContent: `Asking ${j.name || j.at}…` }), el('div', { className: 'row' }, cancel)]
      : [el('div', { className: 'match' }, p(`Does ${j.name} show this same number?`), el('div', { className: 'number six', textContent: `${j.number.slice(0, 3)} ${j.number.slice(3)}` }),
        j.agreed ? el('div', { className: 'wait', textContent: `Now allow it on ${j.name}.` }) : j.known ? button('Yes, the same', send('agree'), 'first')
          : [el('div', { className: 'row' }, button('Yes, both ways', send('agree', { both: true }), 'first'), button('Yes, one way', send('agree'))),
            p(`Both ways: phones connected to ${j.name} can use this computer too, with full access.`, 'soft small')], cancel)]
    : l ? [...l.found.map(found), l.busy ? el('div', { className: 'wait', textContent: 'Looking on your network…' }) : !l.found.length && p('None found. Open QuotaBoo on the other computer and turn on Phone there.', 'soft'),
      el('div', { className: 'row' }, !l.busy && button('Look again', send('find'), 'link'), type, cancel)]
      : [el('div', { className: 'row' }, button('Add a computer', send('find'), 'link'))];
  return el('section', { className: 'card' }, h('Other computers', 'h3'), !o.list.length && !j && !l && p('Use several computers in the same app on your phone.', 'soft small'), o.list.map(row), adding);
}

// Tailscale puts the computer and the phone into one private network, a tailnet, wherever they are. You turn it on here yourself.
function away({ away: a }) {
  const on = a.on || a.wanted;
  const text = a.on ? 'On. When you\'re away, connect Tailscale on your phone and open QuotaBoo there as always. Open it once at home first, so it knows the way.' : a.problem ? a.problem
    : a.moved ? 'This computer has a new Tailscale IP address, so this is off. Turn it on again to use the new one.'
      : a.wanted ? a.found ? 'Starting…' : 'Tailscale isn\'t connected on this computer. This goes on by itself once it is.'
        : a.found ? 'Use this computer from anywhere with Tailscale, also on mobile data. Only phones you allow can connect.'
          : 'To use this computer from anywhere, install Tailscale here and on your phone, and log in to the same Tailscale account on both.';
  return el('section', { className: 'card' }, el('div', { className: 'phone' }, drawing(AWAY, 28), el('div', { className: 'grow' }, h('Away from home', 'h3'), p(text, 'soft small')),
    (a.found || on) && toggle('Away from home', on, send('away', { on: !on }))),
  a.on ? el('div', { className: 'row' }, button('Connect a phone', send('connect', { to: 'away' }), 'link'))
    : !a.found && !on && el('div', { className: 'row' }, el('a', { href: 'https://tailscale.com/download', target: '_blank', rel: 'noreferrer', textContent: 'Get Tailscale' })));
}

const terminal = t => el('div', { className: 'phone' }, drawing('M3 5H21V19H3ZM7 10 10 12.5 7 15M12.5 15H16', 26), el('div', { className: 'grow' }, h(t.folder || 'Terminal', 'h3'), el('div', { className: 'soft small', textContent: t.program })),
  button('Open here', send('show', { id: t.id })), button('Close', send('close', { id: t.id })));

// It finds the right one by itself. With several networks, you can still pick another one.
function address(s) {
  const home = s.addresses.find(a => !a.away), text = `This computer's address: ${s.addresses.map(a => (a.away ? `${a.at} (Tailscale)` : a.at)).join(', ')}`;
  if (!home || s.networks.length < 2) return p(text, 'soft small');
  const pick = el('select', { ariaLabel: 'Network for your phone' }, s.networks.map(n => el('option', { value: n.ip, textContent: `${n.name} (${n.ip})` })));
  pick.value = home.at.split(':')[0];
  pick.onchange = () => send('start', { ip: pick.value })();
  return el('div', { className: 'networks' }, p(text, 'soft small'), el('label', { className: 'row soft small' }, 'Wrong network?', pick));
}

function on(s) {
  const calm = !s.waiting && s.step === 'done';
  return [
    trouble(s),
    calm ? null : steps(s),
    s.waiting ? question(s) : s.step === 'prepare' ? prepare(s) : s.step === 'connect' ? connect(s) : null,
    calm && phones(s),
    calm && others(s),
    calm && away(s),
    calm && el('section', { className: 'card' }, h('Terminals on your phone', 'h3'),
      s.terminals.no ? [p(s.terminals.no, 'soft'), s.terminals.command && command(s.terminals.command)]
        : [p('Open a chat on the phone and tap Continue here. It moves to a shared terminal, for both.', 'soft'), ...s.terminals.open.map(terminal), el('div', { className: 'row' }, button('New shared terminal…', send('terminal'), 'link'))]),
    calm && p('You can close this window. Phones stay connected while this computer is awake.', 'soft small'),
    !s.waiting && s.addresses.length > 0 && address(s),
  ];
}

let drawn = '', now;
function draw(s) {
  now = s;
  const same = JSON.stringify(s);
  if (same === drawn) {
    // The time left changes every second. Drawing everything again would take the focus from a button.
    const count = main.querySelector('.count');
    if (count && s.invite) count.textContent = timeLeft(s);
    return;
  }
  drawn = same;
  const place = () => [...document.querySelectorAll('button, select, summary, a')];
  const nameOf = e => e.id || e.getAttribute('aria-label') || e.textContent;
  const focused = document.activeElement && document.activeElement !== document.body ? nameOf(document.activeElement) : null;
  const open = main.querySelector('details')?.open;
  head.replaceChildren(...header(s));
  main.replaceChildren(...(s.on ? on(s) : off(s)).flat(2).filter(Boolean));
  if (open && main.querySelector('details')) main.querySelector('details').open = true;
  if (focused) place().find(e => nameOf(e) === focused)?.focus();
}
addEventListener('message', e => draw(e.data));
addEventListener('keydown', e => { if (e.key === 'Escape' && !e.repeat && !e.defaultPrevented) send('back')(); });
setInterval(() => { if (now) draw(now); }, 1000);
api.postMessage({ do: 'ready' });
