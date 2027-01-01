'use strict';
// The pages for planning, open chats, the project of this window and alerts. They use the small helpers in dashboard.js.
const hintText = text => el('p', { className: 'muted small note' }, text);
const mutedText = text => el('span', { className: 'muted' }, text);
const action = (text, onclick, props = {}) => el('button', { onclick, ...props }, ...[text].flat());
const commandButton = (text, message) => action(text, () => vscode.postMessage(message));
// Each text gets its own element. Side by side in a line, bare texts would run into one.
const lineOf = (...kids) => el('div', { className: 'line' }, ...kids.map(k => (k && typeof k === 'string' ? el('span', {}, k) : k)));
const cutName = name => (name.length > 60 ? `${name.slice(0, 57).trimEnd()}…` : name); // some chats are named after a whole first message
const countOf = (n, word) => `${fmt(n)} ${word}${n === 1 ? '' : 's'}`;

// Dates look like the collector's: "25 Dec, 3:30 pm", and only the time when it is today.
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function timeLabel(at) {
  const d = new Date(at);
  return `${d.getHours() % 12 || 12}${d.getMinutes() ? `:${String(d.getMinutes()).padStart(2, '0')}` : ''} ${d.getHours() < 12 ? 'am' : 'pm'}`;
}
const dateLabel = at => `${new Date(at).getDate()} ${MONTH_NAMES[new Date(at).getMonth()]}, ${timeLabel(at)}`;
const soonLabel = at => (new Date(at).toDateString() === new Date().toDateString() ? timeLabel(at) : dateLabel(at));
function minutesText(n) {
  const [h, min] = [Math.floor(n / 60), Math.floor(n % 60)];
  return [h && `${h} h`, (min || !h) && `${min} min`].filter(Boolean).join(' ');
}

// Long lists start with their first rows.
const unfolded = new Set();
const firstRows = (key, list) => (unfolded.has(key) ? list : list.slice(0, ROWS));
const allButton = (key, list) => showAll(list.length, unfolded.has(key), () => { if (!unfolded.delete(key)) unfolded.add(key); }, key);

// A field that saves what was typed in it. Whether that is allowed is up to settings.js, which also says why not.
// A date field reports every digit, so an unfinished date waits until you leave the field. Something unfinished reads
// as empty, which would clear the setting. A question mark is sent instead, and turned down with a reason.
const unfinished = f => f.validity.badInput || (f.type === 'date' && f.value !== '' && f.value < '2000');
const settingField = (s, k, label, opts = {}) => el('input', { type: 'number', min: 0, ...opts, value: s[k] ?? '', 'aria-label': label, onchange: e => {
  const field = e.currentTarget;
  if (unfinished(field)) { if (field.type !== 'date') save(k, '?'); return; }
  field.defaultValue = field.value; // it isn't being typed any more, see the message handler
  save(k, field.type === 'number' ? field.value === '' ? (k.startsWith('price') ? null : 0) : field.valueAsNumber : field.value.toUpperCase());
}, onblur: e => { if (e.currentTarget.type === 'date' && unfinished(e.currentTarget)) save(k, '?'); } });
const tickBox = (s, k, text) => el('label', {}, el('input', { type: 'checkbox', ...(s[k] ? { checked: '' } : {}), onchange: e => save(k, e.target.checked) }), text);

// When an AI was last used, as far as this computer knows. One that is replying is in use now.
const lastUse = (data, id) => Math.max(0, ...data.folders.map(f => f.by[id]?.last || 0), ...data.sessions.filter(c => c.tool === id && c.busy).map(() => Date.now()));
const daysText = n => (n < 0 ? 'date has passed' : !n ? 'today' : `${n} day${n === 1 ? '' : 's'} left`);
const daysUntil = date => Math.round((Date.parse(`${date}T12:00:00`) - new Date().setHours(12, 0, 0, 0)) / 864e5);

