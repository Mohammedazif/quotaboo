'use strict';
// What the extension does when you use it, with a stand-in for VS Code. No real window, terminal or chat is opened.
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const vm = require('vm');
const Module = require('module');
const { execFile, spawn } = require('child_process');
const { SOURCE, root, linux, put, lines, readJson, envOf, sent } = require('./helpers.js');

const WIN = process.platform === 'win32';
const { PATH } = process.env;
const ID = '0f5c1a52-7d11-4c3e-9b7a-5a1d3c9e2b10';
const CODEX_ID = '3b9d7e64-22c8-4a0f-8f51-c07e6a94d1b2';
const names = dir => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };

async function until(look, what) {
  for (const end = Date.now() + 30e3; Date.now() < end;) {
    const r = look();
    if (r) return r;
    await new Promise(ok => setTimeout(ok, 20));
  }
  return assert.fail(`Waited too long for ${what}`);
}
const idle = () => until(() => !process.getActiveResourcesInfo().includes('ProcessWrap'), 'its programs to end');
const moment = () => new Promise(ok => setTimeout(ok, 300)); // for things that should not happen

// A home with one project and one Claude chat in it, which program `pid` has open. Every name in it has "zebra" in it.
function home(name, { pid = process.ppid, config = {}, asked = 'Paint the zebra' } = {}) {
  const dir = path.join(root, name);
  const project = path.join(dir, 'zebra-shop');
  const at = new Date().toISOString();
  fs.mkdirSync(project, { recursive: true });
  put(`${dir}/claude/sessions/1.json`, JSON.stringify({ pid, sessionId: ID, cwd: project, name: 'Zebra checkout', status: 'idle', updatedAt: Date.now() }));
  put(`${dir}/claude/projects/p/${ID}.jsonl`, lines([
    { type: 'user', timestamp: at, cwd: project, message: { role: 'user', content: asked } },
    { type: 'assistant', timestamp: at, cwd: project, message: { id: 'm1', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'The zebra has stripes now.' }], usage: { input_tokens: 1000, output_tokens: 500 } } }]));
  for (const tool of ['claude', 'codex', 'antigravity']) put(`${dir}/data/${tool}-limits.json`, JSON.stringify({ tried: Date.now() })); // so the real ones aren't asked
  for (const tool of ['claude', 'codex']) { put(`${dir}/bin/${tool}${WIN ? '.cmd' : ''}`, WIN ? '@exit /b 1\r\n' : '#!/bin/sh\nexit 1\n'); fs.chmodSync(`${dir}/bin/${tool}${WIN ? '.cmd' : ''}`, 0o755); }
  put(`${dir}/data/config.json`, JSON.stringify({ setupDone: true, ...config }));
  return { dir, project, handoffs: () => names(`${dir}/data/handoffs`) };
}

// Anything of VS Code that isn't listed in start() can be called, read or constructed, and does nothing.
const nothing = () => new Proxy(function () {}, { get: (_, k) => (k === 'then' ? undefined : k === Symbol.iterator ? [][Symbol.iterator].bind([]) : nothing()), apply: () => nothing(), construct: () => nothing() });
const some = given => new Proxy(given, { get: (o, k) => (k in o ? o[k] : nothing()) });
let standIns = {};
const load = Module._load;
Module._load = (name, ...rest) => (Object.hasOwn(standIns, name) ? standIns[name] : load(name, ...rest));

function newPanel(type) {
  const gone = [];
  const p = {
    type, posted: [], closed: false, reveal() {}, onDidDispose: f => { gone.push(f); },
    webview: {
      cspSource: 'x', asWebviewUri: u => ({ with: () => u.fsPath }), onDidReceiveMessage: f => { p.send = f; },
      postMessage(m) { if (p.closed) throw new Error('Webview is disposed'); p.posted.push(JSON.parse(JSON.stringify(m))); if (p.hear) p.hear(m); },
    },
    dispose() { if (!p.closed) { p.closed = true; for (const f of gone) f(); } },
    data: () => p.posted.findLast(m => m.data && !m.old)?.data,
  };
  return p;
}
const newTerminal = more => ({ sent: [], shown: 0, gone: 0, show() { this.shown++; }, dispose() { this.gone++; }, sendText(t) { this.sent.push(t); }, ...more });

let stop = null; // ends the extension of the test that is running
afterEach(() => stop && stop());

