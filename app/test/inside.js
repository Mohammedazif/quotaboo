'use strict';
// Runs inside Electron, beside the real app, and uses it like a person would. Prints one line of JSON for each step.
// Only the system's own dialogs, the browser and the file manager are replaced, because nobody is there to answer them.
const { app, BrowserWindow, dialog, shell, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const home = process.env.HOME;
const shots = process.env.QUOTABOO_SHOTS;
const opened = [];
shell.openExternal = async url => { opened.push(url); };
shell.openPath = async f => { opened.push(f); return ''; };
shell.showItemInFolder = f => { opened.push(f); };
const folder = path.join(home, 'shared');
const target = path.join(home, 'out.tar.gz');
dialog.showOpenDialog = async () => ({ filePaths: [folder] });
const { Tray } = require('electron');
let tray = null;
const listen = Tray.prototype.on;
Tray.prototype.on = function (...a) { tray = this; return listen.apply(this, a); };
const saving = [];
dialog.showSaveDialog = async (...a) => { saving.push(a.pop().properties); return { filePath: target }; };
const failed = message => { process.stdout.write(`${JSON.stringify({ failed: message })}\n`); app.exit(1); };
dialog.showErrorBox = (title, text) => failed(`${title}: ${text}`);
setTimeout(() => failed('It took too long'), 80e3).unref();

const say = (step, value) => process.stdout.write(`${JSON.stringify({ [step]: value })}\n`);
const wait = ms => new Promise(ok => setTimeout(ok, ms));
async function until(what, look) {
  for (const end = Date.now() + 25e3; Date.now() < end; await wait(60)) { const r = await Promise.resolve().then(look).catch(() => null); if (r) return r; }
  throw new Error(`Waited too long for ${what}`);
}
const titled = t => BrowserWindow.getAllWindows().find(w => w.getTitle() === t);
const inPage = (w, code) => w.webContents.executeJavaScript(code);
const inDialogs = (w, code) => w.webContents.executeJavaScriptInIsolatedWorld(999, [{ code: `(() => { const root = globalThis.dialogs; ${code} })()` }]); // the preload's world
const press = (w, label) => until(`the button ${label}`, () => inDialogs(w, `const all = [...root.querySelectorAll('button')]; const b = all.filter(b => b.textContent.startsWith(${JSON.stringify(label)}) && !b.disabled).pop(); if (b) b.click(); return Boolean(b);`));
const shot = async (w, name) => { if (shots) { await wait(400); fs.writeFileSync(path.join(shots, `${name}.png`), (await w.webContents.capturePage()).toPNG()); } };

async function run() {
  const w = await until('the window', () => titled('QuotaBoo'));
  const errors = [];
  w.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
  await until('the dashboard', () => inPage(w, "document.querySelectorAll('.tabs button').length > 3 && /Claude/.test(document.body.innerText)"));
  await until('the window to show', () => w.isVisible());
  say('dashboard', await inPage(w, "({ tabs: [...document.querySelectorAll('.tabs button')].map(b => b.textContent.trim()), background: getComputedStyle(document.documentElement).backgroundColor !== 'rgba(0, 0, 0, 0)' })"));
  await shot(w, 'dashboard');
  // The page has nothing of Node or Electron, and can't leave.
  say('page', await inPage(w, "({ node: [typeof require, typeof process, typeof module].join(), root: document.querySelector('#quotaboo-dialogs').shadowRoot })"));
  await inPage(w, "location.href = 'https://example.com/away'; window.open('https://example.com/tab'); window.open('file:///etc/passwd'); 0");
  await wait(300);
  say('stays', { at: new URL(w.webContents.getURL()).protocol, opened: opened.splice(0), windows: BrowserWindow.getAllWindows().length });
  say('files', await Promise.all(['quotaboo://app/media/logo.svg', 'quotaboo://app/media/..%2Fextension.js', 'quotaboo://app/page/999', 'quotaboo://other/media/logo.svg'].map(async u => (await require('electron').net.fetch(u).catch(() => ({ status: 0 }))).status)));

  // A text field that checks what is typed: sharing usage with a made-up folder.
  fs.mkdirSync(folder, { recursive: true });
  const post = m => ipcMain.emit('page', { sender: w.webContents, senderFrame: w.webContents.mainFrame }, m);
  const type = text => inDialogs(w, `const f = root.querySelector('dialog input'); if (!f) return false; f.value = ${JSON.stringify(text)}; f.dispatchEvent(new Event('input')); return true;`);
  post('syncSetup');
  await until('the text field', () => type(''));
  await shot(w, 'input');
  await type('Boat laptop');
  await press(w, 'OK');
  const config = () => JSON.parse(fs.readFileSync(path.join(process.env.QUOTABOO_DATA_DIR, 'config.json'), 'utf8'));
  say('input', await until('the setting', () => config().sync && config().sync.name));
  // A question that needs an answer.
  await until('the shared folder', () => inPage(w, "document.body.innerText.length > 0"));
  await until('the first exchange', () => fs.readdirSync(folder).length);
  // It is asked once the reading with the shared folder is there.
  let next = 0;
  await until('the question', () => { if (Date.now() > next) { next = Date.now() + 1500; post('syncStop'); } return inDialogs(w, "return Boolean(root.querySelector('dialog'));"); });
  await shot(w, 'question');
  await press(w, 'Cancel');
  await until('no question', () => inDialogs(w, "return !root.querySelector('dialog');"));
  say('cancelled', Boolean(config().sync));
  post('syncStop');
  await press(w, 'Stop');
  say('confirmed', await until('the setting to go', () => !config().sync));

  // A list to choose from, and the ones after it: an export of one project.
  post('exportChats');
  await until('the list of projects', () => inDialogs(w, "const l = root.querySelector('dialog label input'); if (l && !l.checked) l.click(); return Boolean(l);"));
  await shot(w, 'list');
  await press(w, 'OK (1)');
  await until('the list of chats', () => inDialogs(w, "return /select chats/.test(root.querySelector('dialog h2')?.textContent || '');"));
  await press(w, 'OK (1)');
  await press(w, 'Short notes');
  await until('the question about files', () => inDialogs(w, "return /project files/.test(root.querySelector('dialog h2')?.textContent || '');"));
  await press(w, 'No project files');
  await until('the password', () => inDialogs(w, "return root.querySelector('dialog input')?.type === 'password';"));
  await type('short');
  const wrong = await until('the problem', () => inDialogs(w, "return root.querySelector('.problem').textContent;"));
  await type('');
  await press(w, 'OK');
  await until('the file', () => fs.existsSync(target));
  const toast = await until('the message', () => inDialogs(w, "return root.querySelector('.toast.info p:not(.busy)')?.textContent;"));
  await shot(w, 'message');
  await press(w, 'Show file');
  say('export', { wrong, toast: toast.replace(/\(.*/, '').trim(), opened: opened.splice(0).map(f => path.basename(f)) });

  // The small monitor.
  post('desktop');
  const small = await until('the monitor', () => titled('QuotaBoo monitor'));
  const text = await until('its text', () => inPage(small, "document.querySelector('main').innerText.replace(/\\s+/g, ' ')"));
  await shot(small, 'monitor');
  say('monitor', { left: /Claude 5h .*70% left/.test(text), top: small.isAlwaysOnTop() });
  await inPage(small, "document.querySelector('#close').click(); 0").catch(() => {}); // as below: it can close before it answers
  await until('the monitor to close', () => !titled('QuotaBoo monitor'));

  // A click on the tray icon opens what is left, another one closes it, and its buttons work. On macOS a click opens the menu.
  if (process.platform !== 'darwin') {
    const limits = () => titled('QuotaBoo limits');
    const click = () => { tray.emit('click', {}, { x: 0, y: 0, width: 0, height: 0 }, { x: 0, y: 0 }); };
    click();
    await until('the popup', () => limits().isVisible());
    const seen = await until('its text', () => inPage(limits(), "document.querySelector('main').innerText.replace(/\\s+/g, ' ')"));
    const fits = await inPage(limits(), "(() => { const m = document.querySelector('main'); return m.scrollHeight <= m.clientHeight && document.documentElement.scrollWidth <= innerWidth; })()");
    await shot(limits(), 'popup');
    await inPage(limits(), "document.querySelector('#privacy').click(); 0");
    await until('Privacy', () => config().privacy === true);
    await until('the pressed button', () => inPage(limits(), "document.querySelector('#privacy').getAttribute('aria-pressed') === 'true'"));
    await inPage(limits(), "document.querySelector('#privacy').click(); 0");
    await until('Privacy to end', () => !config().privacy);
    if (!limits().isVisible()) { await wait(300); click(); await until('the popup again', () => limits().isVisible()); }
    click();
    const closed = !limits().isVisible();
    // It tells a Linux desktop that it isn't a window for the taskbar. Without xprop nobody can look.
    let listed = false;
    if (process.platform === 'linux') {
      const r = require('child_process').spawnSync('xprop', ['-id', String(limits().getNativeWindowHandle().readUInt32LE(0)), '_NET_WM_WINDOW_TYPE'], { encoding: 'utf8' });
      listed = !r.error && !/TYPE_TOOLBAR/.test(r.stdout);
    }
    await wait(300);
    click();
    await until('the popup again', () => limits().isVisible());
    await inPage(limits(), "document.querySelector('#close').click(); 0");
    await until('the popup to close', () => !limits().isVisible());
    say('popup', { left: /Claude Session \(5h\) 70% left/.test(seen), fits, closed, listed });
  }

  // Phone access, from the button to a phone that is connected. The network and the certificate are made up.
  const wifi = require('../web/wifi.js');
  const pem = [path.join(home, 'phone.pem'), path.join(home, 'phone-key.pem')];
  Object.assign(wifi, { addresses: () => [{ ip: '127.0.0.1', name: 'wlan0', usual: true }], pick: async () => ({ ip: '127.0.0.1' }), tailscale: () => null, paths: () => ({ cert: pem[0], key: pem[1], away: { cert: pem[0], key: pem[1] } }), prepare() { throw Object.assign(new Error('missing'), { missing: 'mkcert' }); } });
  await until('the Phone button', () => inPage(w, "(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Phone'); if (b) b.click(); return Boolean(b); })()"));
  // It lies over the dashboard, in the same window.
  const over = () => w.contentView.children.find(v => v.webContents && v.webContents !== w.webContents);
  const phone = { get webContents() { return over().webContents; } };
  await until('the phone page', over);
  const windows = BrowserWindow.getAllWindows().filter(b => b.isVisible()).length;
  const phoneErrors = [];
  phone.webContents.on('console-message', e => { if (e.level === 'error') phoneErrors.push(e.message); });
  const phoneText = what => until(`"${what}" on the phone page`, () => inPage(phone, `document.querySelector('main').innerText.includes(${JSON.stringify(what)})`))
    .catch(async e => { throw new Error(`${e.message}. It says: ${await inPage(phone, "document.querySelector('main').innerText")}`); });
  const tap = label => until(`the button ${label}`, () => inPage(phone, `(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(label)}); if (b) b.click(); return Boolean(b); })()`));
  const wide = [];
  const phoneShot = async name => { if (await inPage(phone, 'document.documentElement.scrollWidth > innerWidth')) wide.push(name); await shot(phone, name); };
  await phoneText('Use QuotaBoo on your phone');
  await phoneShot('phone-off');
  const full = () => { const [a, b] = [over().getBounds(), w.contentView.getBounds()]; return a.x === 0 && a.y === 0 && a.width === b.width && a.height === b.height; };
  const fits = [full()];
  const size = w.getSize();
  w.setSize(700, 640);
  await until('the new size', () => w.getSize()[0] === 700);
  fits.push(await until('the page to fit', full));
  await phoneShot('phone-narrow');
  w.setSize(...size);
  await tap('Turn on');
  await phoneText('One program is missing');
  await phoneShot('phone-missing');
  const { execFileSync } = require('child_process');
  wifi.prepare = () => {
    if (!fs.existsSync(pem[0])) {
      fs.writeFileSync(path.join(home, 'phone.cnf'), '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=Test\n[ext]\nsubjectAltName=IP:127.0.0.1\n');
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-config', path.join(home, 'phone.cnf'), '-keyout', pem[1], '-out', pem[0]], { stdio: 'pipe' });
    }
    const x = new (require('crypto').X509Certificate)(fs.readFileSync(pem[0]));
    return { bytes: x.raw, fingerprint: x.fingerprint256, name: 'Test' };
  };
  await tap('Try again');
  await phoneText('Connect your phone');
  await phoneShot('phone-setup');
  const nextShown = await inPage(phone, "[...document.querySelectorAll('button')].some(b => b.textContent === 'Next')");
  await tap('Skip this step');
  await phoneText('Scan to connect');
  await phoneShot('phone-code');
  const time = () => inPage(phone, "document.querySelector('.count').textContent"), before = await time();
  await until('the time left to go on', async () => await time() !== before);
  const pin = (await inPage(phone, "document.querySelector('.pin').textContent")).replace(' ', '');
  let cookie = '';
  const call = (route, body = {}) => new Promise((ok, no) => {
    const origin = `https://127.0.0.1:${process.env.QUOTABOO_PHONE_PORT}`;
    require('https').request(`${origin}/api/${route}`, { method: 'POST', ca: fs.readFileSync(pem[0]), agent: false, headers: { origin, cookie, 'content-type': 'application/json', 'x-quotaboo': '1' } }, res => {
      let t = '';
      res.on('data', d => { t += d; }).on('end', () => { if (res.headers['set-cookie']) cookie = res.headers['set-cookie'][0].split(';')[0]; ok(JSON.parse(t)); });
    }).on('error', no).end(JSON.stringify(body));
  });
  const { waiting } = await call('pair', { code: pin });
  await phoneText(waiting);
  await phoneShot('phone-question');
  await until('the button for full access', () => inPage(phone, "(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Allow full access')); if (b) b.click(); return Boolean(b); })()"));
  await phoneText('Connected');
  await phoneShot('phone-connected');
  const seenThere = await call('state');
  const chat = await call('chat', { tool: 'claude', id: '0f5c1a52-7d11-4c3e-9b7a-5a1d3c9e2b10' }); // read by a helper, which must not be a second app
  // From anywhere, with a made-up Tailscale as this computer's second address. macOS has only one.
  await phoneText('install Tailscale here and on your phone');
  if (process.platform !== 'darwin') {
    wifi.tailscale = () => ({ name: 'tailscale0', ip: '127.0.0.2' });
    const flip = () => until('the switch', () => inPage(phone, "(() => { const b = document.querySelector('main .switch'); if (b) b.click(); return Boolean(b); })()"));
    await flip();
    await phoneText('Open it once at home first'); // the connected phone needs no code
    await phoneShot('phone-away');
    await tap('Connect a phone'); // another one
    await phoneText('First connect the phone in the Tailscale app');
    await phoneShot('phone-anywhere');
    await tap('On this network');
    await until('the code for this network', () => inPage(phone, "!document.querySelector('main').innerText.includes('First connect the phone')"));
    await tap('Cancel');
    await phoneText('Open it once at home first');
    await flip();
    await phoneText('Use this computer from anywhere');
  }
  // A second computer for the same phone, here in the same program on another port. It isn't found, so its address is typed.
  await tap('Add a computer');
  await phoneText('None found');
  const there = Number(process.env.QUOTABOO_PHONE_PORT) + 7, saved = {};
  const second = require('../phone.js').create({ port: there, wifi: { ...wifi, tailscale: () => null }, findBin: () => null, projects: () => [], store: { get: k => saved[k], set: (k, v) => { saved[k] = v; } },
    createRemote: () => ({ locked: () => false, state: async () => ({ host: 'Office', tools: [], sessions: [], alerts: [] }), action: async () => ({}) }) });
  second.act({ do: 'start' });
  await until('the second computer', () => second.state().on);
  await tap('Type an address');
  await until('the empty field for the address', () => inDialogs(phone, `const i = root.querySelector('dialog[open] input'); if (!i || i.value !== '') return false; i.value = '127.0.0.1:${there}'; i.dispatchEvent(new Event('input', { bubbles: true })); return true;`));
  await press(phone, 'OK');
  const number = await until('the question there', () => second.state().question?.number);
  await phoneText(`${number.slice(0, 3)} ${number.slice(3)}`);
  await phoneShot('phone-computer');
  await phoneText('Both ways: phones connected to');
  await tap('Yes, both ways');
  await phoneText('Now allow it on');
  second.act({ do: 'view', id: second.state().waiting });
  await phoneText('Connected, you only see its dashboard');
  await phoneText('has to allow this one full access first');
  await phoneShot('phone-computers');
  const passed = (await call('state')).computers.map(c => c.on);
  second.stop();
  // A question shows on the page in front. Escape there takes it away in both places.
  const asks = x => inDialogs(x, "return root.querySelectorAll('dialog[open]').length;");
  post('exportChats');
  await until('a question over the phone page', async () => await asks(phone) === 1 && await asks(w) === 1);
  for (const type of ['keyDown', 'keyUp']) phone.webContents.sendInputEvent({ type, keyCode: 'Escape' });
  await until('the question to go', async () => await asks(phone) === 0 && await asks(w) === 0);
  const stayed = Boolean(over()); // that Escape was for the question, not for the page
  // The window closes like any other. The phone stays connected, and the page is still there afterwards.
  w.close();
  await until('the window to close', () => !w.isVisible());
  const alive = (await call('state')).control;
  w.show();
  await phoneText('Connected');
  await tap('Remove');
  await phoneText('Scan to connect');
  await tap('Cancel'); // also without any phone
  await phoneText('No phone is connected yet');
  await phoneText('Other computers');
  await phoneShot('phone-none');
  await tap('Connect a phone');
  await phoneText('Scan to connect');
  const gone = (await call('state')).error;
  await inPage(phone, "document.querySelector('header .switch').click()");
  await phoneText('Use QuotaBoo on your phone');
  await tap('‹');
  await until('the dashboard again', () => !over());
  say('phone', { left: seenThere.tools?.find(t => t.id === 'claude')?.limits[0].percent, control: seenThere.control, chat: chat.turns?.[0], alive, stayed, next: nextShown, passed, windows, fits, gone: Boolean(gone), wide, errors: phoneErrors });

  // A chat that carries on in another one: the notes are shown first, and then a terminal opens.
  if (process.platform === 'linux') {
    post({ continueChat: '0f5c1a52-7d11-4c3e-9b7a-5a1d3c9e2b10' });
    await press(w, 'Claude');
    await press(w, 'Default model');
    const review = await until('the notes', () => titled('Review handoff'));
    await until('their text', () => inPage(review, "/Paint the boat/.test(document.querySelector('textarea').value)"));
    await shot(review, 'review');
    await inPage(review, "document.querySelector('#send').click(); 0").catch(() => {}); // the window can close before it answers
    const line = await until('the terminal', () => fs.readFileSync(path.join(home, 'opened'), 'utf8'));
    await until('the notes to close', () => !titled('Review handoff'));
    say('continued', [/claude/.test(line), /handoffs/.test(line)]);
  }

  // One Escape takes away one question, the one on top.
  const open = () => inDialogs(w, "return root.querySelectorAll('dialog[open]').length;");
  const escape = () => { for (const type of ['keyDown', 'keyUp']) w.webContents.sendInputEvent({ type, keyCode: 'Escape' }); };
  const ask = async () => { const n = await open(); post('exportChats'); await until('a question', async () => await open() > n); };
  const left = [];
  await ask();
  await ask();
  for (let n = 2; n--;) { escape(); await until('a question to go', async () => await open() <= n); await wait(150); left.push(await open()); }
  say('escape', left);

  // A setting that can't be saved says so.
  const blocked = path.join(process.env.QUOTABOO_DATA_DIR, `config.json.${process.pid}.tmp`);
  fs.mkdirSync(blocked);
  post({ set: 'warnAt', value: 71 });
  say('not saved', await until('the problem', () => inDialogs(w, "return [...root.querySelectorAll('.toast.error p')].some(p => /couldn't save this setting/.test(p.textContent));")));
  fs.rmdirSync(blocked);

  // Privacy takes away what shows names and texts: lists, and notes in a window of their own.
  let notes = false;
  if (process.platform === 'linux') { await press(w, 'Show notes'); notes = await until('the notes', () => BrowserWindow.getAllWindows().some(b => /\.md$/.test(b.getTitle()))); }
  await ask();
  post({ set: 'privacy', value: true });
  await until('the list to close', async () => await open() === 0);
  say('privacy', { notes, windows: BrowserWindow.getAllWindows().filter(b => b.getTitle() !== 'QuotaBoo limits').length });
  post({ set: 'privacy', value: false });
  await until('Privacy to end', () => !config().privacy);

  // Every tab fits a narrow window too, and the page comes back when its process dies.
  const misfits = [];
  for (const width of [1100, 700, 380]) {
    w.setContentSize(width, 800);
    await wait(150);
    for (let i = 0; i < await inPage(w, "document.querySelectorAll('.tabs button').length"); i++) {
      const [tab, wide, broken] = await inPage(w, `(async () => { const b = document.querySelectorAll('.tabs button')[${i}]; b.click(); await new Promise(ok => setTimeout(ok, 60)); const d = document.documentElement; return [b.textContent, d.scrollWidth - d.clientWidth, /undefined|NaN|\\[object/.test(document.querySelector('#app').innerText)]; })()`);
      if (wide > 0 || broken) misfits.push([tab, width, wide, broken]);
    }
  }
  say('tabs', misfits);
  // No card is stretched to the height of the one beside it, which would leave it half empty. The two at the top of the Overview
  // are about equally high, and Buddy stays at the top of his.
  w.setContentSize(1100, 800);
  await wait(150);
  say('empty', await inPage(w, `(async () => {
    const out = [];
    for (const b of document.querySelectorAll('.tabs button')) {
      b.click();
      await new Promise(ok => setTimeout(ok, 60));
      for (const c of document.querySelectorAll('.card')) {
        const free = Math.round(c.getBoundingClientRect().bottom - Math.max(...[...c.children].map(k => k.getBoundingClientRect().bottom)));
        const top = Math.round(Math.min(...[...c.children].map(k => k.getBoundingClientRect().top)) - c.getBoundingClientRect().top);
        if (free > (c.closest('.lookout') ? 150 : 40) || c.classList.contains('hero') && top > 40) out.push([b.textContent, c.querySelector('h2')?.textContent, free, top]);
      }
    }
    return out;
  })()`));
  const back = Promise.all(['render-process-gone', 'did-finish-load'].map(e => new Promise(ok => w.webContents.once(e, ok))));
  process.kill(w.webContents.getOSProcessId(), 'SIGKILL');
  await back;
  say('after a crash', await until('the dashboard again', () => inPage(w, "document.querySelectorAll('.tabs button').length > 3")));

  // Closing the window keeps the app, and starting it again brings the window back.
  w.close();
  await until('the window to hide', () => !w.isVisible());
  app.emit('second-instance');
  say('comes back', await until('the window', () => w.isVisible()));
  say('saving', saving);
  say('errors', errors.filter(e => !/example\.com|Not allowed to load local resource/.test(e)));
  say('done', true);
  app.quit();
}
require('../main.js');
app.whenReady().then(run).catch(e => failed(e.stack));