let workload = 'normal', durationHours = 4;
function plannerPage(data, tools) {
  const s = data.settings;
  const { best, covered, blocks, resting, unknown, aside, calendar } = planWork(tools, s, workload, durationHours, Object.fromEntries(tools.map(([id]) => [id, lastUse(data, id)])));
  const none = resting.length && !unknown.length;
  const end = Date.now() + durationHours * 3600e3;
  const choose = lineOf(...[['quick', 'Quick fix'], ['normal', 'Coding'], ['heavy', 'Large refactor']].map(([id, name]) => toggle(name, workload === id, () => { workload = id; })));
  const target = lineOf(...[4, 8].map(h => toggle(`${h} hours`, durationHours === h, () => { durationHours = h; })));
  const others = [...resting.map(r => `${r.name}: ${r.why}${Number.isFinite(r.at) ? `, resets ${soonLabel(r.at)}` : ''}${!r.known && r.at < end ? ', no estimate after that' : ''}.`), ...unknown.map(u => `${u.name}: ${u.why}.`), ...(aside.length ? [`Left out: ${aside.map(a => a.name).join(', ')}. Only the account you used last is planned.`] : [])];
  const priced = tools.filter(([, t]) => Number.isFinite(s[`price${t.own}`]));
  return [
    el('div', { className: 'flow' },
      section('Best AI to use now', choose,
        el('p', { className: 'headline' }, best ? who(best.id) : none ? 'Nothing left right now' : 'No estimate yet'),
        best ? el('p', {}, [planName(data.tools[best.id]), `${best.minutes < 1440 ? `About ${minutesText(best.minutes)}` : 'Over 24 h'} before the first limit at this pace`, best.reserve && `${best.reserve}% reserved`].filter(Boolean).join(' · ')) : null,
        hintText(workload === 'quick' ? 'Favours free plans, then the earliest reset. Assumes half your usual usage.' : `Favours the longest time without a break at ${workload === 'heavy' ? 'twice your usual usage' : 'your usual pace'}, resets included.`),
        others.length ? el('ul', { className: 'plain small note' }, ...others.map(text => el('li', {}, text))) : null,
        unknown.some(u => /reading/.test(u.why)) ? hintText('A reading counts for an hour, or until you use that AI again.') : null),
      section('Work planner', target,
        el('p', { className: 'headline' }, covered === durationHours * 60 ? `Likely enough for ${durationHours} hours` : covered ? `About ${minutesText(covered)} of ${durationHours} hours covered` : none ? `Nothing left for the next ${durationHours} hours` : 'No estimate yet'),
        blocks.length ? el('div', { className: 'track schedule', 'aria-hidden': 'true' }, ...blocks.map(b => el('span', { style: { width: `${b.minutes / (durationHours * 60) * 100}%`, background: b.id ? color(b.id) : 'none' } }))) : null,
        blocks.length ? lineOf(...blocks.map((b, i) => (b.id ? el('span', {}, who(b.id), ` ${minutesText(b.minutes)}`, i ? mutedText(` from ${timeLabel(b.at)}`) : null) : mutedText(`Wait ${minutesText(b.minutes)}`)))) : null,
        hintText('One AI at a time, earliest reset first. An AI at its limit or reserve counts again after its reset. Actual use varies.')),
      section('Quota calendar', null, calendar.length ? table(['Reset', 'AI', 'Limit', 'Left'], calendar.map(c => [dateLabel(c.at), who(c.id), c.name.replace(/ limit$/i, ''), `${Math.round(c.left)}%`]), 3) : hintText('No upcoming resets reported.')),
      section('Reserve quota', null,
        el('div', { className: 'settings' }, scrolling('reserve', ...tools.map(([id, t]) => lineOf(el('span', { className: 'name' }, who(id)),
          settingField(s, `reserve${t.own}`, `${t.name} reserve percentage`, { max: 99 }), '%',
          tickBox(s, `block${t.own}`, 'Block new prompts'), s[`block${t.own}`] && !data.setup[id] ? action('Add-on needed', () => go('setup')) : null)))),
        hintText('Applies to each main limit. Set 0 to turn it off. Blocking needs the add-on and a recent reading. Turn blocking off to spend your reserve.')),
      section('Subscriptions', priced.length ? el('b', {}, `${s.currency} ${priced.reduce((sum, [, t]) => sum + s[`price${t.own}`], 0).toFixed(2)} / month`) : null,
        el('div', { className: 'settings' }, lineOf(el('span', { className: 'name' }, 'Currency'), settingField(s, 'currency', 'Three-letter currency code', { type: 'text', maxlength: 3, size: 4 })),
          scrolling('prices', ...tools.map(([id, t]) => {
            const renewal = s[`renew${t.own}`];
            const limits = t.limits.filter(l => l.short && !l.expired).map(l => `${l.name} ${Math.round(l.percent)}%`);
            return el('div', { className: 'sub' }, lineOf(el('span', { className: 'name' }, who(id)), 'Monthly price', settingField(s, `price${t.own}`, `${t.name} monthly price`, { max: 1e7, step: '0.01', placeholder: t.free ? 'Free' : '–' })),
              lineOf('Next renewal', settingField(s, `renew${t.own}`, `${t.name} renewal date`, { type: 'date' }),
              renewal ? mutedText(daysText(daysUntil(renewal))) : t.planEnds ? mutedText(`Plan ends ${t.planEndsLabel}, ${daysText(t.planDaysLeft)}`) : null),
              limits.length ? mutedText(`${limits.join(' · ')} used`) : null);
          }))),
        hintText('Total of the prices entered here, in one currency. Changing the code does not convert them.'))),
  ];
}

