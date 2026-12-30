'use strict';
// The app's stand-in for VS Code, without Electron: what extension.js asks for reaches the window, and the answers come back.
const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { SOURCE, root, put } = require('./helpers.js');
const { create } = require('../app/vscode.js');

// answers: what the person does with each question, in order.
function start(...answers) {
  const seen = [];
  const host = {
    seen, home: root, focused: () => true,
    ask: async (q, check) => { seen.push(q); const a = answers.shift(); return typeof a === 'function' ? a(q, check) : a; },
    list: (q, on) => { const open = { q, on, updates: [], closed: false, close() { open.closed = true; }, update(n) { open.updates.push(n); } }; seen.push(open); return open; },
    page: o => { const p = Object.assign(new EventEmitter(), { o, sent: [], load(h) { p.html = h; }, send(m) { p.sent.push(m); }, title() {}, show() { p.shown = true; }, close() { p.emit('closed'); } }); seen.push(p); return p; },
    openFile: async o => { seen.push(o); return answers.shift(); }, saveFile: async o => { seen.push(o); return answers.shift(); },
    progress: text => { seen.push(text); return () => seen.push('done'); },
    terminal: (...a) => seen.push(a), status: t => seen.push(t), text: t => seen.push(t), openFolder: f => seen.push(f),
  };
  return { host, seen, vs: create(host) };
}

test('app: messages give back the button, and nothing for anything else', async () => {
  const { vs, seen } = start('Stop', undefined, 'made up');
  assert.strictEqual(await vs.window.showWarningMessage('Stop?', { modal: true, detail: 'It ends.' }, 'Stop'), 'Stop');
  assert.deepStrictEqual(seen[0], { kind: 'message', level: 'warning', text: 'Stop?', detail: 'It ends.', modal: true, buttons: ['Stop'] });
  assert.strictEqual(await vs.window.showInformationMessage('Saved', 'Show'), undefined);
  assert.strictEqual(await vs.window.showInformationMessage('Saved', 'Show'), undefined);
});

test('app: lists give back the very items, one or several, without VS Code\'s icons', async () => {
  const items = [{ label: 'Group', kind: -1 }, { label: '$(warning) Boat', id: 1 }, { label: 'Car', id: 2, picked: true }];
  const { vs, seen } = start([1], [1, 2], [], undefined, [9]);
  assert.strictEqual(await vs.window.showQuickPick(items), items[1]);
  assert.deepStrictEqual(seen[0].items.map(x => [x.label, x.line, x.picked]), [['Group', true, false], ['Boat', false, false], ['Car', false, true]]);
  assert.deepStrictEqual(await vs.window.showQuickPick(items, { canPickMany: true }), [items[1], items[2]]);
  assert.deepStrictEqual(await vs.window.showQuickPick(items, { canPickMany: true }), []);
  assert.strictEqual(await vs.window.showQuickPick(items, { canPickMany: true }), undefined);
  assert.strictEqual(await vs.window.showQuickPick(items), undefined);
});

test('app: a list that stays open keeps the choice while it changes', () => {
  const { vs, seen } = start();
  const [a, b, c] = ['a', 'b', 'c'].map(label => ({ label }));
  const qp = vs.window.createQuickPick();
  const heard = [];
  Object.assign(qp, { title: 'Pick', canSelectMany: true, items: [a, b], buttons: [{ tooltip: 'Add' }] });
  qp.onDidTriggerButton(() => heard.push(['button', ...qp.selectedItems]));
  qp.onDidAccept(() => heard.push(['accept', ...qp.selectedItems]));
  qp.onDidHide(() => heard.push(['hide']));
  qp.show();
  seen[0].on('button', [1]);
  qp.items = [c, a, b];
  qp.selectedItems = [c, b];
  assert.deepStrictEqual(seen[0].updates.at(-1).items.map(x => [x.label, x.picked]), [['c', true], ['a', false], ['b', true]]);
  qp.show(); // still the same list
  assert.strictEqual(seen.length, 1);
  seen[0].on('accept', [0, 1]);
  seen[0].on('hide');
  assert.deepStrictEqual(heard, [['button', b], ['accept', c, a], ['hide']]);
  assert.strictEqual(seen[0].closed, true);
  qp.dispose();
});

