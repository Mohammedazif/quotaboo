'use strict';
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { problem, folderLimits, readSettings, changeConfig: writeConfig } = require('./settings.js');
const { display } = require('./display.js');
const { preview } = require('./preview.js');
const journal = require('./journal.js');
const notices = require('./notifications.js');
const accounts = require('./accounts.js');
const { aiOf, nameOf } = accounts;
const { command: chatCommand, codexPrograms, codexTerminals, openInWindow, writeDraft, resume, compact, ancestors, findLog, login, newChat, DIR: NOTES_DIR, WINDOWS } = require('./handoff.js');
const { WIN, findBin, socketOf, callOf, idle, launch, notifyCommand, programsOnlyFor, programsSoon, runsOnly, startOf } = require('./platform.js');
const { KEPT } = require('./search.js');
const net = require('net');
const { setCompact, fileOf: compactFile, variable, VARIABLE } = require('./compact.js');
const { buddySvg } = require('./insights.js');
// CSS images keep Buddy's gradient and clip IDs separate from the main dashboard drawing.
const alertArt = Object.entries({ info: 'working', success: 'celebrating', warning: 'waiting', critical: 'worried' })
  .map(([tone, mood]) => `.alert-${tone} .alert-art{background-image:url("data:image/svg+xml;base64,${Buffer.from(buddySvg({ mood, level: 60 })).toString('base64')}")}`).join('');
const backup = require('./backup.js');
const sync = require('./sync.js');
const openChats = require('./reopen.js');
const shared = require('./shared-terminals.js');
const { closeChats } = require('./close-chats.js');

const APP = vscode.env.appName === 'QuotaBoo'; // in a window of its own, see app/
const REFRESH_MS = 60e3;
const DATA_DIR = process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo');
// What the add-ons need side by side: the scripts that the AIs start, and everything those load.
const ADD_ON = ['accounts.js', 'activity.js', 'antigravity.js', 'collector.js', 'compact.js', 'grok.js', 'handoff.js', 'insights.js', 'journal.js', 'notifications.js', 'platform.js', 'search.js', 'settings.js', 'storage.js', 'sync.js',
  'media/logo.png', 'claude-code/hook.js', 'claude-code/setup.js', 'claude-code/statusline.js'];

