'use strict';
// Local adapter for the optional companion. Loading this module never starts a server or a collection.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { LATEST, DIRS } = require('./collector.js');
const { hide, newChat, login, findBin } = require('./handoff.js');
const accounts = require('./accounts.js');
const { ancestors, quote } = require('./platform.js');
const { terminals } = require('./shared-terminals.js');
const { continueHere, way } = require('./continue-here.js');
const { closeChats } = require('./close-chats.js');
const journal = require('./journal.js');
const { since, present } = require('./notifications.js');
const { readSettings, problem: refused, changeConfig } = require('./settings.js');

const pick = (o, keys) => Object.fromEntries(keys.filter(k => o?.[k] !== undefined).map(k => [k, o[k]]));
const preferenceKeys = new Set(['accountSort', 'accountOrder', 'accountPins', 'accountDefaults', 'providerOrder']);
const alertFields = n => pick(n, ['at', 'title', 'body', 'muted', 'severity', 'kind', 'count', 'resetsAt']);
const problem = message => Object.assign(new Error(message), { public: true });
const tokens = u => (u?.input || 0) + (u?.output || 0);
const usage = t => ({ today: tokens(t.today), week: tokens(t.d7), month: tokens(t.d30) });
const sessionFields = ['tool', 'name', 'folder', 'last', 'busy', 'waiting', 'action', 'context', 'contextMax', 'tokens', 'score', 'issues', 'stall', 'share'];

// The AIs to show, like on the dashboard: installed, in use, and not switched off in the settings.
function shownIn(d, settings) {
  const installed = Object.entries(d?.tools || {}).filter(([, t]) => t.installed !== false);
  const some = installed.some(([, t]) => !t.dormant);
  return new Set(installed.filter(([, t]) => settings['show' + t.own] !== false && !(some && t.dormant)).map(([id]) => id));
}

// Build a new response. The snapshot itself includes local paths, account settings and process details.
function dashboard(d, settings = {}) {
  const shown = shownIn(d, settings);
  const folders = (d?.folders || []).map(f => {
    const parts = f.by && Object.keys(f.by).some(id => !shown.has(id)) && d.tools ? Object.keys(f.by).filter(id => shown.has(id)) : null;
    const by = Object.fromEntries(Object.entries(f.by || {}).filter(([id]) => shown.has(id)).map(([id, u]) => [id, usage(u)]));
    if (!parts) return { by, ...pick(f, ['name', 'tools', 'last', 'working']), ...usage(f) };
    const each = parts.map(id => usage(f.by[id]));
    const sum = k => each.reduce((n, u) => n + u[k], 0);
    return parts.length && { by, name: f.name, tools: (f.tools || []).filter(id => shown.has(id)), last: f.last, working: Array.isArray(f.working) ? f.working.filter(id => shown.has(id)) : f.working,
      today: sum('today'), week: sum('week'), month: sum('month') };
  }).filter(Boolean).sort((a, b) => Number(Boolean(b.working?.length || b.working === true)) - Number(Boolean(a.working?.length || a.working === true)) || b.last - a.last);
  const face = d?.buddy?.[[...shown].filter(id => d.buddy[id]).join('+')] || d?.buddy?.all;
  const ordered = Object.entries(accounts.ordered(d?.tools || {}, settings, d?.sessions));
  const visible = accounts.displayLimits(ordered.filter(([id]) => shown.has(id)));
  return {
    generatedAt: d?.generatedAt || null,
    buddy: face ? pick(face, ['mood', 'level', 'text']) : null, // the phone draws him itself
    party: d?.party && shown.has(d.party.tool) && Date.now() - Date.parse(d.generatedAt) < 600000 ? pick(d.party, ['key', 'tool']) : null,
    ais: ordered.filter(([, t]) => t.own && t.installed !== false).map(([id, t]) => ({ id, name: t.name, on: settings['show' + t.own] !== false })),
    tools: visible.map(([id, t]) => ({
      id, ...pick(t, ['ai', 'name', 'plan', 'signedOut', 'sameAs', 'limitsAt', 'planEndsLabel', 'reserve', 'room']),
      ...usage(t), cached: t.d30?.cached || 0,
      limits: (t.limits || []).map(l => ({
        ...pick(l, ['label', 'name', 'percent', 'resetsAt', 'resetLabel', 'expired', 'idle', 'level']),
        forecast: l.forecast?.text, budget: !settings[`budgetOff${t.own}`] && l.budget && `Used today ${l.budget.used}% · Budget ${l.budget.budget}%`,
      })),
      daily: (t.daily || []).map(u => ({ date: u.date, tokens: tokens(u) })),
      models: Object.entries(t.models || {}).map(([name, u]) => ({ name, tokens: tokens(u) })).sort((a, b) => b.tokens - a.tokens),
    })),
    folders,
    alerts: (d?.notifications || []).map(alertFields),
    tips: settings.coach === false ? [] : (d?.tips || []).filter(t => shown.has(t.tool)).map(t => pick(t, ['tool', 'title', 'text', 'save'])),
    disk: pick(d?.storage?.disk, ['free', 'total', 'low']),
    storage: Object.entries(d?.storage?.tools || {}).filter(([id]) => shown.has(id) || !d.tools?.[id]).map(([id, t]) => ({ id, ...pick(t, ['total', 'chats', 'temp']) })),
  };
}