test('app: a text field is checked, and an empty answer isn\'t the same as none', async () => {
  const check = async (q, look) => [await look('x'), await look('longer')];
  const { vs } = start(check, '', undefined);
  let told;
  const { vs: other } = start(async (q, look) => { told = [await look('x'), await look('longer')]; return 'longer'; });
  assert.strictEqual(await other.window.showInputBox({ validateInput: v => (v.length < 3 ? 'Too short' : null) }), 'longer');
  assert.deepStrictEqual(told, ['Too short', null]);
  assert.strictEqual(await vs.window.showInputBox({}), undefined); // not a text
  assert.strictEqual(await vs.window.showInputBox({}), '');
  assert.strictEqual(await vs.window.showInputBox({}), undefined);
});

test('app: files, progress, terminals, notes and folders go to the system', async () => {
  const file = path.join(root, 'notes.md');
  put(file, 'Some notes');
  const { vs, seen } = start(['/srv/boat'], [], '/srv/x.csv', undefined);
  assert.strictEqual((await vs.window.showOpenDialog({ canSelectFolders: true, openLabel: 'Here' }))[0].fsPath, '/srv/boat');
  assert.deepStrictEqual(seen[0].properties, ['openDirectory', 'createDirectory']);
  assert.strictEqual(await vs.window.showOpenDialog({ filters: { CSV: ['csv'] } }), undefined);
  assert.deepStrictEqual(seen[1].filters, [{ name: 'CSV', extensions: ['csv'] }]);
  assert.strictEqual((await vs.window.showSaveDialog({})).fsPath, '/srv/x.csv');
  assert.strictEqual(await vs.window.showSaveDialog({}), undefined);
  seen.length = 0;
  await assert.rejects(vs.window.withProgress({ title: 'Working' }, async () => { throw new Error('no'); }), /no/);
  assert.deepStrictEqual(seen, ['Working', 'done']); // it goes away when the work fails too
  const t = vs.window.createTerminal({ name: 'x', cwd: '/srv' });
  t.show(); t.sendText('claude'); t.sendText('/compact', false);
  await vs.window.showTextDocument(vs.Uri.file(file));
  await vs.window.showTextDocument(await vs.workspace.openTextDocument({ language: 'markdown', content: 'New' }));
  await vs.commands.executeCommand('vscode.openFolder', vs.Uri.file('/srv/boat'), {});
  assert.deepStrictEqual(seen.slice(2), [['/srv', 'claude'], { title: 'notes.md', content: 'Some notes' }, { title: 'Project notes', content: 'New' }, '/srv/boat']);
});

test('app: a page gets its files from the app only', () => {
  const { vs, seen } = start();
  const p = vs.window.createWebviewPanel('quotaboo.panel', 'QuotaBoo');
  const heard = [];
  p.webview.onDidReceiveMessage(m => heard.push(m));
  p.onDidDispose(() => heard.push('closed'));
  p.webview.html = '<p>';
  assert.strictEqual(`${p.webview.asWebviewUri(vs.Uri.file(path.join(SOURCE, 'media', 'dashboard.js'))).with({ query: 'v=1' })}`, 'quotaboo://app/media/dashboard.js?v=1');
  seen[0].emit('message', 'ready');
  p.dispose();
  assert.deepStrictEqual([seen[0].o.main, seen[0].html, heard], [true, '<p>', ['ready', 'closed']]);
});

// A function that extension.js starts to use must be added to the stand-in, or the app would fail there.
test('app: it has everything of VS Code that the extension uses', () => {
  const { vs } = start();
  const used = new Set(['extension.js', 'preview.js'].flatMap(f => fs.readFileSync(path.join(SOURCE, f), 'utf8').match(/\bvscode(\??\.[A-Za-z]+)+/g)).map(u => u.replace(/\?/g, '')));
  const optional = /^vscode\.(openFolder|openWith|primaryEditor|window\.activeTextEditor|workspace\.(workspaceFolders|name))/;
  const missing = [...used].filter(u => !optional.test(u)).filter(u => u.split('.').slice(1).reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), vs) === undefined);
  assert.ok(used.size > 30);
  assert.deepStrictEqual(missing, []);
});

// The app has more in it than the extension, like phone access, so it counts its versions itself. What both share has the extension's.
test('app: its version is never behind the extension\'s, and the shared part says the extension\'s', () => {
  const [app, own] = ['../app/package.json', '../package.json'].map(f => require(f).version);
  assert.ok(app.localeCompare(own, 'en', { numeric: true }) >= 0, `${app} is older than ${own}`);
  assert.strictEqual(require('../app/package-lock.json').version, app);
  assert.strictEqual(/^const APP = '(.+?)';/m.exec(fs.readFileSync(path.join(SOURCE, 'collector.js'), 'utf8'))[1], own);
});