function activate(context) {
  const webviews = new Set();
  let data = null;
  let error = null;
  let running = null;
  let panel = null;
  let openAt = null; // the page a new dashboard starts on
  const awake = new WeakSet(); // the webviews that hear what is sent to them
  let stale = false; // showing the last saved reading, until the first new one is there
  let measured = false; // the first result comes without the storage sizes
  let progress = 0; // of reading the logs, while there is nothing to show yet

  const status = vscode.window.createStatusBarItem('quotaboo.status', vscode.StatusBarAlignment.Right, 90);
  status.name = 'QuotaBoo';
  status.command = 'quotaboo.open';
  status.text = '$(graph) QuotaBoo…';
  status.show();

  // An update replaces the files of a window that is still running the old code, so the two no longer fit together.
  const codeNow = () => {
    try {
      const files = ['', 'media'].flatMap(d => fs.readdirSync(path.join(context.extensionPath, d)).filter(n => /\.(js|css)$/.test(n)).sort().map(n => path.join(context.extensionPath, d, n)));
      return crypto.createHash('sha1').update(files.map(f => fs.readFileSync(f, 'utf8')).join('\0')).digest('hex');
    } catch { return null; }
  };
  const codeAtStart = codeNow();
  let told = false;
  function outdated(ask) {
    const now = codeNow();
    if (!now || now === codeAtStart) return false;
    if (ask || !told) {
      told = true;
      vscode.window.showInformationMessage(APP ? 'QuotaBoo was updated. Restart it to use the new version.' : 'QuotaBoo was updated. Reload this window to use it.', APP ? 'Restart' : 'Reload').then(x => { if (x) vscode.commands.executeCommand('workbench.action.reloadWindow'); });
    }
    return true;
  }

  const tidy = dir => (dir.startsWith(os.homedir() + path.sep) ? `~${dir.slice(os.homedir().length)}` : dir);
  const accountList = () => ({
    accounts: accounts.list().filter(a => accounts.AIS[a.ai].variable).map(({ key, ai, first, name, home }) => ({ key, ai, first, name, home: tidy(home) })),
    foundAccounts: accounts.unlisted().map(({ ai, home }) => ({ ai, name: accounts.AIS[ai].name, home: tidy(home) })),
  });
  // The weekly reset that was celebrated last, for all windows and the app together.
  const partyFile = path.join(DATA_DIR, 'celebrated');
  const celebrated = () => { try { return fs.readFileSync(partyFile, 'utf8'); } catch { return null; } };
  function pageData() {
    const folders = vscode.workspace.workspaceFolders;
    const current = vscode.window.activeTextEditor?.document?.uri;
    const root = current && vscode.workspace.getWorkspaceFolder(current)?.uri?.fsPath;
    const roots = typeof root === 'string' ? [root] : Array.isArray(folders) ? folders.map(f => f.uri.fsPath) : [];
    // The app has no folder open, so its current project is the one that was used last.
    const latest = APP && data ? data.folders.reduce((a, f) => (f.last > (a ? a.last : 0) ? f : a), null) : null;
    if (latest) roots.push(latest.path);
    const warns = APP ? undefined : vscode.workspace.getConfiguration('terminal.integrated').get('confirmOnExit') !== 'never';
    const shown = display(data && { ...data, ...accountList(), backup: backup.info(), closed: closedChats, warnsBeforeClose: warns, phone: APP || undefined, startup: APP ? vscode.env.startsWithComputer() : undefined }, roots);
    if (shown?.party) shown.party = { ...shown.party, seen: celebrated() === shown.party.key };
    return shown && { ...shown, notifications: (shown.notifications || []).map(e => notices.present(e)) };
  }
  const publish = more => { const shown = pageData(); for (const w of webviews) w.postMessage({ data: shown, error: shownError(), old: stale, ...more }); };

  // A global privacy change should reach every open window before its next collection.
  const configFile = path.join(DATA_DIR, 'config.json');
  const reviews = new Set(); // open previews of chat notes
  const savedPrivacy = () => { try { return JSON.parse(fs.readFileSync(configFile, 'utf8')).privacy === true; } catch { return null; } };
  function syncPrivacy() {
    const privacy = savedPrivacy();
    if (!data || privacy === null || data.settings.privacy === privacy) return;
    data.settings.privacy = privacy;
    if (privacy) {
      found = [];
      leftovers = [];
      searcher?.kill();
      searcher = null; // so nothing more is sent about it
      for (const r of reviews) r.close();
      if (APP) vscode.commands.executeCommand('app.hideNames');
    }
    updateStatus();
    publish({ saved: true });
  }
  // So does any other choice, like the AIs you switch on and off on the phone. It shows at once, and the reading follows.
  function syncSettings() {
    syncPrivacy();
    let saved;
    try { saved = readSettings(JSON.parse(fs.readFileSync(configFile, 'utf8'))); } catch { return false; }
    if (!data || JSON.stringify(saved) === JSON.stringify(data.settings)) return false;
    data.settings = saved;
    updateStatus();
    publish({ saved: true });
    return true;
  }
  let following;
  // Not every window at the same moment: the first one makes the new reading, and the others take it.
  const follow = () => { if (!syncSettings()) return; clearTimeout(following); following = setTimeout(() => refresh(false), 1500 + Math.random() * 3000); };
  const hidden = () => (data ? data.settings.privacy : savedPrivacy() === true);
  const shownError = () => (error && hidden() ? 'details hidden' : error); // it can name a folder
  // Asked again before anything with names or chat text is shown or sent, because another window may have changed it.
  const isPrivate = () => { syncPrivacy(); return hidden(); };
  fs.watchFile(configFile, { interval: 1000, persistent: false }, follow);
  context.subscriptions.push({ dispose: () => { fs.unwatchFile(configFile, follow); clearTimeout(following); } });

  // The scripts beside this file run in their own process, with VS Code's own Node.
  // input: for what doesn't belong in the arguments, where any other program can see it.
  const run = (script, args, { input, ...options } = {}) => new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [path.join(context.extensionPath, script), ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 16 << 20, timeout: 60e3, ...options },
      (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim().split('\n')[0])) : resolve(stdout)));
    if (input) child.stdin.on('error', () => {}).end(input); // it may have ended already
  });

  // Runs in its own process so a large log scan never blocks other extensions.
  function refresh(force, fresh) {
    if (running) return running;
    running = new Promise(resolve => {
      const args = [path.join(context.extensionPath, 'collector.js'), '--progress', ...(force ? ['--force'] : fresh ? ['--fresh'] : [])];
      const child = execFile(process.execPath, args, { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 16 << 20, timeout: 5 * 60e3 }, (err, stdout, stderr) => {
        try { data = JSON.parse(stdout); error = null; }
        catch { error = (stderr.replace(/^progress \d+\n/gm, '') || (err && err.message) || 'No data').trim().split('\n')[0]; }
        running = null;
        stale = false;
        syncSettings(); // it can have changed meanwhile
        updateStatus();
        publish();
        resolve();
        if (data && !error) { afterRefresh(); tidyTray(); }
        if (data && !data.storage && !measured) { measured = true; refresh(false, true); }
        outdated();
      });
      child.stderr.on('data', text => {
        const lines = String(text).match(/^progress \d+$/gm);
        if (data || !lines) return;
        progress = Number(lines.pop().slice(9));
        for (const w of webviews) w.postMessage({ progress });
      });
    });
    return running;
  }

  // Antigravity takes its auto-compact size from its environment, so new terminals in VS Code get it.
  function passCompactSize() {
    const env = context.environmentVariableCollection;
    const [now, size] = [env.get(VARIABLE), variable()];
    if (size === (now ? now.value : null)) return;
    env.description = 'Auto-compact size for Antigravity';
    if (size) env.replace(VARIABLE, size); else env.delete(VARIABLE);
  }

  // The first time, the dashboard opens by itself in the window you are in: Buddy fills up while the logs are read, and
  // then the welcome page is there.
  let greeted = false;
  function greet() {
    if (context.globalState.get('setupShown')) return;
    let done = data && data.setup.done;
    if (!data) try { done = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8')).setupDone; } catch { /* no settings yet */ }
    if (done) return;
    if (!greeted && (APP || vscode.window.state.focused)) { greeted = true; show('setup'); }
    if (greeted && data) context.globalState.update('setupShown', true);
  }

  // Small jobs that need a fresh reading.
  // The scheduled backup, in whichever window is first. backup.js looks again whether it is time, tells when it fails, and
  // tries again an hour later.
  let backingUp = false;
  async function backUp(...how) {
    backingUp = true;
    try { return JSON.parse(await run('backup.js', how, { timeout: 3 * 3600e3 })); } finally { backingUp = false; publish(); }
  }
  async function backUpNow() {
    try {
      const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Backing up…' }, () => backUp('now'));
      if (r.skipped === 'running') vscode.window.showInformationMessage('A backup is already running.');
      if (!r.file) return;
      if (await vscode.window.showInformationMessage(`Backed up ${both(r)} (${sized(r.bytes)}).${r.skipped ? ` ${plural(r.skipped, 'file')} skipped.` : ''}`, 'Show file') === 'Show file') vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(r.file));
    } catch (e) { vscode.window.showErrorMessage(`QuotaBoo: backup failed: ${e.message}`); }
  }
  // Where the backups go, and their password. From the password comes a lock, and only that is saved.
  async function setUpBackups() {
    try {
      const folder = await pickFolder('Back up to this folder', backup.info()?.folder);
      if (!folder) return;
      const password = await newPassword('Backups: password');
      if (password === undefined) return;
      const lock = password ? JSON.parse(await run('backup.js', ['lock'], { input: password })) : null;
      await saveConfig(c => { c.backup = { folder, lock }; if (!c.backups || c.backups === 'off') c.backups = 'daily'; });
    } catch (e) { vscode.window.showErrorMessage(`QuotaBoo: backups not set up: ${e.message}`); }
  }

  // Usage from your other computers: a folder that is synced already, and a name for this computer.
  async function setUpSync() {
    const now = data?.sync;
    const folder = await pickFolder('Share usage through this folder', now?.folder);
    if (!folder) return;
    const name = await vscode.window.showInputBox({ title: 'Several computers: name of this computer', prompt: 'Your other computers show this name.', value: now?.name || os.hostname().slice(0, 40), ignoreFocusOut: true, validateInput: v => (!v.trim() || v.length > 40 ? 'Enter 1 to 40 characters' : null) });
    if (!name || !name.trim()) return;
    await saveConfig(c => {
      if (sync.valid(c.sync) && c.sync.folder !== folder) try { sync.leave(c.sync); } catch { /* that folder is gone */ }
      c.sync = { folder, name: name.trim(), id: sync.valid(c.sync) ? c.sync.id : crypto.randomBytes(8).toString('hex') };
    });
  }
  async function stopSync() {
    if (!data?.sync || await vscode.window.showWarningMessage('Stop sharing usage?', { modal: true, detail: 'Deletes this computer\'s file from the folder. The files of your other computers stay.' }, 'Stop') !== 'Stop') return;
    saveConfig(c => { try { sync.leave(c.sync); } catch { /* that folder is gone */ } delete c.sync; });
  }

  function afterRefresh() {
    passCompactSize();
    greet();
    if (!backingUp && backup.info()?.due) backUp().catch(() => {});
    if (!APP) noting = noting || noteChats().catch(() => {}).finally(() => { noting = null; }); // the app's chats have terminals of their own, which stay
    if (!data.settings.privacy && !notices.quiet(data.settings) && data.move && data.move.chats.length) offerMove(data.move);
    offerContinue().catch(() => {});
    const last = path.join(KEPT, '.checked');
    let checked = 0;
    try { checked = fs.statSync(last).mtimeMs; } catch { /* never */ }
    if (data.settings.keepNotes && Date.now() - checked > 864e5) {
      fs.mkdirSync(KEPT, { recursive: true, mode: 0o700 });
      fs.writeFileSync(last, '');
      run('search.js', ['{"keep":true}']).catch(() => {});
    }
  }

  // A tool is nearly used up and another has room. Only one window asks, once per limit: the one with the chat, or the one in front.
  async function offerMove(m) {
    const chats = data.sessions.filter(s => m.chats.includes(s.id));
    let here = vscode.window.state.focused;
    for (const s of chats) if (!here && s.pid) here = Boolean(await terminalOf(ancestors(s.pid)));
    if (!here) return;
    const mark = path.join(DATA_DIR, 'reminders', m.key);
    fs.mkdirSync(path.dirname(mark), { recursive: true, mode: 0o700 });
    try { fs.closeSync(fs.openSync(mark, 'wx')); } catch { return; }
    const button = `Continue in ${m.name}`;
    const text = `${nameOf(m.from)} has ${Math.max(0, 100 - Math.round(m.percent))}% of the ${m.limit} left. ${m.name} has ${m.left}% left${m.lasts ? `, ${m.lasts}` : ''}. Review notes before sending them to ${data.company[m.to]}.`;
    if (await vscode.window.showWarningMessage(text, button) === button) moveChat(m);
  }
  function moveChat(m) {
    const [only, more] = m.chats;
    continueChat(more ? null : only, m.to, m.from);
  }
  function switchFromAlert({ from, to, resetsAt }) {
    if (isPrivate()) return;
    const move = data?.move;
    if (move?.chats?.length && move.from === from && move.to === to && move.resetsAt === resetsAt && resetsAt > Date.now()) moveChat(move);
    else vscode.window.showInformationMessage('This suggestion has expired. Check the current limits in Overview.');
  }

  // ---- Chats that a used-up limit has stopped. Once it has reset, "continue" gets them going again.

  let [continuing, turn] = [0, Promise.resolve()]; // how many are on their way, and the last of them
  const REMINDERS = path.join(DATA_DIR, 'reminders');
  const canGoOn = s => Boolean(s.stopped?.ready && /^[\w-]{8,}$/.test(s.id));
  const continueMark = s => path.join(REMINDERS, `continue-${s.tool}-${s.id}-${s.stopped.at}`);
  function takeMark(file, text = '') {
    fs.mkdirSync(REMINDERS, { recursive: true, mode: 0o700 });
    try { fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 }); return true; } catch { return false; }
  }
  // One window sends it, and once. By hand it can be sent again after two minutes, when that didn't get the chat going.
  function claim(s, auto) {
    const mark = continueMark(s);
    try { if (!auto && Date.now() - fs.statSync(mark).mtimeMs > 2 * 60e3) fs.rmSync(mark); } catch { /* not sent yet */ }
    return takeMark(mark, auto ? 'auto' : '');
  }
  // How often a chat went on without you today. It stops at three, so it can't use up one limit after the other.
  function timesAlone(s) {
    const begin = `continue-${s.tool}-${s.id}-`;
    let names = [];
    try { names = fs.readdirSync(REMINDERS).filter(n => n.startsWith(begin)); } catch { /* none yet */ }
    return names.filter(n => {
      const file = path.join(REMINDERS, n);
      try { return Date.now() - fs.statSync(file).mtimeMs < 864e5 && fs.readFileSync(file, 'utf8') === 'auto'; } catch { return false; }
    }).length;
  }
  const programsOf = s => (s.pid || s.host ? ancestors(s.pid || s.host) : []);
  const terminalFor = async s => {
    const from = programsOf(s);
    return await terminalOf(from) || (aiOf(s.tool) === 'codex' && !s.pid && !from.includes(process.pid) ? terminalOf(codexTerminals(s.path, s.id)) : null);
  };
  // Ctrl+S sets aside what you had half typed. Claude Code brings it back after the next message.
  async function typeContinue(t) {
    t.sendText('\x13', false);
    await pause(300);
    t.sendText('continue');
  }
  // Codex takes a message from outside, and leaves what you had half typed alone.
  const queueContinue = s => new Promise((resolve, reject) => {
    const bin = data?.tools[s.tool]?.bin;
    if (!bin) { reject(new Error('Codex was not found on this computer')); return; }
    execFile(...launch(bin, ['queue', '--thread', s.id, '--message', 'continue'], { cwd: DATA_DIR, env: accounts.envOf(s.tool), timeout: 20e3 }), err => (err ? reject(new Error('this version of Codex may not support it')) : resolve()));
  });
  // Where it went: 'sent', 'panel' for a side panel, where only you can type, or 'away' for a terminal that can't be reached.
  async function sendContinue(s) {
    const codex = aiOf(s.tool) === 'codex';
    const t = await terminalFor(s);
    if (t) { await (codex ? queueContinue(s) : typeContinue(t)); return 'sent'; }
    const pids = programsOf(s);
    if (pids.includes(process.pid)) {
      const extension = panelOf({ ...s, panel: true });
      if (extension) await within(20e3, showInPanel(s, extension)).catch(() => {});
      return 'panel';
    }
    const where = pids.length && await openInWindow({ pids, goOn: aiOf(s.tool) });
    if (where === 'panel') return 'panel';
    if (!codex) return where ? 'sent' : 'away';
    // With its terminal closed, Codex would answer unseen in the background.
    if (!where && !s.pid && !codexTerminals(s.path, s.id).length) return 'away';
    await queueContinue(s);
    return 'sent';
  }
  // One after the other: with two AIs back at once, both questions can be answered at the same time.
  function continueStopped(chosen, auto) {
    continuing++;
    turn = turn.then(() => sendAll(chosen, auto)).catch(() => {}).then(() => { continuing--; });
    return turn;
  }
  async function sendAll(chosen, auto) {
    const went = { sent: 0, panel: 0, away: 0 };
    const failed = [];
    try {
      // A chat may have gone on by now, by itself or because you typed something.
      await lookAgain();
      if (error) throw new Error(error);
      const chats = data.sessions.filter(s => canGoOn(s) && chosen.some(c => c.id === s.id && c.tool === s.tool && c.stopped.at === s.stopped.at));
      for (const s of chats) {
        if (!claim(s, auto)) continue;
        let where = null;
        try { where = await sendContinue(s); went[where]++; } catch (e) { failed.push(e.message); }
        if (where !== 'sent') fs.rmSync(continueMark(s), { force: true });
      }
    } catch (e) { failed.push(e.message); }
    const some = n => `${plural(n, 'chat')} ${n === 1 ? 'is' : 'are'}`;
    const notes = [
      went.sent && `Sent "continue" to ${plural(went.sent, 'chat')}.`,
      went.panel && `${some(went.panel)} in a side panel. Type "continue" there.`,
      went.away && `${some(went.away)} in a terminal that QuotaBoo can't reach. Type "continue" there.`,
    ].filter(Boolean);
    if (failed.length) vscode.window.showWarningMessage(`QuotaBoo: couldn't continue ${plural(failed.length, 'chat')}: ${[...new Set(failed)].join(', ')}. Type "continue" there.`);
    if (notes.length || (!auto && !failed.length)) vscode.window.showInformationMessage(notes.join(' ') || 'Nothing to continue. The chat has already gone on.');
    if (went.sent) refresh(false, true);
  }
  async function continueFrom(id, tool) {
    const chats = (data?.sessions || []).filter(s => canGoOn(s) && s.tool === tool && (id === 'all' || s.id === id));
    const picked = chats.length > 1 ? await chooseChats(chats, 'Select chats to continue') : chats;
    if (picked.length) await continueStopped(picked);
  }

  async function offerContinue() {
    const how = data.settings.continueAfter;
    if (how === 'off' || continuing) return;
    const chats = data.sessions.filter(s => canGoOn(s) && !fs.existsSync(continueMark(s)));
    const [alone, ask] = [[], []];
    for (const s of chats) {
      // Not long after the reset, or it could surprise you hours later. Where Claude said that it goes on by itself, it may still do so.
      const since = Date.now() - (s.stopped.resetsAt || Date.now());
      if (how !== 'always' || s.stopped.self || since > 3600e3 || timesAlone(s) >= 3) ask.push(s);
      else if (await terminalFor(s)) alone.push(s);
      else if (since > 5 * 60e3) ask.push(s); // no other window did it
    }
    if (alone.length) await continueStopped(alone, true);
    if (!notices.quiet(data.settings)) for (const tool of new Set(ask.map(s => s.tool))) askToContinue(tool, ask.filter(s => s.tool === tool)).catch(() => {});
  }
  async function askToContinue(tool, chats) {
    let here = vscode.window.state.focused;
    for (const s of chats) if (!here) here = programsOf(s).includes(process.pid) || Boolean(await terminalFor(s));
    if (!here) return;
    // You are asked once about each stop. Of several windows, the one that gets the first mark asks.
    const marks = chats.map(s => path.join(REMINDERS, `asked-${path.basename(continueMark(s))}`)).filter(f => !fs.existsSync(f)).sort();
    if (!marks.length || !takeMark(marks[0])) return;
    for (const f of marks.slice(1)) takeMark(f);
    const one = chats.length === 1;
    const [go, some] = [one ? 'Continue' : 'Continue all', 'Choose…'];
    const answer = await vscode.window.showInformationMessage(`${nameOf(tool)} is back. ${plural(chats.length, 'chat')} stopped at the limit.`, go, ...(one || isPrivate() ? [] : [some]), 'Not now');
    const picked = answer === go ? chats : answer === some ? await chooseChats(chats, 'Select chats to continue') : [];
    if (picked.length) await continueStopped(picked);
  }

  // ---- Open chats that you are done with, see markOld() in collector.js and close-chats.js

  let closingOld = false;
  async function closeOld(wanted) {
    if (closingOld) return;
    closingOld = true;
    try {
      await lookAgain(); // one of them may be in use again
      if (isPrivate()) return;
      if (error) throw new Error(error);
      const chats = data.sessions.filter(s => wanted.some(c => c.id === s.id && c.tool === s.tool));
      const { closed, open } = await closeChats(chats, { sessions: data.sessions, at: Date.parse(data.generatedAt), terminal: mux });
      data.sessions = data.sessions.filter(s => !closed.includes(s)); // at once, not only with the next reading
      if (closed.length) vscode.window.showInformationMessage(`Closed ${plural(closed.length, 'chat')}. ${closed.length === 1 ? 'It is' : 'They are'} kept, and can be opened again from Chats.`);
      if (open.length) vscode.window.showWarningMessage(`${plural(open.length, 'chat')} ${open.length === 1 ? 'stays' : 'stay'} open. ${[...new Set(open.map(o => o.why))].join(' ')}`);
    } catch (e) { vscode.window.showWarningMessage(`QuotaBoo: couldn't close the chats: ${e.message}`); }
    closingOld = false;
    publish({ closed: true });
    refresh(false, true);
  }
  function keepOpen(wanted) {
    const chats = data.sessions.filter(s => wanted.some(c => c.id === s.id && c.tool === s.tool));
    try { journal.stayOpen(chats); } catch (e) { vscode.window.showWarningMessage(`QuotaBoo: couldn't save this: ${e.message}`); return; }
    for (const s of chats) delete s.old;
    publish();
  }
  // After a chat went on in another one. Returns another answer than these two.
  async function offerClose(s, text, ...more) {
    const old = data.settings.closeAfter !== 'off' && data.sessions.find(isChat(s.id, s.tool));
    if (!old || old.busy || old.waiting || !programsOnlyFor(old, data.sessions).length) return vscode.window.showInformationMessage(text, ...more);
    const answer = await vscode.window.showInformationMessage(`${text} Close the old ${nameOf(old.tool)} chat?`, 'Close', 'Keep', ...more);
    if (answer === 'Close') await closeOld([old]);
    if (answer === 'Keep') keepOpen([old]);
    return answer;
  }

  // ---- The chats that were open when VS Code closed, see reopen.js

  const began = Date.now();
  let mine = null; // this window's list
  let noting = null; // while the list is brought up to date
  let closing = false;
  let closedChats = null; // for the page: { here, windows }
  const lineage = new Map(); // of each chat's program. It never changes, and asking for it is slow on Windows
  const chatsOf = new WeakMap(); // terminal -> the keys of the chats in it
  const mux = shared.terminals({ projects: [] });
  const reopening = new Set();
  let detached = new Map(); // chat key -> running shared pane with no viewer
  const windowNow = () => {
    const { workspaceFile, workspaceFolders } = vscode.workspace;
    return { app: vscode.env.appName, workspace: workspaceFile?.scheme === 'file' ? workspaceFile.fsPath : null, folders: (workspaceFolders || []).map(f => f.uri.fsPath).sort() };
  };
  // Why a chat can't be opened now. It stays in the list, because its drive may only be unplugged.
  const cantOpen = c => (!c.path || !fs.existsSync(c.path) ? 'Folder not found' : !findLog(c.tool, c.id) ? 'Chat not found' : null);

  const pause = ms => new Promise(ok => { setTimeout(ok, ms).unref?.(); });
  const within = (ms, answer) => Promise.race([answer, pause(ms)]); // nothing, if it takes longer

  let restored = new Set(); // the terminals that were there first. VS Code brings back their text, but not what ran in them
  // Terminals by the program in them. One that VS Code hasn't started yet has none, and may not get one for a long time.
  async function terminalsByPid() {
    return new Map((await Promise.all(vscode.window.terminals.map(async t => [await within(2000, t.processId), t]))).filter(([pid]) => pid));
  }

  // The AIs' own extensions, and how each opens one chat: the step that its own link takes. The link itself makes VS Code ask
  // you first, so that is only for a version that does it in another way.
  const PANELS = {
    claude: { extension: 'anthropic.claude-code', command: 'claude-vscode.primaryEditor.open', link: id => `/open?session=${id}` },
    codex: { extension: 'openai.chatgpt', editor: 'chatgpt.conversationEditor', link: id => `/local/${id}` },
    antigravity: { extension: 'google.google-antigravity', command: 'antigravity.openConversation', link: id => `/open-conversation?cascadeId=${id}` },
  };
  // The account that an AI's extension uses in this window. Claude's has a setting of its own for that.
  function panelAccount(ai) {
    const own = ai === 'claude' && vscode.workspace.getConfiguration('claudeCode').get('environmentVariables');
    const given = (Array.isArray(own) ? own : []).find(v => v && v.name === accounts.AIS.claude.variable && v.value);
    return accounts.current(ai, undefined, given ? { [given.name]: given.value } : process.env);
  }
  const panelOf = c => (c.panel && PANELS[aiOf(c.tool)] && /^[\w-]{8,}$/.test(c.id) && panelAccount(aiOf(c.tool)) === c.tool && vscode.extensions.getExtension(PANELS[aiOf(c.tool)].extension)) || null;
  async function showInPanel(c, extension) {
    const { command, editor, link, extension: name } = PANELS[aiOf(c.tool)];
    await extension.activate();
    if (command && (await vscode.commands.getCommands(true)).includes(command)) await vscode.commands.executeCommand(command, c.id);
    else if (editor && extension.packageJSON?.contributes?.customEditors?.some(e => e.viewType === editor)) await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.parse(`openai-codex://route/local/${c.id}`), editor, { preview: false });
    else await vscode.env.openExternal(vscode.Uri.parse(`${vscode.env.uriScheme}://${name}${link(c.id)}`));
  }
  // Whether a chat still has its editor tab here. VS Code brings those back by itself, but the chat in one only loads when
  // you look at it. Claude's tabs don't say which chat they hold, so there the title has to do.
  function hasTab(c) {
    const title = `${c.name}`.length > 25 ? `${c.name.slice(0, 24)}…` : `${c.name}`;
    return vscode.window.tabGroups.all.some(g => g.tabs.some(({ input, label }) => (aiOf(c.tool) === 'codex' ? input?.uri?.scheme === 'openai-codex' && input.uri.path === `/local/${c.id}`
      : aiOf(c.tool) === 'claude' && Boolean(input?.viewType?.includes('claudeVSCodePanel')) && label.trim() === title.trim())));
  }

  // Puts chats back where they were, so that empty tabs don't pile up: chat -> a restored terminal in the same folder, in
  // which nothing runs and nothing was typed. Tabs with the chat's own name go first.
  async function emptyTabs(chats) {
    const real = f => { try { return fs.realpathSync(f); } catch { return null; } };
    const folderOf = (pid, t) => real(process.platform === 'linux' ? `/proc/${pid}/cwd` : t.shellIntegration?.cwd?.fsPath || '');
    const all = [...await terminalsByPid()].filter(([, t]) => restored.has(t) && !t.exitStatus && !t.state?.isInteractedWith && (!WIN || /powershell|pwsh/i.test(t.creationOptions?.shellPath || '')));
    const free = new Set(idle(all.map(([pid]) => pid)));
    const tabs = all.filter(([pid]) => free.has(pid)).map(([pid, t]) => ({ t, folder: folderOf(pid, t) }));
    const out = new Map();
    for (const named of [true, false]) for (const c of chats) {
      const i = out.has(c) ? -1 : tabs.findIndex(x => x.folder && x.folder === real(c.path) && (!named || x.t.name === tabName(c)));
      if (i >= 0) out.set(c, tabs.splice(i, 1)[0].t);
    }
    return out;
  }
  const tabName = c => `${nameOf(c.tool)}: ${c.name}`.slice(0, 60);

  // here: the chats in this window. open: all that are open anywhere.
  async function lookAtChats() {
    const terminals = await terminalsByPid();
    const { sessions } = data;
    // A failed check must not disable recovery of ordinary terminals. Shared panes are
    // checked again by restore() before we attach or launch anything.
    const panes = sessions.length ? await mux.list().catch(() => null) : [];
    const viewers = new Map(), waiting = new Map();
    let processes;
    // The shell in VS Code runs a client, while the AI is a child of a separate server.
    // Resolve the clients once per session, even if it has several panes.
    async function shows(pane) {
      if (!viewers.has(pane.session)) {
        const clients = await mux.viewers(pane).catch(() => []);
        if (clients.length && process.platform !== 'linux') processes ||= await programsSoon();
        viewers.set(pane.session, clients.flatMap(pid => ancestors(pid, processes)));
      }
      return viewers.get(pane.session);
    }
    for (const pid of lineage.keys()) if (!sessions.some(s => (s.pid || s.host) === pid)) lineage.delete(pid);
    const inWindow = pid => fs.existsSync(path.join(WINDOWS, `${pid}.sock`));
    const here = [];
    const open = new Set();
    for (const s of sessions) {
      const program = s.pid || s.host;
      if (program && !lineage.has(program)) lineage.set(program, ancestors(program));
      const from = lineage.get(program) || [];
      const key = openChats.keyOf(s);
      // A shared shell started by this extension can also have our PID among its ancestors on Windows.
      const direct = s.pid || from.includes(process.pid) || from.some(inWindow);
      const codex = !direct && aiOf(s.tool) === 'codex' && codexPrograms(s.path, s.id);
      const pids = direct ? from : codex ? codex.pids.flatMap(pid => ancestors(pid)) : [];
      let pane;
      if (!codex || codex.sure) pane = panes?.find(p => pids.includes(p.pid) || p.pids?.includes(s.pid));
      if (!s.pid && !direct) pane ||= panes?.find(p => p.chat === key && p.program === aiOf(s.tool));
      const panel = !pane && from.includes(process.pid);
      const showing = pane ? await shows(pane) : pids;
      if (!panes) waiting.set(key, null);
      if (pane && !showing.length) waiting.set(key, pane.id);
      // Codex can keep a chat in its background program after the terminal is gone. That one isn't open.
      if (pane || pids.length || aiOf(s.tool) !== 'codex') open.add(key);
      const t = showing.map(p => terminals.get(p)).find(Boolean);
      if (!s.path) continue;
      if (!t) {
        if (panel && PANELS[aiOf(s.tool)] && findLog(s.tool, s.id)) here.push({ ...s, panel });
        continue;
      }
      if (!chatsOf.has(t)) chatsOf.set(t, new Set());
      chatsOf.get(t).add(key);
      if (findLog(s.tool, s.id)) here.push(pane ? { ...s, pane: pane.id } : s); // without a message there is nothing to come back to
    }
    detached = waiting;
    return { here, open };
  }

  async function noteChats() {
    const first = !mine;
    // Another window's reading can be from before this one opened, with older settings and with chats that were closed since.
    if (first && Date.parse(data.generatedAt) < began) await refresh(false, true);
    const when = Date.parse(data.generatedAt);
    if (first && when < began) return;
    if (data.settings.reopen === 'off') {
      if (mine) mine.forget();
      openChats.forgetAll();
      const shown = closedChats;
      mine = closedChats = null;
      if (shown) publish();
      return;
    }
    const { here, open } = await lookAtChats();
    if (closing) return; // the list then stays as it was, for the next window
    if (first) { mine = openChats.keep(windowNow); mine.takeOver(); restored = new Set(vscode.window.terminals); }
    for (const c of mine.closed()) if (hasTab(c)) open.add(openChats.keyOf(c));
    for (const c of mine.chats()) if (c.panel && !open.has(openChats.keyOf(c)) && hasTab(c)) here.push(c);
    mine.saw(here, open, when, detached);
    listClosed(open);
    if (first) offerChats();
  }

  // What the page shows. Another window's chats are best opened in their own project, where they are offered again.
  function listClosed(open = new Set()) {
    const row = c => ({ id: c.id, tool: c.tool, name: c.name, folder: path.basename(c.path || ''), at: c.at, problem: cantOpen(c) });
    const now = windowNow();
    const windows = openChats.others().map(w => ({ ...w, chats: w.chats.filter(c => !openChats.alreadyOpen(c, open, detached)) })).filter(w => w.chats.length).map(w => {
      const place = w.workspace || (w.folders.length === 1 ? w.folders[0] : null);
      return { key: w.file, at: w.at, name: place ? path.basename(place, '.code-workspace') : 'No project', place: w.app === now.app && !openChats.same(w, now) && place && fs.existsSync(place) ? place : null, chats: w.chats.map(row) };
    });
    const list = { here: mine.closed().map(row), windows };
    const before = JSON.stringify(closedChats);
    closedChats = list.here.length || windows.length ? list : null;
    if (JSON.stringify(closedChats) !== before) publish();
  }

  async function offerChats() {
    // The other extensions start at the same time as this one, and may bring back their latest chat themselves.
    if (mine.closed().some(c => c.panel && !c.asked)) {
      await pause(openChats.START - (Date.now() - began));
      if (!mine || closing) return;
      await lookAgain();
      if (!mine) return;
    }
    const waiting = mine.closed().filter(c => !c.asked);
    const ready = waiting.filter(c => !cantOpen(c));
    if (!ready.length) return;
    if (data.settings.reopen === 'always') { reopenChats(ready); return; }
    const one = ready.length === 1;
    const [all, some] = [one ? 'Reopen' : 'Reopen all', 'Choose…'];
    const missing = waiting.length - ready.length;
    const answer = await vscode.window.showInformationMessage(`${plural(ready.length, 'chat')} ${one ? 'was' : 'were'} open when this window closed.${missing ? ` ${missing} more can't be found.` : ''}`,
      all, ...(one || isPrivate() ? [] : [some]), 'Not now');
    if (!mine) return; // turned off in the meantime
    const chosen = answer === all ? ready : answer === some ? await chooseChats(ready) : [];
    mine.asked(); // the rest stays in the Sessions tab
    if (chosen.length) reopenChats(chosen);
  }
  async function chooseChats(chats, title = 'Select chats to reopen') {
    const picked = await vscode.window.showQuickPick(chats.map(c => ({ label: c.name, description: `${nameOf(c.tool)}, ${path.basename(c.path)}`, picked: true, c })), { title, canPickMany: true, matchOnDescription: true });
    return (picked || []).map(p => p.c);
  }

  async function lookAgain() {
    await running;
    await refresh(false, true);
    await noting;
  }
  async function reopenChats(chats) {
    const keys = new Set(chats.map(openChats.keyOf));
    // You may have opened some of them yourself by now. The same chat in two terminals would mix up its messages.
    await lookAgain();
    if (!mine) return;
    const failed = [];
    let opened = 0;
    const wanted = mine.closed().filter(x => keys.has(openChats.keyOf(x)));
    const tabs = await emptyTabs(wanted.filter(c => !panelOf(c)));
    const only = wanted.find(c => c.tool === 'antigravity' && panelOf(c) && !cantOpen(c)); // the latest: its side panel shows one chat
    const later = wanted.filter(c => only && c !== only && c.tool === 'antigravity' && panelOf(c));
    const order = [...wanted.filter(c => c !== only && !later.includes(c)), ...(only ? [only] : [])]; // it can take long to start
    const [moved, other] = [new Set(), new Set()];
    const attached = new Map();
    for (const c of order) {
      if (!mine || closing) break;
      const { bin } = data.tools[c.tool] || {};
      const extension = panelOf(c);
      const problem = cantOpen(c)?.toLowerCase();
      if (problem) { failed.push(problem); continue; }
      const key = openChats.keyOf(c);
      if (reopening.has(key) || !mine.closed().some(x => openChats.keyOf(x) === key)) continue;
      reopening.add(key);
      try {
        if (extension) {
          await within(20e3, showInPanel(c, extension)); // one that wants you to sign in first may not answer
          mine.opening(c);
          opened++;
          continue;
        }
        const command = () => {
          if (!bin) throw new Error(`${nameOf(c.tool)} was not found on this computer`);
          return resume({ tool: c.tool, bin, id: c.id, shared: Boolean(c.pane) });
        };
        let pane;
        if (c.pane) {
          const check = () => {
            if (closing || !mine?.closed().some(x => openChats.keyOf(x) === key)) throw new Error('The chat is no longer waiting to reopen.');
          };
          pane = await mux.restore(c.pane, c.path, key, command, check);
          if (!pane || closing || !mine) continue;
        }
        let t = pane && attached.get(pane.session);
        if (!t) {
          const line = pane ? mux.attach(pane.session) : command();
          t = tabs.get(c);
          if (t && (!restored.has(t) || t.exitStatus || t.state?.isInteractedWith || !idle([await t.processId]).length)) t = null;
          if (t) { restored.delete(t); if (!opened) t.show(); t.sendText(line); }
          else t = terminal(hidden() ? nameOf(c.tool) : tabName(c), c.path, line, opened > 0);
          if (pane) attached.set(pane.session, t);
          chatsOf.set(t, new Set());
        }
        chatsOf.get(t).add(key);
        if (c.panel) (panelAccount(aiOf(c.tool)) === c.tool ? moved : other).add(nameOf(c.tool));
        mine.opening(pane ? { ...c, pane: pane.id } : c);
        opened++;
      } catch (e) { failed.push(e.message); }
      finally { reopening.delete(key); }
    }
    listClosed();
    const notes = [
      later.length && `Antigravity shows one chat at a time, so ${later.length} more ${later.length === 1 ? 'is' : 'are'} in the Sessions tab.`,
      moved.size && `${[...moved].join(' and ')} opened in a terminal, because ${moved.size === 1 ? 'its extension is' : 'their extensions are'} missing.`,
      other.size && `${[...other].join(' and ')} opened in a terminal, because side panels here use another account.`,
    ].filter(Boolean);
    if (notes.length) vscode.window.showInformationMessage(notes.join(' '));
    if (failed.length) vscode.window.showWarningMessage(`QuotaBoo: ${opened ? `reopened ${plural(opened, 'chat')}, but not ${failed.length} more` : `couldn't reopen ${plural(failed.length, 'chat')}`}: ${[...new Set(failed)].join(', ')}.`);
    else if (opened && data.settings.reopen === 'always') vscode.window.showInformationMessage(`Reopened ${plural(opened, 'chat')}.`);
  }

  // From the Sessions tab. key: a chat, 'all' of this window, or another window's file.
  function reopenClosed(key) {
    if (!mine || typeof key !== 'string') return;
    const window = closedChats?.windows.find(w => w.key === key);
    if (window?.place) { vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(window.place), { forceNewWindow: true }); return; }
    const wanted = window ? window.chats.map(openChats.keyOf) : null;
    if (window) { mine.take([key]); mine.asked(); }
    const chats = mine.closed().filter(c => (wanted ? wanted.includes(openChats.keyOf(c)) : key === 'all' ? !cantOpen(c) : openChats.keyOf(c) === key));
    if (chats.length) reopenChats(chats);
  }
  async function pickClosed() {
    if (isPrivate()) { vscode.window.showInformationMessage('Turn off Privacy to choose chats.'); return; }
    await noting;
    const windows = mine ? openChats.others() : [];
    const open = new Set(data?.sessions.map(openChats.keyOf));
    const all = mine ? [...mine.closed(), ...windows.flatMap(w => w.chats)].filter((c, i, list) => !cantOpen(c) && !openChats.alreadyOpen(c, open, detached) && list.findIndex(x => openChats.keyOf(x) === openChats.keyOf(c)) === i) : [];
    if (!all.length) { vscode.window.showInformationMessage(!data ? 'QuotaBoo is still reading your chats.' : data.settings.reopen === 'off' ? 'Reopening chats is off. Turn it on in Settings.' : 'No closed chats from the last 7 days.'); return; }
    const chosen = await chooseChats(all);
    if (!chosen.length || !mine) return;
    mine.take(windows.filter(w => w.chats.some(c => chosen.includes(c))).map(w => w.file));
    mine.asked();
    reopenChats(chosen);
  }
  // VS Code's own question before it closes with programs in its terminals.
  async function warnBeforeClose() {
    try { await vscode.workspace.getConfiguration('terminal.integrated').update('confirmOnExit', 'hasChildProcesses', vscode.ConfigurationTarget.Global); }
    catch (e) { vscode.window.showErrorMessage(`QuotaBoo: couldn't change this setting: ${e.message}`); }
    publish({ saved: true });
  }

  // Chats found by the last search. Only these can be opened again from the page.
  let found = [];
  let searcher = null; // the running search; a new one replaces it
  function searchChats(webview, query) {
    if (searcher) searcher.kill();
    const child = searcher = spawn(process.execPath, [path.join(context.extensionPath, 'search.js'), JSON.stringify({ query, live: true })], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 120e3, stdio: ['ignore', 'pipe', 'pipe'] });
    let rest = '', problem = '', done = null, timer = null;
    const items = [];
    const send = r => { clearTimeout(timer); timer = null; if (searcher === child) { found = r.items || []; webview.postMessage({ search: { query, ...r } }); } };
    child.stdout.setEncoding('utf8').on('data', text => {
      const lines = (rest + text).split('\n');
      rest = lines.pop();
      for (const l of lines) { const r = JSON.parse(l); if (r.found) items.push(r.found); else done = r; }
      // The first chats show at once, later ones a few at a time.
      if (!done && !timer) timer = setTimeout(() => send({ items: items.slice(0, 50), total: items.length, searching: true }), found.length || !items.length ? 300 : 0);
    });
    child.stderr.setEncoding('utf8').on('data', text => { problem += text; });
    child.on('error', e => send({ error: e.message }));
    child.on('close', () => { send(done || { error: problem.trim().split('\n')[0] || 'Search stopped' }); if (searcher === child) searcher = null; });
    found = [];
  }
  // Two accounts can have a chat with the same id, when one was made as a copy of the other.
  const isChat = (id, tool) => x => x.id === id && (!tool || x.tool === tool);
  function reopen(id, tool, copy) {
    const c = found.find(isChat(id, tool));
    if (!c) return;
    if (c.notes) { vscode.window.showTextDocument(vscode.Uri.file(c.file)); return; }
    const { bin } = data.tools[c.tool];
    if (!bin) { vscode.window.showWarningMessage(`QuotaBoo: ${nameOf(c.tool)} was not found on this computer.`); return; }
    if (!fs.existsSync(c.path)) { vscode.window.showWarningMessage(`QuotaBoo: folder not found: ${c.path}`); return; }
    try { terminal(`${nameOf(c.tool)}: ${c.name}`, c.path, resume({ tool: c.tool, bin, id: c.id, copy })); }
    catch (e) { vscode.window.showWarningMessage(`QuotaBoo: ${e.message}`); }
  }

  async function savePicture(base64) {
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(os.homedir(), 'my-ai-week.png')), filters: { PNG: ['png'] } });
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, Buffer.from(base64, 'base64'));
    if (await vscode.window.showInformationMessage(`Picture saved to ${target.fsPath}`, 'Show it') === 'Show it') vscode.commands.executeCommand('revealFileInOS', target);
  }

  // Brings the add-ons' copies of the scripts up to date. A hook can be running, so each file is replaced in one step.
  const addOns = path.join(DATA_DIR, 'claude-code');
  function copyScripts() {
    // The app and the extension can be of different versions. Then the newer one's scripts stay.
    const mark = path.join(addOns, 'version');
    const own = JSON.parse(fs.readFileSync(path.join(context.extensionPath, 'package.json'), 'utf8')).version;
    let there = '';
    try { there = fs.readFileSync(mark, 'utf8'); } catch { /* none, or from before this was noted */ }
    if (there.localeCompare(own, 'en', { numeric: true }) > 0) return;
    if (there !== own) fs.writeFileSync(mark, own, { mode: 0o600 });
    for (const f of ADD_ON) {
      const from = path.join(context.extensionPath, f);
      const to = path.join(addOns, path.basename(f));
      try { if (fs.readFileSync(from).equals(fs.readFileSync(to))) continue; } catch { /* not there yet */ }
      const tmp = `${to}.${process.pid}.tmp`;
      try { fs.copyFileSync(from, tmp); fs.renameSync(tmp, to); } finally { fs.rmSync(tmp, { force: true }); }
    }
  }
  // An update of the extension leaves the copies as they were, so an old hook would go on with old rules.
  try { if (fs.existsSync(path.join(addOns, 'hook.js'))) copyScripts(); } catch { /* tried again at the next start */ }

  // Adds QuotaBoo's hooks to one of the tools, or takes them out. The scripts are copied to the data folder first,
  // because this extension's own folder changes with every update.
  async function setUp(tool, on) {
    if (!accounts.find(tool)) return;
    if (on && !findBin('node')) { vscode.window.showWarningMessage('QuotaBoo: Node.js is required. Install it from nodejs.org.'); publish({ saved: true }); return; }
    try {
      fs.mkdirSync(addOns, { recursive: true, mode: 0o700 });
      copyScripts();
      await run('claude-code/setup.js', [`--only=${tool}`, ...(on ? [] : ['--remove'])]);
      vscode.window.showInformationMessage(!on ? `Removed from ${nameOf(tool)}.` : aiOf(tool) === 'codex' ? `Added to ${nameOf(tool)}. Approve the hooks when Codex next starts.` : `Added to ${nameOf(tool) === 'Claude' ? 'Claude Code' : nameOf(tool)}. Applies to new chats.`);
    } catch (e) { vscode.window.showWarningMessage(`QuotaBoo: ${nameOf(tool)} settings not changed: ${e.message}`); }
    saveConfig(() => {});
  }

  // What the clean-up page shows, and the only things it can delete.
  let leftovers = [];
  async function findLeftovers(webview) {
    try {
      const items = JSON.parse(await run('cleanup.js', ['list']));
      if (isPrivate()) return;
      leftovers = items;
      webview.postMessage({ cleanup: { items } });
    } catch (e) { if (!isPrivate()) webview.postMessage({ cleanup: { error: e.message } }); }
  }

  async function deleteLeftovers(webview, ids) {
    const chosen = leftovers.filter(i => ids.includes(i.id) && !i.inUse);
    if (!chosen.length) return findLeftovers(webview);
    const bytes = n => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`);
    const what = chosen.length === 1 ? '1 item' : `${chosen.length} items`;
    const go = await vscode.window.showWarningMessage(`Delete ${what} and free ${bytes(chosen.reduce((n, i) => n + i.bytes, 0))}?`, {
      modal: true,
      detail: `${chosen.map(i => `• ${i.name} (${bytes(i.bytes)})${i.repo ? ', contains a Git repository' : ''}`).join('\n')}\n\nThis can't be undone. Items in use are kept.`,
    }, 'Delete');
    if (go !== 'Delete') { webview.postMessage({ cleanup: { items: leftovers } }); return; }
    try {
      const r = JSON.parse(await run('cleanup.js', ['delete', JSON.stringify(chosen.map(i => i.id))], { timeout: 5 * 60e3 }));
      const kept = r.kept.length ? ` Kept: ${r.kept.map(k => `${k.name} (${k.why})`).join('; ')}.` : '';
      vscode.window.showInformationMessage(`QuotaBoo: ${r.deleted.length ? `freed ${bytes(r.freed)}.` : 'nothing was deleted.'}${kept}`);
    } catch (e) { vscode.window.showWarningMessage(`QuotaBoo: clean-up failed: ${e.message}`); }
    await findLeftovers(webview);
    await running;
    refresh(false, true);
  }

  async function openFolder(folder) {
    if (!data || !data.folders.some(f => f.path === folder)) return;
    if (!fs.existsSync(folder)) { vscode.window.showInformationMessage(`Folder not found: ${folder}`); return; }
    vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), { forceNewWindow: true });
  }

  async function pickFolder(label, start) {
    const r = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: label, title: label, ...(start && fs.existsSync(start) ? { defaultUri: vscode.Uri.file(start) } : {}) });
    return r && r[0].fsPath;
  }
  const sized = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const transfer = async (title, request, password) => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, async () => JSON.parse(await run('transfer.js', ['-'], { timeout: 30 * 60e3, input: JSON.stringify({ ...request, password }) }))); // a long list of chats doesn't fit in the arguments

  // Asks for a new password twice. '' means that none is wanted, and undefined that you stopped.
  async function newPassword(title) {
    const ask = more => vscode.window.showInputBox({ title, password: true, ignoreFocusOut: true, ...more });
    const first = await ask({ prompt: 'Protect the file with a password. Leave empty for none. Without the password nobody can open it, so keep it safe.', validateInput: v => (v && v.length < 10 ? 'Use at least 10 characters' : null) });
    if (!first) return first;
    for (let prompt = 'Type the password again.'; ; prompt = 'That was not the same. Type the password again.') {
      const again = await ask({ prompt });
      if (again === undefined || again === first) return again;
    }
  }
  // What an export holds. Asks for its password if it has one, until it fits; null when you stopped.
  async function openExport(file) {
    let about = await transfer('Opening…', { peek: file });
    let password;
    for (let prompt = 'This file is protected. Enter its password.'; about.locked;) {
      password = await vscode.window.showInputBox({ title: 'Import: password', password: true, ignoreFocusOut: true, prompt });
      if (password === undefined) return null;
      if (!password) continue;
      try { about = await transfer('Opening…', { peek: file }, password); }
      catch (e) { if (!/^Wrong password/.test(e.message)) throw e; prompt = 'Wrong password. Try again.'; }
    }
    return { about, password };
  }

  // Chats of a folder, and its files if wanted, as one file. only: the one chat to tick.
  // Every project with chats, and any other folder added with the button.
  async function pickProjects() {
    const list = await transfer('Finding projects…', { projects: true });
    const qp = vscode.window.createQuickPick();
    const item = p => ({ label: p.name, description: `${p.chats === undefined ? '' : `${plural(p.chats, 'chat')}, `}${p.path}${p.exists ? '' : ' (folder missing, chats only)'}`, path: p.path });
    Object.assign(qp, { title: 'Export: select projects', placeholder: 'Select one or more projects', canSelectMany: true, matchOnDescription: true, ignoreFocusOut: true, items: list.map(item), buttons: [{ iconPath: new vscode.ThemeIcon('new-folder'), tooltip: 'Add another folder' }] });
    let picking = false;
    return new Promise(resolve => {
      qp.onDidTriggerButton(async () => {
        picking = true;
        const dir = await pickFolder('Export this folder');
        const chosen = qp.selectedItems.map(x => x.path);
        if (dir) {
          chosen.push(dir);
          if (!qp.items.some(x => x.path === dir)) qp.items = [item({ name: path.basename(dir), path: dir, exists: true }), ...qp.items];
          qp.selectedItems = qp.items.filter(x => chosen.includes(x.path));
        }
        qp.show();
        setTimeout(() => { picking = false; }, 300);
      });
      qp.onDidAccept(() => { if (!qp.selectedItems.length) return; resolve(qp.selectedItems.map(x => x.path)); qp.dispose(); });
      // The folder dialog hides this list for a moment, which doesn't end it.
      qp.onDidHide(() => setTimeout(() => { if (!picking) { resolve(null); qp.dispose(); } }, 200));
      qp.show();
    });
  }

  const both = r => [r.chats && plural(r.chats, 'chat'), r.files && plural(r.files, 'file')].filter(Boolean).join(' and ');
  async function exportChats(folder, only) {
    try {
      const folders = folder ? [folder] : await pickProjects();
      if (!folders) return;
      const p = await transfer('Finding chats and files…', { plan: folders });
      const many = p.folders.length > 1;
      let chats = [];
      if (p.chats.length) {
        const row = c => ({ label: c.name || 'Unnamed chat', description: `${nameOf(c.tool)}, ${c.label}, ${sized(c.bytes)}`, picked: !only || isChat(only.id, only.tool)(c), c });
        const items = many ? p.folders.flatMap((f, i) => {
          const own = p.chats.filter(c => c.project === i);
          return own.length ? [{ label: path.basename(f), kind: vscode.QuickPickItemKind.Separator }, ...own.map(row)] : [];
        }) : p.chats.map(row);
        const picks = await vscode.window.showQuickPick(items, { title: 'Export: select chats', canPickMany: true, matchOnDescription: true });
        if (!picks) return;
        chats = picks.map(x => x.c);
      }
      if (!chats.length && !p.exact.files) { vscode.window.showInformationMessage('Nothing to export.'); return; }
      const how = chats.length ? await vscode.window.showQuickPick([
        { label: 'Full chats', description: sized(chats.reduce((n, c) => n + c.bytes, 0)), detail: 'Can be resumed in the same AI. May contain passwords and private code.', full: true },
        { label: 'Short notes', detail: 'Continue in any AI. Known password formats are removed.' }], { title: 'Export: what to save' }) : {};
      if (!how) return;
      const size = x => `${plural(x.files, 'file')}, ${sized(x.bytes)}`;
      const what = p.exact.files ? await vscode.window.showQuickPick([
        { label: 'Exact copy', description: size(p.exact), detail: `Includes Git history, .env and ignored files.${p.exact.without.length ? ` Leaves out ${p.exact.without.slice(0, 5).join(', ')}${p.exact.without.length > 5 ? ' and similar' : ''}.` : ''}`, files: 'exact' },
        ...(p.clean.files ? [{ label: 'Code only', description: size(p.clean), detail: 'Without Git history, ignored files, .env and key files.', files: 'clean' }] : []),
        ...(chats.length ? [{ label: 'No project files', files: 'none' }] : [])], { title: 'Export: project files' }) : { files: 'none' };
      if (!what) return;
      const name = many ? `quotaboo-${p.folders.length}-projects` : path.basename(p.folders[0]);
      const password = await newPassword('Export: password');
      if (password === undefined) return;
      const target = await vscode.window.showSaveDialog({ title: 'Export', defaultUri: vscode.Uri.file(path.join(os.homedir(), `${name}-${new Date().toISOString().slice(0, 10)}.${password ? 'quotaboo' : 'tar.gz'}`)), filters: { 'QuotaBoo export': [password ? 'quotaboo' : 'gz'] } });
      if (!target) return;
      const r = await transfer('Exporting…', { export: { target: target.fsPath, folders: p.folders, ids: chats.map(c => `${c.tool}:${c.id}`), full: Boolean(how.full), files: what.files, size: data.settings.notesSize } }, password);
      if (await vscode.window.showInformationMessage(`Exported ${many ? `${r.projects} projects: ` : ''}${both(r)} (${sized(r.bytes)}).${r.skipped ? ` ${plural(r.skipped, 'file')} skipped.` : ''}${password ? ' Protected with your password.' : what.files === 'exact' ? ' It may contain passwords.' : ''}${p.chats.length ? '' : ' No chats found.'}`, 'Show file') === 'Show file') vscode.commands.executeCommand('revealFileInOS', target);
    } catch (e) { vscode.window.showErrorMessage(`QuotaBoo: export failed: ${e.message}`); }
  }

  async function importChats() {
    try {
      const file = await vscode.window.showOpenDialog({ title: 'Import', openLabel: 'Import', filters: { 'QuotaBoo export': ['gz', 'quotaboo'] } });
      if (!file) return;
      const opened = await openExport(file[0].fsPath);
      if (!opened) return;
      const { about, password } = opened;
      const count = i => ({ chats: about.chats.filter(c => c.project === i).length, files: about.projects[i].files });
      const title = about.projects.length === 1 ? `"${about.projects[0].name}"` : `${about.projects.length} projects`;
      if (await vscode.window.showWarningMessage(`Import ${title}?`, { modal: true, detail: `${both({ chats: about.chats.length, files: about.files })}, ${sized(about.bytes)}. Exported ${about.label}.${about.full ? ' Full chats are added to their own AI.' : ''}\n\nOnly import files you trust.` }, 'Import') !== 'Import') return;
      let chosen = about.projects.map((p, i) => ({ ...p, project: i }));
      if (chosen.length > 1) {
        const picks = await vscode.window.showQuickPick(chosen.map(p => ({ label: p.name, description: both(count(p.project)), picked: true, p })), { title: 'Import: select projects', canPickMany: true });
        if (!picks || !picks.length) return;
        chosen = picks.map(x => x.p);
      }
      const files = chosen.some(p => p.files);
      const chats = chosen.some(p => count(p.project).chats);
      const one = chosen.length === 1;
      const where = files && chats ? await vscode.window.showQuickPick([
        { label: one ? 'New project folder' : 'New project folders', detail: 'Unpacks the project files there.', files: true },
        { label: one ? 'Existing folder' : 'Existing folders', detail: one ? 'Imports only the chats.' : 'Imports only the chats, into folders with the same names.' }], { title: 'Import: project files' }) : { files };
      if (!where) return;
      const places = chosen.filter(p => !p.home);
      const direct = one && !where.files;
      const picked = places.length ? await pickFolder(where.files ? (one ? `Create "${chosen[0].name}" here` : 'Create the projects here') : direct ? 'Select project folder' : 'Select the folder that holds the projects', os.homedir()) : os.homedir();
      if (!picked) return;
      // A name that is taken gets a number, so nothing is overwritten.
      const free = name => { let to = path.join(picked, name); for (let n = 2; fs.existsSync(to); n++) to = path.join(picked, `${name}-${n}`); return to; };
      const into = chosen.map(p => ({ project: p.project, folder: p.home ? os.homedir() : direct ? picked : where.files && p.files ? free(p.name) : path.join(picked, p.name) }));
      const r = await transfer('Importing…', { import: { file: file[0].fsPath, into, files: Boolean(where.files) } }, password);
      found = [...r.chats, ...found];
      const moved = r.chats.filter(c => c.away).length;
      const next = await vscode.window.showInformationMessage(`Imported ${one ? '' : `${chosen.length} projects: `}${both({ chats: r.chats.length, files: r.files })}.${r.skipped ? ` ${plural(r.skipped, 'file')} skipped.` : ''}${moved ? ` ${plural(moved, 'chat')} came from another account and ${moved === 1 ? 'is' : 'are'} now in your first one.` : ''}`, ...(r.chats.length ? ['Open a chat'] : []), 'Open folder');
      if (next === 'Open folder') {
        const dir = r.folders.length === 1 ? { path: r.folders[0] } : await vscode.window.showQuickPick(r.folders.map(f => ({ label: path.basename(f), description: f, path: f })), { title: 'Select a folder to open' });
        if (dir) vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir.path), { forceNewWindow: true });
      }
      if (next !== 'Open a chat') return;
      const pick = r.chats.length === 1 ? { c: r.chats[0] } : await vscode.window.showQuickPick(r.chats.map(c => ({ label: c.name, description: `${one ? '' : `${c.folder}, `}${nameOf(c.tool)}, ${c.label}`, c })), { title: 'Select a chat to open', matchOnDescription: true });
      if (!pick) return;
      if (!found.includes(pick.c)) found.unshift(pick.c);
      if (!pick.c.native) { continueChat(pick.c); return; }
      const as = await vscode.window.showQuickPick([
        { label: 'Same account', detail: 'Continues the full chat.' },
        ...(pick.c.tool === 'antigravity' ? [] : [{ label: 'Different account', detail: 'Continues in a copy. Some team accounts may block this.', copy: true }]),
        { label: 'New chat from notes', detail: 'Starts fresh in any account and any AI.', notes: true }], { title: `Open "${pick.c.name}"` });
      if (as) { if (as.notes) continueChat({ ...pick.c, notes: true, file: pick.c.notesFile }); else reopen(pick.c.id, pick.c.tool, as.copy); }
    } catch (e) { vscode.window.showErrorMessage(`QuotaBoo: import failed: ${e.message}`); }
  }

  async function exportCsv() {
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(os.homedir(), 'quotaboo.csv')), filters: { CSV: ['csv'] } });
    if (!target) return;
    execFile(process.execPath, [path.join(context.extensionPath, 'collector.js'), '--csv'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 64 << 20 }, async (err, stdout) => {
      if (err) { vscode.window.showErrorMessage('Export failed.'); return; }
      await vscode.workspace.fs.writeFile(target, Buffer.from(stdout));
      vscode.window.showInformationMessage(`Usage exported to ${target.fsPath}`);
    });
  }

  async function clearAlerts() {
    notices.history(true);
    await running; // it may have read them already
    refresh(false, true);
  }

  // Hides a free reset and stops its reminders.
  async function resetUsed(key) {
    if (!/^[a-z]+(-[2-9])?-reset-\d+$/.test(key)) return;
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
      title: `${nameOf(id)} plan end date`, prompt: 'YYYY-MM-DD. Leave empty to remove.', placeHolder: '2027-01-28', value: dates[id] || '',
      validateInput: v => !v || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v))) ? null : 'Use YYYY-MM-DD, e.g. 2027-01-28',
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

  // ---- Accounts, see accounts.js. Signing in happens in the AI's own program, in a terminal, so nothing of it passes here.
  const signingIn = new Set();
  function signIn(key) {
    const { bin } = (data && data.tools[key]) || {};
    if (!bin) { vscode.window.showWarningMessage(`QuotaBoo: ${nameOf(key)} was not found on this computer.`); return; }
    // The terminal closes when it worked. Then the limits are read at once.
    signingIn.add(terminal(`${nameOf(key)}: sign in`, os.homedir(), `${login(key, bin)}${WIN ? '; if ($?) { exit }' : ' && exit'}`));
  }
  if (!APP) context.subscriptions.push(vscode.window.onDidCloseTerminal(t => { if (signingIn.delete(t)) refresh(true); }));

  const savedNow = () => { try { return JSON.parse(fs.readFileSync(configFile, 'utf8')) || {}; } catch { return {}; } };
  const askName = (ai, title, value, key) => vscode.window.showInputBox({ title, value, placeHolder: 'Work', validateInput: v => (key === ai && !v.trim() ? null : accounts.wrongName(savedNow(), ai, v, key)) });
  // ai and home are already known for a folder that this window was started with.
  async function addAccount(ai, home) {
    if (isPrivate()) { vscode.window.showInformationMessage('Turn off Privacy to change accounts.'); return; }
    if (!ai) {
      const can = Object.entries(accounts.AIS).filter(([k, a]) => a.variable && findBin(k));
      if (!can.length) { vscode.window.showWarningMessage('QuotaBoo: No supported AI was found on this computer.'); return; }
      ai = (await vscode.window.showQuickPick(can.map(([k, a]) => ({ label: a.name, ai: k })), { title: 'Add an account of' }) || {}).ai;
      if (!ai) return;
    }
    const about = accounts.AIS[ai];
    const name = await askName(ai, `Name for this ${about.name} account`);
    if (name === undefined) return;
    if (!home) {
      const fresh = accounts.suggestHome(ai, name);
      const pick = await vscode.window.showQuickPick([{ label: 'Sign in to another account', detail: `Kept in ${tidy(fresh)}, with ${about.name}'s usual settings`, home: fresh },
        { label: 'Use a folder I already have…', detail: `One you already use with ${about.variable}` }], { title: `${about.name} · ${name.trim()}` });
      if (!pick) return;
      home = pick.home || ((await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: 'Use this folder', defaultUri: vscode.Uri.file(os.homedir()) }) || [])[0] || {}).fsPath;
      if (!home) return;
    }
    let key;
    try {
      changeConfig(c => { key = accounts.add(c, ai, name, home); });
      fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    } catch (e) { vscode.window.showWarningMessage(`QuotaBoo: ${e.message}.`); publish({ saved: true }); return; }
    await saveConfig(() => {});
    const out = (data && data.tools[key] || {}).signedOut;
    if (await vscode.window.showInformationMessage(`${nameOf(key)} was added.${out ? ' Sign in to see its limits.' : ''}`, ...(out ? ['Sign in'] : [])) === 'Sign in') signIn(key);
  }
  async function renameAccount(key) {
    const a = accounts.find(key);
    if (!a || isPrivate()) return;
    const name = await askName(a.ai, `New name for ${a.name}${a.first ? '. Leave empty for none' : ''}`, a.label, key);
    if (name === undefined) return;
    try { changeConfig(c => accounts.rename(c, key, name)); } catch (e) { vscode.window.showWarningMessage(`QuotaBoo: ${e.message}.`); }
    saveConfig(() => {});
  }
  async function removeAccount(key) {
    const a = accounts.find(key);
    if (!a || a.first || isPrivate()) return;
    if (await vscode.window.showWarningMessage(`Remove ${a.name} from QuotaBoo?`, { modal: true, detail: `Its sign-in, settings and chats stay in ${tidy(a.home)}. Add that folder again to get its totals back.` }, 'Remove') !== 'Remove') return;
    // The add-on in it would go on as if it were the first account's.
    if (data && data.setup[key]) try { await run('claude-code/setup.js', [`--only=${key}`, '--remove', '--keep-shared']); } catch (e) { vscode.window.showWarningMessage(`QuotaBoo: the add-on is still in ${a.name}: ${e.message}`); return; }
    if (data?.autoCompact[key] && data.autoCompact[key].at !== null && !accounts.isShared(key, compactFile(key))) try { setCompact(key, null); } catch { /* it only changes when the AI shortens chats */ }
    changeConfig(c => accounts.remove(c, key));
    saveConfig(() => {});
  }
  async function openSharedTerminal() {
    const bin = shared.findTmux();
    if (!bin) return vscode.window.showWarningMessage(WIN ? 'Shared terminals need a program that comes with the QuotaBoo desktop app. Open that app once, or run: winget install marlocarlo.psmux' : 'Shared terminals need tmux. Install it first.');
    if (isPrivate()) return vscode.window.showWarningMessage('Turn off Privacy mode to share a terminal.');
    const editor = vscode.window.activeTextEditor?.document?.uri;
    const folder = ((editor && vscode.workspace.getWorkspaceFolder(editor)) || (vscode.workspace.workspaceFolders || [])[0])?.uri?.fsPath || await pickFolder('Share a terminal here');
    if (!folder) return;
    const yes = await vscode.window.showWarningMessage('Open a shared terminal?', { modal: true,
      detail: 'Phones that you allow everything can read this terminal and run commands in it as you. Closing its window leaves it running.' }, 'Open');
    if (yes === 'Open' && !isPrivate()) terminal('Shared with your phone', folder, shared.command(bin));
  }

  async function openNew(key) {
    if (!data) return;
    const able = Object.entries(accounts.ordered(data.tools, data.settings, data.sessions)).filter(([, t]) => t.bin);
    if (!key) key = (await vscode.window.showQuickPick(able.map(([id, t]) => ({ label: nameOf(id), description: t.signedOut ? 'Signed out' : t.room, id })), { title: 'Start a new chat in' }) || {}).id;
    const t = key && data.tools[key];
    if (!t || !t.bin) return;
    if (t.signedOut) { signIn(key); return; }
    const editor = vscode.window.activeTextEditor?.document?.uri;
    const folder = ((editor && vscode.workspace.getWorkspaceFolder(editor)) || (vscode.workspace.workspaceFolders || [])[0])?.uri?.fsPath || await pickFolder('Start here');
    if (folder) terminal(nameOf(key), folder, newChat(key, t.bin));
  }

  function hideTip(id) {
    if (data && data.tips.some(t => t.id === id)) saveConfig(c => { c.hiddenTips = [...new Set([...(c.hiddenTips || []), id])]; });
  }

  function setOption(key, value) {
    let wrong = null;
    try { changeConfig(c => { wrong = problem(c, key, value); if (!wrong) c[key] = value; }); }
    catch (e) { vscode.window.showErrorMessage(`QuotaBoo: couldn't save this setting: ${e.message}`); publish({ saved: true }); return; }
    if (wrong && outdated(true)) return;
    if (wrong) { vscode.window.showWarningMessage(`QuotaBoo: ${wrong}.`); publish({ saved: true }); return; }
    if (key === 'privacy') syncPrivacy();
    saveConfig(() => {});
  }

  async function addFolderLimit() {
    if (!data) return;
    const free = data.folders.flatMap(f => Object.entries(f.by).filter(([, own]) => own.weekShare !== undefined && !own.limit)
      .map(([id, own]) => ({ label: f.name, description: `${nameOf(id)} · ${f.parent}`, detail: `${own.weekShare}% of your ${nameOf(id)} ${data.tools[id].period}ly limit used`, share: own.weekShare, path: f.path, tool: id })));
    if (!free.length) { vscode.window.showInformationMessage('No folder can have a limit yet.'); return; }
    const pick = await vscode.window.showQuickPick(free.sort((a, b) => b.share - a.share), { title: 'Select a folder and AI', matchOnDescription: true });
    if (pick) folderLimit(pick.path, pick.tool);
  }

  // Moves a chat to a new one: notes are made from its log, then the chosen tool opens in a terminal and reads them.
  function terminal(name, cwd, line, behind) {
    // Commands are written for PowerShell on Windows, so it is chosen here whatever the usual terminal is.
    const t = vscode.window.createTerminal({ name: name.slice(0, 60), cwd, ...(WIN ? { shellPath: 'powershell.exe' } : {}) });
    if (!behind) t.show();
    t.sendText(line);
    return t;
  }
  function openChat({ to, bin, model, file, cwd, name, from }) {
    terminal(`${nameOf(to)}: ${name}`, cwd, chatCommand({ tool: to, bin, model, file, from }));
  }

  // The terminal in this window that one of these programs runs in.
  async function terminalOf(pids) {
    for (const t of vscode.window.terminals) if (pids.includes(await t.processId)) return t;
    return null;
  }
  // The programs in whose terminal a chat can be seen. A shared terminal is seen through tmux, so there it is where tmux shows it.
  async function placesOf(s) {
    const from = programsOf(s);
    const codex = aiOf(s.tool) === 'codex' && !s.pid && !from.includes(process.pid) && codexPrograms(s.path, s.id);
    const pids = codex ? codex.pids.flatMap(p => ancestors(p)) : from;
    const place = await mux.seenIn(pids).catch(() => null);
    return { pids: [...pids, ...(place?.viewers || []).flatMap(p => ancestors(p))], sure: codex ? codex.sure : true, session: place?.session };
  }
  async function jump(s) {
    tidyTray(s);
    try {
      const { pids, sure, session } = await placesOf(s);
      // Codex writes the chat's name on its tab, so that can still tell which of several it is.
      const named = sure ? [] : vscode.window.terminals.filter(x => s.name && x.name?.includes(s.name));
      const t = sure ? await terminalOf(pids) : named.length === 1 && named[0];
      if (t) { t.show(); return; }
      if (!sure) { vscode.window.showInformationMessage(`QuotaBoo can't tell which Codex terminal in "${s.folder}" has this chat.`); return; }
      if (pids.includes(process.pid)) { vscode.window.showInformationMessage(APP ? 'This chat is in a terminal window of its own.' : 'This chat is in a side panel of this window.'); return; }
      // Another window shows its terminal, but VS Code can't bring that window to the front.
      const where = pids.length && await openInWindow({ pids, jump: true });
      if (where) { vscode.window.showInformationMessage(where === true ? 'This chat is open in another VS Code window.' : `This chat is open in the VS Code window "${where}".`); return; }
      const folder = [s.path, s.at].find(f => f && fs.existsSync(f));
      // A shared terminal goes on when no window shows it. Any terminal can show it again.
      if (session) { terminal(tabName(s), folder || os.homedir(), mux.attach(session)); return; }
      if (folder && await vscode.window.showInformationMessage(APP ? 'This chat can\'t be shown from here. Open its project?' : 'No matching terminal. Open the project in VS Code?', 'Open project') === 'Open project')
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), { forceNewWindow: true });
      else if (!folder) vscode.window.showInformationMessage('No matching terminal or folder found.');
    } catch (e) { vscode.window.showWarningMessage(e.message); }
  }
  async function generateNotes(folder) {
    if (!data || isPrivate() || !data.folders.some(f => f.path === folder)) return;
    try {
      const content = await run('project.js', [folder]);
      if (isPrivate()) return;
      const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content });
      await vscode.window.showTextDocument(doc, { preview: false });
    } catch (e) { vscode.window.showErrorMessage('Could not read this folder. ' + e.message); }
  }
  function typeCompact(t) { t.show(); t.sendText('/compact', false); }
  async function compactChat(s) {
    const here = !s.busy && await terminalOf(ancestors(s.pid));
    if (here) typeCompact(here);
    try { vscode.window.showInformationMessage(here ? 'Press Enter in the chat to compact it.' : (await compact(s)).text); }
    catch (e) { vscode.window.showWarningMessage(`QuotaBoo: ${e.message}`); }
  }

  // Takes back notifications that are over. seen: { tool, id } of a chat that you just looked at.
  function tidyTray(seen) {
    const list = notices.open();
    if (!list.length) return;
    const past = notices.over(list, data?.sessions, Date.parse(data?.generatedAt) || 0);
    notices.takeBack(list.filter(e => past.includes(e) || (seen && e.kind !== 'input' && e.chat === seen.id && e.tool === seen.tool)));
  }
  // You turned to a terminal: a notification about the chat in it has done its job.
  async function lookedAt() {
    const t = vscode.window.state.focused && vscode.window.activeTerminal;
    if (!t || !data) return;
    for (const e of notices.open()) {
      const s = e.chat && e.kind !== 'input' && data.sessions.find(isChat(e.chat, e.tool));
      if (!s) continue;
      const { pids, sure } = await placesOf(s);
      if (sure && await terminalOf(pids) === t) tidyTray(s);
    }
  }
  // Only accept a reference to a recent local alert. Text and actions never come from the socket.
  function desktopAlert(group) {
    if (process.platform !== 'linux' || !group || process.env.QUOTABOO_SILENT) return 'no';
    const alert = notices.since(Date.now() - 60000).find(e => !e.muted && e.group === group);
    if (!alert) return 'no';
    if (isPrivate()) return 'opened';
    const { kind, tool, chat, target, resetsAt, title, body, severity } = notices.present(alert);
    const buttons = {};
    if (chat) buttons.chat = 'Open chat';
    if (target && resetsAt > Date.now() && data?.sessions.some(s => s.tool === tool && (s.busy || Date.now() - s.last < 3600e3)))
      buttons.switch = 'Switch to ' + nameOf(target);
    if (['limit', 'reset', 'unused', 'budget', 'reserve', 'surge', 'summary', 'plan'].includes(kind)) buttons.usage = 'View usage';
    else if (!chat) buttons.alerts = 'View alerts';
    const options = { urgency: severity === 'critical' ? 'critical' : 'normal', logo: path.join(context.extensionPath, 'media', 'logo.png') };
    const [file, args] = notifyCommand(title, body, { ...options, buttons });
    const clicked = async out => {
      if (isPrivate()) return;
      const choice = out.trim();
      if (!Object.hasOwn(buttons, choice)) return;
      await refresh(false, true);
      if (isPrivate()) return;
      if (choice === 'switch') return switchFromAlert({ from: tool, to: target, resetsAt });
      if (choice === 'chat') {
        const active = data?.sessions.find(isChat(chat, tool));
        if (active) return jump(active);
      }
      show(choice === 'usage' ? 'usage' : choice === 'chat' ? 'sessions' : 'alerts');
    };
    // An unsupported option or a missing program fails immediately. Let the sender use
    // its ordinary notification and retry path. Never hold the collector for a click.
    return new Promise(resolve => {
      const pending = setTimeout(() => resolve('opened'), 250);
      const child = execFile(file, args, (error, out) => {
        clearTimeout(pending);
        resolve(error ? 'no' : 'opened');
        if (!error && out.trim()) clicked(out).catch(() => {});
      });
      const start = child.pid && startOf(child.pid);
      if (!start) return;
      notices.showing({ pid: child.pid, start, at: Date.now(), tool, chat, kind });
      tidyTray();
    });
  }

  // /continue-in, typed in a chat, asks every window. The one that chat runs in answers and opens the new one.
  async function answer(line) {
    const r = JSON.parse(line);
    if (r.alertGroup) return desktopAlert(r.alertGroup);
    const terminal = await terminalOf(r.pids);
    if (r.jump) {
      if (APP) return 'no'; // its chats are in terminals that it can't bring to the front
      if (!terminal && !r.pids.includes(process.pid)) return 'no'; // the second is a chat in a side panel
      if (terminal) {
        terminal.show();
        await vscode.commands.executeCommand('workbench.action.terminal.focus');
      }
      return `opened ${vscode.workspace.name || ''}`;
    }
    // A chat you are done with. Its terminal goes too, when nothing else runs there.
    if (r.close !== undefined) {
      const shell = terminal && await terminal.processId;
      if (!shell || !runsOnly(shell, r.close ? r.pids : [0, ...r.pids], process.platform === 'linux' ? null : await programsSoon())) return 'no';
      if (mine) mine.ended(chatsOf.get(terminal) || new Set());
      terminal.dispose();
      return 'opened';
    }
    if (r.goOn) {
      if (!terminal) return r.pids.includes(process.pid) ? 'opened panel' : 'no';
      if (r.goOn === 'claude') await typeContinue(terminal); // the window that asked does it for Codex
      return 'opened';
    }
    // A phone carries on with the chat that ran in this terminal. Now it shows the shared one, so the chat is here too.
    if (r.attach !== undefined) {
      const bin = terminal && /^\d+$/.test(r.attach) && shared.findTmux();
      const shell = bin && await terminal.processId;
      for (let i = 0; bin && i < 10; i++) {
        if (idle([shell]).length) { terminal.sendText(shared.attach(bin, r.attach)); return 'opened'; }
        await new Promise(ok => setTimeout(ok, 100));
      }
      return 'no';
    }
    if (r.compact && terminal) { typeCompact(terminal); return 'opened'; }
    if (r.compact || !(terminal || r.pids.includes(process.pid))) return 'no';
    const bin = data && data.tools[r.to] && data.tools[r.to].bin;
    if (!bin || path.dirname(r.file) !== NOTES_DIR) return 'no';
    openChat({ ...r, bin });
    const before = r.chat && data.sessions.find(isChat(r.chat.id, r.chat.tool));
    if (before) offerClose(before, `Continued in ${nameOf(r.to)}.`).catch(() => {});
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
      server.listen(socketOf(sock));
      if (WIN) fs.writeFileSync(sock, ''); // tells other programs that this window's pipe exists
    } catch { /* same */ }
    return { dispose: () => { server.close(); if (WIN) fs.rmSync(sock, { force: true }); } };
  }

  // With `into`, the tool is already chosen and its usual model is used. `from` is the account of the chat, or narrows the list when there is no id.
  async function continueChat(id, into, from) {
    if (!data) return;
    if (isPrivate()) { vscode.window.showInformationMessage('Turn off Privacy to review chat notes.'); return; }
    let s = typeof id === 'object' && id ? id : data.sessions.find(isChat(id, from)) || found.find(isChat(id, from));
    if (!s) {
      const pick = await vscode.window.showQuickPick(data.sessions.filter(x => !from || id || x.tool === from).map(x => ({ label: x.name, description: `${nameOf(x.tool)}, ${x.folder}`, detail: `${x.long ? '$(warning) Long chat, ' : ''}${x.busy ? 'working now' : `last active ${x.lastLabel}`}`, s: x })), { title: 'Select a chat to continue', matchOnDescription: true });
      if (!pick) return;
      s = pick.s;
    }
    const tools = Object.entries(data.tools).filter(([, t]) => t.bin);
    if (!tools.length) { vscode.window.showWarningMessage('QuotaBoo: No supported AI was found on this computer.'); return; }
    const chosen = into && tools.find(([tool]) => tool === into);
    let other = null; // another folder to carry on in
    let to;
    do {
      to = chosen ? { label: nameOf(into), tool: into, bin: chosen[1].bin } : await vscode.window.showQuickPick([...(s.pid && aiOf(s.tool) !== 'codex' && !other ? [{ label: '$(fold) Compact this chat', detail: 'Shorten it with a summary', compact: true }] : []), ...tools.map(([tool, t]) => ({ label: t.name, description: t.room, detail: tool === s.tool ? 'New chat, same tool' : t.signedOut ? 'Signed out' : `Notes are sent to ${data.company[tool]}`, tool, bin: t.bin })),
        { label: '$(folder) Change folder…', detail: `Folder: ${other || s.path || 'same as before'}`, change: true }],
      { title: `Continue "${s.name}" in`, placeHolder: s.busy ? 'This chat is still running. Let it finish first.' : 'The current chat is kept' });
      if (to && to.change) other = await pickFolder('Continue here', other || s.path) || other;
    } while (to && to.change);
    if (!to) return;
    if (to.compact) { compactChat(s); return; }

    const offer = JSON.parse(await run('handoff.js', [JSON.stringify({ models: to.tool })]).catch(() => '{"models":[]}'));
    if (offer.signedOut || (data.tools[to.tool] || {}).signedOut) {
      if (await vscode.window.showWarningMessage(`Sign in to ${to.label} first.`, 'Sign in') === 'Sign in') signIn(to.tool);
      return;
    }
    const OTHER = 'Another model…';
    const pick = chosen ? { model: '' } : await vscode.window.showQuickPick([{ label: 'Default model', description: `${to.label} setting`, model: '' }, ...offer.models.map(m => ({ label: m.label, description: m.id === m.label ? '' : m.id, model: m.id })), { label: OTHER }], { title: `Select a ${to.label} model` });
    if (!pick) return;
    let { model } = pick;
    if (pick.label === OTHER) {
      model = await vscode.window.showInputBox({ title: `${to.label} model name`, validateInput: v => (/^[\w.:/[\]-]+$/.test(v) ? null : 'Exact model name, no spaces') });
      if (!model) return;
    }
    try {
      const draft = s.checkpoint ? { text: journal.recover(s), cwd: s.cwd }
        : s.notes ? { text: fs.readFileSync(s.file, 'utf8'), cwd: s.path }
          : JSON.parse(await run('handoff.js', [JSON.stringify({ draft: { tool: s.tool, id: s.id, name: s.name, busy: s.busy, size: data.settings.notesSize } })]));
      if (isPrivate()) return;
      const review = preview(vscode, draft.text, `${to.label} (${data.company[to.tool]})`);
      reviews.add(review);
      const edited = await review.edited;
      reviews.delete(review);
      if (!edited || isPrivate()) return;
      const made = { ...writeDraft(s.tool, s.id, edited), cwd: draft.cwd };
      const before = s.path || made.cwd;
      const cwd = [other, s.path, made.cwd].find(d => d && fs.existsSync(d)) || os.homedir();
      openChat({ to: to.tool, bin: to.bin, model, file: made.file, cwd, name: s.name, from: before && before !== cwd ? before : '' });
      journal.link(s, to.tool, made.file, model);
      Promise.resolve(running).then(() => refresh(false, true));
      if (await offerClose(s, `Continued in ${to.label} with ${Math.max(1, Math.round(made.tokens / 1e3))}K tokens of notes.`, 'Show notes') === 'Show notes' && !isPrivate()) vscode.window.showTextDocument(vscode.Uri.file(made.file));
    } catch (e) { vscode.window.showErrorMessage(`QuotaBoo: couldn't continue this chat: ${e.message}`); }
  }

  // A weekly limit for one folder is a share of one AI's week, so each AI has its own.
  async function folderLimit(folder, tool) {
    if (!data) return;
    const f = data.folders.find(x => x.path === folder);
    const title = f ? f.name : path.basename(folder);
    const list = Object.keys(data.tools).map(id => ({ id, limit: data.folderLimits.find(l => l.path === folder && l.tool === id), share: ((f && f.by[id]) || {}).weekShare })).filter(x => x.limit || x.share !== undefined);
    let own = list.find(x => x.id === tool) || (list.length === 1 && list[0]);
    if (!own && list.length) {
      const pick = await vscode.window.showQuickPick(list.map(x => ({ label: nameOf(x.id), description: x.limit ? `Limit ${x.limit.percent}%` : '', detail: `${x.share || 0}% of your ${data.tools[x.id].period}ly limit used here`, x })), { title: `Limit for ${title}` });
      own = pick && pick.x;
    }
    if (!own) return;
    const name = nameOf(own.id);
    const { period } = data.tools[own.id];
    const value = await vscode.window.showInputBox({
      title: `${name} limit for ${title}`, value: own.limit ? String(own.limit.percent) : '',
      prompt: `Percent of your ${name} ${period}ly limit. ${own.share || 0}% used. Leave empty for no limit.`, placeHolder: '30',
      validateInput: v => (!v || (/^\d{1,3}$/.test(v) && v >= 1 && v <= 100) ? null : 'Enter 1 to 100'),
    });
    if (value === undefined) return;
    let stop = false;
    if (value) {
      const pick = await vscode.window.showQuickPick([
        { label: 'Warn me', description: 'New prompts still work', stop: false },
        { label: 'Block new prompts', description: `Until the ${period}ly reset`, stop: true },
      ], { title: `When ${title} reaches ${value}%` });
      if (!pick) return;
      stop = pick.stop;
    }
    await saveConfig(c => {
      c.projects = folderLimits(c);
      const limits = { ...c.projects[folder] };
      if (value) limits[own.id] = { percent: Number(value), stop }; else delete limits[own.id];
      if (Object.keys(limits).length) c.projects[folder] = limits; else delete c.projects[folder];
    });
    if (stop && !data.setup[own.id] && await vscode.window.showInformationMessage(`Blocking needs the QuotaBoo add-on in ${name}.`, 'Open setup')) show('setup');
  }

  function updateStatus() {
    if (!data) { status.text = '$(warning) QuotaBoo'; status.tooltip = shownError(); return; }
    const chosen = data.settings.barLimits;
    const shown = pageData(); // without names in Privacy mode
    const tools = accounts.displayLimits(Object.entries(shown.tools).filter(([, t]) => t.installed && !t.dormant && data.settings[`show${t.own}`] !== false));
    const grouped = [...new Set(tools.map(([id]) => aiOf(id)))].map(ai => {
      const entries = tools.filter(([id]) => aiOf(id) === ai);
      const active = entries.filter(([, t]) => !t.signedOut && !t.sameAs && t.limits.some(l => l.short && !l.expired));
      const selected = active.find(([id]) => id === accounts.prefer(data.settings, ai)) || active[0] || entries[0];
      return { t: selected[1], extra: entries.length - 1 };
    });
    const parts = grouped.map(({ t, extra }) => {
      const all = !chosen || chosen === 'both' || !t.limits.some(l => l.short === chosen); // Grok has no 5-hour limit
      const main = t.limits.filter(l => l.short && !l.expired && (all || chosen === l.short));
      return main.length && `${t.name} ${main.map(l => `${l.short} ${Math.round(l.percent)}%`).join(' · ')}${extra ? ` (+${extra})` : ''}`;
    }).filter(Boolean);
    const high = tools.some(([, t]) => t.limits.some(l => l.level));
    status.text = `$(graph) ${parts.join('   ') || 'QuotaBoo'}`;
    status.tooltip = hoverCard(tools, shown, shownError());
    status.backgroundColor = high ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
  }

  function attach(webview, side) {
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
      if (m === 'ready') { awake.add(webview); webview.postMessage(data || error ? { data: pageData(), error: shownError(), old: stale, ...(openAt ? { view: openAt } : {}) } : { progress, ...(openAt ? { view: openAt } : {}) }); openAt = null; }
      if (m === 'clearNotifications') clearAlerts();
      if (typeof m?.celebrated === 'string' && m.celebrated === data?.party?.key) try { fs.writeFileSync(partyFile, m.celebrated, { mode: 0o600 }); } catch { /* celebrated again next time */ }
      if (m === 'desktop') desktop();
      if (m === 'phone' && APP) vscode.commands.executeCommand('app.phone');
      if (typeof m?.startup === 'boolean' && APP) { vscode.commands.executeCommand('app.startup', m.startup); publish(); }
      if (m?.jump) {
        const s = data?.sessions.find(isChat(m.jump, m.tool));
        if (s && !isPrivate()) jump(s);
      }
      if (m?.projectNotes) generateNotes(m.projectNotes);
      if (m?.recover) {
        const point = data?.recovery.find(c => c.id === m.recover && c.tool === m.tool);
        if (point && data.settings.recovery) continueChat({ ...point, path: point.cwd, checkpoint: true });
      }
      if (m === 'cleanup' && !isPrivate()) findLeftovers(webview);
      if (m && Array.isArray(m.cleanup) && !isPrivate()) deleteLeftovers(webview, m.cleanup);
      const shown = m && m.reveal && leftovers.find(i => i.id === m.reveal);
      if (shown) vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(shown.id));
      if (m === 'addFolderLimit') addFolderLimit();
      if (m === 'refresh') refresh(true);
      if (m === 'reloadWindow') vscode.commands.executeCommand('workbench.action.reloadWindow');
      if (m === 'export') exportCsv();
      if (typeof m?.search === 'string' && !isPrivate()) searchChats(webview, m.search); // plain messages are text, and any text has a function of that name
      if (m && m.reopen) reopen(m.reopen, m.tool);
      if (m?.reopenClosed && !isPrivate()) reopenClosed(m.reopenClosed);
      if (m === 'warnBeforeClose' && !APP) warnBeforeClose();
      const done = Array.isArray(m?.oldChats) && data && !isPrivate() ? data.sessions.filter(s => s.old && m.oldChats.some(c => c?.id === s.id && c.tool === s.tool)) : [];
      if (done.length) { if (m.close === true) closeOld(done); else keepOpen(done); }
      if (typeof m?.goOn === 'string' && !isPrivate()) continueFrom(m.goOn, m.tool);
      if (m === 'move' && data && data.move) moveChat(data.move);
      if (m?.switchAlert) switchFromAlert(m.switchAlert);
      if (m && m.hideTip) hideTip(m.hideTip);
      if (m === 'showTips') saveConfig(c => { delete c.hiddenTips; });
      const effort = m && { claude: '/effort high', grok: '/effort high', codex: '/model' }[aiOf(String(m.copyEffort))];
      if (effort) vscode.env.clipboard.writeText(effort).then(() => vscode.window.showInformationMessage(`Copied. Paste it in a ${nameOf(m.copyEffort)} chat.`));
      if (m && typeof m.picture === 'string') savePicture(m.picture);
      if (m && m.setUp) setUp(m.setUp, Boolean(m.on));
      if (m === 'addAccount') addAccount();
      const place = m?.addFound && accounts.unlisted().find(f => f.ai === m.addFound);
      if (place) addAccount(place.ai, place.home);
      if (m?.signIn) signIn(m.signIn);
      if (m?.newChat) openNew(m.newChat);
      if (m?.renameAccount) renameAccount(m.renameAccount);
      if (m?.removeAccount) removeAccount(m.removeAccount);
      if (m === 'setupDone') saveConfig(c => { c.setupDone = true; });
      if (m && m.openFolder) openFolder(m.openFolder);
      if (m === 'exportChats') exportChats();
      if (m === 'importChats') importChats();
      if (m === 'syncSetup') setUpSync();
      if (m === 'syncStop') stopSync();
      if (m === 'backupSetup') setUpBackups();
      if (m === 'backupNow' && !backingUp) backUpNow();
      if (m === 'backupShow' && !isPrivate() && backup.info()) vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(backup.info().folder));
      if (m && m.exportFolder && data && data.folders.some(f => f.path === m.exportFolder)) exportChats(m.exportFolder);
      const old = m && m.exportChat && found.find(c => isChat(m.exportChat, m.tool)(c) && !c.notes);
      if (old) exportChats(old.path, old);
      if (m && m.folderLimit) folderLimit(m.folderLimit, m.tool);
      if (m && typeof m.continueChat === 'string') continueChat(m.continueChat, undefined, m.tool); // only a name for it, never a file to read
      const long = m && m.compact && data && data.sessions.find(s => isChat(m.compact, m.tool)(s) && s.pid);
      if (long && aiOf(long.tool) !== 'codex') compactChat(long);
      if (m?.budgetMode && ['off', 'auto', 'own'].includes(m.mode) && Object.hasOwn(data?.tools || {}, m.budgetMode)) {
        const t = data.tools[m.budgetMode];
        saveConfig(c => {
          c[`budgetOff${t.own}`] = m.mode === 'off';
          if (m.mode !== 'off') c[`budget${t.own}`] = m.mode === 'auto' ? null : c[`budget${t.own}`] ?? t.limits.find(l => l.budget)?.budget.budget ?? 10;
        });
      }
      if (m && m.set) setOption(m.set, m.value);
      if (m && m.autoCompact) {
        try { setCompact(m.autoCompact, m.value); } catch (e) { vscode.window.showWarningMessage(`QuotaBoo: ${e.message}.`); }
        saveConfig(() => {});
      }
      if (m && m.resetUsed) resetUsed(m.resetUsed);
      if (m && m.setPlanDate) setPlanDate(m.setPlanDate);
    });
    webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="${uri('dashboard.css')}"><style>${alertArt}</style></head>
