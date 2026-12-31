'use strict';
// QuotaBoo in its own window. The dashboard, readings, alerts and backups are the extension's own files, started here with
// vscode.js in place of VS Code. This file adds what only an app has: windows, dialogs, the tray icon and the menu.
const { app, BrowserWindow, Menu, Notification, Tray, WebContentsView, clipboard, dialog, ipcMain, nativeImage, nativeTheme, net, protocol, screen, session, shell } = require('electron');
const { EventEmitter } = require('events');
const { execFile, spawn } = require('child_process');
const { pathToFileURL } = require('url');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { create, ORIGIN } = require('./vscode.js');

const CORE = app.isPackaged ? path.join(process.resourcesPath, 'quotaboo') : path.join(__dirname, '..');
const { WIN, MAC, findBin, newFolders, openTerminal } = require(path.join(CORE, 'platform.js'));
const { reading } = require(path.join(CORE, 'desktop.js'));
const card = require('./card.js');
const gauge = require('./gauge.js');
const withComputer = require('./startup.js').startup({ app });
const phoneAccess = require('./phone.js');
const place = require('./place.js');
const DATA_DIR = process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo'); // the extension's too
const QUIET = Boolean(process.env.QUOTABOO_SILENT); // for tests

if (process.env.QUOTABOO_APP_DIR) app.setPath('userData', process.env.QUOTABOO_APP_DIR);
if (WIN) app.setAppUserModelId('io.github.mohammedazif.quotaboo');
protocol.registerSchemesAsPrivileged([{ scheme: 'quotaboo', privileges: { standard: true, secure: true } }]);

const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const kept = path.join(app.getPath('userData'), 'state.json');
const state = readJson(kept) || {};
function remember(key, value) {
  state[key] = value;
  try { fs.mkdirSync(path.dirname(kept), { recursive: true }); fs.writeFileSync(kept, JSON.stringify(state), { mode: 0o600 }); } catch { /* asked again next time */ }
}

// ---- What the app was started with

// An AppImage adds its own folders to these, and the programs of the system must not load anything from there.
function leaveAppImage() {
  const dir = process.env.APPDIR;
  if (!dir) return;
  delete process.env.ARGV0; // zsh would give it to every program as its name
  for (const name of ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR']) {
    if (!process.env[name]) continue;
    const rest = process.env[name].split(':').filter(p => p && !p.startsWith(dir) && !p.startsWith('./'));
    if (rest.length) process.env[name] = rest.join(':'); else delete process.env[name];
  }
}
// Started from a menu, a program doesn't know what your shell sets: the folders where Node and the AIs often are, and where
// an AI keeps its files if you moved them.
const MOVED = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GROK_HOME'];
function shellPath() {
  if (WIN || process.env.TERM) return Promise.resolve();
  const mark = '__quotaboo__';
  return new Promise(done => {
    execFile(process.env.SHELL || '/bin/sh', ['-ilc', `printf '${mark}%s' "$PATH" ${MOVED.map(k => `"$${k}"`).join(' ')} ''`], { timeout: 4000, killSignal: 'SIGKILL' }, (err, out) => { // a shell with a prompt ignores a polite end
      const own = (process.env.PATH || '').split(':');
      const [, all = '', ...moved] = String(out).split(mark);
      MOVED.forEach((k, i) => { if (!process.env[k] && path.isAbsolute(moved[i] || '')) process.env[k] = moved[i]; });
      const more = all.split(':').filter(p => p.startsWith('/') && !own.includes(p));
      process.env.PATH = [...own, ...more].filter(Boolean).join(':');
      done();
    }).stdin.end();
  });
}

// ---- Windows

let quitting = false;
let waits = false; // it was started with the computer, so the window stays away until you open it
let mainPage = null;
let tray = null;
let small = null;
const pages = new Map(); // id of its webContents -> { html, page }
const icon = nativeImage.createFromPath(path.join(CORE, 'media', 'logo.png'));

