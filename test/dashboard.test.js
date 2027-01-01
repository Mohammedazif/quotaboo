'use strict';
// The planner, what leaves in Privacy mode, and the dashboard's pages, drawn here without a browser.
const { SOURCE, root, put, lines, collectIn } = require('./helpers.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { planWork } = require('../media/planner.js');
const { display } = require('../display.js');
const { problem } = require('../settings.js');
const insights = require('../insights.js');

const [MIN, HOUR, DAY] = [60e3, 3600e3, 864e5];
const TABS = ['overview', 'planner', 'sessions', 'focus', 'chats', 'folders', 'usage', 'storage', 'alerts', 'settings:accounts', 'settings:alerts', 'settings:chats', 'settings:general', 'setup'];
const copy = o => JSON.parse(JSON.stringify(o));

// ---- The planner. One percent is worth `per` hours of work: with 0.1, a full limit lasts 10 hours.
const now = Date.UTC(2026, 11, 25, 12);
const limit = (short, percent, { per = 0.1, resets = 120, ...more } = {}) => ({ short, name: short === '5h' ? '5-hour limit' : 'Weekly limit', percent, minutes: short === '5h' ? 300 : 10080, resetsAt: now + resets * MIN,
  ...(per ? { perPercent: per, lasts: percent < 100 ? { hours: (100 - percent) * per } : null } : { lasts: null }), ...more });
const week = (percent, more) => limit('wk', percent, { resets: 4 * 1440, ...more });
const ai = (name, limits, more) => [name.toLowerCase(), { name, limits, limitsAt: new Date(now - MIN).toISOString(), ...more }];
const plan = (tools, { settings = {}, task = 'normal', hours = 4, used } = {}) => planWork(tools, settings, task, hours, used, now);
const blocks = p => p.blocks.map(b => [b.id, b.minutes]);

test('planner: uses the earliest reset first, then the next AI, for 4 and for 8 hours', () => {
  const tools = [ai('Codex', [week(50)]), ai('Claude', [limit('5h', 90), week(20)])];
  const p = plan(tools);
  assert.deepStrictEqual(blocks(p), [['claude', 60], ['codex', 180]]);
  assert.strictEqual(p.covered, 240);
  assert.deepStrictEqual([p.best.id, p.best.minutes], ['codex', 300]); // the longest time without a break
  assert.deepStrictEqual([p.resting, p.unknown], [[], []]);
  const long = plan(tools, { hours: 8 });
  assert.deepStrictEqual(blocks(long), [['claude', 60], ['codex', 300], ['claude', 120]]); // Claude is full again by then
  assert.strictEqual(long.covered, 480);
});

test('planner: a quick fix takes half your usual usage and prefers a free plan, a large refactor takes twice as much', () => {
  const one = [ai('Claude', [week(90)])];
  assert.deepStrictEqual(['quick', 'normal', 'heavy'].map(task => plan(one, { task }).covered), [120, 60, 30]);
  const two = [ai('Claude', [week(20)]), ai('Antigravity', [week(80)], { free: true })];
  assert.deepStrictEqual(['quick', 'normal', 'heavy'].map(task => plan(two, { task }).best.id), ['antigravity', 'claude', 'claude']);
});

test('planner: keeps your reserve, and says so when an AI has reached it', () => {
  const settings = { reserveClaude: 10 };
  assert.strictEqual(plan([ai('Claude', [week(80)])], { settings }).covered, 60); // 20% left, half of it kept
  const p = plan([ai('Claude', [week(92)])], { settings });
  assert.deepStrictEqual(p.resting, [{ id: 'claude', name: 'Claude', at: now + 4 * DAY, why: 'at your 10% reserve', known: true }]);
  assert.deepStrictEqual([p.best, p.blocks], [undefined, []]);
  // It is kept after the reset as well: 90% of two hours, in steps of five minutes.
  assert.deepStrictEqual(blocks(plan([ai('Claude', [limit('5h', 95, { per: 0.02, resets: 60 })])], { settings })), [[null, 60], ['claude', 105]]);
});

test('planner: an AI at its limit counts again after its reset, or is named with its reset time', () => {
  const p = plan([ai('Claude', [limit('5h', 100, { resets: 60 }), week(20)])]);
  assert.deepStrictEqual(blocks(p), [[null, 60], ['claude', 180]]);
  assert.strictEqual(p.covered, 180);
  assert.deepStrictEqual(p.resting, [{ id: 'claude', name: 'Claude', at: now + HOUR, why: 'used up', known: true }]);
  assert.strictEqual(p.best, undefined); // nothing to use right now
  const guess = plan([ai('Claude', [limit('5h', 100, { resets: 60, per: 0 })])]);
  assert.deepStrictEqual([guess.blocks, guess.resting[0].known, guess.resting[0].at], [[], false, now + HOUR]);
  assert.strictEqual(plan([ai('Claude', [limit('5h', 100), week(100)])]).resting[0].at, now + 4 * DAY); // the later of two
  assert.strictEqual(plan([ai('Claude', [week(98)])]).resting[0].why, 'under 15 min left');
});

test('planner: a limit that starts when you use it, and a reset that moves', () => {
  const idle = ai('Claude', [limit('5h', 0, { per: 0.02, idle: true })]); // two hours of work in each five
  assert.deepStrictEqual(blocks(plan([idle], { hours: 8 })), [['claude', 120], [null, 180], ['claude', 120]]);
  const at = resets => blocks(plan([ai('Claude', [limit('5h', 95, { resets })])]));
  assert.deepStrictEqual(at(30), [['claude', 240]]);
  assert.deepStrictEqual(at(200), [['claude', 30], [null, 170], ['claude', 40]]);
});

test('planner: which readings count, and why the others do not', () => {
  // age: minutes since the reading. used: when the AI was last used, counted from the reading.
  const read = (age, more, used) => plan([ai('Grok', [week(50)], { limitsAt: new Date(now - age * MIN).toISOString(), ...more })], { used: used === undefined ? {} : { grok: now - age * MIN + used } });
  const why = p => p.unknown.map(u => u.why).join();
  assert.strictEqual(why(read(59, {}, 50 * MIN)), '');
  assert.strictEqual(why(read(61, {}, 50 * MIN)), 'no current reading');
  assert.strictEqual(why(read(600, {}, -MIN)), ''); // an older one holds until the next use
  assert.strictEqual(why(read(600, {}, 30e3)), ''); // a reply and its reading are a moment apart
  assert.strictEqual(why(read(600, { limitsError: 'x' })), 'no current reading');
  assert.strictEqual(why(read(600, { limits: [week(50, { resets: -5 })] })), 'no current reading'); // reset since then
  assert.strictEqual(read(5, { limits: [week(99, { resets: -2 })] }).covered, 240); // just reset, so full again
  assert.strictEqual(why(read(5, { limits: [] })), 'no current reading');
  assert.strictEqual(why(read(5, { limitsAt: undefined })), 'no current reading');
  assert.strictEqual(why(read(5, { limits: [week(50, { per: 0 })] })), 'no estimate yet');
  assert.strictEqual(why(read(5, { limits: [week(50), limit('5h', 10, { per: 0 })] })), 'no estimate yet'); // that one could run out first
  assert.strictEqual(why(read(5, { service: { down: true } })), 'service is down');
});

test('planner: every AI is planned with, waiting, or named with a reason', () => {
  let seen = 0;
  for (const percent of [0, 50, 98, 100, 104]) for (const resets of [-10, 20, 500]) for (const per of [0, 0.001, 0.1]) for (const age of [1, 90]) for (const reserve of [0, 30]) for (const task of ['quick', 'normal', 'heavy']) for (const hours of [4, 8]) {
    const p = plan([ai('Claude', [limit('5h', percent, { resets, per })], { limitsAt: new Date(now - age * MIN).toISOString() })], { settings: { reserveClaude: reserve }, task, hours });
    assert.ok(p.covered || p.resting.length || p.unknown.length, JSON.stringify({ percent, resets, per, age, reserve, task, hours }));
    assert.ok(p.covered <= hours * 60 && p.calendar.every(c => c.left >= 0));
    seen++;
  }
  assert.strictEqual(seen, 1080);
});

test('planner: the calendar has the coming resets in order', () => {
  const p = plan([ai('Claude', [week(103), limit('5h', 10), limit('5h', 0, { idle: true })]), ai('Grok', [week(40, { resets: 30 }), week(5, { resets: -30 })], { service: { down: true } })]);
  assert.deepStrictEqual(p.calendar.map(c => [c.id, (c.at - now) / MIN, c.left]), [['grok', 30, 60], ['claude', 120, 90], ['claude', 5760, 0]]);
});

test('how long it lasts: a limit that is used up still tells what one percent is worth', () => {
  const at = Date.now();
  const l = { percent: 100, minutes: 300, resetsAt: at + HOUR };
  assert.strictEqual(insights.lasting(l, null, {}, 5e5, { [l.resetsAt]: 5e4 }, at), null);
  assert.strictEqual(l.perPercent, 0.1);
});

// ---- A reading with every field filled. `word` is in every name, so that it can be looked for.
const word = 'Planted';
const PLANTED = new RegExp(word, 'i');
const u = n => ({ input: n, cached: n * 9, output: n / 10 });
let nothingYet;
const empty = () => copy(nothingYet = nothingYet || collectIn(path.join(root, 'empty'), { env: { QUOTABOO_SILENT: '1' } }));
let twice;
// The same with a second account for each AI that can have one, which has a name of its own.
const both = () => copy(twice = twice || (put(path.join(root, 'both', 'data', 'config.json'), JSON.stringify({ accounts: [{ key: 'claude', name: word }, ...['claude', 'codex', 'grok'].map(ai => ({ key: `${ai}-2`, name: `${word}Work`, home: path.join(root, 'both', `${ai}-${word}`) }))] })), collectIn(path.join(root, 'both'), { env: { QUOTABOO_SILENT: '1' } })));
function reading(d = empty()) {
  const t0 = Date.now();
  const home = `/home/${word}`;
  const ids = Object.keys(d.tools);
  const daily = Array.from({ length: 30 }, (_, i) => ({ date: '', label: `${i + 1} Dec`, ...u(1000 * (i + 1)) }));
  for (const id of ids) {
    const name = d.tools[id].name;
    Object.assign(d.tools[id], { installed: true, dormant: false, bin: `${home}/bin/${id}`, plan: 'pro', period: 'week', daily, today: u(1000), d7: u(5000), prev7: u(4000), d30: u(9000), all: u(9000), models: { 'model-5': u(9000) }, sources: { cli: u(9000) }, hours: Array(24).fill(5),
      limits: [['5h', '5-hour limit', 60, 300], ['wk', 'Weekly limit', 40, 10080]].map(([short, n, percent, minutes]) => ({ label: short, short, main: true, name: n, percent, minutes, resetsAt: t0 + minutes * MIN / 2, resetLabel: 'soon', resetShort: 'soon', perPercent: 0.1, lasts: { hours: (100 - percent) / 10, text: 'some work', short: '~4 h' }, forecast: { over: false, text: 'Enough left' } })),
      limitsAt: new Date(t0 - MIN).toISOString(), limitsAtLabel: 'now', limitsError: `could not run ${home}/bin/${id}`, planEnds: new Date(t0 + DAY).toISOString(), planEndsLabel: '26 Dec', planDaysLeft: 1, lasts: { hours: 4, text: 'about 4 h of work', short: '' },
      why: { size: { 'Under 50K': 5 }, effort: { high: 5 }, source: { 'Your chats': 5, Subagents: 1, [`Skill: ${word}`]: 1, [`Connector: ${word}`]: 1, [`${word}Other`]: 1 }, branch: { [`${word}App: main`]: 5 } }, fit: { fit: 'good', text: `${name}: your plan fits.` }, newField: word });
    d.limitWeeks[id] = [{ end: t0, label: '25 Dec', peak: 60, current: true }];
  }
  const use = { models: { 'model-5': u(5) }, daily: daily.map(({ label, date, ...x }) => x), today: u(1000), d7: u(5000), d30: u(9000), last: t0 - HOUR, lastLabel: 'now', agoLabel: '1 h ago', weekShare: 5, limit: { percent: 15, stop: true, reached: false }, newField: word };
  d.folders = [0, 1].map(i => ({ ...use, path: path.resolve(`${home}/app${i}`), name: `${word}App${i}`, parent: `~/${word}`, by: Object.fromEntries(ids.map(id => [id, use])), tools: ids, activeTools: ids, working: ['claude'] }));
  d.sessions = ids.map((tool, i) => ({ id: `${word}-chat-${i}`, tool, pid: 100 + i, name: `${word} chat ${i}`, folder: `${word}App${i % 2}`, path: d.folders[i % 2].path, at: d.folders[i % 2].path, last: t0, lastLabel: 'now', busy: false, action: 'Idle', context: 120e3, contextMax: 400e3, share: 2, tokens: 5000, score: 80, issues: ['2 repeat reads'], compact: true, newField: word }));
  d.buddy = Object.fromEntries([...Object.keys(d.buddy), 'all', ...ids].map(k => [k, { level: 50, mood: 'happy', text: 'Enough left', svg: '<svg/>', file: `${home}/buddy.svg` }]));
  d.move = { from: 'codex', to: 'claude', name: 'Claude', limit: '5h limit', percent: 96, resetsAt: t0 + HOUR, left: 28, lasts: 'about 1 h', key: `${word}-key`, chats: [d.sessions[1].id] };
  d.costs = Object.fromEntries(ids.map(id => [id, [{ id: word, share: 5, name: `${word} chat`, folder: word, last: 'now', open: false }]]));
  d.timeline = [[{ tool: 'claude', to: 'codex', name: word, model: '', at: t0, cwd: home, confirmed: false }]];
  d.recovery = [{ at: t0, id: word, tool: 'claude', name: word, cwd: home }];
  d.analysis = { models: { claude: { 'model-5': { count: 1, ms: 4200 } } }, chats: [{ id: word, tool: 'claude', name: word, tokens: 5, score: 50, issues: [], cwd: home }], conflicts: [{ file: `${word}.js`, key: word, sessions: [d.sessions[0].id, d.sessions[1].id] }] };
  d.notifications = [{ at: t0, title: 'Claude needs your input', body: word, muted: false }];
  d.folderLimits = [{ path: d.folders[0].path, tool: 'claude', name: word, percent: 15, stop: true, used: 5 }];
  d.setup = { done: true, claude: true, codex: true, grok: true, antigravity: true };
  d.storage = { at: t0, tools: Object.fromEntries(ids.map(id => [id, { temp: 1e6, chats: 1e6, programs: 1e6, old: 0, other: 0, total: 3e6 }])), otherTemp: 0, disk: { free: 1e9, total: 1e11, low: true } };
  const closed = (id, more) => ({ id: `${word}-${id}`, tool: 'claude', name: `${word} ${id}`, folder: `${word}App0`, at: t0 - HOUR, problem: null, ...more });
  d.closed = { here: [closed('one'), closed('two', { tool: 'codex' }), closed('three', { problem: 'Folder not found' })],
    windows: [{ key: '1-0000000a.json', at: t0 - DAY, name: `${word}Zoo`, place: `${home}/zoo`, chats: [closed('four'), closed('five')] }, { key: '1-0000000b.json', at: t0 - DAY, name: 'No project', place: null, chats: [closed('six')] }] };
  d.warnsBeforeClose = false;
  if (ids.length > 4) {
    d.accounts = ids.filter(id => id !== 'antigravity').map(key => ({ key, ai: d.tools[key].ai, first: key === d.tools[key].ai, name: d.tools[key].name, home: `~/${word}` }));
    d.foundAccounts = [{ ai: 'grok', name: 'Grok', home: `~/${word}` }];
    d.tips = [{ id: 'compact-claude-2', tool: 'claude-2', save: 9, title: 'Turn on auto-compact', text: `Auto-compact ${d.tools['claude-2'].name} chats at 200K tokens.`, action: 'compact', value: 200, unit: 'K' }];
  }
  d.newField = { [word]: word };
  return d;
}
const inPrivate = d => { d.settings.privacy = true; return d; };

test('privacy: no planted name leaves, whatever field it is in', () => {
  const d = inPrivate(reading());
  const before = JSON.stringify(d);
  const shown = display(d, [d.folders[0].path]);
  assert.doesNotMatch(JSON.stringify(shown), PLANTED);
  assert.strictEqual(JSON.stringify(d), before); // other windows use the same reading
  assert.deepStrictEqual(shown.folders.map(f => f.name), ['Project 1', 'Project 2']);
  assert.deepStrictEqual(shown.sessions.map(s => [s.id, s.name, s.folder]), [1, 2, 3, 4].map(n => [`Chat ${n}`, `Chat ${n}`, `Project ${2 - n % 2}`]));
  assert.deepStrictEqual([shown.focus, shown.windows], [['Project 1'], ['Chat 1', 'Chat 3']]);
  assert.deepStrictEqual(shown.tools.claude.why.source, { 'Your chats': 5, Subagents: 1, Skills: 1, Connectors: 1, Other: 1 });
  assert.deepStrictEqual([shown.tools.claude.bin, shown.tools.claude.limitsError, shown.folders[0].today], [true, 'Check unavailable', d.folders[0].today]); // the figures stay
  d.settings.privacy = false;
  assert.strictEqual(display(d, []).sessions[0].name, `${word} chat 0`);
  assert.strictEqual(display(null, []), null);
});

test('privacy: accounts are only numbered', () => {
  const d = inPrivate(reading(both()));
  const shown = display(d, []);
  assert.doesNotMatch(JSON.stringify(shown), PLANTED);
  assert.deepStrictEqual(Object.values(shown.tools).map(t => t.name), ['Claude', 'Claude 2', 'Codex', 'Codex 2', 'Grok', 'Grok 2', 'Antigravity']);
  assert.strictEqual(shown.tips[0].text, 'Auto-compact Claude 2 chats at 200K tokens.');
  assert.deepStrictEqual(shown.accounts[1], { key: 'claude-2', ai: 'claude', name: 'Claude 2', first: false });
});

test('privacy: nor from the real collector, in a home whose path has the name', () => {
  const dir = path.join(root, `${word}Home`);
  const cwd = path.join(dir, `${word}App`);
  const id = 'aaaaaaaa-1111-4222-8333-444444444444';
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  const same = { sessionId: id, cwd, gitBranch: `${word}-branch`, timestamp: new Date(Date.now() - 5 * MIN).toISOString() };
  put(`${dir}/claude/projects/app/${id}.jsonl`, lines([
    { ...same, type: 'user', message: { role: 'user', content: `${word} is a secret` } },
    { ...same, type: 'assistant', requestId: 'r1', message: { id: 'm1', model: 'claude-opus-4-1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: `mcp__${word}__read`, input: { file_path: `${cwd}/${word}.js` } }], usage: { input_tokens: 5000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 500 } } },
  ]));
  const data = collectIn(dir, { env: { QUOTABOO_SILENT: '1' } });
  assert.match(JSON.stringify(data.folders), PLANTED); // it was read
  const shown = display(inPrivate(data), [cwd]);
  assert.doesNotMatch(JSON.stringify(shown), PLANTED);
  assert.deepStrictEqual(shown.focus, ['Project 1']);
});

test('focus: a subfolder finds its project, and the home folder is nobody\'s project', () => {
  const at = (...p) => path.join(root, 'work', ...p);
  for (const repo of [at('docs', 'app'), at('docs', 'app', 'packages', 'x')]) fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  for (const dir of [at('plain', 'src'), at('plain2'), at('docs', 'notes'), at('docs', 'app', 'src', 'deep'), at('docs', 'app', 'packages', 'x', 'src')]) fs.mkdirSync(dir, { recursive: true });
  const projects = [root, at('docs'), at('docs', 'app'), at('docs', 'app', 'packages', 'x'), at('plain')]; // the first is the home folder
  const data = { settings: {}, folders: projects.map(p => ({ path: p })), sessions: [{ id: 'one', path: at('docs', 'app', 'src'), at: at('docs', 'app') }, { id: 'two', path: at('plain'), at: at('plain') }, { id: 'none' }] };
  const focus = (...roots) => { const s = display(data, roots); return [s.focus.map(p => path.relative(root, p).split(path.sep).join('/')), s.windows]; };
  assert.deepStrictEqual(focus(at('docs', 'app', 'src', 'deep')), [['work/docs/app'], ['one']]);
  assert.deepStrictEqual(focus(at('docs', 'app', 'packages', 'x', 'src')), [['work/docs/app/packages/x'], []]); // the nearest one
  assert.deepStrictEqual(focus(at('docs', 'app')), [['work/docs/app', 'work/docs/app/packages/x'], ['one']]);
  assert.deepStrictEqual(focus(at('docs', 'notes')), [[], []]); // docs only holds repositories
  assert.deepStrictEqual(focus(at('plain2')), [[], []]); // only the home folder is around it, and it isn't in "plain"
  assert.deepStrictEqual(focus(at('plain', 'src'), at('docs', 'app', 'src')), [['work/docs/app', 'work/plain'], ['one', 'two']]);
  assert.strictEqual(focus(root)[0].length, 5);
  assert.deepStrictEqual(focus(), [[], []]);
});

// ---- The pages. A small stand-in for the browser: it keeps what was drawn, so that it can be read and clicked.
class Node {
  constructor(tag) { Object.assign(this, { tag, kids: [], attrs: {}, style: {}, dataset: {}, classList: { add() {} }, className: '' }); }
  append(...kids) { this.kids.push(...kids); for (const k of kids) if (k instanceof Node) k.parent = this; }
  replaceChildren(...kids) { this.kids = kids; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  querySelector() { return null; }
  querySelectorAll(q) { const [, name] = /^\[(data-\w+)\]$/.exec(q) || []; return name ? this.all.filter(n => n.attrs[name]) : []; }
  contains() { return false; }
  matches() { return this.tag === 'input' && !['checkbox', 'search'].includes(this.attrs.type); }
  remove() { if (this.parent) this.parent.kids = this.parent.kids.filter(k => k !== this); }
  closest() { return null; }
  getBoundingClientRect() { return { left: 0, right: 0, top: 0, bottom: 0 }; }
  focus() {}
  getContext() { return { drawImage() {} }; }
  toDataURL() { return 'data:image/png;base64,AAAA'; }
  get all() { return [this, ...this.kids.flatMap(k => (k instanceof Node ? k.all : []))]; }
  get text() { return this.kids.map(k => (k instanceof Node ? k.text : String(k))).join(/^(b|span|button|i|label|code)$/.test(this.tag) ? '' : ' '); }
  get textContent() { return this.text; }
}
function pages() {
  const app = new Node('main');
  const [sent, pictures] = [[], []];
  const document = { body: new Node('body'), activeElement: null, hidden: false, getElementById: () => app, querySelector: () => null, querySelectorAll: () => [], createElement: tag => new Node(tag), importNode: n => n };
  let listen;
  const context = vm.createContext({ console, document, matchMedia: () => ({ matches: true }), scrollTo() {}, setInterval() {}, setTimeout() {}, innerWidth: 1000, innerHeight: 800, addEventListener: (type, fn) => { if (type === 'message') listen = fn; },
    Image: class { set src(v) { pictures.push(decodeURIComponent(v)); this.onload(); } }, DOMParser: class { parseFromString() { return { documentElement: new Node('svg') }; } },
    acquireVsCodeApi: () => ({ getState: () => null, setState() {}, postMessage: m => sent.push(copy(m)) }) });
  for (const n of ['planner', 'features', 'dashboard']) vm.runInContext(fs.readFileSync(path.join(SOURCE, 'media', `${n}.js`), 'utf8'), context, { filename: `${n}.js` });
  const page = {
    app, document, pictures, sent: () => sent.splice(0),
    later(ms) { vm.runInContext(`{ const { now } = Date; Date.now = () => now() + ${ms}; }`, context); },
    // view: a tab, or a part of the Settings, as in settings:chats.
    show(data, view, more) {
      const [tab, part] = (view || '').split(':');
      listen({ data: { data: display(copy(data), [data.folders[0]?.path || root]), error: null, ...(tab ? { view: tab } : {}), ...more } });
      if (part) app.all.find(n => n.attrs['data-place'] === `settings-${part}`).onclick();
      return app.text;
    },
    floats: () => document.body.kids.filter(n => n.className === 'float'), // menus and details over the page
    find: name => [...app.all, ...document.body.all].filter(n => ['button', 'input', 'select'].includes(n.tag) && [n.text, n.attrs['aria-label']].includes(name)),
    one(name) { const [n] = page.find(name); assert.ok(n, `no "${name}" on the page`); return n; },
    click(name) { page.one(name).onclick(); },
    type(name, value, more, event = 'onchange') { const f = page.one(name); f[event]({ currentTarget: { type: f.attrs.type, value, valueAsNumber: Number(value), validity: { badInput: false }, ...more } }); return page.sent(); },
  };
  return page;
}

test('pages: every one is drawn, full and empty, without a stray value', () => {
  const page = pages();
  const none = (d = empty()) => { for (const t of Object.values(d.tools)) t.installed = true; return d; };
  for (const [data, what] of [[reading(), 'full'], [inPrivate(reading()), 'private'], [none(), 'empty'], [inPrivate(none()), 'empty and private'], [reading(both()), 'two accounts'], [inPrivate(reading(both())), 'two private accounts'], [none(both()), 'two empty accounts']]) for (const view of TABS) {
    const text = page.show(data, view);
    assert.ok(text.length > 100, `${what} ${view}`);
    assert.doesNotMatch(text, /\b(undefined|NaN|null|Infinity|true|false)\b|\[object/, `${what} ${view}`);
    assert.doesNotMatch(text, /\b1 (days|tokens|chats|places)\b/, `${what} ${view}`);
    if (data.settings.privacy) assert.doesNotMatch(JSON.stringify(page.app.all.map(n => [n.attrs, n.kids.filter(k => typeof k === 'string')])), PLANTED, `${what} ${view}`);
  }
  assert.match(page.show(none(), 'usage'), /Tokens per day Table No usage\./);
});

test('pages: every message is shown, a warning first, and a reset is only news for ten minutes', () => {
  const page = pages();
  const d = reading();
  const { name, period } = d.tools.codex;
  const messages = () => { page.show(d, 'overview'); const h = page.app.all.find(n => n.tag === 'h2'); return [h.text, ...page.app.all.filter(n => /\balso\b/.test(n.className)).map(n => n.text)]; };
  const buddy = alerts => { for (const b of Object.values(d.buddy)) Object.assign(b, { text: alerts[0] || 'Plenty left', alerts }); };
  buddy([]);
  assert.deepStrictEqual(messages(), ['Plenty left']);
  const reset = `${name} ${period}ly limit was reset!`;
  d.party = { key: 'codex-1', name, at: Date.now() - 14 * HOUR }; // the dashboard wasn't open then
  assert.deepStrictEqual(messages(), [reset, 'Plenty left']);
  d.party.early = true;
  assert.deepStrictEqual(messages(), [reset.replace('!', ' early!'), 'Plenty left']);
  const alerts = ['Claude is running low: 9% left', 'Grok may run out early'];
  buddy(alerts); // they come up later, and take its place at once
  assert.deepStrictEqual(messages(), [...alerts, reset.replace('!', ' early!')]);
  page.later(11 * MIN); // old news: only the card still tells
  assert.deepStrictEqual(messages(), alerts);
  buddy([]);
  assert.deepStrictEqual(messages(), ['Plenty left']);
  d.tools.codex.limits.find(l => l.short === 'wk').lastReset = 'Last reset: 26 Dec, 4:20 am, a day early';
  assert.strictEqual(page.show(d, 'overview').split('Last reset: 26 Dec, 4:20 am, a day early').length, 2);
  page.click('Claude'); // only this AI
  assert.doesNotMatch(page.app.text, /Last reset/);
  d.party = null;
  assert.deepStrictEqual(pages().show(d, 'overview').includes('was reset'), false);
});

test('pages: a reset is celebrated once, also when the page is opened again, and only while somebody looks', () => {
  const d = reading();
  const cheers = page => page.sent().filter(m => m.celebrated).map(m => m.celebrated);
  const page = pages();
  d.party = { key: 'codex-1', name: d.tools.codex.name, at: Date.now() - 3 * HOUR, seen: false };
  page.document.hidden = true;
  page.show(d, 'overview');
  assert.deepStrictEqual(cheers(page), []);
  page.document.hidden = false;
  page.show(d, 'overview');
  page.show(d, 'overview');
  assert.deepStrictEqual(cheers(page), ['codex-1']);
  const again = pages(); // QuotaBoo knows by now
  d.party.seen = true;
  assert.doesNotMatch(again.show(d, 'overview'), /was reset/);
  assert.deepStrictEqual(cheers(again), []);
  d.party = { ...d.party, key: 'codex-2', seen: false }; // the next one
  again.show(d, 'overview');
  assert.deepStrictEqual(cheers(again), ['codex-2']);
});

test('pages: Compact is there for the chats that can take it, so not for Codex', () => {
  const page = pages();
  for (const view of ['sessions', 'chats']) {
    page.show(reading(), view);
    page.sent();
    for (const b of page.find('Compact')) b.onclick();
    assert.deepStrictEqual(page.sent(), reading().sessions.filter(s => s.tool !== 'codex').map(s => ({ compact: s.id, tool: s.tool })), view);
  }
});

test('pages: chats that closed with VS Code can be opened again, here or in their own project', () => {
  const page = pages();
  const text = page.show(reading(), 'sessions');
  assert.match(text, /Closed with VS Code[\s\S]*Folder not found[\s\S]*2 chats PlantedZoo[\s\S]*1 chat No project/);
  page.sent();
  for (const name of ['Reopen all', 'Open project', 'Reopen here']) page.click(name);
  for (const b of page.find('Reopen')) b.onclick();
  assert.deepStrictEqual(page.sent(), ['all', '1-0000000a.json', '1-0000000b.json', `claude:${word}-one`, `codex:${word}-two`].map(reopenClosed => ({ reopenClosed })));
  page.click('Codex'); // only this AI
  assert.match(page.app.text, /Closed with VS Code/);
  assert.deepStrictEqual([page.find('Reopen').length, page.find('Reopen all').length, page.find('Open project').length], [1, 0, 0]);
  const none = reading();
  none.closed = null;
  for (const d of [none, inPrivate(reading())]) assert.doesNotMatch(pages().show(d, 'sessions'), /Closed with VS Code/);
});

test('pages: chats that a limit has stopped can continue after the reset', () => {
  const page = pages();
  const d = reading();
  const own = d.sessions.filter(s => s.tool === 'claude');
  assert.doesNotMatch(page.show(d, 'overview'), /is back\./);
  for (const s of d.sessions) Object.assign(s, { busy: false, stopped: { at: 1, ready: s.tool === 'claude' } });
  assert.match(page.show(d, 'overview'), new RegExp(`is back\\. ${own.length} chats? stopped at the limit\\.`));
  page.sent();
  page.click('Continue');
  page.show(d, 'sessions');
  for (const b of page.find('Send "continue"')) b.onclick();
  assert.deepStrictEqual(page.sent(), [{ goOn: 'all', tool: 'claude' }, ...own.map(s => ({ goOn: s.id, tool: 'claude' }))]);
  const hidden = inPrivate(d);
  assert.match(page.show(hidden, 'overview'), /is back\./);
  assert.strictEqual(page.find('Continue').length, 0);
  page.show(hidden, 'sessions');
  assert.strictEqual(page.find('Send "continue"').length, 0);
  assert.match(page.show(d, 'settings:chats'), /When a limit resets/);
  assert.doesNotMatch(page.app.text, /three times a day/);
  d.settings.continueAfter = 'always';
  assert.match(page.show(d, 'settings'), /three times a day/);
  assert.deepStrictEqual(['ask', 'always', 'off', 'yes', null].map(v => Boolean(problem({}, 'continueAfter', v))), [false, false, false, true, true]);
});

test('settings: reopening chats, and closing with a question, which only VS Code has', () => {
  const page = pages();
  const d = reading();
  assert.match(page.show(d, 'settings:chats'), /When VS Code closes/);
  page.click('Ask before closing');
  assert.deepStrictEqual(page.sent().at(-1), 'warnBeforeClose');
  d.warnsBeforeClose = true;
  page.show(d, 'settings');
  assert.strictEqual(page.find('Ask before closing').length, 0);
  delete d.warnsBeforeClose; // the desktop app
  for (const part of ['chats', 'general']) assert.doesNotMatch(page.show(d, `settings:${part}`), /When VS Code closes|Start with the computer/);
  d.startup = false; // only the app can say this
  assert.match(page.show(d, 'settings'), /Start with the computer/);
  assert.deepStrictEqual(['ask', 'always', 'off', 'never', null].map(v => Boolean(problem({}, 'reopen', v))), [false, false, false, true, true]);
});

test('settings: four parts, it stays on the one you chose, and a link opens the right one', () => {
  const page = pages();
  const d = reading();
  const on = () => page.app.all.filter(n => /^settings-/.test(n.attrs['data-place']) && n.attrs['aria-pressed'] === 'true').map(n => n.text);
  const cards = part => { page.show(d, `settings:${part}`); return page.app.all.filter(n => n.tag === 'h2').map(n => n.text); };
  assert.deepStrictEqual(['accounts', 'alerts', 'chats', 'general'].map(cards), [
    ['Accounts', 'Folder limits', 'Daily budget'], ['Limits', 'Chats', 'Other'],
    ['Long chats', 'Old chats', 'When a limit resets', 'When VS Code closes', 'Continue in a new chat'], ['Appearance', 'Several computers', 'Extras', 'Backups']]);
  page.show(d, 'overview');
  page.show(d, 'settings');
  assert.deepStrictEqual(on(), ['General']);
  const over = d.tools.claude.limits.find(l => l.budget) || d.tools.claude.limits[0];
  over.budget = { budget: 10, used: 30, over: true };
  page.show(d, 'overview');
  page.click('Change');
  assert.deepStrictEqual(on(), ['Accounts']);
});

test('pages: Setup says that a program was found, without its path in Privacy mode', () => {
  const page = pages();
  assert.ok(page.show(reading(), 'setup').includes(`/home/${word}/bin/claude`));
  assert.strictEqual(page.show(inPrivate(reading()), 'setup').match(/\bFound\b/g)?.length, 4);
});

test('pages: in Privacy mode there is no Clean up, and the weekly picture has totals only', () => {
  const page = pages();
  const cleanup = d => ['overview', 'storage'].map(view => /Clean up/.test(page.show(d, view)));
  assert.deepStrictEqual([cleanup(reading()), cleanup(inPrivate(reading()))], [[true, true], [false, false]]);
  for (const d of [reading(), inPrivate(reading())]) {
    page.show(d, 'usage');
    page.click('Weekly picture');
    assert.ok(page.find('Save picture').length); // it is there, and stays when a new reading arrives
    page.show(d);
    assert.strictEqual(page.floats().length, 1);
    page.click('Close');
    assert.strictEqual(page.floats().length, 0);
    assert.match(page.pictures.at(-1), /My AI week/);
    assert.doesNotMatch(page.pictures.at(-1), PLANTED);
  }
});

test('pages: old chats are listed with what closing them means, and nothing is sent before a click', () => {
  const page = pages();
  const d = reading();
  const [s] = d.sessions, chat = (n, days, old) => ({ ...s, id: `old-${n}`, name: `Chat ${n}`, tool: 'claude', busy: false, waiting: undefined, stall: undefined, stopped: undefined, last: Date.now() - days * DAY - 1000, old });
  d.sessions = [chat(1, 1, {}), chat(2, 3, { command: true }), chat(3, 0, { to: 'codex' }), chat(4, 9)];
  assert.match(page.show(d, 'overview'), /2 chats not used for a day, 1 continued in a new chat/);
  assert.match(page.show({ ...d, sessions: d.sessions.slice(2), settings: { ...d.settings, closeAfter: '3' } }, 'overview'), /1 chat continued in a new chat/);
  page.show(d, 'overview');
  page.click('Review');
  const text = page.app.text;
  assert.match(text, /Close 2/); // not the one with something running
  assert.match(text, /Chat 2.*Something it started is still running.*3 days ago.*Chat 1.*1 day ago.*Chat 3.*Continued in Codex.*Today/s);
  assert.doesNotMatch(text, /Chat 4/);
  const sent = () => page.sent().filter(m => m?.oldChats).map(m => [m.close, ...m.oldChats.map(c => c.id)]);
  page.type('Close Chat 2', 'on', { checked: true });
  page.type('Close Chat 1', 'on', { checked: false });
  page.show(d); // a new reading changes none of that
  assert.deepStrictEqual(sent(), []);
  page.click('Close 2');
  assert.deepStrictEqual(sent(), [[true, 'old-2', 'old-3']]);
  assert.match(page.app.text, /Closing…/);
  page.show({ ...d, sessions: d.sessions.slice(0, 1) }, undefined, { closed: true });
  page.click('Keep all');
  assert.deepStrictEqual(sent(), [[false, 'old-1']]);
  assert.match(page.show({ ...d, sessions: [] }, 'close'), /No old chats are open/);
  assert.doesNotMatch(page.show(inPrivate({ ...d }), 'overview'), /Review/);
  assert.doesNotMatch(page.show(inPrivate({ ...d }), 'close'), /Close old chats/);
});

test('pages: a long list on the Overview scrolls inside its card, and a new reading leaves it there', () => {
  const page = pages();
  const d = reading();
  d.sessions = Array.from({ length: 9 }, (_, i) => ({ ...d.sessions[0], id: `long-${i}`, name: `Chat ${i}`, stall: 'No answer for 20 min' }));
  d.folders = Array.from({ length: 7 }, (_, i) => ({ ...d.folders[0], name: `folder-${i}`, path: `${d.folders[0].path}-${i}`, activeTools: ['claude'], working: [] }));
  const list = () => page.app.all.find(n => n.className === 'todo');
  const text = page.show(d, 'overview');
  assert.ok(text.includes(`${list().kids.length} in total`) && list().kids.length >= 9);
  list().scrollTop = 70;
  page.show(d);
  assert.strictEqual(list().scrollTop, 70);
  page.click('3 more in Folders');
  assert.match(page.app.text, /Folders, last 30 days/);
});

test('pages: what came up last is at the top, in what needs attention and in what was closed', () => {
  const page = pages();
  const d = reading();
  const t0 = Date.now(), [s] = d.sessions, id = s.tool, name = d.tools[id].name;
  const chat = (n, more) => ({ ...s, id: `new-${n}`, name: `Chat ${n}`, waiting: undefined, stall: undefined, stopped: undefined, long: false, ...more });
  d.sessions = [chat(1, { waiting: t0 - 50 * 60e3 }), chat(2, { stall: 'Long reply', stalledAt: t0 - 20 * 60e3 }), chat(3, { waiting: t0 - 60e3 }), chat(4, { stopped: { at: 1, ready: true } }), chat(5, { long: true })];
  d.since = { [`back-${id}`]: t0 - 9 * 3600e3, [`long-${id}`]: t0 - 5 * 60e3 };
  const list = () => page.app.all.find(n => n.className === 'todo').kids.map(k => k.text);
  const order = () => list().flatMap(t => ['Chat 1', 'Chat 2', 'Chat 3', `${name} is back`, 'long chat'].filter(x => t.includes(x)));
  page.show(d, 'overview');
  assert.deepStrictEqual(order(), ['Chat 3', 'long chat', 'Chat 2', 'Chat 1', `${name} is back`]);
  page.show({ ...d, settings: { ...d.settings, privacy: true } });
  assert.deepStrictEqual(order(), ['Chat 3', 'long chat', 'Chat 2', 'Chat 1', `${name} is back`]);
  // A reading of an older version has no such times. Nothing gets lost.
  page.show({ ...d, settings: { ...d.settings, privacy: false }, since: undefined });
  assert.deepStrictEqual(order(), ['Chat 3', 'Chat 2', 'Chat 1', `${name} is back`, 'long chat']);
  const closed = (n, min) => ({ id: n, tool: id, name: n, folder: 'x', at: t0 - min * 60e3 });
  page.show({ ...d, closed: { here: [closed('Closed B', 30)], windows: [{ key: 'w', at: t0 - 60e3, name: 'Project A', place: null, chats: [closed('Closed A', 1)] }] } }, 'sessions');
  assert.ok(page.app.text.indexOf('Project A') < page.app.text.indexOf('Closed B'));
});

test('pages: the Overview has one order, with the AIs in even rows, whatever was moved or hidden before', () => {
  const page = pages();
  const d = reading();
  Object.assign(d.settings, { cardOrder: 'coach,working,grok,limits', closedCards: 'limits,claude' });
  const parts = () => page.app.all.filter(n => /^(lookout|ais by\d)$/.test(n.className)).map(n => [n.className, n.all.filter(c => c.tag === 'section').map(c => c.all.find(h => h.tag === 'h2').text.trim())]);
  page.show(d, 'overview');
  assert.deepStrictEqual(page.find('Arrange'), []);
  const [top, ais] = parts();
  assert.deepStrictEqual([top[0], ...top[1].slice(1)], ['lookout', 'Needs attention']);
  assert.deepStrictEqual(ais, ['ais by2', Object.values(d.tools).map(t => t.name)]);
  page.click('Grok'); // only this AI
  assert.deepStrictEqual(parts()[1], ['ais by1', ['Grok']]);
});

test('pages: days and tokens read right at 0, 1 and more, and a plan ends on the same day everywhere', () => {
  const page = pages();
  const day = n => { const x = new Date(); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const left = n => { const d = reading(); d.settings.renewClaude = day(n); return page.show(d, 'planner').match(/date has passed|\btoday\b|\d+ days? left/)[0]; };
  assert.deepStrictEqual([-1, 0, 1, 2].map(left), ['date has passed', 'today', '1 day left', '2 days left']);
  const d = reading();
  d.sessions[0].tokens = 1; d.sessions[1].tokens = 0;
  assert.match(page.show(d, 'sessions'), /\b1 token\b(?!s)[\s\S]*\b0 tokens\b/);
  // 20:00 UTC on the 13th is the 14th in India. The collector's label is in your own time.
  Object.assign(d.tools.codex, { planEnds: '2027-01-13T20:00:00.000Z', planEndsLabel: '14 Jan 2027', planDaysLeft: 20 });
  assert.match(page.show(d, 'overview'), /14 Jan 2027 \(20 days\)/);
  assert.match(page.show(d, 'planner'), /Plan ends 14 Jan 2027, 20 days left/);
  assert.doesNotMatch(page.app.text, /13 Jan|2027-01-13/);
});

test('pages: the planner names every AI that it leaves out', () => {
  const page = pages();
  const d = reading();
  d.tools.claude.limits[0].percent = 100;
  d.tools.codex.limits = [];
  d.tools.grok.service = { down: true, text: 'is down' };
  const text = page.show(d, 'planner');
  for (const line of [/Claude: used up, resets [^.]+\./, /Codex: no current reading\./, /Grok: service is down\./]) assert.match(text, line);
});

test('pages: a wrong value is sent on, and settings.js says why it is turned down', () => {
  const page = pages();
  page.show(reading(), 'planner');
  page.sent();
  const why = (...typed) => { const m = page.type(...typed); assert.strictEqual(m.length, 1, typed.join()); return problem({}, m[0].set, m[0].value); };
  const unfinished = { validity: { badInput: true } };
  assert.match(why('Claude monthly price', '-3'), /^Enter 0 to /);
  assert.match(why('Claude monthly price', '', unfinished), /^Enter 0 to /); // it isn't taken for an empty one
  assert.match(why('Three-letter currency code', 'e1'), /like USD/);
  assert.match(why('Claude reserve percentage', '120'), /^Enter 0 to 99/);
  assert.match(why('Claude renewal date', '', unfinished, 'onblur'), /like 2027-01-28/);
  for (const [name, value, set, saved] of [['Claude monthly price', '20', 'priceClaude', 20], ['Claude monthly price', '', 'priceClaude', null], ['Three-letter currency code', 'eur', 'currency', 'EUR'], ['Claude renewal date', '2027-01-28', 'renewClaude', '2027-01-28'], ['Claude renewal date', '', 'renewClaude', '']]) {
    assert.deepStrictEqual(page.type(name, value), [{ set, value: saved }]);
    assert.strictEqual(problem({}, set, saved), null);
  }
  // A date field reports each digit of the year. Those are not saved.
  for (const value of ['0002-01-28', '0020-01-28', '0202-01-28']) assert.deepStrictEqual(page.type('Claude renewal date', value), []);
});

test('pages: saving one field leaves alone what is being typed in the next', () => {
  const page = pages();
  page.show(reading(), 'planner');
  const field = Object.assign(page.one('Codex monthly price'), { value: '23', defaultValue: '23', validity: { badInput: false } }); // "23." reads as 23
  page.document.activeElement = field;
  const kept = () => { page.show(reading(), null, { saved: true }); return page.app.all.includes(field); };
  page.app.oninput?.({ target: field });
  assert.strictEqual(kept(), true);
  field.value = '235';
  assert.strictEqual(kept(), true);
  Object.assign(field, { defaultValue: '235' });
  page.app.onchange?.({ target: field }); // done, so what was saved is shown
  assert.strictEqual(kept(), false);
});

test('pages: both switches for checkpoints say that turning them off deletes them', () => {
  const page = pages();
  assert.match(page.show(reading(), 'sessions'), /Save checkpoints[\s\S]*Turning it off deletes them\./);
  assert.match(page.show(reading(), 'settings:general'), /Save chat checkpoints for 7 days[\s\S]*Turning this off deletes them\./);
});

test('Buddy: every mood has its own face, at any level', () => {
  for (const level of [0, 50, 100]) {
    const faces = ['happy', 'worried', 'asleep', 'working', 'waiting', 'celebrating'].map(mood => insights.buddySvg({ level, mood }));
    assert.strictEqual(new Set(faces).size, 6);
    for (const svg of faces) assert.doesNotMatch(svg, /undefined|NaN/);
  }
});

test('accounts: the settings show them, and each has its own card, budget and switch', () => {
  const page = pages();
  const d = reading(both());
  const text = page.show(d, 'settings');
  assert.match(text, /Claude · Planted\b/);
  assert.match(text, /Codex · PlantedWork\b/);
  page.sent();
  const names = Object.fromEntries(Object.entries(d.tools).map(([id, t]) => [id, t.name]));
  const choose = (id, item) => { page.click(`More for ${names[id]}`); if (!page.find(item).length) { page.click(`More for ${names[id]}`); return false; } page.click(item); return true; };
  const ids = ['claude', 'claude-2', 'codex', 'codex-2', 'grok', 'grok-2'];
  for (const id of ids) choose(id, 'Rename…');
  assert.deepStrictEqual(ids.filter(id => choose(id, 'Remove…')), ids.filter(k => /2/.test(k))); // not the first one
  for (const b of page.find('New chat')) b.onclick();
  assert.deepStrictEqual(page.sent(), [...ids.map(renameAccount => ({ renameAccount })), ...ids.filter(k => /2/.test(k)).map(removeAccount => ({ removeAccount })), ...[...ids, 'antigravity'].map(newChat => ({ newChat }))]);
  assert.deepStrictEqual([page.find(`More for ${names.antigravity}`).length, page.floats().length], [0, 0]); // nothing to choose there, and no menu is left open
  choose('claude-2', 'Pin');
  choose('claude-2', 'Set as default');
  assert.deepStrictEqual(page.sent(), [{ set: 'accountPins', value: ['claude-2'] }, { set: 'accountDefaults', value: ['claude-2'] }]);
  const own = { ...d, settings: { ...d.settings, accountPins: ['claude-2'], accountDefaults: ['claude-2'] } };
  page.show(own, 'settings');
  choose('claude-2', 'Unpin');
  assert.deepStrictEqual(page.sent(), [{ set: 'accountPins', value: [] }]);
  page.click(`More for ${names['claude-2']}`);
  assert.ok('disabled' in page.one('Default').attrs);
  page.show(own, 'settings:chats'); // another part closes it
  assert.strictEqual(page.floats().length, 0);
  page.show(d, 'settings:accounts');
  // The eye: what is hidden can be shown again from the same place.
  page.click(`Hide ${names['codex-2']}`);
  assert.deepStrictEqual(page.sent(), [{ set: 'showCodex-2', value: false }]);
  page.show({ ...d, settings: { ...d.settings, 'showCodex-2': false } });
  page.click(`Show ${names['codex-2']}`);
  assert.deepStrictEqual(page.sent(), [{ set: 'showCodex-2', value: true }]);
  // The order: the pencil brings the arrows, and nothing else can be pressed by mistake.
  page.show(d);
  const moves = () => page.app.all.filter(n => /^Move /.test(n.attrs['aria-label'])).length;
  assert.deepStrictEqual([moves(), page.find('Sort accounts').length], [0, 0]);
  assert.doesNotMatch(page.show(d, 'settings:chats'), /Planted(Work)? default/); // the name is beside the choice already
  page.show(d, 'settings:accounts');
  page.click('Change the order');
  assert.deepStrictEqual([page.find('Sort accounts').length, page.find('New chat').length, page.find('Hide Claude').length], [1, 0, 0]);
  page.show(d); // a new reading doesn't end it
  page.click('Move Codex up');
  page.one('Sort accounts').onchange({ currentTarget: { value: 'least' } });
  assert.deepStrictEqual(page.sent(), [{ set: 'providerOrder', value: ['codex', 'claude', 'grok', 'antigravity'] }, { set: 'accountSort', value: 'least' }]);
  page.click('Done');
  page.click('Add as an account');
  page.click('Add account…');
  assert.deepStrictEqual(page.sent(), [{ addFound: 'grok' }, 'addAccount']);
  // An AI with one account takes one line, without a heading that repeats its name. Its arrows are there as well.
  const lines = () => page.app.all.filter(n => n.className === 'accounts').map(n => [n.kids.length, n.all.filter(k => k.tag === 'h3').length, n.all.filter(k => /^Move (Claude|Codex|Grok|Antigravity) (up|down)$/.test(k.attrs['aria-label'])).length]);
  page.click('Change the order');
  assert.deepStrictEqual(lines(), [[3, 1, 2], [3, 1, 2], [3, 1, 2], [1, 0, 2]]);
  page.show(reading(), 'settings');
  page.click('Change the order');
  assert.deepStrictEqual([lines(), page.find('Sort accounts').length], [Array(4).fill([1, 0, 2]), 0]); // and there is nothing to sort
  page.click('Done');
  assert.strictEqual(moves(), 0);
  page.click('Change the order');
  page.show(inPrivate(reading()));
  assert.strictEqual(moves(), 0);
  page.show(reading());
  // With many accounts these scroll inside their cards, and a new reading leaves them where they were.
  const lists = () => page.app.all.filter(n => n.className === 'scrolling');
  assert.deepStrictEqual(lists().map(n => n.attrs['data-list']).sort(), ['accounts', 'budget']);
  lists().forEach((n, i) => { n.scrollTop = i * 20; });
  page.show(reading());
  assert.deepStrictEqual(lists().map(n => n.scrollTop || 0), [0, 20]);
  page.show(reading(), 'planner');
  page.show(reading(), 'settings');
  assert.deepStrictEqual(lists().map(n => n.scrollTop || 0), [0, 0]); // another page starts at the top
  // With one account for each AI there is only the button. In Privacy mode, AIs can still be hidden.
  const more = () => page.app.all.filter(n => /^More for /.test(n.attrs['aria-label'])).length;
  assert.deepStrictEqual([page.show(reading(), 'settings') && more(), page.find('Add account…').length], [0, 1]);
  page.show(inPrivate(d), 'settings');
  assert.deepStrictEqual([more(), page.find('Add account…').length, page.find('Change the order').length, page.app.all.filter(n => /^Hide /.test(n.attrs['aria-label'])).length], [0, 0, 0, 7]);

  d.settings.privacy = false;
  Object.assign(d.tools['claude-2'], { signedOut: true, limits: [] });
  d.tools['codex-2'].sameAs = 'Codex';
  const overview = page.show(d, 'overview');
  assert.match(overview, /Same account as Codex, so its limits are shown there/);
  page.sent();
  page.click('Sign in');
  assert.deepStrictEqual(page.sent(), [{ signIn: 'claude-2' }]);
  d.settings['showClaude-2'] = false;
  assert.ok(!page.show(d, 'usage').includes('Claude · PlantedWork') && page.app.text.includes('Codex · PlantedWork'));
});

test('pages: details of a folder lie over the page, one at a time, and go in Privacy mode', () => {
  const page = pages();
  const d = reading();
  page.show(d, 'folders');
  const rows = () => page.app.all.filter(n => n.tag === 'tr').length, before = rows();
  const open = n => page.app.all.filter(x => /^folder-/.test(x.attrs['data-place']))[n].onclick();
  const shown = () => page.floats().map(n => [n.attrs.role, n.attrs['aria-label']]);
  open(0);
  assert.deepStrictEqual([rows(), shown()], [before, [['dialog', d.folders[0].name]]]); // nothing moved
  assert.match(page.floats()[0].text, /Busiest day/);
  open(1);
  assert.deepStrictEqual(shown(), [['dialog', d.folders[1].name]]);
  page.show(d); // a new reading leaves it
  assert.strictEqual(shown().length, 1);
  open(1);
  assert.deepStrictEqual(shown(), []);
  open(0);
  page.show(inPrivate(reading()));
  assert.deepStrictEqual(shown(), []);
});

test('accounts: the weekly picture and an outage are about the AI, not about each account', () => {
  const page = pages();
  const d = reading(both());
  for (const t of Object.values(d.tools)) if (t.ai === 'claude') t.service = { ok: false, down: true, text: 'down' };
  assert.strictEqual(page.show(d, 'overview').match(/Claude is down\./g).length, 1);
  page.show(d, 'usage');
  page.click('Weekly picture');
  assert.doesNotMatch(page.pictures.at(-1), PLANTED);
  assert.strictEqual(page.pictures.at(-1).match(/>Claude</g).length, 1);
});

test('planner: of two accounts of one AI, only the one you used last is planned', () => {
  const two = [['claude', { ...ai('Claude', [week(20)])[1], ai: 'claude', own: 'Claude' }], ['claude-2', { ...ai('Claude · Work', [week(10)])[1], ai: 'claude', own: 'Claude-2' }], ai('Codex', [week(50)])];
  const p = plan(two, { used: { claude: now - HOUR, 'claude-2': now - DAY }, settings: { reserveClaude: 10, 'reserveClaude-2': 50 }, hours: 8 });
  assert.ok(!p.blocks.some(b => b.id === 'claude-2'));
  assert.deepStrictEqual([p.best.id, p.best.reserve, p.aside], ['claude', 10, [{ id: 'claude-2', name: 'Claude · Work' }]]);
  assert.strictEqual(plan(two, { used: { 'claude-2': now } }).best.id, 'claude-2');
  assert.deepStrictEqual(plan(two).aside.map(a => a.id), ['claude-2']); // never used: the first
});

test('alerts: show the priority in words, link a live chat and offer only a current handoff', () => {
  const d = reading(), page = pages(), s = d.sessions[0];
  const { from, to, resetsAt } = d.move;
  d.notifications = [
    { kind: 'input', severity: 'warning', title: 'Claude is waiting for you', body: s.name, tool: s.tool, chat: s.id, at: Date.now() },
    { kind: 'limit', severity: 'critical', title: 'Codex has only 4% of the 5-hour limit left', body: 'Resets in 1 h', tool: from, target: to, resetsAt, count: 2, at: Date.now() },
    { kind: 'done', severity: 'success', title: 'Reply finished', body: 'Closed', chat: 'gone', tool: 'codex', muted: true, at: Date.now() },
    { title: 'Older alert', body: 'Still readable', at: Date.now() },
  ];
  const text = page.show(d, 'alerts');
  for (const label of ['Critical', 'Warning', 'Success', 'Info', 'Muted', '2 alerts', 'Older alert', 'View sessions']) assert.ok(text.includes(label), label);
  assert.doesNotMatch(text, /[\p{Extended_Pictographic}]/u);
  page.sent();
  page.click('Open chat');
  page.click('Switch to Claude');
  assert.deepStrictEqual(page.sent(), [{ jump: s.id, tool: s.tool }, { switchAlert: { from, to, resetsAt } }]);
  page.click('View usage');
  assert.ok(page.app.all.some(n => n.attrs.role === 'tabpanel' && n.attrs['aria-label'] === 'usage'));
  for (const changes of [{ to: 'grok' }, { resetsAt: resetsAt + HOUR }, { chats: [] }]) {
    page.show({ ...d, move: { ...d.move, ...changes } }, 'alerts');
    assert.ok(!page.app.text.includes('Switch to'));
  }
  d.settings.privacy = true;
  assert.doesNotMatch(page.show(d, 'alerts'), /Open chat|Switch to|Older alert|Reply finished/);
});
