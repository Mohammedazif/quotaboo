'use strict';
// Local adapter for the optional companion. Loading this module never starts a server or a collection.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { LATEST, DIRS } = require('./collector.js');
const { hide } = require('./handoff.js');
const { ancestors } = require('./platform.js');
const { terminals } = require('./shared-terminals.js');

const pick = (o, keys) => Object.fromEntries(keys.filter(k => o?.[k] !== undefined).map(k => [k, o[k]]));
const problem = message => Object.assign(new Error(message), { public: true });
const tokens = u => (u?.input || 0) + (u?.output || 0);
const usage = t => ({ today: tokens(t.today), week: tokens(t.d7), month: tokens(t.d30) });
const sessionFields = ['tool', 'name', 'folder', 'last', 'busy', 'waiting', 'action', 'context', 'contextMax', 'tokens', 'score', 'issues', 'stall', 'share'];

// Build a new response. The snapshot itself includes local paths, account settings and process details.
function dashboard(d) {
  return {
    generatedAt: d?.generatedAt || null,
    tools: Object.entries(d?.tools || {}).map(([id, t]) => ({
      id, ...pick(t, ['name', 'plan', 'signedOut', 'sameAs', 'limitsAt', 'planEndsLabel', 'reserve', 'room']),
      ...usage(t), cached: t.d30?.cached || 0,
      limits: (t.limits || []).map(l => ({
        ...pick(l, ['label', 'name', 'percent', 'resetsAt', 'resetLabel', 'expired', 'idle', 'level']),
        forecast: l.forecast?.text, budget: l.budget?.text,
      })),
      daily: (t.daily || []).map(u => ({ date: u.date, tokens: tokens(u) })),
      models: Object.entries(t.models || {}).map(([name, u]) => ({ name, tokens: tokens(u) })).sort((a, b) => b.tokens - a.tokens),
    })),
    folders: (d?.folders || []).map(f => ({ ...pick(f, ['name', 'tools', 'last', 'working']), ...usage(f) })),
    alerts: (d?.notifications || []).map(n => pick(n, ['at', 'title', 'body', 'muted'])),
    tips: (d?.tips || []).map(t => pick(t, ['title', 'text'])),
    disk: pick(d?.storage?.disk, ['free', 'total', 'low']),
    storage: Object.entries(d?.storage?.tools || {}).map(([id, t]) => ({ id, ...pick(t, ['total', 'chats', 'temp']) })),
  };
}

// Keep log parsing off the server's event loop. Neither queries nor excerpts are process arguments.
function logs(request) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [__filename, '--read'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30000, maxBuffer: 2 << 20 }, (err, stdout) => {
      if (!err) try { return resolve(JSON.parse(stdout)); } catch { /* incomplete */ }
      reject(problem('Chat unavailable. Check the local logs or try a narrower search.'));
    });
    child.stdin.on('error', () => {}).end(JSON.stringify(request));
  });
}

async function answer() {
  const { findLog, readChat, cut } = require('./handoff.js');
  let text = '';
  for await (const part of process.stdin.setEncoding('utf8')) text += part;
  const { query, tool, id } = JSON.parse(text);
  if (query) {
    const { items } = require('./search.js').search(query, null, 35);
    fs.writeFileSync(1, JSON.stringify(items.map(c => ({
      ...pick(c, ['tool', 'id', 'folder', 'at', 'notes']), name: hide(c.name), text: hide(c.text),
    }))));
  } else {
    const file = findLog(tool, id);
    const chat = file && readChat(tool, file);
    const turns = (chat?.turns || []).slice(-20).map(t => ({ ask: cut(t.ask, 5000), reply: cut(t.reply, 12000) }));
    fs.writeFileSync(1, JSON.stringify({ turns }));
  }
}
if (require.main === module && process.argv[2] === '--read') answer().catch(() => { process.exitCode = 1; });

function createRemote({ projects = [os.homedir()], terminal = terminals({ projects }) } = {}) {
  let version, data, summary, reading = false;
  const results = new Map();
  function snapshot() {
    let stat;
    try { stat = fs.statSync(LATEST); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const stamp = stat && [stat.ino, stat.mtimeMs, stat.size].join(':');
    if (stamp !== version || !summary) {
      data = stat ? JSON.parse(fs.readFileSync(LATEST, 'utf8')) : null;
      summary = dashboard(data);
      version = stamp;
    }
    return data;
  }
  function locked() {
    try {
      let config = {};
      try { config = JSON.parse(fs.readFileSync(path.join(DIRS.data, 'config.json'), 'utf8')); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      return Boolean(config.privacy || snapshot()?.settings?.privacy);
    } catch { return true; } // unreadable settings or a partial reading
  }
  function check() {
    if (locked()) throw problem('Remote access paused. Check Privacy mode on the laptop.');
  }
  async function state(control) {
    const host = os.hostname();
    if (locked()) return { locked: true };
    let panes = [], local = [], terminalError;
    if (control) {
      try { panes = await terminal.list(); }
      catch { terminalError = 'Cannot reach the QuotaBoo tmux server.'; }
      local = await terminal.local(panes);
    }
    check();
    const d = snapshot();
    const sessions = (d?.sessions || []).map(s => {
      const row = pick(s, sessionFields);
      row.name = hide(String(s.name || 'Untitled'));
      if (control) {
        row.id = s.id;
        // A folder can have many chats. Only link via a live process in this pane.
        if (s.pid && panes.length && process.platform === 'linux' && Date.now() - Date.parse(d.generatedAt) < 120000) {
          const chain = ancestors(s.pid);
          const matching = panes.filter(p => chain.includes(p.pid));
          if (matching.length === 1) row.terminal = matching[0].id;
        }
      }
      return row;
    });
    const shared = panes.map(p => pick(p, ['id', 'program', 'folder', 'session', 'window', 'target']));
    return { host, ...summary, sessions, ...(control ? {
      terminal: { available: terminal.available, error: terminalError, shared, local, projects: projects.map(f => path.basename(f) || '/') },
    } : {}) };
  }
  async function action(route, body, authorize) {
    const verify = () => { authorize(); check(); };
    verify();
    if (route === 'screen') return terminal.screen(body.id);
    if (route === 'input') return terminal.input(body, verify);
    if (route === 'create') return terminal.create(body.project, verify);
    if (reading) throw problem('Another chat is loading. Try again shortly.');
    reading = true;
    try {
      if (route === 'search') {
        if (typeof body.query !== 'string' || body.query.trim().length < 2 || body.query.length > 150) throw problem('Enter 2 to 150 characters.');
        const items = await logs({ query: body.query.trim() });
        verify();
        for (const c of items) if (!c.notes) results.set(JSON.stringify([c.tool, c.id]), Date.now());
        while (results.size > 250) results.delete(results.keys().next().value);
        return { items };
      }
      if (route === 'chat') {
        const { tool, id } = body;
        if (typeof tool !== 'string' || typeof id !== 'string' ||
            !(data?.sessions || []).some(s => s.tool === tool && s.id === id) && !(Date.now() - results.get(JSON.stringify([tool, id])) < 600000))
          throw problem('Choose an open chat or search again.');
        const chat = await logs({ tool, id });
        verify();
        return chat;
      }
      throw problem('Unknown action.');
    } finally { reading = false; }
  }
  return { state, action, locked };
}

module.exports = { createRemote, dashboard };