// A file's place as it is typed for an AI. Programs on Windows expect " around one with a space.
const typed = (file, system = process.platform) => {
  if (system === 'win32') return /^[\p{L}\p{M}\p{N}\\/:._-]+$/u.test(file) ? file : `"${file}"`;
  return /^[\p{L}\p{M}\p{N}/._-]+$/u.test(file) ? file : quote(file);
};

// Keep log parsing off the server's event loop. Neither queries nor excerpts are process arguments.
function logs(request) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [__filename, '--read'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30000, maxBuffer: 2 << 20 }, (err, stdout) => {
      if (!err) try { return resolve(JSON.parse(stdout)); } catch { /* incomplete */ }
      reject(problem('This chat can\'t be read now.'));
    });
    child.stdin.on('error', () => {}).end(JSON.stringify(request));
  });
}

async function answer() {
  const { findLog, readChat, cut } = require('./handoff.js');
  // This is a one-request worker. Read its pipe directly, like the output below.
  const { query, tool, id, voice } = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (query) {
    const { items } = require('./search.js').search(query, tool || null, 35);
    fs.writeFileSync(1, JSON.stringify(items.map(c => ({
      ...pick(c, ['tool', 'id', 'folder', 'at', 'notes', 'path']), name: hide(c.name), text: hide(c.text),
    }))));
  } else {
    const file = findLog(tool, id);
    const chat = file && readChat(tool, file);
    const all = chat?.turns || [];
    const turns = all.slice(voice ? -1 : -20).map(t => ({ ask: cut(t.ask, 5000), reply: cut(t.reply, 12000) }));
    // A server that never ends is no reason to wait, so only what began within the last hour counts.
    const tasks = [...chat?.tasks.values() || []].filter(at => Date.now() - at < 36e5).length;
    fs.writeFileSync(1, JSON.stringify(voice ? { turns, count: all.length, complete: chat?.complete,
      failed: chat?.failed && cut(chat.failed, 300) || chat?.failed, background: tasks || undefined } : { turns }));
  }
}
if (require.main === module && process.argv[2] === '--read') answer().catch(() => { process.exitCode = 1; });

