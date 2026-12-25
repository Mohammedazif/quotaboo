'use strict';
// What one VS Code window shows of the shared reading: the project open in it, and no names in Privacy mode.
// The reading itself is never changed.
const fs = require('fs');
const os = require('os');
const path = require('path');

const inside = (dir, file) => {
  const rel = path.relative(dir, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
};
// Like in the collector, a folder that only holds repositories, such as ~/Documents, isn't the project of what is in it.
const isRepo = dir => fs.existsSync(path.join(dir, '.git'));
function holdsRepos(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).some(e => e.isDirectory() && isRepo(path.join(dir, e.name))); } catch { return false; }
}

// The projects of a window: those in its folder, or else the one that its folder is a part of. Everything is a part of the
// home folder, so that one only counts when it is open itself.
function projectsAt(root, projects) {
  const own = projects.filter(p => inside(root, p));
  if (own.length) return own;
  const around = projects.filter(p => p !== os.homedir() && inside(p, root)).sort((a, b) => b.length - a.length)[0];
  return around && (isRepo(around) || around === os.tmpdir() || !holdsRepos(around)) ? [around] : [];
}

// All that leaves in Privacy mode. A value that isn't named here stays out, so one that is added to the reading later
// can't show a name by accident. Folders, chats and Buddy have their own lists.
const PLAIN = ['app', 'build', 'hiddenTips', 'generatedAt', 'updatedLabel', 'limitWeeks', 'left', 'company', 'party', 'tips', 'setup', 'settings', 'storage', 'autoCompact', 'warnsBeforeClose'];
const TOOL = ['name', 'installed', 'dormant', 'plan', 'free', 'period', 'limits', 'limitsAt', 'limitsAtLabel', 'extras', 'reserve', 'lasts', 'room', 'fit', 'service', 'planEnds', 'planEndsManual', 'planEndsLabel', 'planDaysLeft',
  'daily', 'today', 'd7', 'prev7', 'd30', 'all', 'models', 'sources', 'hours'];
const USE = ['models', 'daily', 'today', 'd7', 'd30', 'last', 'lastLabel', 'agoLabel', 'weekShare', 'limit'];
const FOLDER = [...USE, 'tools', 'activeTools', 'working'];
const CHAT = ['tool', 'busy', 'waiting', 'started', 'last', 'lastLabel', 'context', 'contextMax', 'long', 'share', 'tokens', 'compact', 'score', 'issues', 'action', 'stall'];
const BUDDY = ['level', 'mood', 'text', 'svg'];
const MOVE = ['from', 'to', 'name', 'limit', 'percent', 'resetsAt', 'left', 'lasts'];
const only = (o, keys) => o && Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
const each = (o, change) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, change(v)]));

// "Skill: name" and "Connector: name" become all skills and all connectors.
function sources(by) {
  const out = {};
  for (const [name, n] of Object.entries(by || {})) {
    const kind = name.startsWith('Skill: ') ? 'Skills' : name.startsWith('Connector: ') ? 'Connectors' : ['Your chats', 'Subagents'].includes(name) ? name : 'Other';
    out[kind] = (out[kind] || 0) + n;
  }
  return out;
}

function hideNames(data, focus, windows) {
  const project = p => { const i = data.folders.findIndex(f => f.path === p); return i < 0 ? 'Private' : `Project ${i + 1}`; };
  const chat = i => `Chat ${i + 1}`;
  return {
    ...only(data, PLAIN), move: data.move && only(data.move, MOVE), buddy: each(data.buddy, b => only(b, BUDDY)),
    focus: focus.map(project), windows: data.sessions.flatMap((s, i) => (windows.includes(s.id) ? [chat(i)] : [])),
    folders: data.folders.map(f => ({ ...only(f, FOLDER), by: each(f.by, x => only(x, USE)), path: project(f.path), name: project(f.path), parent: '' })),
    sessions: data.sessions.map((s, i) => ({ ...only(s, CHAT), id: chat(i), name: chat(i), folder: project(s.at), path: '', at: '' })),
    tools: each(data.tools, t => ({ ...only(t, TOOL), bin: Boolean(t.bin), limitsError: t.limitsError && 'Check unavailable', why: { size: {}, effort: {}, ...only(t.why, ['size', 'effort']), source: sources(t.why?.source), branch: {} } })),
    backup: data.backup && { ...only(data.backup, ['locked', 'count', 'last', 'next', 'running', 'due']), failed: data.backup.failed && { at: data.backup.failed.at } }, // no folder, and a reason can name one
    sync: data.sync && { error: data.sync.error && 'Folder unavailable', computers: data.sync.computers.map((c, i) => ({ ...only(c, ['at', 'label', 'tools']), name: `Computer ${i + 2}` })) },
    folderLimits: [], costs: {}, notifications: [], timeline: [], recovery: [], analysis: { models: data.analysis.models, chats: [], conflicts: [] },
  };
}

function display(data, roots) {
  if (!data) return data;
  const projects = new Set([...data.folders.map(f => f.path), ...data.sessions.map(s => s.at)].filter(Boolean));
  const open = new Set(roots.flatMap(root => projectsAt(root, [...projects])));
  const focus = data.folders.map(f => f.path).filter(p => open.has(p));
  const windows = data.sessions.filter(s => open.has(s.at) || roots.some(root => s.path && inside(root, s.path))).map(s => s.id);
  return data.settings.privacy ? hideNames(data, focus, windows) : { ...data, focus, windows };
}
module.exports = { display };