// main: the dashboard. asks: this page can show the questions.
const preferences = about => ({ preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, additionalArguments: [`--quotaboo-page=${encodeURIComponent(JSON.stringify(about))}`] });
// The pages are the app's own. Links open in the browser, and nothing else is ever loaded in them.
function stayInside(web) {
  const outside = url => { if (/^https:\/\//.test(url)) shell.openExternal(url); };
  web.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' }; });
  web.on('will-navigate', (e, url) => { e.preventDefault(); outside(url); });
  web.on('will-attach-webview', e => e.preventDefault());
}
// type: of the page in it. kind: of the window itself, for the desktop.
function newWindow({ type, title, main, kind, ...options }) {
  const win = new BrowserWindow({ title, icon, show: false, autoHideMenuBar: true, ...options, ...(kind ? { type: kind } : {}), webPreferences: preferences({ type, main: Boolean(main), asks: Boolean(main) }) });
  stayInside(win.webContents);
  win.on('page-title-updated', e => e.preventDefault()); // a window keeps the title it was given
  return win;
}

// Where a window was, if that place is still on a screen.
function placeOf(key, usual) {
  const b = state[key];
  const at = b && screen.getAllDisplays().some(({ workArea: a }) => b.x < a.x + a.width - 60 && b.x + b.width > a.x + 60 && b.y >= a.y - 10 && b.y < a.y + a.height - 60);
  return at ? b : { ...usual, ...(b ? { width: b.width, height: b.height } : {}) };
}

function newPage({ type, title, main, size = { width: 900, height: 760 } }) {
  const page = new EventEmitter();
  const win = newWindow({ type, title, main, minWidth: 360, minHeight: 320, ...(main ? placeOf('window', { width: 1100, height: 820 }) : { ...size, ...(mainPage && mainPage.win.isVisible() ? { parent: mainPage.win } : {}) }) });
  const { id } = win.webContents;
  const send = (what, m) => { if (!win.isDestroyed()) win.webContents.send(what, m); };
  Object.assign(page, {
    win, send: m => send('page', m), tell: send,
    title: t => { if (!win.isDestroyed()) win.setTitle(t); },
    show() { if (win.isDestroyed()) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); },
    close() { if (!win.isDestroyed()) win.destroy(); },
    load(html) { pages.set(id, { page, html }); win.loadURL(`${ORIGIN}/page/${id}`).catch(() => {}); },
  });
  win.once('ready-to-show', () => { if (!(main && waits)) win.show(); if (main) waits = false; });
  win.on('closed', () => { pages.delete(id); page.emit('closed'); });
  if (!main) return page;
  mainPage = page;
  let timer;
  const place = () => { clearTimeout(timer); timer = setTimeout(() => { if (!win.isDestroyed() && !win.isMinimized() && !win.isMaximized()) remember('window', win.getBounds()); }, 500); };
  win.on('resize', place).on('move', place);
  win.on('close', e => {
    if (quitting) return;
    e.preventDefault(); // readings and alerts go on
    // macOS would keep an empty screen for a full one that is hidden.
    if (MAC && win.isFullScreen()) win.once('leave-full-screen', () => win.hide()).setFullScreen(false); else win.hide();
    if (!state.closeTold && !QUIET) { remember('closeTold', true); new Notification({ title: 'QuotaBoo is still running', body: 'It keeps reading your usage. Open or quit it with its icon in the tray.', icon }).show(); }
  });
  let died = 0;
  win.webContents.on('render-process-gone', () => {
    if (quitting) return;
    ready = false;
    const again = Date.now() - died < 10e3 ? 5000 : 0; // not without a pause, if it can't stay open
    died = Date.now();
    setTimeout(() => { if (!quitting && !win.isDestroyed()) page.load(pages.get(id).html); }, again);
  });
  return page;
}

ipcMain.on('page', (e, m) => { const p = pages.get(e.sender.id); if (p && e.senderFrame === e.sender.mainFrame) p.page.emit('message', m); });

function serve(request) {
  const url = new URL(request.url);
  const [, what, name = ''] = url.pathname.split('/').map(decodeURIComponent);
  const html = text => new Response(text, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const refuse = () => new Response('', { status: 404 });
  if (url.host !== 'app' || request.method !== 'GET') return refuse();
  if (what === 'page' && pages.has(Number(name))) return html(pages.get(Number(name)).html);
  if (what === 'media' && /^[\w-]+\.(js|css|png|svg)$/.test(name)) return net.fetch(pathToFileURL(path.join(CORE, 'media', name)).href);
  return refuse();
}

// ---- Questions, shown in the main window by preload.js. The phone's page lies over the dashboard there, so both show them.

let ready = false; // the dashboard can show them
let last = 0;
const asked = new Map(); // id -> { q, on }
const notices = new Set();
const texts = new Set(); // windows with notes
const askers = () => [ready && mainPage, phonePage?.ready && phonePage].filter(Boolean);
const tellAll = (what, m) => { for (const p of askers()) p.tell(what, m); };
ipcMain.on('dialogs-ready', e => {
  const page = pages.get(e.sender.id)?.page;
  if (!page || (page !== mainPage && page !== phonePage)) return;
  if (page === mainPage) ready = true; else page.ready = true;
  for (const [id, { q }] of asked) page.tell('ask', { id, ...q });
});
ipcMain.handle('answer', (e, { id, event, value }) => {
  const a = askers().includes(pages.get(e.sender.id)?.page) && asked.get(id);
  return a ? a.on(event, value) : null;
});

function put(q, on) {
  const id = ++last;
  asked.set(id, { q, on });
  const seen = mainPage && mainPage.win.isVisible() && !mainPage.win.isMinimized();
  if (mainPage && !seen) {
    // Something you started comes to the front. Other news waits in the window, and the system says so.
    if (q.modal || q.kind === 'pick' || q.kind === 'input') mainPage.show();
    else if (q.kind === 'message' && !QUIET) {
      const n = new Notification({ title: 'QuotaBoo', body: isPrivate() ? 'There is a message for you. Open QuotaBoo to read it.' : q.text, icon });
      notices.add(n); // without this it could be cleaned up before you click it
      n.on('click', () => { notices.delete(n); mainPage.show(); }).on('close', () => notices.delete(n));
      n.show();
    }
  }
  tellAll('ask', { id, ...q });
  return { close() { if (asked.delete(id)) tellAll('end', id); }, update(now) { const a = asked.get(id); if (!a) return; Object.assign(a.q, now); tellAll('update', { id, ...now }); } };
}
const ask = (q, check = () => null) => new Promise(done => {
  const open = put(q, async (event, value) => {
    if (event === 'hide') { open.close(); done(undefined); return null; }
    const problem = q.kind === 'input' ? await check(String(value)) : null;
    if (event === 'accept' && !problem) { open.close(); done(value); }
    return problem;
  });
});

// ---- The small monitor: what is left, always on top. It shows names of AIs, percentages and times only.

const isPrivate = () => (readJson(path.join(DATA_DIR, 'config.json')) || {}).privacy === true;
const left = () => ({ ...reading(readJson(path.join(DATA_DIR, 'latest-3.json')), Date.now(), isPrivate()), privacy: isPrivate() });
const zoom = () => (mainPage ? mainPage.win.webContents.getZoomFactor() : 1); // all pages of the app share it

// A small window without a frame that shows card.js and keeps it up to date.
function cardWindow(options, popup, on) {
  let now = left();
  // With many accounts it would be higher than the screen. Then it is as high as fits, and scrolls.
  const room = () => Math.min(...screen.getAllDisplays().map(d => d.workArea.height)) - 16;
  const size = () => ({ width: Math.round((popup ? 320 : 250) * zoom()), height: Math.min(room(), Math.round(card.height(now, { popup }) * zoom())) });
  const win = newWindow({ ...options, ...size(), frame: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
    ...(WIN || MAC ? {} : { kind: 'toolbar' }) }); // Cinnamon lists a normal window, whatever skipTaskbar says
  const { id } = win.webContents;
  const page = new EventEmitter();
  pages.set(id, { page, html: card.html(ORIGIN, { popup }) });
  const update = () => { if (win.isDestroyed()) return; now = left(); const { width, height } = size(); if (win.getContentSize().join() !== [width, height].join()) win.setContentSize(width, height); win.webContents.send('page', now); };
  page.on('message', m => { if (m === 'ready') update(); else on(m); });
  win.refresh = update;
  const timer = setInterval(update, 5000);
  win.on('closed', () => { clearInterval(timer); pages.delete(id); });
  win.loadURL(`${ORIGIN}/page/${id}`).catch(() => {});
  return win;
}

function monitor() {
  if (small) { small.show(); return; }
  const { workArea: a } = screen.getPrimaryDisplay();
  const win = small = cardWindow({ type: 'quotaboo.small', title: 'QuotaBoo monitor', ...placeOf('small', { x: a.x + a.width - 270, y: a.y + 20 }) }, false, m => { if (m === 'close') win.close(); });
  win.on('close', () => remember('small', win.getBounds()));
  win.on('closed', () => { small = null; });
  win.once('ready-to-show', () => win.showInactive());
  win.setAlwaysOnTop(true, 'floating');
}

// The popup of the tray icon. It stays loaded, so it opens at once the next time.
let popup = null;
let lost = 0; // when it closed because something else was clicked
function togglePopup() {
  if (popup && popup.isVisible()) { popup.hide(); return; }
  if (Date.now() - lost < 250) return; // that same click on the icon has closed it
  const show = () => {
    popup.refresh();
    const point = screen.getCursorScreenPoint(); // Linux doesn't say where the icon is
    const [width, height] = popup.getContentSize();
    popup.setBounds(place({ point, size: { width, height }, display: screen.getDisplayNearestPoint(point) }));
    popup.show();
    popup.focus();
  };
  if (popup) { show(); return; }
  popup = cardWindow({ type: 'quotaboo.popup', title: 'QuotaBoo limits' }, true, m => {
    if (m === 'close' || m === 'open') popup.hide();
    if (m === 'open') open();
    if (m === 'refresh' || m === 'privacy') Promise.resolve(command(m)()).then(() => { if (popup) popup.refresh(); });
  });
  popup.on('blur', () => { lost = Date.now(); popup.hide(); });
  popup.on('closed', () => { popup = null; });
  popup.once('ready-to-show', show);
}

// ---- Phone access, see phone.js

let phonePage = null;
const sharedTerminals = require(path.join(CORE, 'shared-terminals.js'));
// Programs that come with the app. One that is started from its source has none, and uses the installed ones.
const own = name => { const f = path.join(process.resourcesPath, 'tools', WIN ? `${name}.exe` : name); return fs.existsSync(f) ? f : undefined; };
if (WIN && own('psmux')) sharedTerminals.bringPsmux(own('psmux')).catch(e => console.error(e));
const phone = phoneAccess.create({
  ask,
  createRemote: options => require(path.join(CORE, 'remote.js')).createRemote({ ...options,
    save: (key, value) => mainPage.emit('message', { set: key, value }) }), // like the dashboard's own switch, so it shows there at once
  projects: () => {
    const used = ((readJson(path.join(DATA_DIR, 'latest-3.json')) || {}).folders || []).map(f => f.path)
      .filter(f => typeof f === 'string' && path.isAbsolute(f) && path.resolve(f) !== path.resolve(os.tmpdir()) && fs.existsSync(f));
    return [...new Set([...used.slice(0, 12), os.homedir()])];
  },
  ...(process.env.QUOTABOO_PHONE_PORT ? { port: Number(process.env.QUOTABOO_PHONE_PORT) } : {}), // for tests
  shared: sharedTerminals.terminals({ projects: [] }),
  refresh: () => { if (WIN) newFolders(); },
  mkcert: () => own('mkcert') || findBin('mkcert'),
  show: session => openTerminal(os.homedir(), sharedTerminals.attach(sharedTerminals.findTmux(), session), e => vscode.window.showErrorMessage(`QuotaBoo: ${e.message}`)),
  findBin, store: { get: k => state[k], set: remember },
  changed() { if (phonePage) phonePage.send(phone.state()); status(); },
  alerts: at => {
    const notices = require(path.join(CORE, 'notifications.js'));
    return notices.since(at).map(e => notices.present(e));
  },
  asked: () => phoneWindow(), // it comes to the front with the question
});
function setStartup(on) {
  try { withComputer.set(on === true); } catch (e) { vscode.window.showErrorMessage(`QuotaBoo couldn't change this: ${e.message}`); }
  status();
}
// Its page lies over the dashboard, in the same window. The dashboard stays as it was underneath.
function phoneWindow() {
  if (!mainPage) { Promise.resolve(command('open')()).then(() => { if (mainPage) phoneWindow(); }); return; }
  mainPage.show();
  if (phonePage) { phonePage.view.webContents.focus(); return; }
  const { win } = mainPage;
  const view = new WebContentsView({ webPreferences: preferences({ type: 'quotaboo.phone', main: false, asks: true }) });
  const web = view.webContents;
  const { id } = web;
  stayInside(web);
  const page = phonePage = new EventEmitter();
  const tell = (what, m) => { if (!web.isDestroyed()) web.send(what, m); };
  const fit = () => { const { width, height } = win.contentView.getBounds(); view.setBounds({ x: 0, y: 0, width, height }); };
  const watch = () => phone.watch(phonePage === page && win.isVisible()); // codes are only made while somebody can see them
  const close = () => {
    if (phonePage !== page) return;
    phonePage = null;
    pages.delete(id);
    watch();
    win.off('show', watch).off('hide', watch);
    win.contentView.off('bounds-changed', fit);
    win.contentView.removeChildView(view);
    win.webContents.focus();
    web.close();
  };
  Object.assign(page, { view, ready: false, tell, send: m => tell('page', m) });
  page.on('message', m => {
    if (!m) return;
    if (m.do === 'ready') { watch(); page.send(phone.state()); }
    else if (m.do === 'back') close();
    else if (m.do === 'copy') clipboard.writeText(String(m.text));
    else if (m.do === 'terminal') command('sharedTerminal')();
    else phone.act(m);
  });
  web.on('render-process-gone', () => { if (!quitting) close(); });
  win.on('show', watch).on('hide', watch);
  win.contentView.on('bounds-changed', fit);
  view.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1f1f1f' : '#ffffff');
  fit();
  win.contentView.addChildView(view);
  web.focus();
  pages.set(id, { page, html: phoneAccess.html(ORIGIN) });
  web.loadURL(`${ORIGIN}/page/${id}`).catch(() => {});
}

// ---- Tray and menu

let vscode;
const command = id => () => vscode.commands.executeCommand(`quotaboo.${id}`);
const open = () => { if (mainPage) mainPage.show(); else command('open')(); };
const quit = () => { quitting = true; app.quit(); };

let told = '';
function status() {
  if (!tray) return;
  const now = { ...left(), phone: phone.on() ? `Phone access is on${phone.phones() ? ` (${phone.phones()})` : ''}` : 'Use on your phone…' };
  if (told === JSON.stringify(now)) return; // a menu that is open would flicker
  told = JSON.stringify(now);
  tray.setToolTip(gauge.tooltip(now.cards, now.cards.length ? now.updated : '', { markup: /X-Cinnamon/i.test(process.env.XDG_CURRENT_DESKTOP || '') })); // what is left, like the menu
  const picture = l => { const all = nativeImage.createEmpty(); for (const scaleFactor of [1, 2]) { const n = 16 * scaleFactor; all.addRepresentation({ scaleFactor, width: n, height: n, buffer: gauge.pixels(l, n) }); } return all; };
  tray.setContextMenu(Menu.buildFromTemplate([
    ...now.cards.flatMap(c => (c.limits.length ? c.limits.map(l => ({ label: `${c.name} ${l.short}: ${l.level === 'urgent' ? 'Critical · ' : l.level ? 'Low · ' : ''}${l.left}% left`, icon: picture(l), click: open })) : [{ label: `${c.name}: ${c.out ? 'signed out' : 'no reading'}`, enabled: false }])),
    { label: now.updated, enabled: false },
    { type: 'separator' },
    { label: 'Open QuotaBoo', click: open },
    { label: 'Show limits', visible: MAC, click: togglePopup },
    { label: 'Small monitor', click: monitor },
    { label: now.phone, click: phoneWindow },
    { label: 'Refresh', click: command('refresh') },
    { label: 'Privacy mode', type: 'checkbox', checked: isPrivate(), click: command('privacy') },
    { type: 'separator' },
    { label: 'Quit', click: quit },
  ]));
}
function makeTray() {
  try {
    const width = MAC ? 18 : WIN ? 16 : 22;
    const image = nativeImage.createEmpty(); // sharp on screens with more pixels too
    for (const scaleFactor of [1, 1.25, 1.5, 2, 3]) { const size = Math.round(width * scaleFactor); image.addRepresentation({ scaleFactor, width: size, height: size, buffer: icon.resize({ width: size, height: size, quality: 'best' }).toPNG() }); }
    tray = new Tray(image);
    tray.on('click', () => { if (!MAC) togglePopup(); }); // on macOS a click opens the menu
    status();
  } catch { tray = null; }
}
function makeMenu() {
  const item = (label, id, accelerator) => ({ label, accelerator, click: command(id) });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'QuotaBoo', submenu: [item('Refresh', 'refresh', 'CmdOrCtrl+R'), item('Search Chats', 'searchChats'), item('Continue a Chat…', 'continueChat'), { type: 'separator' },
      item('Export Chats or Project…', 'export'), item('Import…', 'import'), item('Export CSV…', 'exportCsv'), item('Back Up Now', 'backup'), { type: 'separator' },
      item('Open Shared Terminal', 'sharedTerminal'),
      { label: 'Use on Your Phone…', click: phoneWindow }, { label: 'Small Monitor', click: monitor }, item('Toggle Privacy Mode', 'privacy'), item('Set Up', 'setup'), item('Settings', 'settings', 'CmdOrCtrl+,'), { type: 'separator' },
      ...(MAC ? [{ role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }] : []),
      { label: 'Close Window', accelerator: 'CmdOrCtrl+W', role: 'close' }, { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: quit }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    ...(MAC ? [{ role: 'windowMenu' }] : []),
  ]));
}