const configFile = path.join(DIRS.data, 'config.json');
function readConfig() {
  try { return JSON.parse(fs.readFileSync(configFile, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return {}; }
}

// save: how a setting is changed. The app does it through its dashboard, so that shows it at once.
function createRemote({ projects = [os.homedir()], terminal = terminals({ projects }), save = (key, value) => changeConfig(configFile, c => { if (!refused(c, key, value)) c[key] = value; }) } = {}) {
  let version, data, summary, reading = false, moving = false;
  const results = new Map();
  const settled = new Map(); // old chats that the phone closed or keeps: key -> { at, closed }, until the next reading knows it
  const isSettled = s => settled.get(`${s.tool}:${s.id}`)?.at > Date.parse(data.generatedAt) && settled.get(`${s.tool}:${s.id}`);
  function snapshot() {
    let stat;
    try { stat = fs.statSync(LATEST); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const config = readConfig();
    const settings = readSettings(config);
    const names = accounts.list(config).map(a => [a.key, a.label, a.name, a.first]);
    const stamp = (stat ? [stat.ino, stat.mtimeMs, stat.size].join(':') : '') + JSON.stringify([
      names, Object.entries(settings).filter(([k]) => k.startsWith('show') || preferenceKeys.has(k) || k === 'coach' || k.startsWith('budgetOff')),
    ]);
    if (stamp !== version || !summary) {
      data = stat ? JSON.parse(fs.readFileSync(LATEST, 'utf8')) : null;
      if (!config.privacy && data?.tools) {
        const renamed = new Map();
        for (const [id, label, name, first] of names) {
          const t = data.tools[id];
          if (t && label && t.name !== name) { renamed.set(t.name, name); t.name = name; }
          else if (t && first && !label && typeof t.name === 'string' && t.name.startsWith(name + ' · ')) {
            renamed.set(t.name, name);
            t.name = name;
          }
        }
        for (const t of Object.values(data.tools)) if (renamed.has(t.sameAs)) t.sameAs = renamed.get(t.sameAs);
      }
      summary = dashboard(data, settings);
      version = stamp;
    }
    return data;
  }
  function locked() {
    try {
      return Boolean(readConfig().privacy || snapshot()?.settings?.privacy);
    } catch { return true; } // unreadable settings or a partial reading
  }
  // A photo or file from the phone. It gets a name of its own here, and the answer is what to type for it in a terminal.
  const inbox = path.join(DIRS.data, 'from-phone');
  async function receive(called, bytes) {
    if (!terminal.available) throw problem(`Install ${terminal.name || 'tmux'} on the computer first.`);
    const all = String(called).normalize('NFC').split(/[\\/]/).pop();
    const ext = (/\.[A-Za-z0-9]{1,8}$/.exec(all) || [''])[0];
    const stem = all.slice(0, all.length - ext.length).replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'file';
    await fs.promises.mkdir(inbox, { recursive: true, mode: 0o700 });
    for (const old of await fs.promises.readdir(inbox)) {
      const file = path.join(inbox, old);
      const stat = await fs.promises.lstat(file).catch(() => null);
      if (stat?.isFile() && Date.now() - stat.mtimeMs > 30 * 864e5) await fs.promises.unlink(file).catch(() => {});
    }
    for (let n = 1; ; n++) {
      const file = path.join(inbox, stem + (n > 1 ? '-' + n : '') + ext);
      try { await fs.promises.writeFile(file, bytes, { flag: 'wx', mode: 0o600 }); }
      catch (e) { if (e.code === 'EEXIST' && n < 9999) continue; throw problem('This file can\'t be saved on the computer.'); }
      return typed(file);
    }
  }
  function check() {
    if (locked()) throw problem('Paused. Privacy mode is on.');
  }
  async function state(control) {
    const host = os.hostname();
    if (locked()) return { locked: true };
    let panes = [], terminalError;
    if (control) {
      try { panes = await terminal.list(); }
      catch { terminalError = 'The shared terminals can\'t be read now.'; }
    }
    check();
    const d = snapshot();
    const shown = new Set(summary.tools.map(t => t.id));
    const sessions = (d?.sessions || []).filter(s => (shown.has(s.tool) || !d.tools?.[s.tool]) && !(isSettled(s) || {}).closed).map(s => {
      const row = pick(s, sessionFields);
      row.name = hide(String(s.name || 'Untitled'));
      if (control) {
        row.id = s.id;
        if (s.old && !isSettled(s)) row.old = pick(s.old, ['to', 'command']);
        // A folder can have many chats. Only link via a live process in this pane.
        if (s.pid && panes.length && process.platform === 'linux' && Date.now() - Date.parse(d.generatedAt) < 120000) {
          const chain = ancestors(s.pid);
          const matching = panes.filter(p => chain.includes(p.pid));
          if (matching.length === 1) row.terminal = matching[0].id;
        }
        // On Windows the terminals know the AI's own programs.
        row.terminal ??= (s.pid && panes.find(p => p.pids?.includes(s.pid)) || paneWith(panes, s))?.id;
        if (!row.terminal && terminal.available) row.go = way(s);
      }
      return row;
    });
    const shared = panes.map(p => {
      const tagged = p.chat?.split(':')[0];
      const tool = sessions.find(s => s.terminal === p.id)?.tool || (tagged && d?.tools?.[tagged] && accounts.aiOf(tagged) === p.program ? tagged : undefined);
      return { ...pick(p, ['id', 'program', 'folder', 'session', 'window']), tool, target: p.label || p.target };
    });
    // The reading is up to a minute old. Alerts are shown at once.
    const last = summary.alerts.reduce((n, a) => Math.max(n, a.at), 0);
    const alerts = [...since(last).reverse(), ...(d?.notifications || [])].map(n => {
      const alert = alertFields(present(n));
      if (n.tool && d?.tools?.[n.tool]) alert.tool = n.tool;
      // Only a control device gets an identifier, and only for a chat already on its list.
      if (control && n.chat && sessions.some(s => s.tool === n.tool && s.id === n.chat))
        Object.assign(alert, { tool: n.tool, chat: n.chat });
      return alert;
    });
    const config = control && readConfig();
    const prefs = control && readSettings(config);
    const entries = control && accounts.list(config).filter(a => d?.tools?.[a.key]?.bin || d?.tools?.[a.key]?.installed || !a.first);
    const accountRows = control && Object.entries(accounts.ordered(Object.fromEntries(entries.map(a => [a.key, {
      ...pick(d?.tools?.[a.key], ['signedOut', 'sameAs', 'limits', 'last']), name: a.name, entry: a,
    }])), prefs, d?.sessions)).map(([id, { entry, signedOut, sameAs }]) => ({
      id, ai: entry.ai, name: entry.name, label: entry.label, first: entry.first, signedOut, sameAs,
      on: config['show' + entry.own] !== false, canStart: Boolean(d?.tools?.[id]?.bin),
      pinned: prefs.accountPins.includes(id), preferred: accounts.prefer(prefs, entry.ai) === id,
    }));
    return { host, ...summary, alerts: alerts.sort((a, b) => b.at - a.at), sessions, ...(control ? {
      accounts: accountRows,
      accountSort: prefs.accountSort,
      accountProviders: [...new Set(Object.keys(accounts.ordered(d?.tools || {}, prefs, d?.sessions)).map(accounts.aiOf))],
      addAccounts: [...new Set(accountRows.filter(a => a.first && a.canStart && accounts.AIS[a.ai].variable).map(a => a.ai))],
      files: true,
      terminal: { available: terminal.available, error: terminalError, shared, projects: projects.map(f => path.basename(f) || '/') },
    } : {}) };
  }
  // The shared terminal that a chat was opened in from here. When its AI has ended, only a shell is left.
  const paneWith = (panes, { tool, id }) => panes.find(p => p.chat === `${tool}:${id}` && !/^-?(?:(?:ba|z|da|fi|k|pw)?sh|powershell|cmd)$/.test(p.program));
  async function carryOn({ tool, id }, verify) {
    if (moving) throw problem('Another chat is opening. Try again.');
    moving = true;
    try {
      const s = (snapshot()?.sessions || []).find(x => x.tool === tool && x.id === id);
      const old = results.get(JSON.stringify([tool, id]));
      if (typeof tool !== 'string' || typeof id !== 'string' || !s && !(Date.now() - old?.at < 600000)) throw problem('Choose an open chat or search again.');
      const there = paneWith(await terminal.list(), { tool, id });
      if (there) return { id: there.id };
      return await continueHere({ s: s || { tool, id, path: old.path }, open: Boolean(s), bin: data?.tools?.[tool]?.bin, terminal, check: verify });
    } finally { moving = false; }
  }
  // The chats that the phone ticked under "Old chats". Only ones that are suggested there.
  async function tidy({ do: what, chats }, verify) {
    if (!['close', 'keep'].includes(what) || !Array.isArray(chats) || !chats.length || chats.length > 200) throw problem('Choose the chats to close.');
    if (moving) throw problem('Another chat is opening. Try again.');
    const { sessions = [], generatedAt } = snapshot() || {};
    const old = sessions.filter(s => s.old && !isSettled(s) && chats.some(c => c?.tool === s.tool && c.id === s.id));
    const settle = (list, closed) => { for (const s of list) settled.set(`${s.tool}:${s.id}`, { at: Date.now(), closed }); };
    if (what === 'keep') { journal.stayOpen(old); settle(old, false); return {}; }
    moving = true;
    try {
      const { closed, open } = await closeChats(old, { sessions, at: Date.parse(generatedAt), terminal, check: verify });
      settle(closed, true);
      return { closed: closed.length, open: open.length, why: [...new Set(open.map(o => o.why))].join(' ') || undefined };
    } finally { moving = false; }
  }
  async function startAccount({ project, tool, signIn = false }, verify) {
    if (!Number.isInteger(project) || !projects[project]) throw problem('Choose a folder.');
    const a = typeof tool === 'string' && accounts.find(tool, readConfig());
    const t = a && snapshot()?.tools?.[tool];
    const bin = a && (t?.bin || findBin(a.ai));
    if (!bin || typeof signIn !== 'boolean' || (t?.signedOut && !signIn)) throw problem('Choose an installed AI account that is signed in.');
    const command = signIn ? login(tool, bin) : newChat(tool, bin);
    const pane = await terminal.open(projects[project], verify);
    try { verify(); await terminal.start(pane, command, tool + ':', verify); }
    catch (e) { await terminal.end(pane).catch(() => {}); throw e; }
    return { id: pane.id };
  }
  async function action(route, body, authorize) {
    const verify = () => { authorize(); check(); };
    verify();
    if (route === 'files') {
      const result = await require('./phone-files.js')(projects, terminal, body, verify);
      verify();
      return result;
    }
    if (route === 'screen') return terminal.screen(body.id, body);
    if (route === 'input') {
      if (body.voice) {
        // A voice dialog covers the terminal. Check its chat again before pressing Enter.
        const { sessions = [] } = await state(true);
        verify();
        const here = sessions.filter(s => s.terminal === body.id);
        const [s] = here;
        if (here.length !== 1 || s.id !== body.voice.id || s.tool !== body.voice.tool || s.waiting)
          throw problem('Check the chat and any questions in the terminal first.');
      }
      return terminal.input(body, verify);
    }
    if (route === 'scroll') return terminal.scroll(body, verify);
    if (route === 'create') return body.tool ? startAccount(body, verify) : terminal.create(body.project, verify);
    if (route === 'account') {
      const config = readConfig();
      if (body.do === 'setting') {
        if (!preferenceKeys.has(body.key) || refused(config, body.key, body.value)) throw problem('Choose a valid account preference.');
        verify();
        await save(body.key, body.value);
        return {};
      }
      if (body.do === 'add') {
        if (!Object.hasOwn(accounts.AIS, body.ai) || !accounts.AIS[body.ai].variable || !findBin(body.ai)) throw problem('Choose an installed AI.');
        let id;
        changeConfig(configFile, c => {
          verify();
          const home = accounts.suggestHome(body.ai, body.name, c);
          try { id = accounts.add(c, body.ai, body.name, home); } catch (e) { throw problem(e.message); }
          fs.mkdirSync(home, { recursive: true, mode: 0o700 });
        });
        return { id };
      }
      const a = typeof body.id === 'string' && accounts.find(body.id, config);
      if (!a) throw problem('Choose an existing account.');
      if (body.do === 'rename') changeConfig(configFile, c => {
        verify();
        try { accounts.rename(c, a.key, body.name); } catch (e) { throw problem(e.message); }
      });
      else if (body.do === 'visible' && typeof body.on === 'boolean') await save('show' + a.own, body.on);
      else throw problem('Choose an account action.');
      return {};
    }
    if (route === 'close') return terminal.close(body, verify);
    if (route === 'tidy') return tidy(body, verify);
    if (route === 'continue') return carryOn(body, verify);
    if (route === 'show') {
      const own = Object.hasOwn(snapshot()?.tools || {}, String(body.id)) && data.tools[body.id].own;
      if (!own || typeof body.on !== 'boolean') throw problem('Choose an AI that is on this computer.');
      save('show' + own, body.on);
      return {};
    }
    if (reading) throw problem('Another chat is loading. Try again.');
    reading = true;
    try {
      if (route === 'search') {
        if (typeof body.query !== 'string' || body.query.trim().length < 2 || body.query.length > 150) throw problem('Enter 2 to 150 characters.');
        snapshot();
        const tool = body.tool || null;
        if (tool !== null && (typeof tool !== 'string' || !summary.tools.some(t => t.id === tool))) throw problem('Choose a visible account.');
        const items = await logs({ query: body.query.trim(), tool });
        verify();
        for (const c of items) if (!c.notes) results.set(JSON.stringify([c.tool, c.id]), { at: Date.now(), path: c.path });
        while (results.size > 250) results.delete(results.keys().next().value);
        return { items: items.map(({ path: _, ...c }) => c) };
      }
      if (route === 'chat') {
        const { tool, id } = body;
        if (typeof tool !== 'string' || typeof id !== 'string' ||
            !(data?.sessions || []).some(s => s.tool === tool && s.id === id) && !(Date.now() - results.get(JSON.stringify([tool, id]))?.at < 600000))
          throw problem('Choose an open chat or search again.');
        const chat = await logs({ tool, id, voice: body.voice === true });
        verify();
        return chat;
      }
      throw problem('Unknown action.');
    } finally { reading = false; }
  }
  return { state, action, receive, locked };
}

module.exports = { createRemote, dashboard };
