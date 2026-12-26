'use strict';
// Starts the extension with a small stand-in for VS Code, opens the dashboard, and prints what it is sent and what the
// status bar says, one step per line. The tests run this in a process of its own, with made-up data folders.
// Arguments: how long the page takes to be ready, and one of these. Then nobody opens the dashboard here.
// new: QuotaBoo never ran before, so it opens by itself. With "behind" as well, the window isn't the one in use.
// left: a tab from before the extension was restarted, which VS Code doesn't connect. kept: one that it does connect.
const Module = require('module');
const path = require('path');

// Anything that isn't listed below can be called, read or constructed, and does nothing.
const nothing = () => new Proxy(function () {}, { get: (_, k) => (k === 'then' ? undefined : k === Symbol.iterator ? [][Symbol.iterator].bind([]) : nothing()), apply: () => nothing(), construct: () => nothing() });
const some = given => new Proxy(given, { get: (o, k) => (k in o ? o[k] : nothing()) });
const mode = process.argv[3];
const isNew = mode === 'new';
const began = Date.now();
const steps = [];
const say = s => { if (steps[steps.length - 1] !== s) steps.push(s); };
const bar = { show() {}, dispose() {} };
class TabInputWebview { constructor(viewType) { this.viewType = viewType; } }
const group = { viewColumn: 2, tabs: [] };
if (mode === 'left' || mode === 'kept') group.tabs.push({ group, isActive: true, input: new TabInputWebview('mainThreadWebview-quotaboo.panel') });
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
  StatusBarAlignment: {}, ViewColumn: {}, TabInputWebview, Uri: { joinPath: (u, ...a) => ({ fsPath: path.join(u.fsPath, ...a) }), file: f => ({ fsPath: f }) },
  window: some({ createStatusBarItem: () => bar, createWebviewPanel: (type, title, where) => { opened = true; if (mode === 'left') { say(`new tab in ${JSON.stringify(where)}`); setTimeout(ready, 5); } return { webview, onDidDispose() {}, reveal() {} }; },
    tabGroups: { all: [group], close(tabs) { say(`closes ${tabs.length} tab`); }, onDidChangeTabs: () => ({ dispose() {} }) },
    registerWebviewPanelSerializer: (type, s) => { if (mode === 'kept') setTimeout(() => { s.deserializeWebviewPanel({ webview, onDidDispose() {}, reveal() {}, dispose() { say('closed again'); } }); ready(); }, 200); return { dispose() {} }; },
    state: { focused: process.argv[4] !== 'behind' },
    showInformationMessage: async m => { say(`message: ${m}`); }, showWarningMessage: async () => {}, showErrorMessage: async m => { say(`error: ${m}`); } }),
  commands: { registerCommand: (k, f) => { commands[k] = f; return { dispose() {} }; }, executeCommand: async (k, ...a) => commands[k] && commands[k](...a) },
};
const load = Module._load;
Module._load = (name, ...rest) => (name === 'vscode' ? some(vscode) : load(name, ...rest));

const root = path.resolve(__dirname, '..');
const context = { subscriptions: [], extensionPath: root, extensionUri: { fsPath: root }, globalState: { get: k => (isNew ? remembered[k] : true), update(k, v) { remembered[k] = v; say(`remembers ${k}${/%/.test(bar.text) ? '' : ' too early'}`); } }, environmentVariableCollection: nothing() };
let ended = false;
function finish() {
  if (ended) return;
  const early = mode === 'kept' ? 1900 - (Date.now() - began) : 0; // by then it would have been replaced
  if (early > 0) { setTimeout(finish, early); return; }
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
if (!mode) { commands['quotaboo.open'](); ready(); }
if (isNew) {
  const look = setInterval(() => {
    if (opened) say('opens by itself');
    else if (/%/.test(bar.text)) say(`stays closed, bar ${bar.text}`);
    else return;
    clearInterval(look);
    if (opened) ready(); else setTimeout(finish, 200);
  }, 5);
}