function alertActions(e, data) {
  const visit = (label, tab, of) => action(label, () => { only = e.tool || null; go(tab, of); });
  if (e.chat && data.sessions.some(s => s.id === e.chat && s.tool === e.tool))
    return commandButton('Open chat', { jump: e.chat, tool: e.tool });
  if (['input', 'done', 'longChat', 'stall', 'conflict'].includes(e.kind)) return visit('View sessions', 'sessions');
  if (e.kind === 'folder') return visit('View folders', 'folders');
  if (e.kind === 'backup') return visit('Review settings', 'settings', 'general');
  if (e.kind === 'reset' && data.sessions.some(s => s.tool === e.tool && s.stopped?.ready)) return visit('View sessions', 'sessions');
  if (['tip', 'outage', 'recovery', 'freeReset'].includes(e.kind)) return visit('View overview', 'overview');
  if (!['limit', 'unused', 'reset', 'budget', 'reserve', 'surge', 'summary', 'plan'].includes(e.kind)) return null;
  const m = data.move;
  const canSwitch = e.target && m?.chats?.length && m.from === e.tool && m.to === e.target && m.resetsAt === e.resetsAt && e.resetsAt > Date.now();
  return lineOf(canSwitch && commandButton(`Switch to ${m.name}`, { switchAlert: { from: m.from, to: m.to, resetsAt: m.resetsAt } }),
    visit('View usage', 'usage'));
}

function alertItem(e, data) {
  const labels = { critical: 'Critical', warning: 'Warning', success: 'Success', info: 'Info' };
  const tone = Object.hasOwn(labels, e.severity) ? e.severity : 'info';
  const actions = alertActions(e, data);
  return el('li', { className: 'alert-item alert-' + tone },
    el('span', { className: 'alert-art', 'aria-hidden': 'true' }),
    el('div', {},
      el('div', { className: 'row small' }, el('span', { className: 'alert-label' }, labels[tone]),
        mutedText([e.count > 1 && countOf(e.count, 'alert'), dateLabel(e.at), e.muted && 'Muted'].filter(Boolean).join(' · '))),
      el('b', { className: 'alert-title' }, e.title), el('p', {}, e.body),
      actions && el('div', { className: 'alert-actions' }, actions)));
}

function alertsPage(data) {
  const s = data.settings;
  return [
    section('Notifications', lineOf(...[30, 60, 240].map(n => action(`Snooze ${minutesText(n)}`, () => choose('snoozeUntil', Date.now() + n * 60e3)))),
      s.snoozeUntil > Date.now() ? lineOf(`Muted until ${soonLabel(s.snoozeUntil)}`, action('Resume', () => choose('snoozeUntil', 0))) : null,
      el('div', { className: 'settings note' }, lineOf(tickBox(s, 'quiet', 'Quiet hours'), 'From', settingField(s, 'quietStart', 'Start hour', { max: 23 }), 'to', settingField(s, 'quietEnd', 'End hour', { max: 23 }), mutedText('o\'clock, 0 to 23'))),
      hintText('Muted alerts are only listed here. The same hour twice mutes the whole day.')),
    section('History', !s.privacy && data.notifications.length ? commandButton(iconText('trash', 'Clear history'), 'clearNotifications') : null,
      s.privacy ? hintText('Hidden in Privacy mode.') : data.notifications.length ? el('ul', { className: 'alert-list', 'data-list': 'alerts' }, ...data.notifications.map(e => alertItem(e, data))) : hintText('No alerts yet.'),
      hintText('Up to 100 alerts from the last 30 days.')),
  ];
}