// ---- What vscode.js asks for

const SAVING = ['createDirectory', 'showOverwriteConfirmation']; // Linux doesn't ask by itself before it replaces a file
const parent = () => (mainPage && mainPage.win.isVisible() ? [mainPage.win] : []);
const host = {
  home: os.homedir(), page: newPage, ask, list: put, monitor, status, phone: phoneWindow, startup: { get: () => withComputer.get(), set: setStartup },
  progress(text) { const p = put({ kind: 'progress', text }, () => null); return () => p.close(); },
  focused: () => Boolean(mainPage && mainPage.win.isFocused()),
  copy: t => clipboard.writeText(t),
  terminal: (cwd, line) => openTerminal(cwd, line, e => vscode.window.showErrorMessage(`QuotaBoo: ${e.message}`)),
  reveal: f => shell.showItemInFolder(f),
  restart() {
    quitting = true;
    for (const k of [...passed.keys()]) unpass(k); // the new one starts with what this one started with
    app.relaunch({ args: process.argv.slice(1), ...(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE } : {}) });
    app.quit();
  },
  // Privacy was turned on: notes and lists that are open show names and texts of chats.
  hideNames() {
    for (const page of [...texts]) page.close();
    for (const { q, on } of [...asked.values()]) if (q.kind === 'pick' || q.kind === 'input') on('hide');
  },
  openFile: async o => (await dialog.showOpenDialog(...parent(), o)).filePaths,
  saveFile: async o => (await dialog.showSaveDialog(...parent(), { ...o, properties: SAVING })).filePath,
  // In VS Code if it is there, otherwise in the file manager.
  openFolder(folder) {
    const code = findBin('code');
    const [bin, args] = MAC && fs.existsSync('/Applications/Visual Studio Code.app') ? ['/usr/bin/open', ['-a', 'Visual Studio Code', folder]]
      : WIN && code ? [path.join(path.dirname(code), '..', 'Code.exe'), ['-n', folder]] : [code, ['-n', folder]];
    if (!bin || !fs.existsSync(bin)) return shell.openPath(folder);
    return spawn(bin, args, { detached: true, stdio: 'ignore' }).on('error', () => shell.openPath(folder)).unref();
  },
  // Notes, to read, copy or save.
  text({ title, content }) {
    const page = newPage({ type: 'quotaboo.text', title });
    texts.add(page);
    page.on('closed', () => texts.delete(page));
    page.on('message', async m => {
      if (m === 'ready') page.send({ content });
      if (m === 'copy') clipboard.writeText(content);
      if (m !== 'save') return;
      const { filePath } = await dialog.showSaveDialog(page.win, { defaultPath: path.join(os.homedir(), /\.md$/.test(title) ? title : `${title}.md`), properties: SAVING });
      if (filePath) fs.writeFile(filePath, content, err => { if (err) dialog.showErrorBox('QuotaBoo', err.message); });
    });
    page.load(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src ${ORIGIN}">
<style>body{display:flex;flex-direction:column;gap:12px;height:100vh;margin:0;padding:14px 18px;box-sizing:border-box}textarea{flex:1;resize:none;padding:14px;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-widget-border);font:var(--vscode-editor-font-size)/1.55 var(--vscode-editor-font-family)}
footer{display:flex;gap:10px;justify-content:flex-end}button{font:inherit;border:0;border-radius:4px;padding:7px 13px;color:var(--vscode-button-foreground);background:var(--vscode-button-background);cursor:pointer}</style></head>
<body><textarea readonly aria-label="Notes" spellcheck="false"></textarea><footer><button id="copy">Copy</button><button id="save">Save…</button></footer><script src="${ORIGIN}/text.js"></script></body></html>`);
  },
};
const TEXT_JS = "const api=acquireVsCodeApi();addEventListener('message',e=>{document.querySelector('textarea').value=e.data.content});for(const id of ['copy','save'])document.getElementById(id).onclick=()=>api.postMessage(id);api.postMessage('ready');";

// ---- Start

// What the app adds to the environment. A value you had set yourself comes back when the app's own goes.
const passed = new Map(); // name -> what it was before
const pass = (k, v) => { if (!passed.has(k)) passed.set(k, process.env[k]); process.env[k] = v; };
const unpass = k => { if (!passed.has(k)) return; const was = passed.get(k); passed.delete(k); if (was === undefined) delete process.env[k]; else process.env[k] = was; };
const context = { subscriptions: [], extensionPath: CORE, extensionUri: { fsPath: CORE }, globalState: { get: k => state[k], update: async (k, v) => remember(k, v) },
  // VS Code hands these to its terminals. Here the terminals get them from the app.
  environmentVariableCollection: { get: k => (passed.has(k) ? { value: process.env[k] } : undefined), replace: pass, delete: unpass } };

process.on('unhandledRejection', e => { if (vscode) vscode.window.showErrorMessage(`QuotaBoo: ${e && e.message ? e.message : e}`); else console.error(e); });
process.on('uncaughtException', e => {
  if (vscode) { vscode.window.showErrorMessage(`QuotaBoo: ${e && e.message ? e.message : e}`); return; }
  dialog.showErrorBox('QuotaBoo could not start', String(e && e.stack || e));
  app.exit(1);
});

async function start() {
  const scripts = { '/card.js': card.SCRIPT, '/text.js': TEXT_JS, '/phone.js': fs.readFileSync(path.join(__dirname, 'phone-view.js'), 'utf8') };
  const phoneStyle = fs.readFileSync(path.join(__dirname, 'phone.css'), 'utf8');
  protocol.handle('quotaboo', request => {
    if (new URL(request.url).pathname === '/phone.css') return new Response(phoneStyle, { headers: { 'content-type': 'text/css' } });
    const own = scripts[new URL(request.url).pathname];
    return own ? new Response(own, { headers: { 'content-type': 'text/javascript' } }) : serve(request);
  });
  session.defaultSession.setPermissionRequestHandler((web, what, done) => done(false));
  vscode = create(host);
  const load = Module._load;
  Module._load = (name, ...rest) => (name === 'vscode' ? vscode : load(name, ...rest));
  makeMenu();
  makeTray();
  waits = Boolean(tray) && withComputer.inTray();
  await shellPath();
  require(path.join(CORE, 'extension.js')).activate(context);
  await vscode.commands.executeCommand('quotaboo.open');
  phone.restore();
}

leaveAppImage();
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', open).on('activate', open);
  app.on('window-all-closed', () => { if (quitting) app.quit(); });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => { phone.stop(); for (const s of context.subscriptions.splice(0)) try { s && s.dispose && s.dispose(); } catch { /* it is ending */ } });
  app.whenReady().then(start).catch(e => { dialog.showErrorBox('QuotaBoo could not start', String(e && e.stack || e)); app.exit(1); });
}
