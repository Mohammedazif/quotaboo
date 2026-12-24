'use strict';
// Starts the extension with a small stand-in for VS Code, opens the dashboard, and prints what it is sent and what the
// status bar says, one step per line. The tests run this in a process of its own, with made-up data folders.
// Arguments: how long the page takes to be ready, and "new" where QuotaBoo never ran before. Then nobody opens the
// dashboard here, so it has to do that itself. With "behind" as well, the window isn't the one in use.
const Module = require('module');
const path = require('path');

// Anything that isn't listed below can be called, read or constructed, and does nothing.
const nothing = () => new Proxy(function () {}, { get: (_, k) => (k === 'then' ? undefined : k === Symbol.iterator ? [][Symbol.iterator].bind([]) : nothing()), apply: () => nothing(), construct: () => nothing() });
const some = given => new Proxy(given, { get: (o, k) => (k in o ? o[k] : nothing()) });
const isNew = process.argv[3] === 'new';
const steps = [];
const say = s => { if (steps[steps.length - 1] !== s) steps.push(s); };
const bar = { show() {}, dispose() {} };
const remembered = {};
let opened = false;
const commands = {};
let toExtension;
let listening = false; // what is sent before the page is ready gets lost
const webview = {
  cspSource: 'x', asWebviewUri: u => ({ with: () => u.fsPath }), onDidReceiveMessage: f => { toExtension = f; },
  postMessage(m) {
    if (!listening) return;
    if (m.view) say(`page ${m.view}`);
    if ('progress' in m) say(`progress ${m.progress > 0}`);
    if (m.data) say(`${m.old ? 'saved' : 'new'}: ${m.data.buddy.all.text}, sizes ${Boolean(m.data.storage)}, bar ${bar.text}`);
    if (m.data && !m.old && m.data.storage) finish();
  },
};
const vscode = {
  StatusBarAlignment: {}, ViewColumn: {}, TabInputWebview: class {}, Uri: { joinPath: (u, ...a) => ({ fsPath: path.join(u.fsPath, ...a) }), file: f => ({ fsPath: f }) },
  window: some({ createStatusBarItem: () => bar, createWebviewPanel: () => { opened = true; return { webview, onDidDispose() {}, reveal() {} }; }, tabGroups: { all: [], close() {} }, state: { focused: process.argv[4] !== 'behind' },
    showInformationMessage: async m => { say(`message: ${m}`); }, showWarningMessage: async () => {}, showErrorMessage: async m => { say(`error: ${m}`); } }),
  commands: { registerCommand: (k, f) => { commands[k] = f; return { dispose() {} }; }, executeCommand: async (k, ...a) => commands[k] && commands[k](...a) },
};
const load = Module._load;
Module._load = (name, ...rest) => (name === 'vscode' ? some(vscode) : load(name, ...rest));

const root = path.resolve(__dirname, '..');
const context = { subscriptions: [], extensionPath: root, extensionUri: { fsPath: root }, globalState: { get: k => (isNew ? remembered[k] : true), update(k, v) { remembered[k] = v; say(`remembers ${k}`); } }, environmentVariableCollection: nothing() };
let ended = false;
function finish() {
  if (ended) return;
  ended = true;
  for (const s of context.subscriptions) if (s && s.dispose) s.dispose();
  process.stdout.write(`${steps.join('\n')}\n`, () => process.exit());
}
setTimeout(() => { say('gave up'); finish(); }, 20e3);
require('../extension.js').activate(context);
function ready() {
  if (/class="loading".*<svg/s.test(webview.html)) say('Buddy is loading');
  // The page says it is ready some time later. By then there may be data already.
  setTimeout(() => { listening = true; toExtension('ready'); }, Number(process.argv[2]) || 0);
}
if (!isNew) { commands['quotaboo.open'](); ready(); }
else {
  const look = setInterval(() => {
    if (opened) say('opens by itself');
    else if (/%/.test(bar.text)) say(`stays closed, bar ${bar.text}`);
    else return;
    clearInterval(look);
    if (opened) ready(); else setTimeout(finish, 200);
  }, 5);
}