function elapsed(start) {
  const n = Math.max(0, Math.floor((Date.now() - start) / 1000));
  return `${n >= 3600 ? `${Math.floor(n / 3600)}h ` : ''}${Math.floor(n / 60) % 60}m ${String(n % 60).padStart(2, '0')}s`;
}
setInterval(() => {
  if (!document.hidden) for (const timer of document.querySelectorAll('[data-started]')) timer.textContent = elapsed(Number(timer.dataset.started));
}, 1000);

// QuotaBoo types /compact in the chat's terminal. Codex can't take it that way, and a short chat gains nothing.
const canCompact = s => Boolean(s.pid && !/^codex/.test(s.tool) && s.context >= 50e3);
const conflictsFor = (data, sessions) => data.analysis.conflicts.filter(c => c.sessions.every(id => sessions.some(s => s.id === id)));
function liveSessions(data, sessions) {
  const conflicts = conflictsFor(data, sessions);
  return section('Live sessions', null,
    ...conflicts.map(c => el('p', { className: 'warning' }, `Possible conflict in ${c.file}: ${c.sessions.map(id => cutName(sessions.find(s => s.id === id).name)).join(' and ')}`)),
    sessions.length ? el('div', { className: 'sessionGrid', 'data-list': 'sessions' }, ...sessions.map(s => el('div', { className: 'session' },
      el('div', { className: 'row' }, who(s.tool), el('span', { className: s.stall || s.waiting ? 'warning' : 'muted' }, [s.action || (s.waiting ? 'Needs input' : s.busy ? 'Working' : 'Idle'), s.stall].filter(Boolean).join(' · '))),
      el('b', { className: 'title', title: s.name }, s.name), el('p', { className: 'muted small' }, s.folder),
      lineOf(s.started ? el('span', { className: 'num', 'data-started': s.started }, elapsed(s.started)) : !s.busy && s.lastLabel,
        s.tokens !== undefined && countOf(s.tokens, 'token'), s.context ? `${fmt(s.context)} context` : null),
      s.compact ? hintText('Context is growing quickly. Consider /compact.') : null,
      !data.settings.privacy ? lineOf(commandButton(iconText('open', 'Open'), { jump: s.id, tool: s.tool }), commandButton(iconText('swap', 'Continue in…'), { continueChat: s.id, tool: s.tool }),
        s.stopped?.ready ? commandButton(iconText('play', 'Send "continue"'), { goOn: s.id, tool: s.tool }) : null, canCompact(s) && !s.busy ? commandButton(iconText('compact', 'Compact'), { compact: s.id, tool: s.tool }) : null) : null))) : hintText('No open chats.'),
    hintText('Tokens exclude cached input. Activity updates with each reading. Timers start when a prompt is detected.'));
}
// Chats that ended together with their VS Code window. Those of another project are opened there.
function closedSection(data, tools) {
  if (data.settings.privacy || !data.closed) return null;
  const ids = tools.map(([id]) => id);
  const own = data.closed.here.filter(c => ids.includes(c.tool));
  const windows = data.closed.windows.map(w => ({ ...w, chats: w.chats.filter(c => ids.includes(c.tool)) })).filter(w => w.chats.length);
  if (!own.length && !windows.length) return null;
  const all = [...own.map(c => [c.at, el('span', { className: 'clip', title: c.name }, who(c.tool), ` ${c.name}`), c.folder, dateLabel(c.at),
    c.problem ? mutedText(c.problem) : commandButton('Reopen', { reopenClosed: `${c.tool}:${c.id}` })]),
  ...windows.map(w => [w.at, el('span', { className: 'clip', title: w.chats.map(c => c.name).join('\n') }, countOf(w.chats.length, 'chat')), w.name, dateLabel(w.at),
    w.chats.every(c => c.problem) ? mutedText(w.chats[0].problem) : commandButton(w.place ? 'Open project' : 'Reopen here', { reopenClosed: w.key })])].sort((a, b) => b[0] - a[0]).map(([, ...row]) => row);
  return section('Closed with VS Code', el('span', {}, own.filter(c => !c.problem).length > 1 ? commandButton('Reopen all', { reopenClosed: 'all' }) : null, allButton('closed', all)),
    table(['Chat', 'Project', 'Closed', ''], firstRows('closed', all), 3),
    hintText('Reopens the full chat where it was: in a terminal or a side panel. If a reply was cut off, type "continue". Kept for 7 days.'));
}
function continuity(data, tools) {
  const ids = tools.map(([id]) => id);
  if (data.settings.privacy) return [];
  const groups = data.timeline.filter(g => g.every(r => ids.includes(r.tool) && ids.includes(r.to)));
  const saved = data.recovery.filter(s => ids.includes(s.tool));
  return [
    section('Handoff timeline', allButton('timeline', groups), groups.length ? el('ul', { className: 'found', 'data-list': 'handoffs' }, ...firstRows('timeline', groups).map(group =>
      el('li', {}, el('b', {}, group[0].name || 'Untitled'), ...group.map(r => lineOf(dateLabel(r.at), who(r.tool), '→', who(r.to), r.model || null, !r.confirmed && mutedText('Launch requested')))))) : hintText('New handoffs will appear here.')),
    section('Recovery', el('div', { className: 'line' }, el('span', { className: 'settings' }, tickBox(data.settings, 'recovery', 'Save checkpoints')), allButton('recovery', saved)), saved.length ? table(['Chat', 'Saved', ''], firstRows('recovery', saved).map(s =>
      [el('span', { className: 'clip', title: s.name }, who(s.tool), ` ${s.name}`), dateLabel(s.at), commandButton('Review and resume', { recover: s.id, tool: s.tool })])) : null,
      hintText('Keeps recent messages on this computer for up to 7 days, to resume from in a new chat. Turning it off deletes them.')),
  ];
}
function diagnostics(data, tools) {
  const ids = tools.map(([id]) => id);
  const chats = data.analysis.chats.filter(c => ids.includes(c.tool));
  if (data.settings.privacy) return null;
  return section('Chat efficiency', allButton('chats', chats), chats.length ? table(['Chat', 'Signals', 'Tokens', 'Score'], firstRows('chats', chats).map(c =>
    [el('span', { className: 'clip', title: c.name }, who(c.tool), ` ${c.name}`), el('span', { className: 'signals' }, c.issues.join(' · ') || 'No signals'), fmt(c.tokens), c.score == null ? '–' : `${c.score}/100`]), 2) : hintText('Waiting for new tool activity.'),
    hintText('A score needs 10 tool calls. Lower scores flag repeat reads in five minutes, results over 16K characters and errors per tool call. With three comparable chats, high tokens per reply also lower the score. Cached input is excluded.'));
}

