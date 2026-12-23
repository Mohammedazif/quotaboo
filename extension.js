'use strict';
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { problem, changeConfig: writeConfig } = require('./settings.js');
const { command: chatCommand, compact, ancestors, DIR: NOTES_DIR, WINDOWS } = require('./handoff.js');
const net = require('net');
const { setCompact } = require('./compact.js');

const REFRESH_MS = 60e3;
const DATA_DIR = process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo');

function activate(context) {
  const webviews = new Set();
  let data = null;
  let error = null;
  let running = null;
  let panel = null;
  let openAt = null; // the page a new dashboard starts on

  const status = vscode.window.createStatusBarItem('quotaboo.status', vscode.StatusBarAlignment.Right, 90);
  status.name = 'QuotaBoo';
  status.command = 'quotaboo.open';
  status.text = '$(graph) QuotaBoo…';
  status.show();

  const publish = more => { for (const w of webviews) w.postMessage({ data, error, ...more }); };

  // The scripts beside this file run in their own process, with VS Code's own Node.
  const run = (script, args, options = {}) => new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(context.extensionPath, script), ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 16 << 20, timeout: 60e3, ...options },
      (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim().split('\n')[0])) : resolve(stdout)));
  });

  // Runs in its own process so a large log scan never blocks other extensions.
  function refresh(force, fresh) {
    if (running) return running;
    running = new Promise(resolve => {
      const args = [path.join(context.extensionPath, 'collector.js'), ...(force ? ['--force'] : fresh ? ['--fresh'] : [])];
      execFile(process.execPath, args, { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 16 << 20, timeout: 5 * 60e3 }, (err, stdout, stderr) => {
        try { data = JSON.parse(stdout); error = null; }
        catch { error = (stderr || (err && err.message) || 'No data').trim().split('\n')[0]; }
        running = null;
        updateStatus();
        publish();
        resolve();
      });
    });
    return running;
  }

  // What the clean-up page shows, and the only things it can delete.
  let leftovers = [];
  async function findLeftovers(webview) {
    try {
      leftovers = JSON.parse(await run('cleanup.js', ['list']));
      webview.postMessage({ cleanup: { items: leftovers } });
    } catch (e) { webview.postMessage({ cleanup: { error: e.message } }); }
  }

  async function deleteLeftovers(webview, ids) {
    const chosen = leftovers.filter(i => ids.includes(i.id) && !i.inUse);
    if (!chosen.length) return findLeftovers(webview);
    const bytes = n => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`);
    const what = chosen.length === 1 ? 'this' : `these ${chosen.length} things`;
    const go = await vscode.window.showWarningMessage(`Delete ${what} and free ${bytes(chosen.reduce((n, i) => n + i.bytes, 0))}?`, {
      modal: true,
      detail: `${chosen.map(i => `• ${i.name} (${bytes(i.bytes)})${i.repo ? ', contains a code repository' : ''}`).join('\n')}\n\nThey don't go to the trash, so this can't be undone. Anything that is in use by then is kept.`,
    }, 'Delete');
    if (go !== 'Delete') { webview.postMessage({ cleanup: { items: leftovers } }); return; }
    try {
      const r = JSON.parse(await run('cleanup.js', ['delete', JSON.stringify(chosen.map(i => i.id))], { timeout: 5 * 60e3 }));
      const kept = r.kept.length ? ` Kept: ${r.kept.map(k => `${k.name} (${k.why})`).join('; ')}.` : '';
      vscode.window.showInformationMessage(`QuotaBoo: ${r.deleted.length ? `freed ${bytes(r.freed)}.` : 'nothing was deleted.'}${kept}`);
    } catch (e) { vscode.window.showWarningMessage(`QuotaBoo: the clean-up stopped: ${e.message}`); }
    await findLeftovers(webview);
    await running;
    refresh(false, true);
  }

  async function openFolder(folder) {
    if (!data || !data.folders.some(f => f.path === folder)) return;
    if (!fs.existsSync(folder)) { vscode.window.showInformationMessage(`${folder} was moved or deleted.`); return; }
    vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), { forceNewWindow: true });
  }

  async function exportCsv() {
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(os.homedir(), 'quotaboo.csv')), filters: { CSV: ['csv'] } });
    if (!target) return;
    execFile(process.execPath, [path.join(context.extensionPath, 'collector.js'), '--csv'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 64 << 20 }, async (err, stdout) => {
      if (err) { vscode.window.showErrorMessage('Could not export usage.'); return; }
      await vscode.workspace.fs.writeFile(target, Buffer.from(stdout));
      vscode.window.showInformationMessage(`Usage exported to ${target.fsPath}`);
    });
  }

  // Hides a free reset and stops its reminders.
  async function resetUsed(key) {
    if (!/^[a-z]+-reset-\d+$/.test(key)) return;
    fs.mkdirSync(path.join(DATA_DIR, 'reminders'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(DATA_DIR, 'reminders', `${key}-used`), '');
    await running;
    refresh(false, true);
  }

  // Saved next to the collector's data so the desktop widget sees it too.
  async function setPlanDate(id) {
    if (!data || !Object.hasOwn(data.tools, id)) return;
    const file = path.join(DATA_DIR, 'plan-dates.json');
    let dates = {};
    try { dates = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
    const value = await vscode.window.showInputBox({
      title: `${data.tools[id].name} plan end date`, prompt: 'Year-month-day. Leave empty to remove it.', placeHolder: '2027-01-28', value: dates[id] || '',
      validateInput: v => !v || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v))) ? null : 'Use a date like 2027-01-28',
    });
    if (value === undefined) return;
    if (value) dates[id] = value; else delete dates[id];
    fs.writeFileSync(file, JSON.stringify(dates), { mode: 0o600 });
    await running;
    refresh(false, true);
  }

  // Choices shared with the collector and the Claude Code hook.
  const changeConfig = change => writeConfig(path.join(DATA_DIR, 'config.json'), change);
  async function saveConfig(change) {
    changeConfig(change);
    await running;
    await refresh(false, true);
    publish({ saved: true });
  }

  function setOption(key, value) {
    let wrong = null;
    changeConfig(c => { wrong = problem(c, key, value); if (!wrong) c[key] = value; });
    if (wrong) { vscode.window.showWarningMessage(`QuotaBoo: ${wrong}.`); publish({ saved: true }); return; }
    saveConfig(() => {});
  }

  async function addFolderLimit() {
    if (!data) return;
    const pick = await vscode.window.showQuickPick(data.folders.filter(f => f.weekShare !== undefined && !f.limit).sort((a, b) => b.weekShare - a.weekShare)
      .map(f => ({ label: f.name, description: f.parent, detail: `About ${f.weekShare}% of your Claude week so far`, path: f.path })), { title: 'Which folder needs a limit?', matchOnDescription: true });
    if (pick) folderLimit(pick.path);
  }

  // Moves a chat to a new one: notes are made from its log, then the chosen tool opens in a terminal and reads them.
  function openChat({ to, bin, model, file, cwd, name }) {
    const t = vscode.window.createTerminal({ name: `${NAMES[to]}: ${name}`.slice(0, 60), cwd });
    t.show();
    t.sendText(chatCommand({ tool: to, bin, model, file }));
  }

  // The terminal in this window that one of these programs runs in.
  async function terminalOf(pids) {
    for (const t of vscode.window.terminals) if (pids.includes(await t.processId)) return t;
    return null;
  }
  function typeCompact(t) { t.show(); t.sendText('/compact', false); }
  async function compactChat(s) {
    const here = !s.busy && await terminalOf(ancestors(s.pid));
    if (here) typeCompact(here);
    try { vscode.window.showInformationMessage(here ? 'Press Enter in the chat to compact it. Claude reads it once more, then replaces its history with a summary.' : (await compact(s)).text); }
    catch (e) { vscode.window.showWarningMessage(`QuotaBoo: ${e.message}`); }
  }

  // /continue-in, typed in a chat, asks every window. The one that chat runs in answers and opens the new one.
  async function answer(line) {
    const r = JSON.parse(line);
    const terminal = await terminalOf(r.pids);
    if (r.compact && terminal) { typeCompact(terminal); return 'opened'; }
    if (r.compact || !(terminal || r.pids.includes(process.pid))) return 'no';
    const bin = data && data.tools[r.to] && data.tools[r.to].bin;
    if (!bin || path.dirname(r.file) !== NOTES_DIR) return 'no';
    openChat({ ...r, bin });
    return 'opened';
  }
  function listen() {
    const sock = path.join(WINDOWS, `${process.pid}.sock`);
    const server = net.createServer(c => {
      let text = '';
      c.setTimeout(5000, () => c.destroy());
      c.on('error', () => {}).on('data', d => {
        text += d;
        if (text.length > 65536) c.destroy();
        else if (text.endsWith('\n')) answer(text).catch(() => 'no').then(a => c.end(a));
      });
    });
    server.on('error', () => {}); // without it, new chats open in a normal terminal
    try {
      fs.mkdirSync(WINDOWS, { recursive: true, mode: 0o700 });
      fs.rmSync(sock, { force: true });
      server.listen(sock);
    } catch { /* same */ }
    return { dispose: () => server.close() };
  }

  async function continueChat(id) {
    if (!data) return;
    let s = data.sessions.find(x => x.id === id);
    if (!s) {
      const pick = await vscode.window.showQuickPick(data.sessions.map(x => ({ label: x.name, description: `${NAMES[x.tool]}, ${x.folder}`, detail: `${x.long ? '$(warning) Long chat, ' : ''}${x.busy ? 'working now' : `last active ${x.lastLabel}`}`, s: x })), { title: 'Which chat do you want to continue?', matchOnDescription: true });
      if (!pick) return;
      s = pick.s;
    }
    const tools = Object.entries(data.tools).filter(([, t]) => t.bin);
    if (!tools.length) { vscode.window.showWarningMessage('QuotaBoo: Claude, Codex or Grok was not found on this computer.'); return; }
    const to = await vscode.window.showQuickPick([...(s.pid ? [{ label: '$(fold) Compact this chat', detail: 'Stay in it, with its history replaced by a summary', compact: true }] : []), ...tools.map(([tool, t]) => ({ label: t.name, description: t.room, detail: tool === s.tool ? 'A short new chat in the same tool' : `The notes go to ${data.company[tool]}`, tool, bin: t.bin }))],
      { title: `Continue "${s.name}" in`, placeHolder: s.busy ? 'This chat is still working. Let it finish first, or both may change the same files.' : 'The current chat stays as it is' });
    if (!to) return;
    if (to.compact) { compactChat(s); return; }

    const offer = JSON.parse(await run('handoff.js', [JSON.stringify({ models: to.tool })]).catch(() => '{"models":[]}'));
    if (offer.signedOut) {
      if (await vscode.window.showWarningMessage(`You are signed out of ${to.label}. Sign in, then try again.`, 'Sign in') !== 'Sign in') return;
      const t = vscode.window.createTerminal({ name: `${to.label} sign in` });
      t.show();
      t.sendText(`'${to.bin.replace(/'/g, `'\\''`)}' login`);
      return;
    }
    const OTHER = 'Another model…';
    const pick = await vscode.window.showQuickPick([{ label: 'Your usual model', description: `Whatever ${to.label} is set to`, model: '' }, ...offer.models.map(m => ({ label: m.label, description: m.id === m.label ? '' : m.id, model: m.id })), { label: OTHER }], { title: `Which ${to.label} model?` });
    if (!pick) return;
    let { model } = pick;
    if (pick.label === OTHER) {
      model = await vscode.window.showInputBox({ title: `${to.label} model name`, validateInput: v => (/^[\w.:/[\]-]+$/.test(v) ? null : 'Use the exact model name, without spaces') });
      if (!model) return;
    }
    try {
      const made = JSON.parse(await run('handoff.js', [JSON.stringify({ tool: s.tool, id: s.id, name: s.name, busy: s.busy, size: data.settings.notesSize })]));
      const cwd = [s.path, made.cwd].find(d => d && fs.existsSync(d)) || os.homedir();
      openChat({ to: to.tool, bin: to.bin, model, file: made.file, cwd, name: s.name });
      if (await vscode.window.showInformationMessage(`Continuing in ${to.label} with about ${Math.max(1, Math.round(made.tokens / 1e3))}K tokens of notes${s.context ? `, instead of the ${Math.round(s.context / 1e3)}K in the old chat` : ''}.`, 'Show notes') === 'Show notes') vscode.window.showTextDocument(vscode.Uri.file(made.file));
    } catch (e) { vscode.window.showErrorMessage(`QuotaBoo could not continue this chat: ${e.message}`); }
  }

  async function folderLimit(folder) {
    const f = data && data.folders.find(x => x.path === folder);
    if (!f) return;
    const value = await vscode.window.showInputBox({
      title: `Weekly Claude limit for ${f.name}`, value: f.limit ? String(f.limit.percent) : '',
      prompt: `Percent of your whole Claude week. It has used about ${f.weekShare}% so far. Leave empty for no limit.`, placeHolder: '30',
      validateInput: v => (!v || (/^\d{1,3}$/.test(v) && v >= 1 && v <= 100) ? null : 'Use a whole number from 1 to 100'),
    });
    if (value === undefined) return;
    let stop = false;
    if (value) {
      const pick = await vscode.window.showQuickPick([
        { label: 'Warn me', description: 'You can keep working', stop: false },
        { label: 'Stop new prompts', description: 'Claude Code refuses new prompts in this folder until the week resets or you change the limit', stop: true },
      ], { title: `When ${f.name} reaches ${value}%` });
      if (!pick) return;
      stop = pick.stop;
    }
    await saveConfig(c => {
      c.projects = c.projects || {};
      if (value) c.projects[folder] = { percent: Number(value), stop }; else delete c.projects[folder];
    });
  }

  function updateStatus() {
    if (!data) { status.text = '$(warning) QuotaBoo'; status.tooltip = error; return; }
    const tools = Object.entries(data.tools).filter(([, t]) => t.installed && !t.dormant);
    const parts = tools.map(([, t]) => {
      const main = t.limits.filter(l => l.short && !l.expired);
      return main.length && `${t.name} ${main.map(l => `${l.short} ${Math.round(l.percent)}%`).join(' · ')}`;
    }).filter(Boolean);
    const high = tools.some(([, t]) => t.limits.some(l => l.level));
    status.text = `$(graph) ${parts.join('   ') || 'QuotaBoo'}`;
    status.tooltip = hoverCard(tools, data, error);
    status.backgroundColor = high ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
  }

  function attach(webview) {
    const media = vscode.Uri.joinPath(context.extensionUri, 'media');
    webview.options = { enableScripts: true, localResourceRoots: [media] };
    // The content hash stops VS Code from reusing a cached copy of an older version.
    const uri = f => {
      const file = vscode.Uri.joinPath(media, f);
      const v = crypto.createHash('sha1').update(fs.readFileSync(file.fsPath)).digest('hex').slice(0, 10);
      return webview.asWebviewUri(file).with({ query: `v=${v}` });
    };
    const nonce = crypto.randomBytes(16).toString('hex');
    webview.onDidReceiveMessage(m => {
      if (m === 'ready') { webview.postMessage({ data, error, ...(openAt ? { view: openAt } : {}) }); openAt = null; }
      if (m === 'cleanup') findLeftovers(webview);
      if (m && Array.isArray(m.cleanup)) deleteLeftovers(webview, m.cleanup);
      const shown = m && m.reveal && leftovers.find(i => i.id === m.reveal);
      if (shown) vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(shown.id));
      if (m === 'addFolderLimit') addFolderLimit();
      if (m === 'refresh') refresh(true);
      if (m === 'export') exportCsv();
      if (m && m.openFolder) openFolder(m.openFolder);
      if (m && m.folderLimit) folderLimit(m.folderLimit);
      if (m && m.continueChat) continueChat(m.continueChat);
      const long = m && m.compact && data && data.sessions.find(s => s.id === m.compact && s.pid);
      if (long) compactChat(long);
      if (m && m.set) setOption(m.set, m.value);
      if (m && m.autoCompact) {
        try { setCompact(m.autoCompact, m.value); } catch (e) { vscode.window.showWarningMessage(`QuotaBoo: ${e.message}.`); }
        saveConfig(() => {});
      }
      if (m && m.resetUsed) resetUsed(m.resetUsed);
      if (m && m.setPlanDate) setPlanDate(m.setPlanDate);
    });
    webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="${uri('dashboard.css')}"></head>