<body><main id="app"${side ? ' class="side"' : ''}><div class="loading"><div class="buddy">${buddySvg({ level: 100, mood: 'happy' })}</div><p>Reading your usage…</p></div></main>
<script nonce="${nonce}" src="${uri('planner.js')}"></script>
<script nonce="${nonce}" src="${uri('features.js')}"></script>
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

  // Opens the dashboard at one of its pages.
  function show(view) {
    if (panel) { panel.reveal(); if (awake.has(panel.webview)) panel.webview.postMessage({ view }); else openAt = view; return; }
    openAt = view;
    vscode.commands.executeCommand('quotaboo.open');
  }

  // VS Code only restores a tab when it is clicked, so copies left by older versions are closed here.
  const tabsOf = type => vscode.window.tabGroups.all.flatMap(g => g.tabs)
    .filter(t => t.input instanceof vscode.TabInputWebview && t.input.viewType.endsWith(type));
  const copies = tabsOf('quotaboo.panel');
  const keep = copies.find(t => t.isActive) || copies[0];
  // Tabs from before the rename to QuotaBoo can't be restored, so they are closed too.
  const extra = [...copies.filter(t => t !== keep), ...tabsOf('aiUsage.panel')];
  if (extra.length) vscode.window.tabGroups.close(extra, true);

  function openPanel(where) {
    if (panel) { panel.reveal(); return; }
    const asleep = tabsOf('quotaboo.panel'); // tabs that aren't connected are replaced, instead of adding another
    adopt(vscode.window.createWebviewPanel('quotaboo.panel', 'QuotaBoo', where, {}));
    if (asleep.length) vscode.window.tabGroups.close(asleep, true);
  }

  // When you look at a tab from before a reload, VS Code connects it at once. One from before the extension was disabled
  // or restarted stays open too, but is never connected, so it is replaced.
  let waiting = null;
  function reconnect() {
    const lost = () => !panel && tabsOf('quotaboo.panel').find(t => t.isActive);
    if (waiting || !lost()) return;
    waiting = setTimeout(() => {
      waiting = null;
      const tab = lost();
      if (tab) openPanel({ viewColumn: tab.group.viewColumn, preserveFocus: true });
    }, 1500);
  }

  function desktop() {
    if (APP) { vscode.commands.executeCommand('app.monitor'); return; }
    const monitor = require('./desktop.js').launch(DATA_DIR, message => vscode.window.showWarningMessage(message));
    if (monitor?.dispose) context.subscriptions.push(monitor);
  }
  const timer = setInterval(() => refresh(false), REFRESH_MS);
  context.subscriptions.push(
    status,
    { dispose: () => { clearInterval(timer); clearTimeout(waiting); } },
    vscode.window.tabGroups.onDidChangeTabs(reconnect),
    listen(),
    ...(APP ? [] : [vscode.window.onDidCloseTerminal(t => { if (mine && t.exitStatus?.reason === vscode.TerminalExitReason.User) mine.ended(chatsOf.get(t) || new Set()); }),
      { dispose: () => { closing = true; mine?.leave(); } },
      vscode.window.onDidChangeActiveTerminal(() => { lookedAt().catch(() => {}); }),
      vscode.window.onDidChangeWindowState(s => { if (s.focused) lookedAt().catch(() => {}); }),
      vscode.commands.registerCommand('quotaboo.reopenChats', pickClosed)]),
    vscode.commands.registerCommand('quotaboo.desktop', desktop),
    vscode.commands.registerCommand('quotaboo.sharedTerminal', openSharedTerminal),
    vscode.commands.registerCommand('quotaboo.privacy', () => setOption('privacy', !isPrivate())),
    vscode.commands.registerCommand('quotaboo.refresh', () => refresh(true)),
    vscode.commands.registerCommand('quotaboo.exportCsv', exportCsv),
    vscode.commands.registerCommand('quotaboo.continueChat', () => continueChat()),
    vscode.commands.registerCommand('quotaboo.newChat', () => openNew()),
    vscode.commands.registerCommand('quotaboo.addAccount', () => addAccount()),
    vscode.commands.registerCommand('quotaboo.settings', () => show('settings')),
    vscode.commands.registerCommand('quotaboo.export', () => exportChats()),
    vscode.commands.registerCommand('quotaboo.import', () => importChats()),
    vscode.commands.registerCommand('quotaboo.backup', () => (backup.info() ? !backingUp && backUpNow() : setUpBackups())),
    vscode.commands.registerCommand('quotaboo.searchChats', () => show('chats')),
    vscode.commands.registerCommand('quotaboo.setup', () => show('setup')),
    vscode.commands.registerCommand('quotaboo.open', () => openPanel(vscode.ViewColumn.Active)),
    vscode.window.registerWebviewPanelSerializer('quotaboo.panel', {
      async deserializeWebviewPanel(restored) {
        if (panel) restored.dispose(); else adopt(restored);
      },
    }),
    vscode.window.registerWebviewViewProvider('quotaboo.view', {
      resolveWebviewView(view) {
        const { webview } = view;
        view.onDidDispose(() => webviews.delete(webview));
        attach(webview, true);
      },
    }),
  );
  // The last reading shows at once. A new one takes some seconds, because each AI is asked for its limits.
  run('collector.js', ['--saved']).then(out => {
    const saved = JSON.parse(out);
    if (data) return;
    if (saved) {
      data = saved;
      stale = true;
      updateStatus();
      publish();
    }
    greet();
  }).catch(() => {});
  refresh(false);
  reconnect();
}

