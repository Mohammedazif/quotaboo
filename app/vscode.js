'use strict';
// Stands in for the parts of VS Code that extension.js uses, so the same file runs in the app. Everything that needs a
// window, a dialog or the system goes through `host`, see main.js. The tests give it a host of their own.
const fs = require('fs');
const path = require('path');

const ORIGIN = 'quotaboo://app'; // where the app's own pages and their files come from

function create(host) {
  const gone = { dispose() {} };
  const file = fsPath => ({ scheme: 'file', fsPath, path: fsPath, toString: () => fsPath });
  const plain = text => String(text ?? '').replace(/\$\([\w-]+\)\s*/g, ''); // VS Code's own little icons
  const row = (x, i) => (typeof x === 'string' ? { i, label: x } : { i, label: plain(x.label), description: plain(x.description), detail: plain(x.detail), picked: Boolean(x.picked), line: x.kind === -1 });

  function message(level) {
    return (text, ...rest) => {
      const { modal = false, detail = '' } = rest[0] && typeof rest[0] === 'object' ? rest.shift() : {};
      return host.ask({ kind: 'message', level, text: String(text), detail, modal, buttons: rest }).then(r => (rest.includes(r) ? r : undefined));
    };
  }

  async function showQuickPick(given, { title, placeHolder, canPickMany = false } = {}) {
    const items = await given;
    const r = await host.ask({ kind: 'pick', title, hint: placeHolder, many: canPickMany, items: items.map(row) });
    if (!Array.isArray(r)) return undefined;
    const chosen = r.map(i => items[i]).filter(Boolean);
    return canPickMany ? chosen : chosen[0];
  }

  // A list that stays open while it changes. Only one is ever shown, for choosing projects.
  function createQuickPick() {
    const on = { accept: [], hide: [], button: [] };
    const tell = (what, ...args) => { for (const f of on[what]) f(...args); };
    const listen = what => f => { on[what].push(f); return gone; };
    let items = [], selected = [], open = null;
    const now = () => ({ title: qp.title, hint: qp.placeholder, many: Boolean(qp.canSelectMany), buttons: (qp.buttons || []).map(b => b.tooltip || 'More'), items: items.map((x, i) => ({ ...row(x, i), picked: selected.includes(x) })) });
    const update = () => { if (open) open.update(now()); };
    const take = value => { if (Array.isArray(value)) selected = value.map(i => items[i]).filter(Boolean); };
    const qp = {
      get items() { return items; }, set items(v) { items = [...v]; selected = selected.filter(x => items.includes(x)); update(); },
      get selectedItems() { return selected; }, set selectedItems(v) { selected = [...v]; update(); },
      onDidAccept: listen('accept'), onDidHide: listen('hide'), onDidTriggerButton: listen('button'),
      show() {
        if (open) { update(); return; }
        const mine = open = host.list({ kind: 'pick', keep: true, ...now() }, (event, value) => {
          take(value);
          if (event === 'button') tell('button', qp.buttons[0]);
          else if (event === 'accept') tell('accept');
          else if (open === mine) { open = null; mine.close(); tell('hide'); }
        });
      },
      hide() { if (!open) return; const was = open; open = null; was.close(); tell('hide'); },
      dispose() { if (open) { const was = open; open = null; was.close(); } },
    };
    return qp;
  }

  async function showInputBox({ title, prompt, value = '', placeHolder, password = false, validateInput } = {}) {
    const check = async v => { const r = validateInput && await validateInput(v); return r ? String(r.message || r) : null; };
    const r = await host.ask({ kind: 'input', title, text: prompt, value, hint: placeHolder, password }, check);
    return typeof r === 'string' ? r : undefined;
  }

  // options.persist: what the page remembers is still there after a restart.
  function createWebviewPanel(type, title) {
    const page = host.page({ type, title, main: type === 'quotaboo.panel' });
    let html = '';
    return {
      viewType: type,
      set title(t) { page.title(t); }, set iconPath(_) { /* the app has its own */ },
      reveal() { page.show(); }, dispose() { page.close(); },
      onDidDispose(f) { page.on('closed', f); return gone; },
      webview: {
        options: {}, cspSource: ORIGIN,
        asWebviewUri: u => ({ with: ({ query }) => `${ORIGIN}/media/${encodeURIComponent(path.basename(u.fsPath))}?${query}`, toString: () => `${ORIGIN}/media/${encodeURIComponent(path.basename(u.fsPath))}` }),
        postMessage: async m => page.send(m),
        onDidReceiveMessage(f) { page.on('message', f); return gone; },
        get html() { return html; }, set html(h) { html = h; page.load(h); },
      },
    };
  }

  const terminal = ({ cwd } = {}) => ({ processId: Promise.resolve(undefined), show() {}, dispose() {}, sendText(line, enter = true) { if (enter) host.terminal(cwd || host.home, line); } });
  const files = o => ({ title: o.title, defaultPath: o.defaultUri && o.defaultUri.fsPath, buttonLabel: o.openLabel || o.saveLabel, ...(o.filters ? { filters: Object.entries(o.filters).map(([name, extensions]) => ({ name, extensions })) } : {}) });

  const commands = new Map();
  const own = {
    'vscode.openFolder': u => host.openFolder(u.fsPath),
    revealFileInOS: u => host.reveal(u.fsPath),
    'workbench.action.reloadWindow': () => host.restart(),
    'app.monitor': () => host.monitor(),
    'app.hideNames': () => host.hideNames(),
    'app.phone': () => host.phone(),
    'app.startup': on => host.startup.set(on),
  };

  return {
    env: { appName: 'QuotaBoo', startsWithComputer: () => host.startup.get(), uriScheme: 'quotaboo', clipboard: { writeText: async t => host.copy(t) }, openExternal: async () => false },
    extensions: { getExtension: () => undefined }, // it has no side panels of other extensions
    Uri: { file, parse: link => ({ toString: () => link }), joinPath: (u, ...parts) => file(path.join(u.fsPath, ...parts)) },
    StatusBarAlignment: { Left: 1, Right: 2 }, ViewColumn: { Active: -1, One: 1 }, ProgressLocation: { Notification: 15 }, QuickPickItemKind: { Separator: -1, Default: 0 }, TerminalExitReason: { User: 3 }, ConfigurationTarget: { Global: 1 },
    ThemeColor: class { constructor(id) { this.id = id; } }, ThemeIcon: class { constructor(id) { this.id = id; } },
    MarkdownString: class { constructor(value = '') { this.value = value; } appendMarkdown(t) { this.value += t; return this; } },
    TabInputWebview: class {},
    window: {
      activeTextEditor: undefined, terminals: [], activeTerminal: null, onDidChangeActiveTerminal: () => gone, onDidChangeWindowState: () => gone,
      state: { get focused() { return host.focused(); } },
      tabGroups: { all: [], close: async () => true, onDidChangeTabs: () => gone },
      showInformationMessage: message('info'), showWarningMessage: message('warning'), showErrorMessage: message('error'),
      showQuickPick, createQuickPick, showInputBox, createWebviewPanel,
      async showOpenDialog(o = {}) { const r = await host.openFile({ ...files(o), properties: [o.canSelectFolders ? 'openDirectory' : 'openFile', 'createDirectory'] }); return r && r.length ? r.map(file) : undefined; },
      async showSaveDialog(o = {}) { const r = await host.saveFile(files(o)); return r ? file(r) : undefined; },
      async withProgress({ title }, work) { const done = host.progress(title); try { return await work({ report() {} }); } finally { done(); } },
      createTerminal: terminal, onDidCloseTerminal: () => gone,
      createStatusBarItem() { let text = ''; return { get text() { return text; }, set text(t) { text = t; host.status(plain(t)); }, show() {}, hide() {}, dispose() {} }; },
      registerWebviewPanelSerializer: () => gone, registerWebviewViewProvider: () => gone,
      async showTextDocument(d) { host.text(d.content === undefined ? { title: path.basename(d.fsPath), content: fs.readFileSync(d.fsPath, 'utf8') } : { title: 'Project notes', content: d.content }); },
    },
    workspace: {
      workspaceFolders: undefined, name: undefined, getWorkspaceFolder: () => undefined,
      openTextDocument: async d => ({ content: String(d.content) }),
      getConfiguration: () => ({ get: () => undefined, async update() {} }), // the app has no settings of VS Code
      fs: { writeFile: async (u, bytes) => fs.promises.writeFile(u.fsPath, bytes) },
    },
    commands: {
      registerCommand(id, f) { commands.set(id, f); return { dispose: () => commands.delete(id) }; },
      getCommands: async () => [...commands.keys()],
      async executeCommand(id, ...args) { const f = commands.get(id) || own[id]; return f && f(...args); },
    },
  };
}
module.exports = { create, ORIGIN };