<body><main id="app"><p class="muted">Reading usage logs. The first scan can take a little while.</p></main>
<script nonce="${nonce}" src="${uri('dashboard.js')}"></script></body></html>`;
    webviews.add(webview);
  }

  function adopt(p) {
    panel = p;
    p.title = 'QuotaBoo'; // tabs restored from before the rename keep their old title
    p.iconPath = {
      light: vscode.Uri.joinPath(context.extensionUri, 'media', 'logo-light.png'),
      dark: vscode.Uri.joinPath(context.extensionUri, 'media', 'logo-dark.png'),
    };
    const { webview } = p;
    p.onDidDispose(() => { webviews.delete(webview); if (panel === p) panel = null; });
    attach(webview);
  }

  // VS Code only restores a tab when it is clicked, so copies left by older versions are closed here.
  const tabsOf = type => vscode.window.tabGroups.all.flatMap(g => g.tabs)
    .filter(t => t.input instanceof vscode.TabInputWebview && t.input.viewType.endsWith(type));
  const copies = tabsOf('quotaboo.panel');
  const keep = copies.find(t => t.isActive) || copies[0];
  // Tabs from before the rename to QuotaBoo can't be restored, so they are closed too.
  const extra = [...copies.filter(t => t !== keep), ...tabsOf('aiUsage.panel')];
  if (extra.length) vscode.window.tabGroups.close(extra, true);

  const timer = setInterval(() => refresh(false), REFRESH_MS);
  context.subscriptions.push(
    status,
    { dispose: () => clearInterval(timer) },
    listen(),
    vscode.commands.registerCommand('quotaboo.refresh', () => refresh(true)),
    vscode.commands.registerCommand('quotaboo.exportCsv', exportCsv),
    vscode.commands.registerCommand('quotaboo.continueChat', () => continueChat()),
    vscode.commands.registerCommand('quotaboo.settings', () => {
      if (panel) { panel.reveal(); panel.webview.postMessage({ view: 'settings' }); return; }
      openAt = 'settings';
      vscode.commands.executeCommand('quotaboo.open');
    }),
    vscode.commands.registerCommand('quotaboo.open', async () => {
      if (panel) return panel.reveal();
      // After a reload, a dashboard tab that hasn't been looked at yet isn't connected. Replace it instead of adding another.
      const asleep = tabsOf('quotaboo.panel');
      if (asleep.length) await vscode.window.tabGroups.close(asleep, true);
      if (panel) return panel.reveal();
      adopt(vscode.window.createWebviewPanel('quotaboo.panel', 'QuotaBoo', vscode.ViewColumn.Active, {}));
    }),
    // Brings the dashboard tab back after a window reload, and closes any extra copies.
    vscode.window.registerWebviewPanelSerializer('quotaboo.panel', {
      async deserializeWebviewPanel(restored) {
        if (panel) restored.dispose(); else adopt(restored);
      },
    }),
    vscode.window.registerWebviewViewProvider('quotaboo.view', {
      resolveWebviewView(view) {
        const { webview } = view;
        view.onDidDispose(() => webviews.delete(webview));
        attach(webview);
      },
    }),
  );
  refresh(false);
}

const NAMES = { claude: 'Claude', codex: 'Codex', grok: 'Grok' };
const COLORS = { claude: '#e76624', codex: '#338ced', grok: '#00a888' };
const escape = s => String(s).replace(/[&<>"|\\`*_[\]$]/g, c => `&#${c.charCodeAt(0)};`);
const image = (svg, width, height) => `<img src="data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${svg}</svg>`).toString('base64')}" width="${width}" height="${height}">`;