// Starts the extension and keeps everything it asks of VS Code.
// choose: your answer to a message, a list or a question. terminals: the ones that are open, by the program they run.
// folders: the ones that are open in the window. confirm: VS Code's own setting for closing with programs in terminals.
// installed: other extensions, by id. can: the commands they have. tabs: the open editor tabs.
function start(dir, { code = SOURCE, choose = () => undefined, terminals = [], name, folders, confirm = 'never', installed = {}, can = [], tabs = [], panelEnv, network } = {}) {
  process.env.PATH = PATH;
  Object.assign(process.env, envOf(dir));
  for (const f of Object.keys(require.cache)) if ([SOURCE, code].includes(path.dirname(f))) delete require.cache[f]; // they remember their folders
  const w = { heard: [], active: [], asked: [], ran: [], docs: [], panels: [], monitors: [], commands: {}, bar: { show() {}, dispose() {} }, terminals: terminals.map(pid => newTerminal({ processId: Promise.resolve(pid) })) };
  require('../reopen.js').START = 300; // no other extensions to wait for here
  const ask = kind => async (first, ...rest) => {
    const [text, items] = Array.isArray(first) ? [rest[0].title, first] : [first?.title || first, rest];
    w.asked.push({ kind, text, items });
    return choose(kind, String(text), items);
  };
  standIns = {
    ...(network && { net: network }),
    vscode: some({
      StatusBarAlignment: {}, ViewColumn: {}, ProgressLocation: {}, TabInputWebview: class {}, TerminalExitReason: { Shutdown: 1, User: 3 },
      MarkdownString: class { constructor(v = '') { this.value = v; } appendMarkdown(v) { this.value += v; } },
      Uri: { joinPath: (u, ...a) => ({ fsPath: path.join(u.fsPath, ...a) }), file: f => ({ fsPath: f }), parse: link => link }, env: some({ appName: 'Visual Studio Code', uriScheme: 'vscode', openExternal: async link => { w.ran.push(['link', link]); } }),
      extensions: { getExtension: id => installed[id] && { id, packageJSON: installed[id], activate: async () => { w.active.push(id); } } },
      window: some({
        terminals: w.terminals, state: { focused: true }, activeTextEditor: undefined, tabGroups: { all: [{ tabs }], close() {}, onDidChangeTabs: nothing },
        createStatusBarItem: () => w.bar, onDidCloseTerminal: f => { w.heard.push(f); return { dispose() {} }; },
        createTerminal: o => { const t = newTerminal({ ...o, processId: Promise.resolve(undefined) }); w.terminals.push(t); return t; },
        createWebviewPanel: type => { const p = newPanel(type); w.panels.push(p); return p; },
        showInformationMessage: ask('info'), showWarningMessage: ask('warning'), showErrorMessage: ask('error'),
        showQuickPick: ask('pick'), showInputBox: ask('input'), showSaveDialog: ask('save'), showOpenDialog: ask('open'),
        showTextDocument: async d => { w.docs.push(d); }, withProgress: (o, f) => f(),
      }),
      workspace: some({ name, workspaceFolders: folders?.map(f => ({ uri: { fsPath: f } })), openTextDocument: async o => o,
        getConfiguration: () => ({ get: k => (k === 'environmentVariables' ? panelEnv : confirm), async update(k, v) { confirm = v; w.ran.push(['setting', k, v]); } }) }),
      commands: { getCommands: async () => can, registerCommand: (k, f) => { w.commands[k] = f; return { dispose() {} }; }, executeCommand: async (k, ...a) => (w.commands[k] ? w.commands[k](...a) : void w.ran.push([k, ...a])) },
    }),
    './desktop.js': { launch(folder) { const m = { folder, open: true, dispose() { m.open = false; } }; w.monitors.push(m); return m; } },
  };
  const context = { subscriptions: [], extensionPath: code, extensionUri: { fsPath: code }, globalState: { get: () => true, update() {} }, environmentVariableCollection: { get() {}, replace() {}, delete() {} } };
  require(path.join(code, 'extension.js')).activate(context);
  w.closeTerminal = (t, reason) => { w.terminals.splice(w.terminals.indexOf(t), 1); for (const f of w.heard) f(Object.assign(t, { exitStatus: { reason } })); };
  w.said = text => w.asked.some(a => a.text === text || (text instanceof RegExp && text.test(a.text)));
  w.open = async () => {
    w.commands['quotaboo.open']();
    const page = w.panels.at(-1);
    page.send('ready');
    await until(() => page.data()?.storage, 'the first reading');
    return page;
  };
  w.review = () => until(() => w.panels.find(p => p.type === 'quotaboo.preview' && !p.closed), 'the preview');
  stop = async () => {
    stop = null;
    for (const s of context.subscriptions) s.dispose();
    await idle();
  };
  return w;
}
// Answers for "Continue in Codex, with its usual model".
const toCodex = (kind, title, items) => (kind === 'pick' ? items.find(i => i.label === (/^Continue "/.test(title) ? 'Codex' : 'Default model')) : undefined);

// Loads the preview's own page, as VS Code does when it opens and again each time its tab is moved.
function loadPage(panel) {
  const parts = {};
  let listener;
  const document = { querySelector: s => (parts[s] = parts[s] || { value: '', focus() {} }) };
  const acquireVsCodeApi = () => ({ postMessage: m => panel.send(m), getState: () => panel.state, setState: s => { panel.state = s; } });
  panel.hear = data => listener({ data });
  vm.runInNewContext(/<script nonce="\w+">([\s\S]*)<\/script>/.exec(panel.webview.html)[1], { document, acquireVsCodeApi, addEventListener: (_, f) => { listener = f; } });
  return { field: parts.textarea, send: parts['#send'], cancel: parts['#cancel'], info: () => parts.output.textContent, where: () => parts['#where'].textContent, type(text) { parts.textarea.value = text; parts.textarea.oninput(); } };
}

// Another VS Code window, which gives the same answer to every request.
function otherWindow(dir, answer) {
  const file = path.join(dir, 'data', 'windows', '1.sock');
  const requests = [];
  const server = net.createServer(c => c.on('error', () => {}).once('data', d => { requests.push(JSON.parse(d)); c.end(answer); }));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  server.listen(require('../platform.js').socketOf(file)).unref(); // a failed test must still end
  if (WIN) fs.writeFileSync(file, '');
  return { requests, close: async () => { await new Promise(ok => server.close(ok)); fs.rmSync(file, { force: true }); } };
}

// The extension as it is installed, in a folder of its own.
function installIn(dir) {
  const code = path.join(dir, 'ext');
  for (const f of fs.readdirSync(SOURCE)) if (/\.js$|^(media|claude-code|desktop)$/.test(f)) fs.cpSync(path.join(SOURCE, f), path.join(code, f), { recursive: true });
  return code;
}

// Every script that these ones load, from the names in their code.
function loads(...from) {
  const own = names(SOURCE).filter(n => n.endsWith('.js'));
  const all = new Set();
  const add = file => {
    if (all.has(file)) return;
    all.add(file);
    for (const [, n] of fs.readFileSync(path.join(SOURCE, file), 'utf8').matchAll(/['"`](?:\.{1,2}\/)?([\w-]+\.js)['"`]/g)) if (own.includes(n)) add(n);
  };
  from.forEach(add);
  return [...all];
}

test('alerts: a Linux notification only acts on a recent local entry and a button it offered', { skip: !linux }, async () => {
  const { EventEmitter } = require('events');
  const { dir } = home('alert-click');
  let connect;
  const network = { createServer(fn) { connect = fn; return { on() {}, listen() {}, close() {} }; } };
  const w = start(dir, { network, terminals: [process.ppid] });
  const page = await w.open();
  assert.match(page.webview.html, /alert-critical .alert-art.*data:image\/svg\+xml/);
  const send = alertGroup => new Promise(resolve => {
    const client = Object.assign(new EventEmitter(), { setTimeout() {}, end: resolve });
    connect(client);
    client.emit('data', JSON.stringify({ alertGroup, title: 'Ignore this' }) + '\n');
  });
  const { record } = require('../notifications.js');
  const add = (group, kind, more) => record('Real title', 'Body', group, { group, kind, tool: 'claude', ...more });
  const answer = choice => put(dir + '/bin/notify-send', `#!/bin/sh\nprintf '%s\\n' "$@" >> "${dir}/buttons"\necho ${choice}\n`);
  assert.equal(await send('missing'), 'no');
  add('one', 'input', { chat: ID });
  answer('chat');
  assert.equal(await send('one'), 'opened');
  await until(() => w.terminals[0].shown, 'the chat');
  const actual = fs.readFileSync(dir + '/buttons', 'utf8');
  assert.match(actual, /--action=chat=Open chat\n--\nReal title/);
  assert.doesNotMatch(actual, /Ignore this/);
  add('two', 'limit', { severity: 'critical', resetsAt: Date.now() + 60000, target: 'codex' });
  answer('usage');
  assert.equal(await send('two'), 'opened');
  await until(() => page.posted.some(m => m.view === 'usage'), 'the usage view');
  assert.match(fs.readFileSync(dir + '/buttons', 'utf8'), /--action=switch=Switch to Codex\n--action=usage=View usage/);
  page.send({ switchAlert: { from: 'claude', to: 'codex', resetsAt: 1 } });
  assert.ok(w.said(/suggestion has expired/));
  add('three', 'summary');
  answer('chat');
  assert.equal(await send('three'), 'opened');
  await idle();
  assert.equal(w.terminals[0].shown, 1);
  put(dir + '/bin/notify-send', '#!/bin/sh\nexit 1\n');
  assert.equal(await send('three'), 'no'); // normal notification fallback
  // One that waits for a click is taken back when a newer one is about the same chat. A question isn't, unless it was answered.
  const waiting = group => `${dir}/waiting-${group}`, ended = group => `${dir}/ended-${group}`;
  const left = () => require('../notifications.js').open().map(e => e.kind).sort();
  const wait = async (group, kind) => {
    put(dir + '/bin/notify-send', `#!/bin/sh\ntrap 'echo > "${ended(group)}"; exit 0' INT\necho > "${waiting(group)}"\nwhile :; do sleep 0.05; done\n`);
    add(group, kind, { chat: 'other' });
    assert.equal(await send(group), 'opened');
    await until(() => fs.existsSync(waiting(group)), group);
  };
  await wait('four', 'done');
  await wait('five', 'done');
  await until(() => fs.existsSync(ended('four')), 'the older one to go');
  assert.ok(!fs.existsSync(ended('five')));
  await until(() => left().length === 1, 'one left');
  await wait('six', 'limit');
  await until(() => fs.existsSync(ended('five')), 'the next to go');
  assert.deepEqual(left(), ['limit']);
  const notices = require('../notifications.js');
  notices.takeBack(notices.open());
  await until(() => fs.existsSync(ended('six')), 'the last one');
});

test('alerts: which notifications are over', () => {
  const { over, tagOf } = require('../notifications.js');
  const now = Date.now(), MIN = 60e3, e = (kind, min, chat = 'a') => ({ kind, at: now - min * MIN, tool: 'claude', chat });
  const gone = (list, session, read = now) => over(list, session ? [{ id: 'a', tool: 'claude', last: 0, ...session }] : [], read, now).map(x => list.indexOf(x));
  assert.deepEqual(gone([e('done', 5), e('done', 2), e('done', 3, 'b')]), [0]); // one for each chat
  assert.deepEqual(gone([e('limit', 61, undefined), e('limit', 59, undefined)]), [0]); // an hour
  assert.deepEqual(gone([e('done', 5)], { last: now - 4 * MIN }), [0]); // used again
  assert.deepEqual(gone([e('done', 5)], { busy: true }), [0]);
  assert.deepEqual(gone([e('done', 5)], { last: now - 5 * MIN + 2000 }), []); // its own last lines
  assert.deepEqual(gone([e('done', 5)], { busy: true }, now - 6 * MIN), []); // that reading is older
  assert.deepEqual(gone([e('longChat', 5)], { busy: true }), []); // it comes while the chat works
  assert.deepEqual(gone([e('input', 300), e('done', 2)], { waiting: now }), []); // still waiting for you, however long
  assert.deepEqual(gone([e('input', 30)], { waiting: false }), [0]); // answered
  assert.deepEqual(gone([e('input', 30), e('input', 2)], { waiting: now }), [0]);
  const tags = [e('done', 1), e('limit', 1), e('input', 1), e('done', 1, 'b'), { kind: 'limit', tool: 'claude' }].map(tagOf);
  assert.ok(tags[0] === tags[1] && new Set(tags).size === 4 && tags[4] === undefined && /^[a-f0-9]{16}$/.test(tags[0]));
});

test('alerts: on Windows each chat has one, and an answered question is taken back', { skip: linux ? false : 'needs a stand-in for PowerShell' }, async () => {
  const dir = path.join(root, 'windows-tray');
  put(`${dir}/system.js`, `Object.defineProperty(process, 'platform', { value: 'win32' });`);
  put(`${dir}/bin/powershell.exe`, `#!/bin/sh\necho "tag=$QUOTABOO_TAG hours=$QUOTABOO_HOURS away=$QUOTABOO_TAGS" >> '${dir}/calls'\n`);
  fs.chmodSync(`${dir}/bin/powershell.exe`, 0o755);
  const code = `const p = require(${JSON.stringify(path.join(SOURCE, 'platform.js'))}), n = require(${JSON.stringify(path.join(SOURCE, 'notifications.js'))});
    const tell = (title, kind, chat) => new Promise(r => p.notify(title, 'b', { meta: { kind, tool: 'codex', chat } }, r));
    (async () => {
      await tell('1', 'done', 'x'); await tell('2', 'done', 'x'); await tell('3', 'input', 'x'); await tell('4', 'limit');
      const list = n.open(), t = Date.now() + 1000;
      console.log(JSON.stringify([list.map(e => e.kind).sort(), n.tagOf({ tool: 'codex', chat: 'x', kind: 'input' })]));
      n.takeBack(n.over(list, [{ id: 'x', tool: 'codex', last: 0, waiting: false }], t, t));
      console.log(JSON.stringify(n.open().map(e => e.kind)));
    })();`;
  const { QUOTABOO_SILENT, ...env } = process.env;
  const out = require('child_process').execFileSync(process.execPath, ['-r', `${dir}/system.js`, '-e', code], { encoding: 'utf8', timeout: 20e3, env: { ...env, QUOTABOO_DATA_DIR: `${dir}/data`, HOME: dir, PATH: `${dir}/bin:/usr/bin:/bin` } });
  const [[kinds, question], left] = out.trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual([kinds, left], [['done', 'input'], []]); // the question was newer than the finished reply
  const calls = fs.readFileSync(`${dir}/calls`, 'utf8').trim().split('\n').map(l => Object.fromEntries(l.split(' ').map(x => x.split('='))));
  assert.deepEqual(calls.map(c => c.hours), ['1', '1', '', '1', '']);
  assert.ok(calls[0].tag && calls[0].tag === calls[1].tag && calls[2].tag === question && calls[3].tag === '' && calls[4].away.split(',').sort().join() === [question, calls[0].tag].sort().join());
});

test('dashboard: a page asked for before the window is ready still opens', async () => {
  const { dir } = home('early');
  const w = start(dir);
  w.commands['quotaboo.open']();
  w.commands['quotaboo.settings']();
  const page = w.panels.at(-1);
  assert.deepStrictEqual(page.posted.filter(m => m.view), []); // nobody would hear it yet
  page.send('ready');
  assert.deepStrictEqual(page.posted.filter(m => m.view).map(m => m.view), ['settings']);
  w.commands['quotaboo.searchChats']();
  assert.deepStrictEqual(page.posted.filter(m => m.view).map(m => m.view), ['settings', 'chats']);
});

test('add-ons: an older version leaves the scripts of a newer one alone', async () => {
  const { dir } = home('newer');
  const at = n => `${dir}/data/claude-code/${n}`;
  const own = fs.readFileSync(path.join(SOURCE, 'claude-code', 'hook.js'), 'utf8');
  for (const [version, stays] of [['99.0.0', true], ['0.0.9', false], ['', false]]) {
    put(at('hook.js'), '// another version');
    put(at('version'), version);
    start(dir);
    assert.strictEqual(fs.readFileSync(at('hook.js'), 'utf8'), stays ? '// another version' : own, version);
    await stop();
  }
  assert.strictEqual(fs.readFileSync(at('version'), 'utf8'), require('../package.json').version);
});

test('add-ons: every script they load is copied, by the extension and by install.sh', async () => {
  const { dir, project } = home('copy');
  const scripts = names(path.join(SOURCE, 'claude-code')).map(n => `claude-code/${n}`);
  const needed = [...loads(...scripts).map(f => path.basename(f)), 'logo.png'].sort();
  assert.ok(['hook.js', 'handoff.js', 'journal.js', 'activity.js', 'notifications.js'].every(f => needed.includes(f))); // the search itself works
  const script = fs.readFileSync(path.join(SOURCE, 'install.sh'), 'utf8');
  const shared = /^shared="([^"]*)"/m.exec(script)[1].split(' ');
  assert.match(script, /cp claude-code\/\*\.js \$shared media\/logo\.png "\$data\/claude-code\/"/);
  assert.deepStrictEqual(needed.filter(f => ![...shared, 'logo.png', ...scripts.map(s => path.basename(s))].includes(f)), []);
  // Everything that the extension uses is in its package too.
  const left = fs.readFileSync(path.join(SOURCE, '.vscodeignore'), 'utf8').split(/\r?\n/).map(l => l.split('/')[0]);
  assert.deepStrictEqual([...loads('extension.js', ...scripts), 'media', 'desktop'].filter(f => left.includes(f.split('/')[0])), []);

  const w = start(dir);
  const page = await w.open();
  page.send({ setUp: 'claude', on: true });
  await until(() => w.said(/^Added to Claude Code/), 'the add-on');
  const copied = names(`${dir}/data/claude-code`);
  assert.deepStrictEqual(needed.filter(f => !copied.includes(f)), []);

  // The copy works by itself: an alert, and a chat that carries on in this window.
  const fire = (event, more) => new Promise(resolve => {
    const p = execFile(process.execPath, [`${dir}/data/claude-code/hook.js`], (e, out) => resolve(out ? JSON.parse(out) : null));
    p.stdin.end(JSON.stringify({ hook_event_name: event, session_id: ID, cwd: project, ...more }));
  });
  assert.strictEqual(await fire('Notification', { notification_type: 'permission_prompt' }), null);
  const [alert] = names(`${dir}/data/notifications`);
  assert.match(fs.readFileSync(`${dir}/data/notifications/${alert}`, 'utf8'), /Claude is waiting for you.*Zebra checkout \(zebra-shop\)/);
  if (linux) assert.match((await until(() => sent(dir)[0], 'the alert')), /^Claude is waiting for you Zebra checkout/);
  const r = await fire('UserPromptSubmit', { prompt: '/continue-in codex' });
  assert.match(r.reason, /Continuing in Codex in a new VS Code terminal/);
  const [t] = w.terminals;
  const [note] = names(`${dir}/data/handoffs`);
  assert.ok(t.cwd === project && t.sent[0].includes(note));
  assert.match(fs.readFileSync(`${dir}/data/handoffs/${note}`, 'utf8'), /Paint the zebra/);
});

test('add-ons: the copies are brought up to date when the extension starts, if there are any', async () => {
  const { dir, project } = home('renew', { config: { privacy: true } });
  const copies = `${dir}/data/claude-code`;
  const settings = `${dir}/claude/settings.json`;
  start(dir);
  assert.ok(!fs.existsSync(copies) && !fs.existsSync(settings)); // no add-on, so nothing is made
  await stop();

  // One file is from an older version, one isn't there yet, and one is the same.
  const source = f => fs.readFileSync(path.join(SOURCE, f));
  const long = new Date('2026-01-01');
  put(`${copies}/hook.js`, "'use strict';\n");
  put(`${copies}/settings.js`, source('settings.js'));
  fs.utimesSync(`${copies}/settings.js`, long, long);
  put(settings, '{"model":"opus"}');
  start(dir);
  assert.ok(source('claude-code/hook.js').equals(fs.readFileSync(`${copies}/hook.js`)) && source('journal.js').equals(fs.readFileSync(`${copies}/journal.js`)));
  assert.strictEqual(fs.statSync(`${copies}/settings.js`).mtimeMs, long.getTime());
  assert.deepStrictEqual([names(copies).filter(n => /tmp/.test(n)), fs.readFileSync(settings, 'utf8')], [[], '{"model":"opus"}']); // which hooks run is up to you
  // The new hook keeps to Privacy.
  await new Promise(done => execFile(process.execPath, [`${copies}/hook.js`], done).stdin.end(JSON.stringify({ hook_event_name: 'Notification', notification_type: 'permission_prompt', session_id: ID, cwd: project })));
  const alerts = names(`${dir}/data/notifications`).map(n => fs.readFileSync(`${dir}/data/notifications/${n}`, 'utf8'));
  assert.ok(alerts.length === 1 && !/zebra/i.test(alerts[0]));
  await stop();

  const before = names(copies).map(n => fs.statSync(`${copies}/${n}`).ino);
  start(dir);
  assert.deepStrictEqual(names(copies).map(n => fs.statSync(`${copies}/${n}`).ino), before); // all the same, so none is replaced
  await stop();

  // A file that can't be replaced doesn't keep the extension from starting.
  fs.rmSync(`${copies}/activity.js`);
  put(`${copies}/activity.js/x`, '');
  await start(dir).open();
  assert.deepStrictEqual(names(copies).filter(n => /tmp/.test(n)), []);
});

test('an update is noticed in every file that a window uses', async () => {
  const { dir } = home('update');
  const code = installIn(dir);
  const w = start(dir, { code });
  const page = await w.open();
  const shown = [...page.webview.html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => path.relative(code, m[1]).split(path.sep).join('/')).filter(f => f.startsWith('media/'));
  assert.ok(['media/dashboard.js', 'media/features.js', 'media/planner.js', 'media/dashboard.css'].every(f => shown.includes(f)));
  const unknown = 'QuotaBoo: Unknown setting.';
  for (const f of [...loads('extension.js').filter(f => !f.includes('/')), ...shown]) {
    const file = path.join(code, f);
    const before = fs.readFileSync(file);
    fs.appendFileSync(file, '\n');
    w.asked.length = 0;
    page.send({ set: 'nothing', value: 1 });
    assert.deepStrictEqual(w.asked.map(a => a.text), ['QuotaBoo was updated. Reload this window to use it.'], f);
    fs.writeFileSync(file, before);
    w.asked.length = 0;
    page.send({ set: 'nothing', value: 1 });
    assert.deepStrictEqual(w.asked.map(a => a.text), [unknown], f);
  }
});

test('continue a chat: you see the notes first, and only what you leave in them is written and passed on', async () => {
  const html = '</textarea><script>alert(1)</script><img src=x onerror=alert(1)>';
  const { dir, project, handoffs } = home('edit', { asked: `Paint the zebra ${html} and call 555-0100` });
  const w = start(dir, { choose: toCodex });
  const page = await w.open();
  const nothingSent = () => assert.deepStrictEqual([w.terminals.length, handoffs().length, names(`${dir}/data/timeline`).length], [0, 0, 0]);

  page.send({ continueChat: ID });
  let review = await w.review();
  let form = loadPage(review);
  assert.ok(form.field.value.includes(html) && form.where() === 'These notes will go to Codex (OpenAI).' && /^About \d+ tokens$/.test(form.info()));
  assert.ok(!review.webview.html.includes('alert(1)') && !review.webview.html.includes('zebra')); // the text never becomes part of the page
  form.cancel.onclick();
  await until(() => review.closed, 'the preview to close');
  await moment();
  nothingSent();

  page.send({ continueChat: ID });
  review = await w.review();
  form = loadPage(review);
  // The page and the extension both refuse a text that is empty or too long.
  for (const text of ['', ' \n ', 'x'.repeat(500001)]) {
    form.type(text);
    assert.strictEqual(form.send.disabled, true);
    review.send({ send: text });
  }
  assert.match(form.info(), /^Too long/);
  review.send({ send: { trim: 1 } });
  review.send(null);
  await moment();
  assert.strictEqual(review.closed, false);
  nothingSent();

  const edited = `Only this: stripes.\n${html}\n'; echo "$(id)" \`id\``;
  form.type(edited);
  form = loadPage(review); // its tab is moved
  assert.strictEqual(form.field.value, edited);
  assert.strictEqual(form.send.disabled, false);
  form.send.onclick();
  await until(() => w.said(/^Continued in Codex/), 'the new chat');
  const [note, ...more] = handoffs();
  const file = path.join(dir, 'data', 'handoffs', note);
  assert.deepStrictEqual([more, fs.readFileSync(file, 'utf8'), w.terminals.length, w.terminals[0].cwd], [[], edited, 1, project]);
  if (!WIN) assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(w.terminals[0].sent.length === 1 && w.terminals[0].sent[0].includes(file) && !w.terminals[0].sent[0].includes('stripes'));
  const [link] = names(`${dir}/data/timeline`);
  assert.strictEqual(readJson(`${dir}/data/timeline/${link}`).notes, note);
});

test('privacy: an open preview closes, and nothing is sent', async () => {
  const { dir, handoffs } = home('close');
  const w = start(dir, { choose: toCodex });
  const page = await w.open();
  const setPrivacy = value => require('../settings.js').changeConfig(`${dir}/data/config.json`, c => { c.privacy = value; }); // as another window does it

  page.send({ continueChat: ID });
  const first = await w.review();
  setPrivacy(true);
  await until(() => first.closed, 'the preview to close by itself');

  setPrivacy(false);
  await until(() => page.posted.at(-1).data?.settings.privacy === false, 'names to come back');
  page.send({ continueChat: ID });
  const second = await w.review();
  setPrivacy(true);
  second.send({ send: 'Sent before this window noticed' });
  await until(() => second.closed, 'the preview to close');
  await moment();
  assert.deepStrictEqual([w.terminals.length, handoffs()], [0, []]);
  page.send({ continueChat: ID });
  await until(() => w.said('Turn off Privacy to review chat notes.'), 'the reason');
});

test('settings: an AI switched on or off on the phone shows here at once, and in the next reading', async () => {
  const { dir } = home('follow');
  put(`${dir}/data/claude-limits.json`, JSON.stringify({ tried: Date.now(), at: new Date().toISOString(), plan: 'pro', limits: [{ label: 'session', percent: 20, resetText: '11pm' }] }));
  const w = start(dir);
  const page = await w.open();
  const installed = page.data().tools.claude, key = `show${installed.own}`;
  const change = on => require('../settings.js').changeConfig(`${dir}/data/config.json`, c => { c[key] = on; }); // as the phone does it
  assert.strictEqual(page.data().settings[key], true);
  const before = page.data().generatedAt;
  const bar = w.bar.text;
  assert.match(bar, new RegExp(installed.name));
  change(false);
  await until(() => page.data().settings[key] === false, 'the page to follow');
  assert.strictEqual(page.data().generatedAt, before); // it didn't wait for a new reading
  assert.doesNotMatch(w.bar.text, new RegExp(installed.name));
  await until(() => page.data().generatedAt !== before, 'a new reading with it');
  assert.strictEqual(page.data().settings[key], false);
  change(true);
  await until(() => page.data().settings[key] === true && w.bar.text === bar, 'it to come back');
});

test('privacy: no name, path or chat text reaches the page, the status bar or a search', async () => {
  const { dir, project } = home('hide', { config: { recovery: true } });
  const at = Date.now();
  require('../settings.js').changeConfig(`${dir}/data/config.json`, c => { c.projects = { [project]: { claude: { percent: 50 } } }; });
  put(`${dir}/data/notifications/${at}-0a1b2c3d.json`, JSON.stringify({ at, title: 'Claude is done', body: 'Zebra checkout (zebra-shop)' }));
  put(`${dir}/data/timeline/0a1b2c3d.json`, JSON.stringify({ at, tool: 'claude', id: ID, name: 'Zebra checkout', cwd: project, to: 'codex', model: 'zebra', notes: 'zebra.md' }));
  const pasted = path.join(dir, 'tmp', 'codex-clipboard-1.png');
  put(pasted, require('crypto').randomBytes(2 << 20)); // something to clean up
  const w = start(dir, { choose: toCodex });
  const page = await w.open();
  const own = JSON.stringify(root).slice(1, -1).replace(/\\/g, '\\\\');
  const seen = m => (new RegExp(`.{0,60}(zebra|${own}).{0,30}`, 'i').exec(JSON.stringify(m)) || [''])[0]; // with some text around it
  const { sessions, folders, notifications, timeline, recovery, folderLimits } = page.data();
  assert.ok([sessions, folders, notifications, timeline, recovery, folderLimits].every(a => a.length && seen(a)) && seen(w.bar.tooltip)); // there is something to hide

  const cleanups = () => page.posted.filter(m => m.cleanup);
  page.send('cleanup');
  await until(() => cleanups().length, 'the clean-up list');
  if (linux) assert.ok(seen(cleanups())); // other systems may not tell how much room a file takes

  // One search and one clean-up list are still being made when privacy is turned on, and more is asked for after it.
  page.send({ search: 'zebra' });
  page.send('cleanup');
  const before = page.posted.length;
  await w.commands['quotaboo.privacy']();
  page.send({ search: 'zebra' });
  for (const m of ['cleanup', 'ready', { jump: ID }, { reopen: ID }, { reveal: pasted }, { cleanup: [pasted] }, { projectNotes: project }, { continueChat: ID }, { recover: ID, tool: 'claude' }]) page.send(m);
  await idle(); // every search, list and reading is done
  await moment();
  const after = page.posted.slice(before);
  assert.deepStrictEqual(after.map(seen).filter(Boolean), []);
  assert.ok(after.at(-1).data.settings.privacy && !seen(w.bar.tooltip) && !seen(w.bar.text));
  assert.deepStrictEqual([w.docs, w.ran, w.terminals.length, w.panels.length], [[], [], 0, 1]);

  // The command turns it off as well.
  await w.commands['quotaboo.privacy']();
  await until(() => seen(page.posted.at(-1)), 'names to come back');
});

test('search: finds a chat, and other messages from the page neither start one nor stop it', async () => {
  const { dir } = home('search');
  const w = start(dir);
  const page = await w.open();
  const searches = () => page.posted.filter(m => m.search).map(m => m.search);
  await idle();
  await moment();
  assert.deepStrictEqual(searches(), []); // opening the page alone looks for nothing
  page.send({ search: 'zebra' });
  page.send('refresh');
  await until(() => searches().some(s => s.items?.length && !s.searching), 'the chat to be found');
  await idle();
  await moment();
  assert.deepStrictEqual(searches().map(s => [s.query, s.items.map(c => c.id)]).filter(([q, ids]) => q !== 'zebra' || ids.join() !== ID), []);
});

test('a weekly reset is celebrated once, for every window and the app together', async () => {
  const { dir } = home('party');
  const now = Date.now();
  fs.mkdirSync(`${dir}/codex`, { recursive: true });
  put(`${dir}/data/codex-limits.json`, JSON.stringify({ tried: now, at: new Date(now).toISOString(), windows: [{ name: '', used_percent: 2, window_minutes: 10080, resets_at: Math.round(now / 1000) + 167 * 3600 }] }));
  put(`${dir}/data/limit-history.json`, JSON.stringify({ 'codex:Week': { resetsAt: now - 3600e3, from: 0, base: 0, last: 80, at: now - 7200e3 } }));
  const page = await start(dir).open();
  const seen = () => { page.send('ready'); return page.data().party.seen; };
  assert.strictEqual(seen(), false);
  page.send({ celebrated: 'another one' });
  assert.strictEqual(seen(), false);
  page.send({ celebrated: page.data().party.key });
  assert.strictEqual(seen(), true);
  assert.strictEqual(fs.readFileSync(`${dir}/data/celebrated`, 'utf8'), page.data().party.key);
});

test('privacy: the reason why a reading failed can name a folder, so it is left out', async () => {
  const { dir } = home('broken', { config: { privacy: true } });
  fs.mkdirSync(path.join(dir, 'data', require('../collector.js').STATE, 'x'), { recursive: true }); // so nothing can be saved
  const w = start(dir);
  await until(() => w.bar.tooltip, 'the first reading');
  w.commands['quotaboo.open']();
  const [page] = w.panels;
  page.send('ready');
  assert.deepStrictEqual([w.bar.tooltip, page.posted.at(-1).data, page.posted.at(-1).error], ['details hidden', null, 'details hidden']);
});

test('what you do during a reading shows as soon as that one is done', async () => {
  const { dir } = home('during');
  put(`${dir}/data/notifications/${Date.now()}-0a1b2c3d.json`, JSON.stringify({ at: Date.now(), title: 'Claude is done', body: '' }));
  // Once `hold` is there, a reading says that it is ready and waits until `hold` is gone.
  const code = installIn(dir);
  const file = path.join(code, 'collector.js');
  const [hold, ready] = ['hold', 'ready'].map(n => JSON.stringify(path.join(dir, n)));
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace("'use strict';", `'use strict';
    if (require.main === module) {
      const [fs, write] = [require('fs'), process.stdout.write.bind(process.stdout)];
      process.stdout.write = text => { if (fs.existsSync(${hold})) fs.writeFileSync(${ready}, ''); const t = setInterval(() => { if (!fs.existsSync(${hold})) { clearInterval(t); write(text); } }, 20); };
    }`));
  const w = start(dir, { code, choose: toCodex });
  const page = await w.open();
  assert.strictEqual(page.data().notifications.length, 1);
  const during = async act => {
    await idle();
    put(JSON.parse(hold), '');
    fs.rmSync(JSON.parse(ready), { force: true });
    page.send('refresh');
    await until(() => fs.existsSync(JSON.parse(ready)), 'the reading');
    await act();
    fs.rmSync(JSON.parse(hold));
  };
  await during(() => page.send('clearNotifications'));
  await until(() => !page.data().notifications.length, 'the alerts to go');
  await during(async () => {
    page.send({ continueChat: ID });
    (await w.review()).send({ send: 'Stripes' });
    await until(() => w.said(/^Continued in Codex/), 'the new chat');
  });
  await until(() => page.data().timeline.length, 'the new chat in the timeline');
});

test('commands: privacy works before the first reading, and the monitor closes with the window', async () => {
  const { dir } = home('early');
  const w = start(dir);
  w.commands['quotaboo.privacy']();
  assert.strictEqual(readJson(`${dir}/data/config.json`).privacy, true);
  const page = await w.open();
  assert.ok(page.posted.filter(m => m.data).every(m => m.data.settings.privacy && !JSON.stringify(m).includes('ebra')));
  w.commands['quotaboo.desktop']();
  page.send('desktop');
  assert.deepStrictEqual(w.monitors.map(m => [path.resolve(m.folder), m.open]), Array(2).fill([path.join(dir, 'data'), true]));
  await stop();
  assert.ok(w.monitors.every(m => !m.open));
});

test('jump: in this window, in a side panel, in another window and with no terminal', async () => {
  const { dir, project } = home('jump');
  let open = 'Open project';
  const w = start(dir, { terminals: [1, process.ppid], choose: kind => (kind === 'info' ? open : undefined), name: 'Zoo' });
  const page = await w.open();
  const jump = async () => { w.asked.length = 0; page.send({ jump: ID }); };
  await jump();
  await until(() => w.terminals[1].shown, 'the terminal');
  assert.deepStrictEqual([w.terminals[0].shown, w.asked], [0, []]);

  // Another window asks this one, which says its name.
  const { openInWindow } = require('../handoff.js');
  assert.strictEqual(await openInWindow({ pids: [process.ppid], jump: true }), 'Zoo');
  assert.deepStrictEqual([w.terminals[1].shown, w.ran], [2, [['workbench.action.terminal.focus']]]);
  assert.strictEqual(await openInWindow({ pids: [process.pid], jump: true }), 'Zoo'); // a side panel
  assert.strictEqual(await openInWindow({ pids: [2], jump: true }), false);

  // This window asks another one. It can't be raised from here, so a message says where the chat is.
  w.terminals.length = 0;
  w.ran.length = 0;
  for (const [answer, text] of [['opened Farm', 'This chat is open in the VS Code window "Farm".'], ['opened', 'This chat is open in another VS Code window.']]) {
    const other = otherWindow(dir, answer);
    await jump();
    await until(() => w.said(text), text);
    assert.ok(other.requests.length === 1 && other.requests[0].jump && other.requests[0].pids.includes(process.ppid));
    await other.close();
  }

  await jump();
  await until(() => w.ran.length, 'the project to open');
  assert.deepStrictEqual([w.asked[0].text, w.ran], ['No matching terminal. Open the project in VS Code?', [['vscode.openFolder', { fsPath: project }, { forceNewWindow: true }]]]);
  open = undefined;
  await jump();
  await until(() => w.asked.length, 'the question');
  await moment();
  assert.strictEqual(w.ran.length, 1);
  fs.rmSync(project, { recursive: true });
  await jump();
  await until(() => w.said('No matching terminal or folder found.'), 'the message');

  // The Claude panel runs its chats in the same program as this extension.
  put(`${dir}/claude/sessions/1.json`, JSON.stringify({ ...readJson(`${dir}/claude/sessions/1.json`), pid: process.pid }));
  page.send('refresh');
  await until(() => page.data().sessions[0].pid === process.pid, 'the new reading');
  await jump();
  await until(() => w.said('This chat is in a side panel of this window.'), 'the message');
});

// Codex can keep its chats in a background program, which has no terminal. Only Linux shows the folders of programs.
test('jump: a Codex chat without a program of its own is found by its folder', { skip: !linux && 'other systems don\'t show the folders of running programs' }, async () => {
  const { dir, project } = home('codex');
  const at = new Date().toISOString();
  put(`${dir}/codex/sessions/2026/rollout-${CODEX_ID}.jsonl`, lines([{ timestamp: at, type: 'session_meta', payload: { id: CODEX_ID, cwd: project } }, { timestamp: at, type: 'turn_context', payload: { cwd: project, model: 'g' } },
    { timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 13 }, last_token_usage: { input_tokens: 10, cached_input_tokens: 8, output_tokens: 3 } } } }]));
  const lock = `${dir}/codex/thread-writer-locks/${CODEX_ID}.lock`;
  put(lock, '');
  // Not a child of this test, which stands for VS Code: its children are side panels.
  const behind = spawn('bash', ['-c', `flock '${lock}' sleep 60 >/dev/null 2>&1 </dev/null & echo $!`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  const holder = Number(await new Promise(ok => behind.stdout.once('data', ok)));
  // bash under the name codex, in a terminal of its own that isn't a child of this test.
  fs.mkdirSync(`${dir}/tty`);
  fs.symlinkSync('/bin/bash', `${dir}/tty/codex`);
  put(`${dir}/tty/run`, `cd '${project}' && exec script -qfc "'${dir}/tty/codex' -c 'sleep 60; :'" /dev/null\n`);
  const shell = spawn('bash', ['-c', `bash '${dir}/tty/run' >/dev/null 2>&1 </dev/null & echo $!`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  const pid = Number(await new Promise(ok => shell.stdout.once('data', ok)));
  const w = start(dir, { terminals: [pid] });
  try {
    const page = await w.open();
    const chat = page.data().sessions.find(s => s.id === CODEX_ID);
    assert.ok(chat && !chat.pid);
    await until(() => require('../handoff.js').codexTerminals(project).includes(pid), 'its terminal');
    page.send({ jump: CODEX_ID });
    await until(() => w.terminals[0].shown, 'the terminal');
    assert.deepStrictEqual(w.asked, []);
    w.terminals.length = 0;
    const other = otherWindow(dir, 'opened Farm');
    page.send({ jump: CODEX_ID });
    await until(() => w.said(/"Farm"/), 'the other window');
    await other.close();
  } finally {
    for (const p of [pid, holder, -behind.pid]) try { process.kill(p); } catch { /* ended */ }
  }
});

// bash under the name codex, started like `codex <args>` in a terminal of its own. The answer is what VS Code would know as its program.
async function codexIn(dir, project, ...args) {
  fs.mkdirSync(`${dir}/tty`, { recursive: true });
  if (!fs.existsSync(`${dir}/tty/codex`)) fs.symlinkSync('/bin/bash', `${dir}/tty/codex`);
  const run = `${dir}/tty/run${names(`${dir}/tty`).length}`;
  put(run, `cd '${project}' && exec script -qfc "'${dir}/tty/codex' -c 'sleep 60; :' ${args.join(' ')}" /dev/null\n`);
  const shell = spawn('bash', ['-c', `bash '${run}' >/dev/null 2>&1 </dev/null & echo $!`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  const pid = Number(await new Promise(ok => shell.stdout.once('data', ok)));
  await until(() => require('../handoff.js').codexTerminals(project).includes(pid), 'its terminal');
  return pid;
}
test('jump: of several Codex terminals in one folder, the one that has the chat', { skip: !linux && 'other systems don\'t show the folders of running programs' }, async () => {
  const { dir, project } = home('codexes');
  Object.assign(process.env, envOf(dir));
  const began = at => { const t = at.toString(16).padStart(12, '0'); return `${t.slice(0, 8)}-${t.slice(8)}-7260-893f-b94933972622`; };
  const pids = [await codexIn(dir, project, 'resume', '01a2c7e7-cfd3-76c2-ace5-70887fee114c'), await codexIn(dir, project)];
  const fresh = began(Date.now()), old = began(Date.now() - 3600e3); // the first began when the second terminal was opened, the other fits none
  pids.push(await codexIn(dir, project, 'resume', CODEX_ID));
  const at = new Date().toISOString();
  const locks = [CODEX_ID, fresh, old].map(id => {
    put(`${dir}/codex/sessions/2026/rollout-${id}.jsonl`, lines([{ timestamp: at, type: 'session_meta', payload: { id, cwd: project } }, { timestamp: at, type: 'turn_context', payload: { cwd: project, model: 'g' } },
      { timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 13 }, last_token_usage: { input_tokens: 10, cached_input_tokens: 8, output_tokens: 3 } } } }]));
    put(`${dir}/codex/thread-writer-locks/${id}.lock`, '');
    return `'${dir}/codex/thread-writer-locks/${id}.lock'`;
  });
  put(`${dir}/codex/session_index.jsonl`, lines([{ id: old, thread_name: 'Count the zebras' }]));
  const behind = spawn('bash', ['-c', `${locks.map(f => `flock ${f}`).join(' ')} sleep 60 >/dev/null 2>&1 </dev/null & echo $!`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  await new Promise(ok => behind.stdout.once('data', ok));
  try {
    const w = start(dir, { terminals: pids });
    const page = await w.open();
    await until(() => page.data().sessions.filter(s => s.tool === 'codex').length === 3 || (page.send('refresh'), false), 'the three chats');
    const shown = () => w.terminals.map(t => t.shown);
    page.send({ jump: CODEX_ID });
    await until(() => shown().some(Boolean), 'the terminal');
    assert.deepStrictEqual(shown(), [0, 0, 1]);
    page.send({ jump: fresh });
    await until(() => shown()[1], 'the terminal it began in');
    assert.deepStrictEqual([shown(), w.asked], [[0, 1, 1], []]);
    page.send({ jump: old });
    await until(() => w.said('QuotaBoo can\'t tell which Codex terminal in "zebra-shop" has this chat.'), 'the message');
    assert.deepStrictEqual(shown(), [0, 1, 1]); // better none than a wrong one
    w.terminals[0].name = '⠹ Count the zebras | zebra-shop'; // Codex writes this on its tab
    page.send({ jump: old });
    await until(() => shown()[0], 'the terminal with its name');
  } finally {
    for (const p of [...pids, -behind.pid]) try { process.kill(p); } catch { /* ended */ }
  }
});

const needsTmux = { skip: !linux || !require('../platform.js').findBin('tmux') };
async function withSharedChat(name, run) {
  const { dir, project } = home(name);
  Object.assign(process.env, envOf(dir), { TERM: 'xterm' }); // with a tmux server of its own
  const tmux = (...args) => new Promise((ok, no) => execFile('tmux', ['-L', 'quotaboo', '-f', '/dev/null', ...args], (e, out) => (e ? no(e) : ok(out.trim()))));
  let viewer;
  try {
    const pid = Number(await tmux('new-session', '-d', '-P', '-F', '#{pane_pid}', '-c', project, 'exec sleep 60'));
    put(`${dir}/claude/sessions/1.json`, JSON.stringify({ ...readJson(`${dir}/claude/sessions/1.json`), pid }));
    const shell = spawn('bash', ['-c', 'script -qfc "tmux -L quotaboo attach-session" /dev/null >/dev/null 2>&1 </dev/null & echo $!'], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    viewer = Number(await new Promise(ok => shell.stdout.once('data', ok)));
    const viewers = async n => { for (let i = 0; i < 200; i++) { if ((await tmux('list-clients')).split('\n').filter(Boolean).length === n) return; await new Promise(ok => setTimeout(ok, 20)); } assert.fail(`not ${n} viewers`); };
    await viewers(1);
    await run({ dir, project, tmux, viewer, detach: async () => { process.kill(viewer); viewer = null; await viewers(0); } });
  } finally {
    await tmux('kill-server').catch(() => {});
    if (viewer) try { process.kill(viewer); } catch { /* ended */ }
  }
}

test('jump: a chat in a shared terminal is where tmux shows it, and can be shown again', needsTmux, async () => {
  await withSharedChat('shared', async ({ dir, project, viewer, detach }) => {
    const w = start(dir, { terminals: [1, viewer] });
    const page = await w.open();
    page.send({ jump: ID });
    await until(() => w.terminals[1].shown, 'the terminal that shows it');
    assert.deepStrictEqual([w.terminals.length, w.terminals[0].shown, w.asked], [2, 0, []]);
    await detach();
    w.terminals.length = 0;
    page.send({ jump: ID });
    await until(() => w.terminals[0]?.sent.length, 'a terminal that shows it again');
    assert.deepStrictEqual([w.terminals[0].name, w.terminals[0].cwd, w.asked], ['Claude: Zebra checkout', project, []]);
    assert.match(w.terminals[0].sent[0], /tmux'? -L quotaboo attach-session -t '\$0'$/);
  });
});

test('recovery: a saved point opens for review and becomes a new chat, also when its log is gone', async () => {
  const { dir, project, handoffs } = home('point', { config: { recovery: true } });
  const w = start(dir, { choose: toCodex });
  const page = await w.open();
  assert.deepStrictEqual(page.data().recovery.map(p => [p.id, p.tool, 'text' in p, 'file' in p]), [[ID, 'claude', false, false]]); // the page gets no chat text
  fs.rmSync(`${dir}/claude`, { recursive: true });
  page.send({ recover: ID, tool: 'claude' });
  const review = await w.review();
  const form = loadPage(review);
  assert.match(form.field.value, /Paint the zebra[\s\S]*The zebra has stripes now\./);
  form.type(form.field.value.replace('Paint the zebra', 'Paint it'));
  form.send.onclick();
  await until(() => w.said(/^Continued in Codex/), 'the new chat');
  const [note] = handoffs();
  assert.ok(/^claude-/.test(note) && w.terminals[0].cwd === project && w.terminals[0].sent[0].includes(note));
  const text = fs.readFileSync(`${dir}/data/handoffs/${note}`, 'utf8');
  assert.ok(text.includes('Paint it') && !text.includes('Paint the zebra'));

  // A point that is gone gives a message, and one can't be opened after recovery is turned off.
  fs.rmSync(`${dir}/data/checkpoints`, { recursive: true });
  page.send({ recover: ID, tool: 'claude' });
  await until(() => w.said(/couldn't continue this chat/), 'the message');
  page.send({ set: 'recovery', value: false });
  await until(() => page.data().settings.recovery === false, 'the setting');
  w.asked.length = 0;
  page.send({ recover: ID, tool: 'claude' });
  await moment();
  assert.deepStrictEqual([w.asked, w.panels.length], [[], 2]);
});

test('project notes: an inventory without private names, secrets or code that runs', () => {
  const { projectNotes } = require('../project.js');
  const at = path.join(root, 'notes', 'shop');
  const marker = path.join(root, 'notes', 'ran');
  const run = `require('fs').writeFileSync(${JSON.stringify(marker)}, '');\n`;
  for (const f of ['.env', '.env.local', '.git/config', '.ssh/id_rsa', 'server.key', 'server.pem', 'credentials.json', 'my-secret.js', 'api-keys.md', 'passwords.md', 'private/plan.md',
    'src/.hidden.js', 'src/secret.js', 'src/db-credentials.ts', 'src/private/a.js', 'src/keys/a.js', 'src/key.py', 'src/.env', 'secrets/a.js', 'node_modules/x/index.js', 'dist/a.js']) put(path.join(at, f), 'LEAK=1');
  for (const f of ['src/app.js', 'src/keyboard.js', 'src/ui/a.js', 'index.js', 'eslint.config.js', 'Makefile', 'CONTRIBUTING.md']) put(path.join(at, f), run);
  put(path.join(at, 'package.json'), `\uFEFF${JSON.stringify({ main: './index.js', scripts: { build: `node -e "${run}"`, preinstall: 'exit 1' } })}`);
  put(path.join(at, 'README.md'), ['# Shop', '## Password: hunter2hunter2', '```sh', '# not a heading', '```', '~~~~', '~~~', '# nor this', '~~~~', `## Token ${'sk-'}abcdefghij0123456789`, `### ${'long '.repeat(9000)}`, '#### too deep'].join('\n'));
  put(path.join(at, '.editorconfig'), '[*]\nindent_size = 2\nsecret = LEAK\n');
  const text = projectNotes(at);
  assert.deepStrictEqual(text.split('\n').filter(l => /leak|not a heading|nor this|too deep|hunter2|abcdefghij|exit 1|writeFile/i.test(l)), []);
  assert.doesNotMatch(text, /\.env|\.git|\.ssh|id_rsa|server|credential|my-secret|api-keys|passwords|private|hidden|secret\.js|secrets|key\.py|- keys|, keys|node_modules|dist/);
  assert.match(text, /^# shop\n[\s\S]*## Architecture\n- Shop\n- Password: \[removed\]\n- Token \[removed\]\n- long [\s\S]*## Folders\n- src\/ — app\.js, keyboard\.js, ui\n[\s\S]*## Key files\n- index\.js\n[\s\S]*## Project scripts\n- build\n- preinstall\n[\s\S]*- indent_size = 2\n- See CONTRIBUTING\.md\n[\s\S]*## Decisions and open work\n$/);
  assert.strictEqual(text.match(/^- index\.js$/gm).length, 1);
  assert.ok(text.length < 18000 && !fs.existsSync(marker));

  // Odd, private and outside values for the main file, and files that are too large.
  for (const main of [7, { a: 1 }, 'config/secret.js', '../other/a.js', '.env']) {
    put(path.join(at, 'package.json'), JSON.stringify({ main }));
    assert.doesNotMatch(projectNotes(at), /secret|\.\.|\.env|object|- 7$/m);
  }
  put(path.join(at, 'README.md'), `# Shop\n${'x'.repeat(200 * 1024)}`);
  put(path.join(at, 'package.json'), '{ broken');
  assert.match(projectNotes(at), /^# shop\n[\s\S]*## Folders/);
});

test('project notes: files that can\'t be read are left out', { skip: (WIN || process.getuid() === 0) && 'every file can be read here' }, () => {
  const { projectNotes } = require('../project.js');
  const at = path.join(root, 'locked', 'shop');
  for (const f of ['README.md', 'package.json', '.editorconfig', 'src/a.js', 'main.go']) put(path.join(at, f), '# x');
  for (const f of ['README.md', 'package.json', '.editorconfig', 'src']) fs.chmodSync(path.join(at, f), 0);
  const text = projectNotes(at);
  fs.chmodSync(path.join(at, 'src'), 0o700); // so it can be deleted afterwards
  assert.match(text, /## Folders\n- src\/\n[\s\S]*- main\.go/);
});

test('export and import with a password: typed twice, asked again when wrong, and never an argument', async () => {
  const { dir, project } = home('locked');
  put(`${project}/a.txt`, 'stripes');
  const target = path.join(dir, 'out.quotaboo');
  const answers = { 'Export: password': ['a long password', 'a long passwort', 'a long password'], 'Import: password': ['', 'not this one', 'a long password'] };
  const saved = [];
  const w = start(dir, { choose: (kind, title, items) => {
    if (answers[title]) return answers[title].shift();
    if (kind === 'save') { saved.push(title); return { fsPath: target }; }
    if (kind === 'open') return [{ fsPath: title === 'Import' ? target : dir }];
    if (/^Import "/.test(title)) return 'Import';
    if (title === 'Export: select chats') return items;
    return kind === 'pick' ? items[0] : undefined;
  } });
  const page = await w.open();
  page.send({ exportFolder: project });
  await until(() => w.said(/^Exported .* Protected with your password\./), 'the export');
  assert.deepStrictEqual([saved.length, answers['Export: password'].length], [1, 0]);
  const bytes = fs.readFileSync(target);
  assert.ok(bytes.subarray(0, 8).equals(Buffer.from('QuotaBoo')) && !bytes.includes('zebra'));
  page.send('importChats');
  await until(() => w.said(/^Imported /), 'the import');
  assert.deepStrictEqual(answers['Import: password'], []);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'zebra-shop-2', 'a.txt'), 'utf8'), 'stripes');
  assert.ok(!w.asked.some(a => /a long pass/.test(JSON.stringify(a))));
  // Stopping at the password ends the export, and too short a one is refused while typing.
  answers['Export: password'] = [undefined];
  page.send({ exportFolder: project });
  await until(() => !answers['Export: password'].length, 'the question');
  await moment();
  assert.strictEqual(saved.length, 1);
});

test('backups: set up with a folder and a password, then made by themselves', async () => {
  const { dir } = home('backups');
  const folder = path.join(dir, 'copies');
  fs.mkdirSync(folder);
  const passwords = ['a long password', 'a long password'];
  const w = start(dir, { choose: (kind, title) => (title === 'Backups: password' ? passwords.shift() : kind === 'open' ? [{ fsPath: folder }] : undefined) });
  const page = await w.open();
  assert.strictEqual(page.posted.filter(m => m.data).pop().data.backup, null);
  page.send('backupNow'); // nothing is set up yet
  page.send('backupSetup');
  await until(() => names(folder).some(n => /\.quotaboo$/.test(n)), 'the first backup');
  const saved = readJson(`${dir}/data/config.json`);
  assert.deepStrictEqual([saved.backups, saved.backup.folder, Object.keys(saved.backup.lock).sort()], ['daily', folder, ['cost', 'key', 'salt']]);
  assert.ok(!JSON.stringify(saved).includes('a long password'));
  const shown = await until(() => page.posted.filter(m => m.data?.backup?.last).pop()?.data.backup, 'the page to show it');
  assert.deepStrictEqual([shown.folder, shown.locked, shown.count, shown.due], [folder, true, 1, false]);
  page.send('backupNow');
  await until(() => w.said(/^Backed up 1 chat /), 'the second backup');
  assert.strictEqual(names(folder).length, 2);
});

test('several computers: share through a folder, and stop again', async () => {
  const { dir } = home('computers');
  const folder = path.join(dir, 'Dropbox');
  fs.mkdirSync(folder);
  const other = path.join(folder, 'quotaboo-usage-00000000000000aa.json');
  put(other, JSON.stringify({ quotaboo: 'usage', version: 1, name: 'Laptop', at: Date.now(), tools: {} }));
  const w = start(dir, { choose: (kind, title) => (kind === 'open' ? [{ fsPath: folder }] : /name of this computer/.test(title) ? ' Desk ' : title === 'Stop sharing usage?' ? 'Stop' : undefined) });
  const page = await w.open();
  page.send('syncSetup');
  const shown = await until(() => page.posted.filter(m => m.data?.sync).pop()?.data.sync, 'the page to show it');
  assert.deepStrictEqual([shown.name, shown.folder, shown.error, shown.computers.map(c => c.name)], ['Desk', folder, null, ['Laptop']]);
  const mine = names(folder).filter(n => n !== path.basename(other));
  assert.match(mine.join(), /^quotaboo-usage-[0-9a-f]{16}\.json$/);
  assert.ok(!/zebra/i.test(fs.readFileSync(path.join(folder, mine[0]), 'utf8')));
  page.send('syncStop');
  await until(() => names(folder).length === 1, 'its file to go');
  assert.ok(fs.existsSync(other));
  await until(() => page.posted.filter(m => m.data).pop().data.sync === null, 'the page to show that it stopped');
});

test('messages from the page: unknown ids and values do nothing', async () => {
  const { dir, project } = home('odd');
  put(path.join(project, 'README.md'), '# Zebra shop');
  put(`${dir}/outside.md`, 'not for the page');
  const w = start(dir, { choose: (kind, title, items) => (kind === 'pick' && !/^Select a chat/.test(title) ? items[0] : undefined) });
  const page = await w.open();
  const settled = readJson(`${dir}/data/config.json`);
  w.asked.length = 0;
  const outside = `${dir}/outside.md`;
  const odd = [null, 7, '', [], {}, 'nothing', { jump: 'x' }, { jump: { id: ID } }, { projectNotes: dir }, { projectNotes: `${project}/..` }, { recover: ID, tool: 'claude' }, { recover: '../../config', tool: 'claude' }, { cleanup: [outside] }, { reveal: outside },
    { reopen: 'x' }, { hideTip: 'x' }, { copyEffort: 'x' }, { setUp: 'x', on: true }, { openFolder: dir }, { exportFolder: dir }, { exportChat: 'x' }, { folderLimit: dir, tool: 'claude' }, { compact: 'x' },
    { continueChat: { id: ID, tool: 'claude', name: 'x', notes: true, file: outside } }, { resetUsed: '../x' }, { setPlanDate: '__proto__' }];
  for (const m of odd) page.send(m);
  await moment();
  assert.deepStrictEqual([w.asked, w.panels.length, w.terminals.length, w.docs, w.ran], [[], 1, 0, [], []]);
  page.send({ continueChat: 'x' }); // offers the list instead
  page.send({ set: 'nothing', value: 1 });
  page.send({ set: '__proto__', value: { privacy: true } });
  page.send({ autoCompact: 'nope', value: 200 });
  await until(() => w.asked.length === 4, 'the answers');
  assert.deepStrictEqual(w.asked.map(a => a.text), ['Select a chat to continue', 'QuotaBoo: Unknown setting.', 'QuotaBoo: Unknown setting.', 'QuotaBoo: Unknown tool.']);
  await moment();
  assert.ok(fs.existsSync(outside) && w.panels.length === 1);
  assert.deepStrictEqual(readJson(`${dir}/data/config.json`), settled);

  // A known one still works: the inventory opens as a new document.
  page.send({ projectNotes: project });
  await until(() => w.docs.length, 'the project notes');
  assert.match(w.docs[0].content, /^# zebra-shop\n[\s\S]*- Zebra shop/);
});

// ---- Reopening chats after VS Code closed

const listsIn = dir => names(`${dir}/data/open-chats`).map(n => readJson(`${dir}/data/open-chats/${n}`, null)).filter(Boolean);
const listed = dir => listsIn(dir).flatMap(r => r.chats.map(c => c.id));
const closesWith = dir => fs.rmSync(`${dir}/claude/sessions/1.json`, { force: true }); // its program ends too
// A home whose window was closed with a chat in one of its terminals.
async function closedWindow(name, more) {
  const h = home(name, more);
  start(h.dir, { terminals: [process.ppid], folders: [h.project] });
  await until(() => listed(h.dir).length, 'the list');
  await stop();
  closesWith(h.dir);
  return h;
}
const questions = w => w.asked.filter(a => /open when this window closed/.test(a.text));

test('reopen: reconnect a detached chat, then resume in a new shared pane after the tmux server restarts', needsTmux, async () => {
  await withSharedChat('reopen-shared', async ({ dir, project, viewer, detach, tmux }) => {
    const options = { folders: [project], choose: (kind, text, items) => items.find(i => i === 'Reopen') };
    const saved = () => listsIn(dir).flatMap(r => r.chats).find(c => c.id === ID)?.pane;
    start(dir, { ...options, terminals: [viewer] });
    const original = await until(saved, 'the shared chat, by the viewer of its pane');
    await stop();
    const reload = start(dir, { ...options, terminals: [viewer] });
    await reload.open();
    await moment();
    assert.equal(questions(reload).length, 0); // VS Code already reconnected
    assert.strictEqual(saved(), original);
    await stop();
    await detach();
    const next = start(dir, options);
    await until(() => next.terminals[0]?.sent.length, 'the attachment');
    assert.match(next.terminals[0].sent[0], /attach-session -t '\$0'$/);
    assert.equal(await tmux('list-panes', '-a', '-F', '#{pane_current_command}'), 'sleep');
    assert.strictEqual(saved(), original);
    await stop();
    closesWith(dir);
    await tmux('kill-server');
    // Session zero now belongs to somebody else. Never paste a command into it.
    await tmux('new-session', '-d', '-c', project, 'exec sleep 60');
    put(`${dir}/data/config.json`, JSON.stringify({ setupDone: true, reopen: 'always' }));
    const boot = start(dir, options);
    await until(() => boot.terminals[0]?.sent.length, 'a new shared session');
    assert.equal(questions(boot).length, 0);
    assert.match(boot.terminals[0].sent[0], /attach-session -t '\$1'$/);
    assert.notStrictEqual(saved(), original);
    assert.equal(await tmux('display-message', '-p', '-t', '$1', '#{@quotaboo-chat}'), 'claude:' + ID);
    const screen = (await tmux('capture-pane', '-t', '$1', '-p')).replace(/\n/g, '');
    assert.ok(screen.includes(`--resume '${ID}'`), screen);
    assert.equal(await tmux('capture-pane', '-t', '$0', '-p'), '');
  });
});

test('reopen: the next window offers the chat, and opens it in full in its own folder', async () => {
  const { dir, project } = await closedWindow('reopen');
  const w = start(dir, { folders: [project], choose: (kind, text, items) => items.find(i => i === 'Reopen') });
  await until(() => w.terminals.length, 'the terminal');
  const [t] = w.terminals;
  assert.deepStrictEqual(questions(w).map(a => [a.text, a.items]), [['1 chat was open when this window closed.', ['Reopen', 'Not now']]]);
  assert.deepStrictEqual([t.name, t.cwd, t.shown, t.sent.length], ['Claude: Zebra checkout', project, 1, 1]);
  assert.match(t.sent[0], new RegExp(`claude(\\.cmd)?' --resume '${ID}'$`, 'i')); // nothing is said in the chat
  await until(() => listed(dir)[0] === ID, 'the list'); // so it isn't lost if this window crashes too
  await stop();
  // The window closed before the chat was seen: it is offered again.
  const again = start(dir, { folders: [project] });
  await until(() => questions(again).length, 'the question');
});

test('reopen: nothing is offered in another project, when the chat still runs, or after "Not now"', async () => {
  const { dir, project } = home('reopen-not');
  start(dir, { terminals: [process.ppid], folders: [project] });
  await until(() => listed(dir).length, 'the list');
  await stop();
  // Reload Window: the terminal and the chat in it go on.
  const reloaded = start(dir, { terminals: [process.ppid], folders: [project] });
  await reloaded.open();
  await until(() => listsIn(dir).length === 1 && listed(dir).length, 'the list');
  await moment();
  assert.deepStrictEqual([questions(reloaded), reloaded.panels.at(-1).data().closed], [[], null]);
  await stop();
  closesWith(dir);

  const other = path.join(dir, 'farm');
  fs.mkdirSync(other);
  const elsewhere = start(dir, { folders: [other] });
  const page = await elsewhere.open();
  const shown = (await until(() => page.data()?.closed, 'the closed chats')).windows;
  assert.deepStrictEqual([questions(elsewhere), shown.map(x => [x.name, x.place, x.chats.map(c => c.name)])], [[], [['zebra-shop', project, ['Zebra checkout']]]]);
  page.send({ reopenClosed: shown[0].key });
  assert.deepStrictEqual(elsewhere.ran.at(-1).slice(0, 2), ['vscode.openFolder', { fsPath: project }]); // where it is offered
  await stop();

  const later = start(dir, { folders: [project], choose: (kind, text, items) => items.find(i => i === 'Not now') });
  await until(() => questions(later).length, 'the question');
  await until(() => listsIn(dir).some(r => r.closed[0]?.asked), 'the answer to be kept');
  await stop();
  const last = start(dir, { folders: [project] });
  const lastPage = await last.open();
  await until(() => lastPage.data()?.closed?.here.length === 1, 'the closed chat');
  await moment();
  assert.deepStrictEqual(questions(last), []);
  lastPage.send({ reopenClosed: `claude:${ID}` });
  await until(() => last.terminals.length === 1, 'the terminal');
});

test('reopen: a chat you closed yourself is not offered, and a window that shuts down closes none', async () => {
  const { dir, project } = home('reopen-self');
  const w = start(dir, { terminals: [process.ppid, 1], folders: [project] });
  await until(() => listed(dir).length, 'the list');
  const [t] = w.terminals;
  w.closeTerminal(w.terminals[1], 3); // another one
  w.closeTerminal(t, 1);
  assert.deepStrictEqual(listed(dir), [ID]);
  w.closeTerminal(t, 3);
  assert.deepStrictEqual(listed(dir), []);
});

test('reopen: a chat of another program and one without messages are left out', async () => {
  const { dir, project } = home('reopen-empty');
  const w = start(dir, { terminals: [1], folders: [project] });
  await w.open();
  await moment();
  assert.deepStrictEqual(listsIn(dir), []);
  await stop();
  fs.rmSync(`${dir}/claude/projects`, { recursive: true });
  const empty = start(dir, { terminals: [process.ppid], folders: [project] });
  await empty.open();
  await moment();
  assert.deepStrictEqual(listsIn(dir), []);
});

// The AIs' own extensions, as far as opening a chat goes.
const EXTENSIONS = { 'anthropic.claude-code': {}, 'openai.chatgpt': { contributes: { customEditors: [{ viewType: 'chatgpt.conversationEditor' }] } }, 'google.google-antigravity': {} };
const OPENS = ['claude-vscode.primaryEditor.open', 'antigravity.openConversation'];
const opens = w => w.ran.filter(([k]) => /Editor\.open$|openConversation$|openWith$|^link$/.test(k));
const claudeTab = label => ({ label, input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } });
const yes = (kind, text, items) => (kind === 'pick' ? items : items.find(i => /^Reopen/.test(i)));

test('reopen: a chat in Claude\'s side panel comes back there, unless Claude did that already', async () => {
  // This process stands for the part of VS Code that runs the extensions.
  const { dir, project } = home('reopen-panel', { pid: process.pid });
  start(dir, { folders: [project] });
  await until(() => listed(dir).length, 'the list');
  assert.deepStrictEqual(listsIn(dir)[0].chats.map(c => [c.id, c.panel]), [[ID, true]]);
  await stop();
  // Reload Window: Claude's own program goes on, or starts again before the question.
  const reloaded = start(dir, { folders: [project], installed: EXTENSIONS, can: OPENS });
  await until(() => listed(dir).length === 1 && listsIn(dir).length === 1 && !listsIn(dir)[0].left, 'the list');
  await moment();
  assert.deepStrictEqual(questions(reloaded), []);
  await stop();
  closesWith(dir);

  // VS Code brought back its tab, in which nothing runs until you look at it. Other tabs don't count.
  const kept = start(dir, { folders: [project], installed: EXTENSIONS, can: OPENS, tabs: [{ label: 'a.js' }, claudeTab('Zebra checkout ')] });
  await until(() => listsIn(dir).length === 0, 'the list to be empty');
  await moment();
  assert.deepStrictEqual(questions(kept), []);
  await stop();

  home('reopen-panel', { pid: process.pid });
  start(dir, { folders: [project] });
  await until(() => listed(dir).length, 'the list');
  await stop();
  closesWith(dir);
  const w = start(dir, { folders: [project], installed: EXTENSIONS, can: OPENS, choose: yes, tabs: [{ label: 'Zebra checkout' }, claudeTab('Claude Code')] });
  await until(() => opens(w).length, 'the side panel');
  assert.deepStrictEqual([questions(w).length, opens(w), w.active, w.terminals], [1, [['claude-vscode.primaryEditor.open', ID]], ['anthropic.claude-code'], []]);
  await until(() => listsIn(dir)[0]?.chats[0]?.panel, 'the list'); // still known as a side panel
  await stop();
  // A version without that command is asked with its link, and without the extension a terminal has to do.
  const older = start(dir, { folders: [project], installed: EXTENSIONS, choose: yes });
  await until(() => opens(older).length, 'the link');
  assert.deepStrictEqual(opens(older), [['link', `vscode://anthropic.claude-code/open?session=${ID}`]]);
  await stop();
  const none = start(dir, { folders: [project], choose: yes });
  await until(() => none.terminals.length && none.said('Claude opened in a terminal, because its extension is missing.'), 'the terminal');
  assert.match(none.terminals[0].sent[0], new RegExp(`--resume '${ID}'$`));
});

test('reopen: Codex and Antigravity side panels, by the program that holds each chat', { skip: !linux }, async () => {
  const { dir, project } = home('reopen-hosts', { pid: 2 ** 22 + 5 });
  const at = new Date().toISOString();
  const [a1, a2] = ['a1', 'a2'].map(n => `${n.repeat(4)}-1111-4222-8333-444444444444`);
  put(`${dir}/codex/sessions/rollout-x-${CODEX_ID}.jsonl`, lines([{ type: 'session_meta', timestamp: at, payload: { id: CODEX_ID, cwd: project } }, { type: 'turn_context', timestamp: at, payload: { model: 'g' } },
    { type: 'event_msg', timestamp: at, payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'Paint' }] } } },
    { type: 'event_msg', timestamp: at, payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 5, output_tokens: 5 }, total_token_usage: { total_tokens: 10 } } } }]));
  const logs = {};
  for (const [i, id] of [a1, a2].entries()) {
    const log = path.join(dir, 'gemini/antigravity/brain', id, '.system_generated/logs/transcript.jsonl');
    const created_at = new Date(Date.now() - i * 60e3).toISOString();
    put(log, lines([{ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at, content: '<USER_REQUEST>\nPaint\n</USER_REQUEST>' }, { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at, model: 'gemini-9', input_tokens: 9, output_tokens: 2, content: 'Done.' }]));
    logs[log] = { name: `Zebra ${id.slice(0, 2)}`, cwd: project };
  }
  put(`${dir}/data/imported/logs.json`, JSON.stringify(logs));
  const locks = [`${dir}/codex/thread-writer-locks/${CODEX_ID}.lock`, ...[a1, a2].map(id => `${dir}/gemini/antigravity/presence/${id}.lock`)];
  const hold = locks.map(f => { put(f, ''); return spawn('flock', ['-o', f, 'sleep', '60'], { stdio: 'ignore', detached: true }); });
  const release = () => { for (const p of hold) try { process.kill(-p.pid); } catch { /* ended */ } };
  try {
    const inodes = locks.map(f => `:${fs.statSync(f).ino} `);
    await until(() => { const t = fs.readFileSync('/proc/locks', 'utf8'); return inodes.every(i => t.includes(i)); }, 'the locks');
    start(dir, { folders: [project] });
    await until(() => listed(dir).length === 3, 'the list');
    assert.ok(listsIn(dir)[0].chats.every(c => c.panel));
  } finally { release(); }
  await stop();

  // Codex's tab is back by itself, so only Antigravity's chats are offered. Its side panel holds one of them.
  const w = start(dir, { folders: [project], installed: EXTENSIONS, can: OPENS, choose: yes, tabs: [{ label: 'Codex', input: { uri: { scheme: 'openai-codex', path: `/local/${CODEX_ID}` } } }] });
  await until(() => w.said('Antigravity shows one chat at a time, so 1 more is in the Sessions tab.'), 'the message');
  assert.deepStrictEqual([questions(w).map(q => q.text), opens(w)], [['2 chats were open when this window closed.'], [['antigravity.openConversation', a1]]]);
  await until(() => listsIn(dir).some(l => l.closed.length === 1 && l.closed[0].id === a2), 'the rest');
  await stop();

  const chat = { id: CODEX_ID, tool: 'codex', name: 'Zebra', path: project, panel: true };
  const left = () => { for (const n of names(`${dir}/data/open-chats`)) fs.rmSync(`${dir}/data/open-chats/${n}`); put(`${dir}/data/open-chats/${2 ** 22 + 5}-00000001.json`, JSON.stringify({ pid: 2 ** 22 + 5, app: 'Visual Studio Code', workspace: null, folders: [project], at: Date.now(), left: true, chats: [chat], closed: [] })); };
  for (const [installed, expected] of [[EXTENSIONS, ['vscode.openWith', `openai-codex://route/local/${CODEX_ID}`, 'chatgpt.conversationEditor', { preview: false }]], [{ 'openai.chatgpt': {} }, ['link', `vscode://openai.chatgpt/local/${CODEX_ID}`]]]) {
    left();
    const codex = start(dir, { folders: [project], installed, choose: yes });
    await until(() => opens(codex).length, 'the tab');
    assert.deepStrictEqual([opens(codex), codex.terminals], [[expected], []]);
    await stop();
  }
});

test('reopen: a chat of a second account comes back in that account', async () => {
  const { dir, project } = home('reopen-account', { pid: process.pid });
  const work = `${dir}/claude-work`;
  fs.renameSync(`${dir}/claude`, work);
  fs.mkdirSync(`${dir}/claude`);
  put(`${dir}/data/config.json`, JSON.stringify({ setupDone: true, accounts: [{ key: 'claude-2', name: 'Work', home: work }] }));
  put(`${dir}/data/claude-2-limits.json`, JSON.stringify({ tried: Date.now() }));
  start(dir, { folders: [project] });
  await until(() => listed(dir).length, 'the list');
  assert.deepStrictEqual(listsIn(dir)[0].chats.map(c => [c.id, c.tool, c.panel]), [[ID, 'claude-2', true]]);
  await stop();
  fs.rmSync(`${work}/sessions`, { recursive: true });
  const saved = names(`${dir}/data/open-chats`).map(n => [`${dir}/data/open-chats/${n}`, fs.readFileSync(`${dir}/data/open-chats/${n}`, 'utf8')]);

  // Claude's side panel uses the first account here, so the chat can't be opened in it.
  const w = start(dir, { folders: [project], installed: EXTENSIONS, can: OPENS, choose: yes });
  await until(() => w.terminals.length, 'the terminal');
  assert.deepStrictEqual([opens(w), w.terminals[0].name], [[], 'Claude · Work: Zebra checkout']);
  assert.match(w.terminals[0].sent[0], WIN ? /^\$env:CLAUDE_CONFIG_DIR='.*claude-work'; / : new RegExp(`^env CLAUDE_CONFIG_DIR='${work}' .*--resume '${ID}'$`));
  await until(() => w.said('Claude · Work opened in a terminal, because side panels here use another account.'), 'the message');
  await stop();

  // It does when the side panel is set to that account.
  for (const n of names(`${dir}/data/open-chats`)) fs.rmSync(`${dir}/data/open-chats/${n}`);
  for (const [f, text] of saved) put(f, text);
  const same = start(dir, { folders: [project], installed: EXTENSIONS, can: OPENS, choose: yes, panelEnv: [{ name: 'CLAUDE_CONFIG_DIR', value: work }] });
  await until(() => opens(same).length, 'the side panel');
  assert.deepStrictEqual([opens(same), same.terminals], [[['claude-vscode.primaryEditor.open', ID]], []]);
});

test('reopen: several chats, some of which can not be opened', async () => {
  const { dir, project } = await closedWindow('reopen-many');
  const [file] = names(`${dir}/data/open-chats`);
  const list = readJson(`${dir}/data/open-chats/${file}`);
  const log = fs.readFileSync(`${dir}/claude/projects/p/${ID}.jsonl`);
  const more = ['1', '2', '3'].map(n => ({ ...list.chats[0], id: ID.replace(/^0/, n), name: `Zebra ${n}` }));
  more[2].path = path.join(dir, 'unplugged');
  for (const c of more.slice(0, 2)) put(`${dir}/claude/projects/p/${c.id}.jsonl`, log);
  const gone = { ...list.chats[0], id: ID.replace(/^0/, '4'), name: 'Deleted' };
  put(`${dir}/data/open-chats/${file}`, JSON.stringify({ ...list, chats: [...list.chats, ...more, gone] }));

  const w = start(dir, { folders: [project], choose: (kind, text, items) => (kind === 'pick' ? items.filter(i => i.label !== 'Zebra 1') : items.find(i => i === 'Choose…')) });
  const page = await w.open();
  await until(() => w.terminals.length === 2, 'two terminals');
  assert.deepStrictEqual(questions(w).map(a => [a.text, a.items]), [["3 chats were open when this window closed. 2 more can't be found.", ['Reopen all', 'Choose…', 'Not now']]]);
  assert.deepStrictEqual(w.terminals.map(t => [t.name, t.shown]).sort(), [['Claude: Zebra 2', 0], ['Claude: Zebra checkout', 1]].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((x, i, all) => [x[0], w.terminals.find(t => t.name === x[0]).shown]));
  assert.strictEqual(w.terminals.reduce((n, t) => n + t.shown, 0), 1); // only the first comes to the front
  const rest = await until(() => { const c = page.data()?.closed?.here; return c?.length === 3 && c; }, 'the rest');
  assert.deepStrictEqual(rest.map(c => [c.name, c.problem]).sort(), [['Deleted', 'Chat not found'], ['Zebra 1', null], ['Zebra 3', 'Folder not found']]);
  page.send({ reopenClosed: 'claude:nothing-like-it' });
  page.send({ reopenClosed: { toString: 'all' } });
  page.send({ reopenClosed: 'all' }); // all that can be
  await until(() => w.terminals.length === 3, 'the last one');
  assert.strictEqual(w.terminals[2].name, 'Claude: Zebra 1');
});

test('reopen: always, off, and without names in Privacy mode', async () => {
  const always = await closedWindow('reopen-always', { config: { reopen: 'always' } });
  let w = start(always.dir, { folders: [always.project] });
  await until(() => w.terminals.length === 1 && w.said('Reopened 1 chat.'), 'the terminal');
  assert.deepStrictEqual(questions(w), []);
  await stop();

  const secret = await closedWindow('reopen-private', { config: { privacy: true } });
  w = start(secret.dir, { folders: [secret.project], choose: (kind, text, items) => items.find(i => i === 'Reopen') });
  const page = await w.open();
  await until(() => w.terminals.length, 'the terminal');
  assert.strictEqual(w.terminals[0].name, 'Claude');
  assert.doesNotMatch(JSON.stringify([w.asked, page.posted]), /zebra/i);
  await stop();

  const off = await closedWindow('reopen-off');
  put(`${off.dir}/data/config.json`, JSON.stringify({ setupDone: true, reopen: 'off' }));
  w = start(off.dir, { terminals: [process.ppid], folders: [off.project] });
  await w.open();
  await until(() => !names(`${off.dir}/data/open-chats`).length, 'the list to go');
  await w.commands['quotaboo.reopenChats']();
  assert.ok(w.said('Reopening chats is off. Turn it on in Settings.') && !questions(w).length);
});

test('reopen: the command offers every closed chat, and VS Code asks before closing only after a click', async () => {
  const { dir } = await closedWindow('reopen-command');
  const w = start(dir, { folders: [root], choose: (kind, text, items) => (kind === 'pick' ? items : undefined) });
  const page = await w.open();
  await until(() => page.data()?.closed, 'the closed chats');
  assert.strictEqual(page.data().warnsBeforeClose, false);
  await w.commands['quotaboo.reopenChats']();
  await until(() => w.terminals.length === 1, 'the terminal');
  await until(() => page.data()?.closed === null, 'the list to be empty');
  assert.deepStrictEqual(w.ran, []);
  page.send('warnBeforeClose');
  await until(() => page.data().warnsBeforeClose, 'the setting');
  assert.deepStrictEqual(w.ran, [['setting', 'confirmOnExit', 'hasChildProcesses']]);
});

test('reopen: a chat goes back into its restored tab, but never into one that is in use', { skip: !linux && 'needs /proc' }, async () => {
  const { dir, project } = await closedWindow('reopen-tabs');
  const programs = [];
  // A restored tab: a program that runs nothing, in a folder. busy: it has started another one.
  const tab = async (cwd, more, busy) => {
    const p = spawn(process.execPath, ['-e', `${busy ? "require('child_process').spawn('sleep', ['60']);" : ''}console.log(1);process.stdin.resume()`], { cwd, stdio: ['pipe', 'pipe', 'ignore'] });
    programs.push(p);
    await new Promise(ok => p.stdout.once('data', ok));
    return newTerminal({ processId: Promise.resolve(p.pid), state: { isInteractedWith: false }, ...more });
  };
  try {
    const name = 'Claude: Zebra checkout';
    const wrong = [await tab(project, { name }, true), await tab(dir, { name }), await tab(project, { name, state: { isInteractedWith: true } })];
    const plain = await tab(project, { name: 'bash' });
    const own = await tab(project, { name });
    let answer;
    const w = start(dir, { folders: [project], choose: () => new Promise(ok => { answer = ok; }) });
    w.terminals.push(...wrong, plain, own);
    await until(() => answer, 'the question');
    const late = await tab(project, { name }); // opened since, so it isn't a restored one
    w.terminals.unshift(late);
    answer('Reopen');
    await until(() => w.terminals.some(t => t.sent.length), 'the chat');
    await moment();
    assert.deepStrictEqual(w.terminals.filter(t => t.sent.length), [own]);
    assert.deepStrictEqual([own.shown, own.sent.length, w.terminals.length], [1, 1, 6]);
    assert.match(own.sent[0], /--resume/);
  } finally { for (const p of programs) { try { for (const c of fs.readFileSync(`/proc/${p.pid}/task/${p.pid}/children`, 'utf8').trim().split(' ').filter(Boolean)) process.kill(Number(c)); } catch { /* ended */ } p.kill(); } }
});

// ---- Several accounts

// Claude as it answers in a folder: signed in once there is a file named "in".
const signedInWhen = dir => { put(`${dir}/bin/claude`, '#!/bin/sh\n[ "$1" = auth ] || exit 1\n[ -e "$CLAUDE_CONFIG_DIR/in" ] && echo "{\\"loggedIn\\":true,\\"email\\":\\"zebra@example.com\\"}" || echo "{\\"loggedIn\\":false}"\n'); fs.chmodSync(`${dir}/bin/claude`, 0o755); };
const quoted = s => `'${s}'`;

test('accounts: add one, sign in, open a chat in it, rename and remove it', { skip: WIN }, async () => {
  const { dir, project } = home('accounts');
  signedInWhen(dir);
  const work = path.join(dir, '.claude-zebra-zoo');
  const answers = { 'Add an account of': i => i.find(x => x.label === 'Claude'), 'Name for this Claude account': () => 'Zebra Zoo', 'Claude · Zebra Zoo': i => i[0], 'Claude · Zebra Zoo was added. Sign in to see its limits.': () => 'Sign in',
    'New name for Claude · Zebra Zoo': () => 'Zebra Office', 'Remove Claude · Zebra Office from QuotaBoo?': () => 'Remove' };
  const w = start(dir, { folders: [project], choose: (kind, text, items) => answers[text]?.(items) });
  const page = await w.open();
  assert.deepStrictEqual(page.data().accounts.map(a => a.key), ['claude', 'codex', 'grok']);
  page.send('addAccount');
  const terminal = await until(() => w.terminals[0], 'the sign-in');
  assert.deepStrictEqual(terminal.sent, [`env CLAUDE_CONFIG_DIR=${quoted(work)} ${quoted(`${dir}/bin/claude`)} auth login && exit`]);
  assert.strictEqual(fs.statSync(work).mode & 0o777, 0o700); // a sign-in will be in it
  assert.deepStrictEqual(readJson(`${dir}/data/config.json`).accounts, [{ key: 'claude-2', name: 'Zebra Zoo', home: work }]);
  assert.strictEqual(page.data().tools['claude-2'].signedOut, true);
  assert.deepStrictEqual(page.data().accounts.find(a => a.key === 'claude-2'), { key: 'claude-2', ai: 'claude', first: false, name: 'Claude · Zebra Zoo', home: '~/.claude-zebra-zoo' });

  // You sign in, and the terminal closes. The limits are asked again, although that was a moment ago.
  put(`${work}/in`, '');
  put(`${dir}/data/claude-2-limits.json`, JSON.stringify({ ...readJson(`${dir}/data/claude-2-limits.json`), tried: Date.now() - 20e3 }));
  w.closeTerminal(terminal, 0);
  await until(() => page.data().tools['claude-2'].signedOut === undefined, 'the signed-in account');
  assert.doesNotMatch(fs.readFileSync(`${dir}/data/latest-3.json`, 'utf8') + fs.readFileSync(`${dir}/data/claude-2-limits.json`, 'utf8') + fs.readFileSync(`${dir}/data/config.json`, 'utf8'), /example\.com/);

  page.send({ newChat: 'claude-2' });
  const chat = await until(() => w.terminals[0], 'the new chat');
  assert.deepStrictEqual([chat.name, chat.cwd, chat.sent], ['Claude · Zebra Zoo', project, [`env CLAUDE_CONFIG_DIR=${quoted(work)} ${quoted(`${dir}/bin/claude`)}`]]);
  page.send({ newChat: 'claude' }); // the test's own first account isn't in the usual folder
  assert.deepStrictEqual((await until(() => w.terminals[1], 'the other chat')).sent, [`env CLAUDE_CONFIG_DIR=${quoted(`${dir}/claude`)} ${quoted(`${dir}/bin/claude`)}`]);

  page.send({ renameAccount: 'claude-2' });
  await until(() => page.data().tools['claude-2'].name === 'Claude · Zebra Office', 'the new name');
  page.send({ removeAccount: 'claude' }); // the first one stays
  page.send({ removeAccount: 'claude-2' });
  await until(() => !page.data().tools['claude-2'], 'it to go');
  assert.ok(fs.existsSync(`${work}/in`));
  assert.ok(!w.asked.some(a => a.kind === 'error'), JSON.stringify(w.asked));
});

test('accounts: a chat is continued in the account that was chosen', { skip: WIN }, async () => {
  const { dir, project, handoffs } = home('accounts-continue');
  signedInWhen(dir);
  const work = `${dir}/work`;
  put(`${work}/in`, '');
  put(`${work}/projects/p/${CODEX_ID}.jsonl`, lines([{ type: 'user', timestamp: new Date().toISOString(), cwd: project, message: { role: 'user', content: 'Feed the zebra' } }]));
  put(`${dir}/data/config.json`, JSON.stringify({ setupDone: true, accounts: [{ key: 'claude-2', name: 'Work', home: work }] }));
  const w = start(dir, { choose: (kind, title, items) => (kind === 'pick' ? items.find(i => i.label === (/^Continue "/.test(title) ? 'Claude · Work' : 'Default model')) : undefined) });
  const page = await w.open();
  page.send({ continueChat: ID });
  const review = loadPage(await w.review());
  review.send.onclick();
  const t = await until(() => w.terminals[0], 'the chat');
  assert.strictEqual(t.name, 'Claude · Work: Zebra checkout');
  assert.ok(t.sent[0].startsWith(`env CLAUDE_CONFIG_DIR=${quoted(work)} ${quoted(`${dir}/bin/claude`)} 'Read all of `), t.sent[0]);
  assert.match(handoffs()[0], /^claude-/);
  const pick = w.asked.find(a => /^Continue "/.test(a.text)).items;
  assert.deepStrictEqual(pick.filter(i => i.tool).map(i => i.label).slice(0, 2), ['Claude', 'Claude · Work']);
});

test('accounts: Privacy hides their names at once, before the next reading', async () => {
  const { dir } = home('accounts-privacy');
  put(`${dir}/data/config.json`, JSON.stringify({ setupDone: true, accounts: [{ key: 'claude', name: 'Acme Corp' }, { key: 'claude-2', name: 'Acme Zoo', home: `${dir}/work` }] }));
  put(`${dir}/data/claude-limits.json`, JSON.stringify({ tried: Date.now(), at: new Date().toISOString(), plan: 'pro', limits: [{ label: 'session', percent: 20, resetText: '11pm' }] }));
  fs.mkdirSync(`${dir}/work`);
  const w = start(dir);
  const page = await w.open();
  assert.match(w.bar.text + w.bar.tooltip.value, /Acme Corp.*Acme Corp/s);
  page.posted.length = 0;
  page.send({ set: 'privacy', value: true });
  const first = await until(() => page.posted.find(m => m.data?.settings.privacy), 'the page without names');
  assert.doesNotMatch(JSON.stringify(first), /Acme/);
  assert.deepStrictEqual([first.data.tools.claude.name, first.data.tools['claude-2'].name], ['Claude', 'Claude 2']);
  assert.doesNotMatch(w.bar.text + w.bar.tooltip.value, /Acme/);
  assert.match(w.bar.text, /Claude 5h 20%/);
});

test('accounts: of a chat that two accounts have, the chosen one is opened, continued and exported', { skip: WIN }, async () => {
  const { dir, project } = home('accounts-copy', { pid: 2 ** 22 + 5 });
  const work = `${dir}/work`;
  fs.cpSync(`${dir}/claude`, work, { recursive: true });
  put(`${dir}/data/config.json`, JSON.stringify({ setupDone: true, accounts: [{ key: 'claude-2', name: 'Work', home: work }] }));
  put(`${dir}/data/claude-2-limits.json`, JSON.stringify({ tried: Date.now() }));
  let ticked = null;
  const w = start(dir, { choose: (kind, title, items) => { if (title === 'Export: select chats') ticked = items.filter(i => i.picked).map(i => i.c.tool); } });
  const page = await w.open();
  page.send({ search: 'zebra' });
  const items = await until(() => { const r = page.posted.map(m => m.search).filter(r => r && !r.searching).pop(); return r?.items; }, 'the search');
  assert.deepStrictEqual(items.map(i => [i.id, i.tool]).sort(), [[ID, 'claude'], [ID, 'claude-2']]);
  for (const [n, tool] of ['claude-2', 'claude'].entries()) {
    page.send({ reopen: ID, tool });
    const t = await until(() => w.terminals[n], 'the terminal');
    assert.ok(t.sent[0].startsWith(`env CLAUDE_CONFIG_DIR=${quoted(tool === 'claude' ? `${dir}/claude` : work)} `), t.sent[0]);
  }
  page.send({ exportChat: ID, tool: 'claude-2' });
  await until(() => ticked, 'the list of chats');
  assert.deepStrictEqual(ticked, ['claude-2']);
  const { exportTo } = require('../transfer.js');
  assert.strictEqual((await exportTo({ target: `${dir}/one.tar.gz`, folders: [project], ids: [`claude-2:${ID}`] })).chats, 1);
  assert.strictEqual((await exportTo({ target: `${dir}/two.tar.gz`, folders: [project], ids: [ID] })).chats, 2);
});

test('reopen: a window that closes during its first reading leaves the list for the next one', async () => {
  const { dir, project } = await closedWindow('reopen-early');
  const [file] = names(`${dir}/data/open-chats`);
  const before = fs.readFileSync(`${dir}/data/open-chats/${file}`, 'utf8');
  start(dir, { folders: [project] });
  await new Promise(ok => { setImmediate(ok); });
  await stop();
  await moment();
  assert.deepStrictEqual(names(`${dir}/data/open-chats`).map(n => fs.readFileSync(`${dir}/data/open-chats/${n}`, 'utf8')), [before]);
  const w = start(dir, { folders: [project] });
  await until(() => questions(w).length, 'the question');
});

// ---- Chats that a used-up limit has stopped

// Adds a stop to the chat's log. The limit has reset `ago` minutes ago.
function stopAtLimit(dir, { ago = 2, self, id = ID } = {}) {
  const at = new Date(Date.now() - (ago + 30) * 60e3).toISOString();
  const file = `${dir}/claude/projects/p/${id}.jsonl`;
  const before = fs.readFileSync(file, 'utf8').replace(/"timestamp":"[^"]+"/g, `"timestamp":"${at}"`);
  put(file, before + lines([{ type: 'assistant', timestamp: at, error: 'rate_limit', apiError: 'usage_limit_reached', isApiErrorMessage: true, apiErrorParams: { rate_limit_info: { resetsAt: Math.round(Date.now() / 1000) - ago * 60 } },
    message: { id: 'm2', model: '<synthetic>', content: [{ type: 'text', text: "You've hit your 5-hour limit" }], usage: { input_tokens: 0, output_tokens: 0 } } },
  ...(self ? [{ type: 'system', subtype: 'informational', timestamp: at, content: 'Usage limit reached · set to continue automatically at 9pm' }] : [])]));
}
// The same chat again, under another id.
function another(dir, first, more) {
  const id = ID.replace(/^0/, first);
  fs.copyFileSync(`${dir}/claude/projects/p/${ID}.jsonl`, `${dir}/claude/projects/p/${id}.jsonl`);
  put(`${dir}/claude/sessions/${first}.json`, JSON.stringify({ ...readJson(`${dir}/claude/sessions/1.json`), sessionId: id, name: `Zebra ${first}`, ...more }));
  return id;
}
const TYPED = ['\x13', 'continue'];
const offers = w => w.asked.filter(a => /stopped at the limit/.test(a.text)).map(a => [a.text, a.items]);

test('limit: after the reset, a click sends "continue" once', async () => {
  const { dir } = home('go-on');
  stopAtLimit(dir);
  const w = start(dir, { terminals: [1, process.ppid], choose: (kind, text, items) => items.find(i => i === 'Continue') });
  await until(() => w.said('Sent "continue" to 1 chat.'), 'the message');
  assert.deepStrictEqual(offers(w), [['Claude is back. 1 chat stopped at the limit.', ['Continue', 'Not now']]]);
  assert.deepStrictEqual(w.terminals.map(t => t.sent), [[], TYPED]);
  const page = await w.open();
  page.send({ goOn: ID, tool: 'claude' }); // too soon to send it again
  await until(() => w.said(/^Nothing to continue/), 'the answer');
  assert.deepStrictEqual([offers(w).length, w.terminals[1].sent], [1, TYPED]);
  // It didn't help. After two minutes it can be sent again.
  const mark = names(`${dir}/data/reminders`).find(n => n.startsWith(`continue-claude-${ID}-`));
  fs.utimesSync(`${dir}/data/reminders/${mark}`, Date.now() / 1000 - 130, Date.now() / 1000 - 130);
  page.send({ goOn: ID, tool: 'claude' });
  await until(() => w.terminals[1].sent.length === 4, 'the second time');
});

test('limit: "Not now" is remembered, the button stays, and you choose from several', async () => {
  const { dir } = home('go-on-later');
  stopAtLimit(dir);
  const second = another(dir, '2');
  const log = `${dir}/claude/projects/p/${second}.jsonl`;
  put(log, fs.readFileSync(log, 'utf8').replace(/"timestamp":"[^"]+"/g, `"timestamp":"${new Date(Date.now() - 20 * 60e3).toISOString()}"`)); // it stopped later
  let w = start(dir, { terminals: [process.ppid], choose: (kind, text, items) => items.find?.(i => i === 'Not now') });
  await until(() => offers(w).length, 'the question');
  assert.deepStrictEqual(offers(w), [['Claude is back. 2 chats stopped at the limit.', ['Continue all', 'Choose…', 'Not now']]]);
  await stop();
  w = start(dir, { terminals: [process.ppid], choose: (kind, text, items) => (kind === 'pick' ? items.filter(i => i.c.id === second) : undefined) });
  const page = await w.open();
  assert.deepStrictEqual(page.data().sessions.map(s => [s.action, s.stopped.ready]), [['Ready to continue', true], ['Ready to continue', true]]);
  page.send({ goOn: 'x', tool: 'claude' });
  page.send({ goOn: ID, tool: 'codex' });
  page.send({ goOn: 'all', tool: 'claude' });
  await until(() => w.said('Sent "continue" to 1 chat.'), 'the message');
  await idle();
  page.send('refresh');
  await moment();
  await idle();
  assert.deepStrictEqual([offers(w), w.terminals[0].sent], [[], TYPED]); // the other one isn't asked about again
  assert.deepStrictEqual(names(`${dir}/data/reminders`).filter(n => /^continue-claude/.test(n)).map(n => n.includes(second)), [true]);
});

test('limit: a chat that has gone on, or does so by itself, gets nothing', async () => {
  const { dir } = home('go-on-self', { config: { continueAfter: 'always' } });
  stopAtLimit(dir, { self: true });
  let w = start(dir, { terminals: [process.ppid] });
  const page = await w.open();
  await moment();
  assert.deepStrictEqual([page.data().sessions[0].action, offers(w), w.terminals[0].sent], ['Stopped at the limit', [], []]);
  await stop();
  // You typed something between the question and your answer.
  const other = home('go-on-gone');
  stopAtLimit(other.dir);
  const log = `${other.dir}/claude/projects/p/${ID}.jsonl`;
  w = start(other.dir, { terminals: [process.ppid], choose: (kind, text, items) => {
    if (/stopped at the limit/.test(text)) fs.appendFileSync(log, lines([{ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: 'Go on' } }]));
    return items.find(i => i === 'Continue');
  } });
  await until(() => w.said(/^Nothing to continue/), 'the answer');
  assert.deepStrictEqual(w.terminals[0].sent, []);
});

test('limit: automatically, but not long after the reset, and three times a day', async () => {
  const { dir } = home('go-on-alone', { config: { continueAfter: 'always' } });
  stopAtLimit(dir);
  let w = start(dir, { terminals: [process.ppid] });
  await until(() => w.said('Sent "continue" to 1 chat.'), 'the message');
  assert.deepStrictEqual([offers(w), w.terminals[0].sent], [[], TYPED]);
  await stop();
  const mark = `${dir}/data/reminders/continue-claude-${ID}-`;
  for (const n of [1, 2]) put(mark + n, 'auto');
  fs.rmSync(`${dir}/data/reminders/${names(`${dir}/data/reminders`).find(n => n.startsWith(`continue-claude-${ID}-`) && n.length > path.basename(mark).length + 1)}`);
  put(`${mark}3`, 'auto');
  w = start(dir, { terminals: [process.ppid] });
  await until(() => offers(w).length, 'the question');
  assert.deepStrictEqual(w.terminals[0].sent, []);
  await stop();
  const late = home('go-on-late', { config: { continueAfter: 'always' } });
  stopAtLimit(late.dir, { ago: 90 });
  w = start(late.dir, { terminals: [process.ppid] });
  await until(() => offers(w).length, 'the question');
  assert.deepStrictEqual(w.terminals[0].sent, []);
  await stop();
  put(`${late.dir}/data/config.json`, JSON.stringify({ setupDone: true, continueAfter: 'off' }));
  fs.rmSync(`${late.dir}/data/reminders`, { recursive: true });
  fs.rmSync(`${late.dir}/data/latest-3.json`); // it has the earlier setting
  w = start(late.dir, { terminals: [process.ppid] });
  await w.open();
  await moment();
  assert.deepStrictEqual([offers(w), w.terminals[0].sent], [[], []]);
});

test('limit: a side panel is opened, another window types itself, and a terminal elsewhere is named', async () => {
  const { dir } = home('go-on-where', { pid: process.pid });
  stopAtLimit(dir);
  const yes = (kind, text, items) => items.find(i => i === 'Continue');
  let w = start(dir, { installed: EXTENSIONS, can: OPENS, choose: yes });
  await until(() => w.said('1 chat is in a side panel. Type "continue" there.'), 'the message');
  assert.deepStrictEqual(opens(w), [['claude-vscode.primaryEditor.open', ID]]);
  assert.deepStrictEqual(names(`${dir}/data/reminders`).filter(n => n.startsWith('continue-claude')), []); // nothing was sent
  await stop();

  const far = home('go-on-far');
  stopAtLimit(far.dir);
  w = start(far.dir);
  const page = await w.open();
  for (const [answer, text] of [['no', "1 chat is in a terminal that QuotaBoo can't reach. Type \"continue\" there."], ['opened panel', '1 chat is in a side panel. Type "continue" there.'], ['opened', 'Sent "continue" to 1 chat.']]) {
    const other = otherWindow(far.dir, answer);
    page.send({ goOn: ID, tool: 'claude' });
    await until(() => w.said(text), text);
    assert.deepStrictEqual(other.requests.filter(r => r.goOn).map(r => [r.goOn, r.pids.includes(process.ppid)]), [['claude', true]]);
    await other.close();
  }
  await stop();

  // This window is asked by another one.
  w = start(far.dir, { terminals: [process.ppid] });
  await w.open();
  const { openInWindow } = require('../handoff.js');
  assert.strictEqual(await openInWindow({ pids: [process.ppid], goOn: 'claude' }), true);
  assert.deepStrictEqual(w.terminals[0].sent, TYPED);
  assert.strictEqual(await openInWindow({ pids: [process.ppid], goOn: 'codex' }), true); // that one is not typed
  assert.strictEqual(await openInWindow({ pids: [process.pid], goOn: 'claude' }), 'panel');
  assert.strictEqual(await openInWindow({ pids: [2], goOn: 'claude' }), false);
  assert.deepStrictEqual(w.terminals[0].sent, TYPED);
});

test('phone: a terminal whose chat moved shows the shared one, but only when nothing else runs in it', { skip: !linux || !require('../platform.js').findBin('tmux') }, async t => {
  const far = home('attach-far');
  const shell = require('child_process').spawn('sleep', ['60']);
  t.after(() => shell.kill());
  const w = start(far.dir, { terminals: [shell.pid, process.ppid] });
  await w.open();
  const { openInWindow } = require('../handoff.js');
  assert.strictEqual(await openInWindow({ pids: [shell.pid], attach: '7' }), true);
  assert.strictEqual(w.terminals[0].sent.length, 1);
  assert.match(String(w.terminals[0].sent[0]), /tmux' -L quotaboo attach-session -t '\$7'/);
  assert.strictEqual(await openInWindow({ pids: [process.ppid], attach: '7' }), false); // this test runs in that one
  for (const attach of ['7; ls', '', '-1', null]) assert.strictEqual(await openInWindow({ pids: [shell.pid], attach }), false);
  assert.deepStrictEqual([w.terminals[0].sent.length, w.terminals[1].sent.length], [1, 0]);
  shell.kill();
  await stop();
});

// A terminal with a shell, and in it a chat that hasn't been used for two days. also: what else the shell runs.
async function oldChat(t, name, also = '') {
  const { dir, project } = home(name);
  const claude = `${dir}/bin/claude-chat`, last = new Date(Date.now() - 2 * 864e5);
  put(claude, '#!/bin/sh\nwhile :; do sleep 0.1; done\n');
  fs.chmodSync(claude, 0o755);
  const p = spawn('script', ['-qfc', `bash -c '${also} ${claude} & echo "$$ $!" > ${dir}/pids; wait'; true`, '/dev/null'], { detached: true, stdio: 'ignore' });
  p.unref(); // stop() waits for every program that isn't
  t.after(() => { try { process.kill(-p.pid); } catch { /* ended */ } });
  const [shell, pid] = await until(() => { try { const r = fs.readFileSync(`${dir}/pids`, 'utf8').trim().split(' ').map(Number); return r.length === 2 && r; } catch { return null; } }, 'the chat');
  t.after(() => { for (const x of [shell, pid]) try { process.kill(x); } catch { /* ended */ } });
  put(`${dir}/claude/sessions/1.json`, JSON.stringify({ pid, sessionId: ID, cwd: project, name: 'Zebra checkout', status: 'idle', updatedAt: last.getTime() }));
  fs.copyFileSync(`${dir}/claude/sessions/1.json`, `${dir}/claude/sessions/${pid}.json`);
  fs.rmSync(`${dir}/claude/sessions/1.json`);
  const log = `${dir}/claude/projects/p/${ID}.jsonl`;
  put(log, fs.readFileSync(log, 'utf8').replace(/"timestamp":"[^"]*"/g, `"timestamp":"${last.toISOString()}"`));
  fs.utimesSync(log, last, last);
  return { dir, project, shell, pid, runs: () => require('../platform.js').alive(pid) };
}

test('old chats: closed from the page with their tab, and only ones that are suggested', { skip: !linux }, async t => {
  const { dir, shell, runs } = await oldChat(t, 'old-tab');
  const w = start(dir, { terminals: [process.ppid, shell], folders: [dir] });
  const page = await w.open();
  assert.deepStrictEqual(page.data().sessions.map(s => s.old), [{}]);
  const mine = () => names(`${dir}/data/open-chats`).flatMap(f => readJson(`${dir}/data/open-chats/${f}`).chats.map(c => c.id));
  await until(() => mine().includes(ID), 'the note of what is open');
  for (const m of [{ oldChats: [{ id: 'other', tool: 'claude' }], close: true }, { oldChats: 'all', close: true }, { oldChats: [null, 1], close: true }]) page.send(m);
  await moment();
  assert.deepStrictEqual([w.terminals.map(x => x.gone), w.asked], [[0, 0], []]);
  page.send({ oldChats: [{ id: ID, tool: 'claude' }], close: true });
  await until(() => w.said('Closed 1 chat. It is kept, and can be opened again from Chats.'), 'the message');
  assert.deepStrictEqual(w.terminals.map(x => x.gone), [0, 1]);
  assert.ok(runs()); // VS Code ends what is in the tab, and this stand-in doesn't
  assert.ok(page.posted.some(m => m.closed && !m.data.sessions.length));
  assert.deepStrictEqual(mine(), []); // so it isn't offered again after VS Code closes
});

test('old chats: a tab with something else in it stays, and only the chat ends', { skip: !linux }, async t => {
  const { dir, shell, runs } = await oldChat(t, 'old-busy', 'sleep 60 &');
  const w = start(dir, { terminals: [shell] });
  const page = await w.open();
  page.send({ oldChats: [{ id: ID, tool: 'claude' }], close: true });
  await until(() => w.said(/^Closed 1 chat/), 'the message');
  assert.deepStrictEqual([w.terminals[0].gone, runs()], [0, false]);
});

test('old chats: one that is used again stays open, and "Keep all" is remembered until then', { skip: !linux }, async t => {
  const { dir, shell, pid, runs } = await oldChat(t, 'old-again');
  const w = start(dir, { terminals: [shell] });
  const page = await w.open();
  const file = `${dir}/claude/sessions/${pid}.json`;
  put(file, JSON.stringify({ ...readJson(file), status: 'busy' }));
  page.send({ oldChats: [{ id: ID, tool: 'claude' }], close: true });
  await until(() => w.said('1 chat stays open. It was used just now.'), 'the message');
  assert.deepStrictEqual([w.terminals[0].gone, runs()], [0, true]);
  put(file, JSON.stringify({ ...readJson(file), status: 'idle' }));
  await idle();
  page.send('refresh');
  await until(() => page.data().sessions[0].old, 'the suggestion');
  page.send({ oldChats: [{ id: ID, tool: 'claude' }], close: false });
  await until(() => !page.data().sessions[0].old, 'the page without it');
  await idle();
  page.posted.length = 0;
  page.send('refresh');
  await until(() => page.data(), 'the next reading');
  assert.strictEqual(page.data().sessions[0].old, undefined);
});

test('old chats: after continuing in another AI you are asked about the old one', { skip: !linux }, async t => {
  for (const [name, answer, config] of [['moved-close', 'Close'], ['moved-keep', 'Keep'], ['moved-off', undefined, { closeAfter: 'off' }]]) {
    const { dir, shell } = await oldChat(t, name);
    if (config) put(`${dir}/data/config.json`, JSON.stringify({ setupDone: true, ...config }));
    const w = start(dir, { terminals: [shell], choose: (kind, text, items) => (/Close the old Claude chat\?$/.test(text) ? answer : toCodex(kind, text, items)) });
    const page = await w.open();
    page.send({ continueChat: ID });
    loadPage(await w.review()).send.onclick();
    const q = await until(() => w.asked.find(a => /^Continued in Codex/.test(a.text)), 'the message');
    assert.deepStrictEqual(q.items, answer ? ['Close', 'Keep', 'Show notes'] : ['Show notes']);
    if (answer === 'Close') await until(() => w.said(/^Closed 1 chat/), 'the end');
    if (answer === 'Keep') await until(() => readJson(`${dir}/data/stay-open.json`, null), 'the note');
    await idle();
    assert.strictEqual(w.terminals[0].gone, answer === 'Close' ? 1 : 0);
    await stop();
  }
});

test('limit: Codex takes the message itself, in the account of the chat', { skip: !linux }, async () => {
  const { dir, project } = home('go-on-codex');
  const at = new Date(Date.now() - 60 * 60e3).toISOString();
  const event = payload => ({ timestamp: at, type: 'event_msg', payload });
  put(`${dir}/codex/sessions/2026/rollout-${CODEX_ID}.jsonl`, lines([{ timestamp: at, type: 'session_meta', payload: { id: CODEX_ID, cwd: project } }, event({ type: 'task_started' }),
    event({ type: 'task_complete', error: { codex_error_info: 'usage_limit_exceeded', message: 'Try later.' } })]));
  put(`${dir}/data/codex-limits.json`, JSON.stringify({ at: new Date().toISOString(), tried: Date.now(), windows: [{ name: '', used_percent: 1, window_minutes: 300, resets_at: Date.now() / 1000 + 9000 }] }));
  put(`${dir}/bin/codex`, `#!/bin/sh\n[ "$1" = queue ] || exit 1\n[ -e '${dir}/old' ] && exit 2\necho "$CODEX_HOME $*" >> '${dir}/queued'\n`);
  fs.chmodSync(`${dir}/bin/codex`, 0o755);
  const queued = () => { try { return fs.readFileSync(`${dir}/queued`, 'utf8').trim().split('\n'); } catch { return []; } };
  const lock = `${dir}/codex/thread-writer-locks/${CODEX_ID}.lock`;
  put(lock, '');
  // The chat's shared background program, and Codex in a terminal of its own, see the "jump" test.
  const behind = spawn('bash', ['-c', `flock '${lock}' sleep 60 >/dev/null 2>&1 </dev/null & echo $!`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  const pids = [Number(await new Promise(ok => behind.stdout.once('data', ok))), -behind.pid];
  try {
    // Its terminal was closed. Codex would answer all the same, but you wouldn't see it.
    const w = start(dir, { choose: (kind, text, items) => items.find(i => i === 'Continue') });
    await until(() => w.said("1 chat is in a terminal that QuotaBoo can't reach. Type \"continue\" there."), 'the message');
    assert.deepStrictEqual(queued(), []);

    fs.mkdirSync(`${dir}/tty`);
    fs.symlinkSync('/bin/bash', `${dir}/tty/codex`);
    put(`${dir}/tty/run`, `cd '${project}' && exec script -qfc "'${dir}/tty/codex' -c 'sleep 60; :'" /dev/null\n`);
    const shell = spawn('bash', ['-c', `bash '${dir}/tty/run' >/dev/null 2>&1 </dev/null & echo $!`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    const pid = Number(await new Promise(ok => shell.stdout.once('data', ok)));
    pids.push(pid);
    w.terminals.push(newTerminal({ processId: Promise.resolve(pid) }));
    await until(() => require('../handoff.js').codexTerminals(project).includes(pid), 'its terminal');
    const page = await w.open();
    put(`${dir}/old`, '');
    page.send({ goOn: CODEX_ID, tool: 'codex' });
    await until(() => w.said(/^QuotaBoo: couldn't continue 1 chat: this version of Codex may not support it\. Type "continue" there\.$/), 'the reason');
    fs.rmSync(`${dir}/old`);
    page.send({ goOn: CODEX_ID, tool: 'codex' });
    await until(() => w.said('Sent "continue" to 1 chat.'), 'the message');
    assert.deepStrictEqual(queued(), [`${dir}/codex queue --thread ${CODEX_ID} --message continue`]);
    assert.deepStrictEqual(w.terminals[0].sent, []); // nothing is typed
  } finally {
    for (const p of pids) try { process.kill(p); } catch { /* ended */ }
  }
});

test('limit: with two accounts back at once, both answers count', async () => {
  const work = path.join(root, 'go-on-both', 'claude-work');
  const { dir } = home('go-on-both', { config: { accounts: [{ key: 'claude-2', name: 'Work', home: work }] } });
  stopAtLimit(dir);
  fs.cpSync(`${dir}/claude`, work, { recursive: true });
  const id = ID.replace(/^0/, '2');
  fs.renameSync(`${work}/projects/p/${ID}.jsonl`, `${work}/projects/p/${id}.jsonl`);
  put(`${work}/sessions/1.json`, JSON.stringify({ ...readJson(`${work}/sessions/1.json`), sessionId: id }));
  put(`${dir}/data/claude-2-limits.json`, JSON.stringify({ tried: Date.now() }));
  const w = start(dir, { terminals: [process.ppid], choose: (kind, text, items) => items.find(i => i === 'Continue') });
  await until(() => w.terminals[0].sent.length === 4, 'both messages');
  assert.deepStrictEqual([w.terminals[0].sent, offers(w).length], [[...TYPED, ...TYPED], 2]);
});

test('limit: Privacy mode asks without names, and its page has no button', async () => {
  const { dir } = home('go-on-private', { config: { privacy: true } });
  stopAtLimit(dir);
  another(dir, '2');
  const w = start(dir, { terminals: [process.ppid] });
  const page = await w.open();
  await until(() => offers(w).length, 'the question');
  assert.deepStrictEqual(offers(w), [['Claude is back. 2 chats stopped at the limit.', ['Continue all', 'Not now']]]);
  assert.ok(!/zebra/i.test(JSON.stringify([w.asked, page.data()])));
  page.send({ goOn: 'all', tool: 'claude' });
  await moment();
  assert.deepStrictEqual(w.terminals[0].sent, []);
});

test('remote: the shared shell is opt-in and uses the dedicated tmux server', { skip: WIN }, async () => {
  const { dir, project } = home('remote');
  put(dir + '/bin/tmux', '#!/bin/sh\nexit 1\n');
  fs.chmodSync(dir + '/bin/tmux', 0o755);
  let answer;
  const w = start(dir, { folders: [project], choose: () => answer });
  await w.commands['quotaboo.sharedTerminal']();
  assert.equal(w.terminals.length, 0);
  answer = 'Open';
  await w.commands['quotaboo.sharedTerminal']();
  assert.equal(w.terminals[0].cwd, project);
  assert.match(w.terminals[0].sent[0], /-L quotaboo new-session$/);
});