function projectPage(data, sessions, folders) {
  const local = folders.filter(f => data.focus.includes(f.path));
  const current = sessions.filter(s => data.windows.includes(s.id));
  if (!local.length && !current.length) return [section('Project focus', null, hintText('No recent AI usage in this project.'))];
  const sum = k => local.reduce((n, f) => n + total(f[k]), 0);
  const names = [...new Set([...local.map(f => f.name), ...(local.length ? [] : current.map(s => s.folder))])];
  return [section('Project focus', null, el('p', { className: 'headline' }, names.length > 3 ? `${names.length} projects` : names.map(cutName).join(', ')),
    el('p', {}, `${countOf(sum('today'), 'token')} today · ${fmt(sum('d7'))} in 7 days · ${fmt(sum('d30'))} in 30 days`)), liveSessions(data, current), folderSection(local)];
}

// The settings of scheduled backups. In Privacy mode the folder isn't named.
function backupLines(s, b, { line, hint, number, select }) {
  if (!b) return [hint('Saves all your chats, and project files if you want, in a folder of your choice. Nothing is uploaded.'), commandButton('Set up backups…', 'backupSetup')];
  const state = b.running ? 'Backing up now…' : b.failed ? `Failed ${soonLabel(b.failed.at)}. ${b.failed.why || 'Turn Privacy off to see why.'}` : null;
  const next = b.next === null || b.running ? null : b.next <= Date.now() ? 'Next: within the hour' : `Next: ${new Date(b.next).getDate()} ${MONTH_NAMES[new Date(b.next).getMonth()]}`;
  return [
    line('Back up', select('How often to back up', s.backups, [['off', 'Off'], ['daily', 'Every day'], ['weekly', 'Every week']], v => save('backups', v))),
    line('Project files', select('Project files in backups', s.backupFiles, [['none', 'No, chats only'], ['clean', 'Code only'], ['exact', 'Exact copy']], v => save('backupFiles', v))),
    line('Keep the last', number('backupsKeep', 'How many backups to keep', 'backups'), b.last && s.backupsKeep > 1 ? mutedText(`about ${bytes(b.last.bytes * s.backupsKeep)} in all`) : null),
    b.folder ? line('Folder', el('code', {}, b.folder)) : null,
    el('p', {}, [b.last ? `Last: ${soonLabel(b.last.at)}, ${bytes(b.last.bytes)}` : 'No backup yet', next].filter(Boolean).join(' · ')),
    state ? el('p', b.failed && !b.running ? { className: 'warning' } : {}, state) : null,
    hint(`${b.locked ? 'Protected with your password.' : 'Not protected with a password.'} Runs while VS Code or the QuotaBoo app is open. To restore, use Import… in Chats.`),
    el('div', { className: 'filter' }, b.running ? null : commandButton('Back up now', 'backupNow'), b.folder ? commandButton('Show folder', 'backupShow') : null, commandButton('Change folder or password…', 'backupSetup')),
  ];
}