function bar(percent, color) {
  const w = 76;
  const fill = percent > 0 ? Math.max(6, Math.min(100, percent) / 100 * w) : 0;
  return image(`<rect y="3" width="${w}" height="6" rx="3" fill="#808080" fill-opacity=".3"/><rect y="3" width="${fill}" height="6" rx="3" fill="${color}"/>`, w, 12);
}

// The status bar hover. VS Code only allows simple HTML here, so bars are small inline images.
function hoverCard(tools, { updatedLabel, folders, left, settings }, error) {
  const compact = settings.popup === 'compact';
  const md = new vscode.MarkdownString('', true);
  md.supportHtml = true;
  md.isTrusted = { enabledCommands: ['quotaboo.open', 'quotaboo.refresh', 'quotaboo.continueChat', 'quotaboo.settings'] };
  const muted = s => `<span style="color:var(--vscode-descriptionForeground);">${s}</span>`;
  const blocks = tools.map(([id, t]) => {
    const rows = t.limits.filter(l => !l.expired).map(l => {
      const p = Math.round(l.percent);
      const color = l.level === 'urgent' ? '#dc3c3d' : l.level ? '#fbb315' : COLORS[id];
      return `<tr><td>${escape(l.short === '5h' ? '5h' : l.label)}&nbsp;&nbsp;</td><td>${bar(p, color)}</td><td align="right">&nbsp;&nbsp;<b>${p}%</b>&nbsp;&nbsp;</td><td>${muted(l.idle ? 'not started' : `${compact ? '' : 'resets '}${escape(l.resetShort)}`)}</td></tr>`;
    });
    const notes = [...(t.service && !t.service.ok ? [`$(warning) ${escape(t.name)} is ${escape(t.service.text)}. This isn't your limit.`] : []),
      ...t.limits.filter(l => l.budget && (l.budget.over || !compact)).map(l => `${l.budget.over ? '$(warning) ' : ''}${escape(l.budget.text)}`),
      ...t.limits.filter(l => l.forecast && l.forecast.over).map(l => `$(warning) ${escape(l.short === '5h' ? '5h' : l.label)} ${escape(l.forecast.short)}`)];
    const dot = image(`<rect width="10" height="10" rx="3" fill="${COLORS[id]}"/>`, 10, 10);
    const plan = t.plan && !compact ? `&nbsp;&nbsp;${muted(escape(`${t.plan[0].toUpperCase()}${t.plan.slice(1)}${t.planEndsLabel ? `, until ${t.planEndsLabel}` : ''}`))}` : '';
    return [`${dot}&nbsp;&nbsp;<b>${t.name}</b>${plan}`, rows.length ? `<table>${rows.join('')}</table>` : muted('No current limit data'), notes.join('<br>')].filter(Boolean).join('\n\n');
  });
  if (left && !compact) blocks.push(`<table>${left.lines.map(l => `<tr><td>${l.label}&nbsp;&nbsp;</td><td><b>${escape(l.text)}</b></td></tr>`).join('')}</table>${left.note ? `\n\n$(warning) ${escape(left.note)}` : ''}`);
  const active = folders.filter(f => f.activeTools.length);
  if (active.length && !compact) {
    const names = active.slice(0, 4).map(f => `${escape(f.name)} ${muted(`(${f.activeTools.map(id => NAMES[id]).join(', ')})`)}`);
    if (active.length > 4) names.push(muted(`and ${active.length - 4} more`));
    blocks.push(`$(folder) <b>Working now</b><br>${names.join('<br>')}`);
  }
  md.appendMarkdown(blocks.join('\n\n---\n\n') || 'No recent usage found');
  const link = (icon, text, id, title) => `[$(${icon})${compact ? '' : ` ${text}`}](command:quotaboo.${id} "${title}")`;
  const links = [link('graph', 'Dashboard', 'open', 'Open the dashboard'), link('arrow-swap', 'Continue', 'continueChat', 'Continue a chat in another tool or model'), link('gear', 'Settings', 'settings', 'Settings'), link('refresh', 'Refresh', 'refresh', 'Refresh now')];
  const when = muted(error ? `Last refresh failed: ${escape(error)}` : `Updated ${updatedLabel.split(', ')[1]}`);
  md.appendMarkdown(`\n\n---\n\n${links.join('&nbsp;&nbsp;&nbsp;')}${compact ? '&nbsp;&nbsp;&nbsp;' : '<br>'}${when}`);
  return md;
}

module.exports = { activate, deactivate() {} };