const COLORS = { claude: '#e76624', codex: '#338ced', grok: '#00a888', antigravity: '#9b6cf0' };
// Other accounts of an AI have a lighter shade of its colour.
function colorOf(id) {
  const n = Number(id.split('-')[1] || 1) - 1;
  const part = [0, 0.45, 0.7, 0.25, 0.58, 0.15, 0.8, 0.35, 0.65][n] || 0;
  return `#${[1, 3, 5].map(i => Math.round(parseInt(COLORS[aiOf(id)].slice(i, i + 2), 16) * (1 - part) + 235 * part).toString(16).padStart(2, '0')).join('')}`;
}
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
  const ids = tools.map(([id]) => id);
  const md = new vscode.MarkdownString('', true);
  md.supportHtml = true;
  md.isTrusted = { enabledCommands: ['quotaboo.open', 'quotaboo.refresh', 'quotaboo.continueChat', 'quotaboo.settings'] };
  const muted = s => `<span style="color:var(--vscode-descriptionForeground);">${s}</span>`;
  const blocks = tools.map(([id, t]) => {
    const rows = (t.sameAs ? [] : t.limits).filter(l => !l.expired).map(l => {
      const p = Math.round(l.percent);
      const color = l.level === 'urgent' ? '#dc3c3d' : l.level ? '#fbb315' : colorOf(id);
      return `<tr><td>${escape(l.short === '5h' ? '5h' : l.name || l.label)}&nbsp;&nbsp;</td><td>${bar(p, color)}</td><td align="right">&nbsp;&nbsp;<b>${p}%</b>&nbsp;&nbsp;</td><td>${muted(l.idle ? 'not started' : !l.resetShort ? '' : `${compact ? '' : 'resets '}${escape(l.resetShort)}`)}</td></tr>`;
    });
    const notes = [...(t.service && !t.service.ok ? [`$(warning) ${escape(t.name)} is ${escape(t.service.text)}`] : []),
      ...t.limits.filter(l => l.budget && (l.budget.over || !compact)).map(l => `${l.budget.over ? '$(warning) ' : ''}${escape(l.budget.text)}`),
      ...t.limits.filter(l => l.forecast && l.forecast.over).map(l => `$(warning) ${escape(l.short === '5h' ? '5h' : l.name || l.label)} ${escape(l.forecast.short)}`)];
    const dot = image(`<rect width="10" height="10" rx="3" fill="${colorOf(id)}"/>`, 10, 10);
    const plan = t.plan && !compact ? `&nbsp;&nbsp;${muted(escape(`${t.plan[0].toUpperCase()}${t.plan.slice(1)}${t.planEndsLabel ? `, until ${t.planEndsLabel}` : ''}`))}` : '';
    return [`${dot}&nbsp;&nbsp;<b>${escape(t.name)}</b>${plan}`, rows.length ? `<table>${rows.join('')}</table>` : muted(t.sameAs ? 'Same limits as ' + escape(t.sameAs) : t.signedOut ? 'Signed out' : 'No current limit data'), notes.join('<br>')].filter(Boolean).join('\n\n');
  });
  const lines = !left || compact ? [] : left.lines.map(l => ({ ...l, items: l.items.filter(x => ids.includes(x.id)) })).filter(l => l.items.length > 1);
  if (lines.length) {
    const note = (left.note || '').split('. ').filter(n => tools.some(([, t]) => n.startsWith(`${t.name} `))).join('. ');
    blocks.push(`<table>${lines.map(l => `<tr><td>${l.label}&nbsp;&nbsp;</td><td><b>${escape(l.items.map(x => `${x.name} ${x.value}`).join(' · '))}</b></td></tr>`).join('')}</table>${note ? `\n\n$(warning) ${escape(note)}` : ''}`);
  }
  const active = folders.map(f => ({ ...f, activeTools: f.activeTools.filter(id => ids.includes(id)) })).filter(f => f.activeTools.length);
  if (active.length && !compact) {
    const working = f => f.working.filter(id => ids.includes(id)).length > 0;
    active.sort((a, b) => working(b) - working(a));
    const names = active.slice(0, 4).map(f => `${escape(f.name)} ${muted(`(${f.activeTools.map(id => nameOf(id)).join(', ')}${working(f) ? '' : `, ${f.agoLabel}`})`)}`);
    if (active.length > 4) names.push(muted(`and ${active.length - 4} more`));
    blocks.push(`$(folder) <b>${active.some(working) ? 'Working now' : 'Used recently'}</b><br>${names.join('<br>')}`);
  }
  md.appendMarkdown(blocks.join('\n\n---\n\n') || 'Nothing to show. Choose the AIs in Settings.');
  const link = (icon, text, id, title) => `[$(${icon})${compact ? '' : ` ${text}`}](command:quotaboo.${id} "${title}")`;
  const links = [link('graph', 'Dashboard', 'open', 'Open the dashboard'), link('arrow-swap', 'Continue', 'continueChat', 'Continue a chat'), link('gear', 'Settings', 'settings', 'Settings'), link('refresh', 'Refresh', 'refresh', 'Refresh now')];
  const when = muted(error ? `Refresh failed: ${escape(error)}` : `Updated ${updatedLabel.split(', ')[1]}`);
  md.appendMarkdown(`\n\n---\n\n${links.join('&nbsp;&nbsp;&nbsp;')}${compact ? '&nbsp;&nbsp;&nbsp;' : '<br>'}${when}`);
  return md;
}

module.exports = { activate, deactivate() {} };