// ---- Usage on your other computers, see sync.js
let allComputers = true;
const addUp = (list, get) => list.reduce((o, x) => { const n = get(x); return { input: o.input + n.input, cached: o.cached + n.cached, output: o.output + n.output }; }, { input: 0, cached: 0, output: 0 });
const daysOf = daily => ({ today: daily[29], d7: addUp(daily.slice(23), d => d), prev7: addUp(daily.slice(16, 23), d => d), d30: addUp(daily, d => d) });
// The AIs of this computer, with what the others used added to theirs.
function everywhere(own, others) {
  return own.map(([id, t]) => {
    const parts = others.map(c => c.tools[id]).filter(Boolean);
    if (!parts.length) return [id, t];
    const daily = t.daily.map((d, i) => ({ ...d, ...addUp([d, ...parts.map(p => p.daily[i])], x => x) }));
    const models = new Map(Object.entries(t.models));
    for (const p of parts) for (const [m, u] of Object.entries(p.models)) models.set(m, models.has(m) ? addUp([models.get(m), u], x => x) : u);
    return [id, { ...t, daily, ...daysOf(daily), models: Object.fromEntries(models) }];
  });
}
function computersSection(sync, own) {
  const row = (name, tools, seen) => {
    const sum = key => fmt(tools.reduce((n, t) => n + total(t[key]), 0));
    return [name, el('b', {}, sum('today')), el('b', {}, sum('d7')), el('b', {}, sum('d30')), seen];
  };
  return section('Computers', null, el('div', { className: 'computers' }, table(['Computer', 'Today', '7 days', '30 days', 'Updated'], [
    row(`${sync.name || 'Computer 1'} (this one)`, own.map(([, t]) => t), 'Now'),
    ...sync.computers.map(c => row(c.name, own.map(([id]) => c.tools[id]).filter(Boolean).map(t => daysOf(t.daily)), c.label))])));
}
function syncLines(s, { line, hint }) {
  if (!s) return [hint('Adds up your usage from other computers, through a folder you already sync, such as Dropbox or Syncthing. Shares token totals and limits, never names of chats or projects.'), commandButton('Set up sharing…', 'syncSetup')];
  return [
    s.name ? line('This computer', el('b', {}, s.name)) : null,
    s.folder ? line('Folder', el('code', {}, s.folder)) : null,
    s.error ? el('p', { className: 'warning' }, s.error) : el('p', {}, s.computers.length ? `Others: ${s.computers.map(c => `${c.name}, ${c.label}`).join(' · ')}` : 'No other computer yet. Set it up there with the same folder.'),
    hint('Totals are updated about every 5 minutes, plus the time your folder needs to sync.'),
    el('div', { className: 'filter' }, commandButton('Change folder or name…', 'syncSetup'), commandButton('Stop sharing', 'syncStop')),
  ];
}
