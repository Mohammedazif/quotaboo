'use strict';
// Alerts, what the hook answers, the handoff timeline, the checkpoints and the settings behind them.
const { SOURCE, root, linux, put, lines, readJson, envOf, sent, collectIn } = require('./helpers.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const [MIN, HOUR, DAY] = [60e3, 3600e3, 864e5];
const WIN = process.platform === 'win32';
const NAMES = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity' };
const ID = 'c1c1c1c1-1111-4222-8333-444444444444';
const HIDDEN = { title: 'QuotaBoo', body: 'Something changed. See the dashboard.' }; // any alert in Privacy mode

// The scripts look up their folders when they load, so every test gets its own copy of them.
function load(dir, ...names) {
  Object.assign(process.env, envOf(dir));
  for (const file of Object.keys(require.cache)) if (path.dirname(file) === SOURCE) delete require.cache[file];
  return names.map(n => require(path.join(SOURCE, n)));
}
const choose = (dir, config) => put(`${dir}/data/config.json`, JSON.stringify(config));
const names = dir => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };
const ago = ms => new Date(Date.now() - ms).toISOString();
const run = (args, env, input = '') => new Promise((resolve, reject) => {
  const p = execFile(process.execPath, args, { env }, (e, out, err) => (e || err ? reject(e || new Error(err)) : resolve(out)));
  p.stdin.end(input);
});
// Starts the hook the way each AI does. The answer is null when it has nothing to say.
async function hook(dir, tool, event, more = {}, { folder = path.join(SOURCE, 'claude-code'), env } = {}) {
  const same = { cwd: path.join(dir, 'acme'), ...more };
  const input = tool === 'antigravity' ? { hookEventName: event === 'UserPromptSubmit' ? 'PreInvocation' : event, lastUserInput: 'Hi', conversationId: ID, rootConversationId: ID, invocationNum: 0, ...same }
    : { hook_event_name: event, session_id: ID, prompt: 'Hi', ...same };
  const out = await run([path.join(folder, 'hook.js'), ...(tool === 'claude' ? [] : [tool])], envOf(dir, env), JSON.stringify(input));
  return tool === 'antigravity' && out === '{}' ? null : out ? JSON.parse(out) : null;
}
const started = dir => fs.existsSync(`${dir}/data/turns/${ID}`); // the timer of a prompt that went through
// The hook doesn't wait for the program that shows an alert.
async function shown(dir, count) {
  for (let i = 0; i < 100 && sent(dir).length < count; i++) await new Promise(ok => setTimeout(ok, 50));
  return sent(dir).sort();
}
const failing = dir => { // a notify-send that can't reach the desktop
  put(`${dir}/broken/notify-send`, '#!/bin/sh\nexit 1\n');
  fs.chmodSync(`${dir}/broken/notify-send`, 0o755);
  return { PATH: `${dir}/broken${path.delimiter}${process.env.PATH}` };
};
// The alerts in the history after a reading at `now` in which 82% of the Codex week is used.
function nearLimit(dir, now, { at = now, env } = {}) {
  fs.mkdirSync(`${dir}/codex`, { recursive: true });
  const codex = { at: new Date(at).toISOString(), windows: [{ name: '', used_percent: 82, window_minutes: 10080, resets_at: Math.round((at + 3 * DAY) / 1000) }] };
  return collectIn(dir, { now, limits: { codex }, env }).notifications.filter(n => /^Codex has 18%/.test(n.title));
}

test('quiet hours: within a day, over midnight, equal hours for the whole day, and snooze', () => {
  const [{ quiet }] = load(`${root}/q1`, 'notifications.js');
  const at = (hour, minute = 0) => new Date(2026, 11, 25, hour, minute).getTime();
  const muted = (quietStart, quietEnd) => [...Array(24).keys()].filter(hour => quiet({ quiet: true, quietStart, quietEnd, snoozeUntil: 0 }, at(hour, 59)));
  assert.deepStrictEqual([muted(9, 12), muted(22, 3), muted(0, 1), muted(23, 0)], [[9, 10, 11], [0, 1, 2, 22, 23], [0], [23]]);
  assert.strictEqual(muted(7, 7).length, 24);
  assert.strictEqual(quiet({ quiet: false, quietStart: 7, quietEnd: 7, snoozeUntil: 0 }, at(7)), false);
  const snoozed = { quiet: false, quietStart: 22, quietEnd: 8, snoozeUntil: at(12, 30) };
  assert.deepStrictEqual([quiet(snoozed, at(12, 29)), quiet(snoozed, at(12, 30))], [true, false]);
});

test('alerts: a muted one goes to the history only, and is not shown later', async () => {
  const dir = `${root}/n1`;
  const [{ history }, { notify }] = load(dir, 'notifications.js', 'platform.js');
  const alert = title => new Promise(resolve => notify(title, 'Body', {}, resolve));
  choose(dir, { snoozeUntil: Date.now() + HOUR });
  assert.strictEqual(await alert('Snoozed'), null); // no error, so the collector doesn't try it again
  choose(dir, { quiet: true, quietStart: 5, quietEnd: 5 });
  await alert('Quiet');
  choose(dir, { quiet: true, quietStart: 'x', snoozeUntil: 'later' }); // unusable values count as the defaults
  const night = (h => h >= 22 || h < 8)(new Date().getHours());
  await alert('Default');
  choose(dir, {});
  await alert('Shown');
  assert.deepStrictEqual(history().map(n => `${n.title} ${n.body} ${n.muted}`).sort(), [`Default Body ${night}`, 'Quiet Body true', 'Shown Body false', 'Snoozed Body true']);
  if (linux) assert.deepStrictEqual(sent(dir), night ? ['Shown Body'] : ['Default Body', 'Shown Body']);

  // The whole way: an alert that came up during quiet hours stays in the list when they are over.
  const now = Date.now();
  const reading = config => { choose(dir, config); return nearLimit(dir, now).map(n => n.muted); };
  assert.deepStrictEqual([reading({ quiet: true, quietStart: 0, quietEnd: 0 }), reading({})], [[true], [true]]);
  assert.ok(!sent(dir).some(l => l.startsWith('Codex has 18%')));
});

test('alerts: Privacy mode replaces the text on screen and in the history', async () => {
  const dir = `${root}/n2`;
  choose(dir, { privacy: true });
  put(`${dir}/claude/sessions/1.json`, JSON.stringify({ sessionId: ID, name: 'Secret plan' }));
  put(`${dir}/data/turns/${ID}`, String(Date.now() - 5 * MIN));
  await hook(dir, 'claude', 'Stop');
  await hook(dir, 'claude', 'Notification', { notification_type: 'permission_prompt' });
  const [{ history }] = load(dir, 'notifications.js');
  assert.deepStrictEqual(history().map(({ title, body }) => ({ title, body })), [HIDDEN, HIDDEN]);
  const kept = names(`${dir}/data/notifications`).map(n => n + fs.readFileSync(`${dir}/data/notifications/${n}`, 'utf8')).join('\n');
  assert.ok(!/Secret plan|acme|Claude|chat|tool|severity|group/.test(kept) && !kept.includes(ID), kept);
  if (linux) assert.deepStrictEqual(await shown(dir, 2), Array(2).fill(`${HIDDEN.title} ${HIDDEN.body}`));
});

test('alert history: the last 100 of 30 days, without broken entries, until it is cleared', () => {
  const dir = `${root}/n3`;
  const folder = `${dir}/data/notifications`;
  const [{ history, record }] = load(dir, 'notifications.js');
  assert.deepStrictEqual([history(), history(true)], [[], []]); // nothing yet
  const now = Date.now();
  const add = (at, text = JSON.stringify({ at, title: 'T', body: 'B', muted: false })) => put(`${folder}/${at}-0a1b.json`, text);
  add(now - 31 * DAY); add(now - 29 * DAY); add(now - 5, '{"at":');
  put(`${folder}/mine.txt`, 'x');
  assert.deepStrictEqual([history().map(n => n.at), names(folder).length], [[now - 29 * DAY], 3]);
  for (let i = 0; i < 120; i++) add(now - i * MIN);
  const kept = history();
  assert.deepStrictEqual([kept.length, kept[0].at, kept[99].at, names(folder).length], [100, now, now - 99 * MIN, 102]);
  assert.deepStrictEqual([history(true), names(folder)], [[], ['mine.txt']]);
  record('After', 'clearing');
  assert.deepStrictEqual(history().map(n => n.title), ['After']);
  if (!WIN) assert.deepStrictEqual(names(folder).filter(n => n.endsWith('.json')).map(n => fs.statSync(`${folder}/${n}`).mode & 0o777), [0o600]);
});

test('alerts: several processes can record at the same time', async () => {
  const dir = `${root}/n4`;
  const code = `const { record } = require(${JSON.stringify(path.join(SOURCE, 'notifications.js'))}); for (let i = 0; i < 20; i++) record('From ' + process.argv[1], String(i))`;
  await Promise.all([1, 2, 3, 4].map(n => run(['-e', code, String(n)], envOf(dir))));
  const [{ history }] = load(dir, 'notifications.js');
  assert.strictEqual(new Set(history().map(n => `${n.title} ${n.body}`)).size, 80);
});

test('alerts: one that could not be shown is tried again, and stays a single entry', { skip: !linux }, async () => {
  const dir = `${root}/n5`;
  const now = Date.now();
  const env = failing(dir);
  const at = (minute, more) => nearLimit(dir, now + minute * MIN, { at: now, env: more }).map(n => n.at - now);
  assert.deepStrictEqual([at(0, env), at(1, env), at(2, env), at(3), at(4)], [[0], [0], [0], [0], [0]]); // with the time of the first try
  assert.strictEqual(sent(dir).filter(l => l.startsWith('Codex has 18%')).length, 1);

  // With an id, also when the numbers in its text have changed.
  const [{ history }, { notify }] = load(dir, 'notifications.js', 'platform.js');
  history(true);
  const alert = (title, options) => new Promise(resolve => notify(title, 'Body', options, resolve));
  Object.assign(process.env, env);
  assert.ok(await alert('5 hours left', { id: 'a' }) && await alert('4 hours left', { id: 'a' }) && await alert('Other', { id: 'b' }));
  assert.deepStrictEqual(history().map(n => n.title).sort(), ['4 hours left', 'Other']);
  // A hook tries only once, so the same words an hour later are a new alert.
  history(true);
  for (let i = 0; i < 2; i++) {
    put(`${dir}/data/turns/${ID}`, String(Date.now() - 5 * MIN));
    await hook(dir, 'claude', 'Stop', {}, { env: { PATH: `${dir}/nothing` } });
  }
  assert.strictEqual(history().length, 2);
});

test('hook: new prompts stop at the reserve you set, for each AI in its own way', async () => {
  let count = 0;
  // `limit` changes a weekly limit that is 92% used, `config` a 10% reserve with blocking on.
  const ask = async (tool, limit = {}, config = {}, { age = MIN, more } = {}) => {
    const dir = `${root}/reserve${count++}`;
    choose(dir, { [`reserve${NAMES[tool]}`]: 10, [`block${NAMES[tool]}`]: true, ...config });
    put(`${dir}/data/latest-3.json`, JSON.stringify({ generatedAt: ago(age), folders: [], tools: { [tool]: { limitsAt: ago(age), limits: [{ short: '5h', percent: 3, resetsAt: Date.now() + HOUR }, { short: 'wk', percent: 92, resetsAt: Date.now() + DAY, expired: false, ...limit }] } } }));
    const out = await hook(dir, tool, 'UserPromptSubmit', more);
    assert.strictEqual(started(dir), !out && !more?.rootConversationId, 'the timer starts only for a prompt of yours that goes through');
    return out;
  };
  const why = name => `QuotaBoo: ${name} reached your 10% reserve. To use it, turn off blocking in QuotaBoo > Planner.`;
  const told = 'The message above was stopped by a usage limit in the QuotaBoo add-on and not answered.';
  await Promise.all(Object.entries(NAMES).map(async ([tool, name]) => {
    const stopped = tool !== 'antigravity' ? { decision: 'block', reason: why(name) }
      : { injectSteps: [{ systemMessage: { systemMessage: told } }, { errorMessage: { userMessage: why(name) } }], terminationBehavior: 'terminate' };
    assert.deepStrictEqual(await Promise.all([ask(tool), ask(tool, {}, { [`block${name}`]: false }), ask(tool, { percent: 100 }, { [`reserve${name}`]: 0 })]), [stopped, null, null], tool);
  }));
  // The app shows it as a message of its own, and what an agent asks its helpers is never stopped.
  const app = await ask('antigravity', {}, {}, { more: { transcriptPath: '/x/.gemini/antigravity/brain/t.jsonl' } });
  assert.strictEqual(await ask('antigravity', {}, {}, { more: { rootConversationId: 'the-chat-itself' } }), null);
  assert.deepStrictEqual([app.injectSteps[0].systemMessage.metadata.user_markdown, app.terminationBehavior], [why('Antigravity'), 'terminate']);
  const cases = {
    'at the reserve': [true, { percent: 90 }], 'just before it': [false, { percent: 89 }],
    'exact value before it': [false, { percent: 90, exact: 89.96 }], 'exact value at it': [true, { percent: 89, exact: 90 }],
    'expired': [false, { expired: true }], 'reset since the reading': [false, { resetsAt: Date.now() - MIN }], 'not started': [false, { resetsAt: null }],
    'a limit of one model': [false, { short: null }], 'the other AI': [false, {}, { reserveClaude: 0, reserveCodex: 10, blockCodex: true }],
    'a value that is not allowed': [false, { percent: 100 }, { reserveClaude: 'all' }],
    'recent reading': [true, {}, {}, { age: 55 * MIN }], 'old reading': [false, {}, {}, { age: 61 * MIN }], 'reading from later': [false, {}, {}, { age: -10 * MIN }],
  };
  const results = await Promise.all(Object.values(cases).map(([, ...a]) => ask('claude', ...a)));
  assert.deepStrictEqual(Object.fromEntries(Object.keys(cases).map((k, i) => [k, Boolean(results[i])])), Object.fromEntries(Object.entries(cases).map(([k, [blocked]]) => [k, blocked])));
});

test('hook: a missing or broken reading or settings file never holds up a prompt', async () => {
  const on = { reserveClaude: 10, blockClaude: true };
  const now = { generatedAt: ago(0) };
  const odd = [undefined, '', '{"tools":', 'null', '[]', '5', '"x"', '{}'];
  const readings = [...odd, ...[{ tools: null }, { ...now, tools: null, folders: null }, { ...now, tools: { claude: null }, folders: [] }, { ...now, tools: { claude: { limitsAt: ago(0) } } },
    { ...now, tools: { claude: { limitsAt: ago(0), limits: {} } }, folders: {} }, { ...now, tools: { claude: { limitsAt: 'x', limits: [null] } }, folders: [null] }].map(r => JSON.stringify(r))];
  const full = JSON.stringify({ ...now, tools: { claude: { limitsAt: ago(0), limits: [{ short: 'wk', percent: 99, resetsAt: Date.now() + DAY }] } }, folders: [] });
  const cases = dir => [...readings.map(r => [r, JSON.stringify({ ...on, projects: { [path.join(dir, 'acme')]: { claude: { percent: 1, stop: true } } } })]), ...odd.map(c => [full, c])];
  await Promise.all(cases('').map(async (_, i) => {
    const dir = `${root}/odd${i}`;
    const [reading, config] = cases(dir)[i];
    if (reading !== undefined) put(`${dir}/data/latest-3.json`, reading);
    if (config !== undefined) put(`${dir}/data/config.json`, config);
    const about = `reading ${reading}, settings ${config}`;
    assert.strictEqual(await hook(dir, 'claude', 'UserPromptSubmit'), null, about);
    assert.ok(started(dir), `no timer: ${about}`);
    put(`${dir}/data/turns/${ID}`, String(Date.now() - 5 * MIN));
    await hook(dir, 'claude', 'Stop');
    await hook(dir, 'claude', 'Notification', { notification_type: 'permission_prompt' });
    assert.strictEqual(names(`${dir}/data/notifications`).length, 2, `no alerts: ${about}`);
  }));
});

test('hook: a folder limit names the folder, but not in Privacy mode, and a warning still starts the timer', async () => {
  const dir = `${root}/folder`;
  const folder = path.join(dir, 'acme');
  put(`${dir}/data/latest-3.json`, JSON.stringify({ generatedAt: ago(0), tools: { claude: { period: 'month' } }, folders: [{ path: folder, name: 'acme', by: { claude: { weekShare: 21.4 } } }] }));
  const ask = async (stop, privacy) => {
    fs.rmSync(`${dir}/data/turns`, { recursive: true, force: true });
    choose(dir, { privacy, projects: { [folder]: { claude: { percent: 20, stop } } } });
    return [await hook(dir, 'claude', 'UserPromptSubmit', { cwd: path.join(folder, 'src') }), started(dir)];
  };
  const used = name => `QuotaBoo: ${name} used 21% of your Claude monthly limit (folder limit 20%).`;
  assert.deepStrictEqual(await ask(true, false), [{ decision: 'block', reason: `${used('acme')} Change it in QuotaBoo > Folders > acme.` }, false]);
  assert.deepStrictEqual(await ask(true, true), [{ decision: 'block', reason: `${used('This project')} Change it in QuotaBoo > Folders > this project.` }, false]);
  assert.deepStrictEqual(await ask(false, false), [{ systemMessage: used('acme') }, true]);
  assert.deepStrictEqual(await ask(false, true), [{ systemMessage: used('This project') }, true]);
});

test('hook: a question is noted for the list of open chats, also with its alert off', async () => {
  const dir = `${root}/ask`;
  const asks = () => hook(dir, 'codex', 'PermissionRequest', { tool_name: 'Bash' });
  const alerts = () => names(`${dir}/data/notifications`).length;
  const asked = `${dir}/data/turns/${ID}-asked`;
  choose(dir, { ask: false });
  await asks();
  assert.deepStrictEqual([fs.existsSync(asked), alerts()], [true, 0]);
  choose(dir, {});
  await asks(); // reported twice
  assert.strictEqual(alerts(), 0);
  const earlier = seconds => { put(asked, String(Date.now() - seconds * 1000)); fs.utimesSync(asked, new Date(Date.now() - MIN), new Date(Date.now() - MIN)); };
  const isNew = () => Date.now() - fs.statSync(asked).mtimeMs < 20e3;
  earlier(60);
  await asks();
  assert.deepStrictEqual([alerts(), isNew()], [1, true]);
  // The next question comes soon after that alert: no second one, but the chat does wait again.
  earlier(10);
  await asks();
  assert.deepStrictEqual([alerts(), isNew()], [1, true]);
  assert.ok(Date.now() - Number(fs.readFileSync(asked, 'utf8')) >= 10e3); // still the time of that alert
});

test('hook: on Windows it waits for its alert, which would end together with it', { skip: linux ? false : 'needs a stand-in for PowerShell' }, () => {
  const dir = path.join(root, 'windows-alert');
  const shown = path.join(dir, 'shown');
  put(path.join(dir, 'bin', 'powershell.exe'), `#!/bin/sh\nsleep 0.4\necho "$QUOTABOO_BODY" > '${shown}'\n`);
  fs.chmodSync(path.join(dir, 'bin', 'powershell.exe'), 0o755);
  const code = `Object.defineProperty(process, 'platform', { value: 'win32' }); require(${JSON.stringify(path.join(SOURCE, 'platform.js'))}).notify('Codex is done', 'after 2 min.', { leave: true });`;
  const { QUOTABOO_SILENT, ...env } = envOf(path.join(dir, 'home'));
  execFileSync(process.execPath, ['-e', code], { env: { ...env, PATH: `${path.join(dir, 'bin')}:/usr/bin:/bin` }, timeout: 20e3 });
  assert.strictEqual(fs.readFileSync(shown, 'utf8'), 'after 2 min.\n');
});

// Makes the scripts believe that they run on another system, whose list of programs is `table`. Every look at it is counted.
function pretend(dir, system, table) {
  const tool = system === 'win32' ? 'powershell.exe' : 'ps';
  put(`${dir}/table`, table);
  put(`${dir}/system.js`, `Object.defineProperty(process, 'platform', { value: '${system}' });`);
  put(`${dir}/bin/${tool}`, `#!/bin/sh\necho look >> '${dir}/looks'\ncat '${dir}/table'\n`);
  fs.chmodSync(`${dir}/bin/${tool}`, 0o755);
  return { env: { NODE_OPTIONS: `--require ${dir}/system.js`, QUOTABOO_SILENT: '1' }, looks: () => (fs.existsSync(`${dir}/looks`) ? fs.readFileSync(`${dir}/looks`, 'utf8').trim().split('\n').length : 0) };
}
const note = (dir, id = ID) => { const n = readJson(`${dir}/data/programs/${id}.json`, null); return n && [n.tool, n.pid, n.server]; };
const [SELF, AI] = [process.pid, process.ppid]; // the first stands for the shell that starts the hook, the second for the AI

test('hook: on macOS it notes the program of a chat with your message, and looks it up only once', { skip: linux ? false : 'needs a stand-in for ps' }, async () => {
  const dir = `${root}/programs-mac`;
  const mac = pretend(dir, 'darwin', `    1     0 /sbin/launchd\n${SELF} ${AI} /bin/zsh -lc node "/x/hook.js" codex\n${AI} 400 codex resume app-server-notes\n  400   1 -zsh\n`);
  assert.strictEqual(await hook(dir, 'codex', 'UserPromptSubmit', {}, mac), null);
  assert.deepStrictEqual([note(dir), mac.looks(), started(dir)], [['codex', AI, false], 1, true]);
  assert.strictEqual(fs.statSync(`${dir}/data/programs/${ID}.json`).mode & 0o777, 0o600);
  const { at } = readJson(`${dir}/data/programs/${ID}.json`);
  await hook(dir, 'codex', 'Stop', {}, mac);
  await hook(dir, 'codex', 'UserPromptSubmit', {}, mac);
  assert.ok(readJson(`${dir}/data/programs/${ID}.json`).at > at); // its latest chat is the one on screen
  assert.strictEqual(mac.looks(), 1);
  // A program that has ended, or one that was looked up long ago, is looked up again. Old notes go at the same time.
  const old = `${dir}/data/programs/gone.json`;
  for (const [n, more] of [[2, { pid: 2 ** 22 + 5 }], [3, { found: Date.now() - 2 * HOUR }], [4, { at: 1000 }]]) {
    put(`${dir}/data/programs/${ID}.json`, JSON.stringify({ ...readJson(`${dir}/data/programs/${ID}.json`), ...more }));
    put(old, JSON.stringify({ id: 'gone', pid: 2 ** 22 + 5, at: Date.now() }));
    if (n > 2) fs.utimesSync(old, new Date(Date.now() - 2 * HOUR), new Date(Date.now() - 2 * HOUR));
    await hook(dir, 'codex', 'UserPromptSubmit', {}, mac);
    assert.deepStrictEqual([note(dir), mac.looks(), fs.existsSync(old)], [['codex', AI, false], n, n === 2]);
  }
  // Side panels: one program for all the chats of a window. Codex can also run hooks from such a program of its own.
  for (const [tool, command] of [['codex', '/x/bin/codex -c a=true app-server --analytics-default-enabled'], ['antigravity', '/x/agy --hub --hub-port=4000 --app_data_dir=antigravity']]) {
    const at = `${root}/programs-${tool}`;
    const system = pretend(at, 'darwin', `${SELF} ${AI} sh -c node hook.js\n${AI} 400 ${command}\n`);
    await hook(at, tool, 'UserPromptSubmit', {}, system);
    assert.deepStrictEqual(note(at), [tool, AI, true]);
  }
});

test('hook: on Windows it waits with that until a reply has ended, because it is slow there', { skip: linux ? false : 'needs a stand-in for PowerShell' }, async () => {
  const dir = `${root}/programs-win`;
  const win = pretend(dir, 'win32', `${SELF} ${AI} "C:\\Windows\\system32\\cmd.exe" /d /s /c "node hook.js codex"\r\n${AI} 400 C:\\Program Files\\codex\\codex.exe resume\r\n400 1 powershell.exe\r\n`);
  await hook(dir, 'codex', 'UserPromptSubmit', {}, win);
  assert.deepStrictEqual([note(dir), win.looks()], [null, 0]);
  await hook(dir, 'codex', 'Stop', {}, win);
  assert.deepStrictEqual([note(dir), win.looks()], [['codex', AI, false], 1]);
  await hook(dir, 'codex', 'UserPromptSubmit', {}, win);
  await hook(dir, 'codex', 'Stop', {}, win);
  assert.strictEqual(win.looks(), 1);
});

test('hook: nothing is noted where the program is known already, and a failed look stays quiet', async () => {
  const dir = `${root}/programs-none`;
  for (const tool of Object.keys(NAMES)) {
    if (!linux && tool !== 'claude') continue;
    assert.strictEqual(await hook(dir, tool, 'UserPromptSubmit'), null);
    assert.strictEqual(note(dir), null, tool);
  }
  if (!linux) return;
  const broken = pretend(dir, 'darwin', 'ps: not today\n');
  assert.strictEqual(await hook(dir, 'codex', 'UserPromptSubmit', {}, broken), null);
  assert.deepStrictEqual([note(dir), broken.looks(), started(dir)], [null, 1, true]);
  // Grok 2.x doesn't tell on any system.
  fs.mkdirSync(`${dir}/grok/agent-host/sessions`, { recursive: true });
  await hook(dir, 'grok', 'UserPromptSubmit');
  const [tool, pid] = note(dir);
  assert.deepStrictEqual([tool, require('../platform.js').ancestors(process.pid).includes(pid)], ['grok', true]);
});

test('add-ons: the copies in the data folder have all they need', async () => {
  const dir = `${root}/copies`;
  const folder = path.join(dir, 'data', 'claude-code');
  const text = f => fs.readFileSync(path.join(SOURCE, f), 'utf8');
  const shared = /^shared="([^"]+)"/m.exec(text('install.sh'))[1].split(' ');
  const scripts = ['hook.js', 'setup.js', 'statusline.js'].map(f => `claude-code/${f}`);
  assert.deepStrictEqual(/const ADD_ON = \[([^\]]+)\]/.exec(text('extension.js'))[1].match(/[\w./-]+(?=')/g).sort(), [...shared, ...scripts, 'media/logo.png'].sort()); // both ways to install
  for (const f of [...shared, ...scripts]) put(path.join(folder, path.basename(f)), text(f));
  await run(['-e', shared.map(f => `require(${JSON.stringify(path.join(folder, f))})`).join(';')], envOf(dir));
  choose(dir, { doneMinutes: 0, reserveGrok: 10, blockGrok: true });
  put(`${dir}/data/latest-3.json`, JSON.stringify({ generatedAt: ago(0), folders: [], tools: { grok: { limitsAt: ago(0), limits: [{ short: 'wk', percent: 95, resetsAt: Date.now() + DAY }] } } }));
  for (const tool of Object.keys(NAMES)) {
    const out = await hook(dir, tool, 'UserPromptSubmit', {}, { folder });
    assert.deepStrictEqual([Boolean(out), started(dir)], tool === 'grok' ? [true, false] : [false, true], tool);
    await hook(dir, tool, 'Stop', {}, { folder });
    assert.ok(!started(dir), tool);
  }
  const [{ history }] = load(dir, 'notifications.js');
  assert.deepStrictEqual(history().map(n => n.title).sort(), ['Antigravity finished a reply', 'Claude finished a reply', 'Codex finished a reply']);
  assert.match(await run([path.join(folder, 'statusline.js'), 'grok'], envOf(dir), '{}'), /^Grok .*wk 95%/);
});

const B = 'b2b2b2b2-1111-4222-8333-444444444444';
const step = (dir, n, at, record) => put(`${dir}/data/timeline/step${n}.json`, JSON.stringify({ at, name: `Chat ${n}`, notes: `${n}.md`, ...record }));
const threads = t => t.map(g => g.map(s => `${s.tool} > ${s.to}${s.confirmed ? '' : '?'}`));

test('timeline: handoffs over several AIs become one thread, once the new chat is known', () => {
  const dir = `${root}/t1`;
  const [{ timeline }] = load(dir, 'journal.js');
  assert.deepStrictEqual(timeline({}), []);
  const now = Date.now();
  step(dir, 1, now - 5 * HOUR, { tool: 'claude', id: ID, to: 'codex' });
  step(dir, 2, now - 3 * HOUR, { tool: 'codex', id: B, to: 'grok' });
  step(dir, 3, now - 4 * HOUR, { tool: 'claude', id: 'another-chat', to: 'claude' });
  const apart = [['codex > grok?'], ['claude > claude?'], ['claude > codex?']]; // latest first
  assert.deepStrictEqual(threads(timeline({})), apart);
  // The notes were opened by another AI, or by a chat of another handoff.
  assert.deepStrictEqual(threads(timeline({ '1.md': { tool: 'grok', id: B }, '9.md': { tool: 'codex', id: B } })), apart);
  const joined = [['claude > codex', 'codex > grok?'], ['claude > claude?']];
  assert.deepStrictEqual(threads(timeline({ '1.md': { tool: 'codex', id: B } })), joined);
  assert.deepStrictEqual(threads(timeline({})), joined); // still known when the log is gone
  // A second handoff from the first chat belongs to the same thread, and so does what follows from it.
  step(dir, 4, now - 2 * HOUR, { tool: 'claude', id: ID, to: 'antigravity', model: 'Pro' });
  step(dir, 5, now - 1 * HOUR, { tool: 'antigravity', id: 'dddd-eeee', to: 'claude' });
  const [all] = timeline({ '4.md': { tool: 'antigravity', id: 'dddd-eeee' } });
  assert.deepStrictEqual(threads([all]), [['claude > codex', 'codex > grok?', 'claude > antigravity', 'antigravity > claude?']]);
  assert.deepStrictEqual([all[0].name, all[2].model, all[2].at], ['Chat 1', 'Pro', now - 2 * HOUR]);
});

test('timeline: the last 200 handoffs of 90 days, and broken files are cleared away', () => {
  const dir = `${root}/t2`;
  const folder = `${dir}/data/timeline`;
  const [{ timeline }] = load(dir, 'journal.js');
  const now = Date.now();
  const add = (n, at) => step(dir, n, at, { tool: 'claude', id: `chat-${n}`, to: 'codex' });
  add(1, now - 91 * DAY); add(2, now - 89 * DAY);
  put(`${folder}/half.json`, '{"at":'); put(`${folder}/empty.json`, '{}'); put(`${folder}/null.json`, 'null');
  put(`${folder}/step9.json.0a1b`, 'cut short'); put(`${folder}/step8.json.0a1b`, 'being written');
  fs.utimesSync(`${folder}/step9.json.0a1b`, new Date(now - 2 * HOUR), new Date(now - 2 * HOUR));
  assert.deepStrictEqual(timeline({}).map(g => g[0].name), ['Chat 2']);
  assert.deepStrictEqual(names(folder), ['step2.json', 'step8.json.0a1b']);
  for (let i = 10; i < 215; i++) add(i, now - i * MIN);
  const kept = timeline({});
  assert.deepStrictEqual([kept.length, kept[0][0].name, kept[199][0].name, names(folder).length], [200, 'Chat 10', 'Chat 209', 201]);
});

test('timeline: a real handoff is confirmed by the first message of the new chat', () => {
  const dir = `${root}/t3`;
  const [{ link }, { command }] = load(dir, 'journal.js', 'handoff.js');
  const file = path.join(dir, 'data', 'handoffs', 'claude-c1c1c1c1-1111-20261225080000-0a1b2c3d4e.md');
  link({ tool: 'claude', id: ID, name: 'Paint the boat', path: dir }, 'codex', file, 'luna');
  const timeline = () => collectIn(dir).timeline.map(g => g.map(({ at, ...s }) => s));
  const one = { tool: 'claude', to: 'codex', name: 'Paint the boat', model: 'luna', cwd: dir };
  assert.deepStrictEqual(timeline(), [[{ ...one, confirmed: false }]]);
  const message = /Read all of [\s\S]*work yet\./.exec(command({ tool: 'codex', bin: 'codex', file }))[0];
  put(`${dir}/codex/sessions/2026/rollout-2026-12-25T08-00-00-${B}.jsonl`, lines([{ timestamp: ago(MIN), type: 'session_meta', payload: { id: B, cwd: dir } },
    { timestamp: ago(MIN), type: 'event_msg', payload: { type: 'user_message', message } }]));
  assert.deepStrictEqual(timeline(), [[{ ...one, confirmed: true }]]);
  // Nothing may go wrong for a chat that is already open in its new place.
  const blocked = `${root}/t4`;
  put(`${blocked}/data`, 'a file where the folder should be');
  load(blocked, 'journal.js')[0].link({ tool: 'claude', id: ID }, 'codex', file);
});

// A chat of Claude Code with these messages, each with a reply. `mb` of tool calls follow the last one.
const stamp = ago(MIN);
const work = mb => lines(Array.from({ length: mb * 16 }, (_, i) => ({ type: 'assistant', timestamp: stamp, message: { id: `w${i}`, content: [{ type: 'tool_use', name: 'Bash', input: { command: 'x'.repeat(65536) } }] } })));
const chat = asks => lines(asks.flatMap((content, i) => [{ type: 'user', timestamp: stamp, cwd: '/srv/acme', message: { content } }, { type: 'assistant', timestamp: stamp, message: { id: `r${i}`, content: [{ type: 'text', text: `Reply to ${content.slice(0, 20)}` }] } }]));
const log = (dir, id) => `${dir}/claude/projects/x/${id}.jsonl`;
const open = (id, more) => ({ id, tool: 'claude', name: 'Boat', path: '/srv/acme', busy: false, last: Date.now(), ...more });

test('checkpoints: off until you turn them on, and gone when you turn them off', () => {
  const dir = `${root}/k1`;
  const folder = `${dir}/data/checkpoints`;
  put(log(dir, ID), chat(['Paint the boat']));
  put(`${dir}/claude/sessions/${process.pid}.json`, JSON.stringify({ sessionId: ID, pid: process.pid, name: 'Boat', cwd: dir, status: 'busy', updatedAt: Date.now() }));
  const saved = () => { const { recovery, sessions } = collectIn(dir); assert.strictEqual(sessions.length, 1); return recovery.map(({ at, mtime, ...r }) => r); };
  assert.deepStrictEqual([saved(), fs.existsSync(folder)], [[], false]);
  choose(dir, { recovery: true });
  assert.deepStrictEqual(saved(), [{ id: ID, tool: 'claude', name: 'Boat', cwd: dir }]); // without its text, which only recover() reads
  const [{ recover, checkpoints }] = load(dir, 'journal.js');
  assert.match(recover({ tool: 'claude', id: ID }), /\*\*Last request:\*\*\s+Paint the boat/);
  // Settings that can't be read just now say nothing about your choice.
  put(`${dir}/data/config.json`, '{"recovery": tr');
  assert.deepStrictEqual([saved(), names(folder).length], [[], 1]);
  choose(dir, { recovery: true });
  assert.deepStrictEqual([checkpoints([], false), names(folder).length], [[], 1]); // turned on again since this reading began
  choose(dir, { recovery: false });
  assert.deepStrictEqual([saved(), names(folder)], [[], []]);
  assert.throws(() => recover({ tool: 'claude', id: ID }), { message: 'This checkpoint was not found.' });
});

test('checkpoints: only chats in use, without secrets, for your eyes only, and only when something changed', t => {
  const dir = `${root}/k2`;
  const folder = `${dir}/data/checkpoints`;
  const [{ checkpoints, recover }] = load(dir, 'journal.js');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const [busy, recent, idle] = ['aaaa1111-busy', 'bbbb2222-recent', 'cccc3333-idle'];
  for (const id of [busy, recent, idle]) put(log(dir, id), chat([`Use sk-ant-api03-abcdefghijklmnopqrstu for ${id}, password: hunter22x`]));
  const list = () => [open(busy, { busy: true, last: now - 5 * HOUR, name: 'password: hunter22x, use it' }), open(recent, { last: now - 50 * MIN }), open(idle, { last: now - 61 * MIN }), open('../../odd'), open('no-such-chat')];
  const at = () => Object.fromEntries(checkpoints(list(), true).map(r => [r.id, r.at - now]));
  assert.deepStrictEqual(at(), { [busy]: 0, [recent]: 0 });
  assert.deepStrictEqual(names(folder), [`claude-${busy}.json`, `claude-${recent}.json`]);
  const kept = readJson(`${folder}/claude-${busy}.json`);
  assert.ok(!/hunter22x|abcdefghijklmnopqrstu/.test(JSON.stringify(kept)), kept.name);
  assert.match(kept.text, new RegExp(`Use \\[removed\\] for ${busy}, password: \\[removed\\]`));
  if (!WIN) assert.deepStrictEqual([folder, `${folder}/claude-${busy}.json`].map(f => fs.statSync(f).mode & 0o777), [0o700, 0o600]);

  now += 2 * MIN;
  assert.deepStrictEqual(at(), { [busy]: -2 * MIN, [recent]: -2 * MIN }); // nothing new
  put(log(dir, busy), chat(['Now the oars']));
  fs.utimesSync(log(dir, busy), new Date(now), new Date(now));
  assert.deepStrictEqual(at(), { [busy]: 0, [recent]: -2 * MIN });
  assert.match(recover({ tool: 'claude', id: busy }), /Now the oars/);
  now += 30e3;
  fs.utimesSync(log(dir, busy), new Date(now), new Date(now));
  assert.strictEqual(at()[busy], -30e3); // at most once a minute
  now -= 5 * HOUR; // the clock was wrong, and is set back
  assert.strictEqual(at()[busy], 0);
});

test('checkpoints: a long log is read from its end, and further back when one reply fills that', () => {
  const dir = `${root}/k3`;
  const [{ checkpoints, recover }] = load(dir, 'journal.js');
  const said = text => { put(log(dir, ID), text); fs.rmSync(`${dir}/data/checkpoints`, { recursive: true, force: true }); checkpoints([open(ID, { busy: true })], true); return recover({ tool: 'claude', id: ID }); };
  const end = said(chat(['The first one']) + work(1.5) + chat(['The last one']));
  assert.ok(/The last one/.test(end) && !/The first one/.test(end));
  for (const mb of [2, 9]) assert.match(said(chat(['An older one', 'The long one']) + work(mb)), /\*\*Last request:\*\*\s+The long one[\s\S]*Reply to The long one/, `${mb} MB`);
});

test('checkpoints: 50 chats for 7 days, and only a real one can be opened', () => {
  const dir = `${root}/k4`;
  const folder = `${dir}/data/checkpoints`;
  const [{ checkpoints, recover }] = load(dir, 'journal.js');
  const now = Date.now();
  const add = (n, at) => put(`${folder}/claude-chat-${n}.json`, JSON.stringify({ at, id: `chat-${n}`, tool: 'claude', name: 'Boat', text: `Notes ${n}` }));
  for (const enabled of [true, false]) { // the limit counts either way, here without a settings file
    add(1, now - 8 * DAY); add(2, now - 6 * DAY);
    put(`${folder}/claude-half.json`, '{"text":"');
    assert.deepStrictEqual([checkpoints([], enabled).map(r => r.id), names(folder)], [enabled ? ['chat-2'] : [], ['claude-chat-2.json']]);
  }
  for (let i = 10; i < 70; i++) add(i, now - i * MIN);
  const kept = checkpoints([], true);
  assert.deepStrictEqual([kept.length, kept[0].id, kept[49].id, names(folder).length], [50, 'chat-10', 'chat-59', 50]);
  assert.strictEqual(recover({ tool: 'claude', id: 'chat-10' }), 'Notes 10');
  put(log(dir, 'one-more'), chat(['Paint the boat']));
  const more = checkpoints([open('one-more')], true);
  assert.deepStrictEqual([more.length, more[0].id, more[49].id], [50, 'one-more', 'chat-58']);
  put(`${dir}/data/claude-outside.json`, JSON.stringify({ text: 'Not yours' }));
  for (const [tool, id] of [['claude', '../claude-outside'], ['../claude', 'outside'], ['claude', 'a/b'], ['claude', 'a\\b'], ['claude', ''], ['claude', undefined], ['', 'chat-10'], ['Claude', 'chat-10'], ['claude', 'chat-10\n']])
    assert.throws(() => recover({ tool, id }), /^Error: (Invalid checkpoint|This checkpoint was not found)\.$/, `${tool} ${id}`);
});

test('settings: every new choice takes good values, and says what is wrong with others', () => {
  const [{ readSettings, problem }] = load(`${root}/s1`, 'settings.js');
  const yesNo = { good: [true, false], bad: [1, 'yes', null], says: 'That choice is not available' };
  const whole = (min, max) => ({ good: [min, min + 1, max], bad: [min - 1, max + 1, min + 0.5, String(min), null, NaN], says: `Enter ${min} to ${max}` });
  const each = Object.values(NAMES);
  const rules = {
    privacy: yesNo, recovery: yesNo, unusual: yesNo, sessionAlerts: yesNo, quiet: yesNo,
    stallMinutes: whole(2, 240), quietStart: whole(0, 23), quietEnd: whole(0, 23),
    snoozeUntil: { good: [0, Date.now()], bad: [-1, 1.5, Infinity, 'later', null], says: `Enter 0 to ${Number.MAX_SAFE_INTEGER}` },
    currency: { good: ['EUR', 'INR'], bad: ['', 'usd', 'US', 'EURO', 'US$', 5, null], says: 'Use a three-letter currency code, like USD' },
    ...Object.fromEntries(each.flatMap(name => [['reserve' + name, whole(0, 99)], ['block' + name, yesNo],
      ['price' + name, { good: [null, 0, 19.99, 1e7], bad: [-1, 1e7 + 1, '20', NaN, Infinity], says: 'Enter 0 to 10000000' }],
      ['renew' + name, { good: ['', '2027-01-28', '2028-02-29'], bad: ['2027-02-29', '2027-02-30', '2027-13-01', '2027-1-28', '28.01.2027', 'soon', 5, null], says: 'Enter a date, like 2027-01-28' }]])),
  };
  const usual = readSettings({});
  for (const [key, { good, bad, says }] of Object.entries(rules)) {
    for (const v of good) assert.deepStrictEqual([problem({}, key, v), readSettings({ [key]: v })[key]], [null, v], `${key} ${v}`);
    for (const v of bad) assert.deepStrictEqual([problem({}, key, v), readSettings({ [key]: v })[key]], [says, usual[key]], `${key} ${v}`);
  }
  // Nothing new is on by itself, apart from the alerts about open chats.
  assert.deepStrictEqual(Object.keys(rules).filter(k => usual[k] === true), ['sessionAlerts']);
  assert.deepStrictEqual([usual.quietStart, usual.quietEnd, usual.stallMinutes, usual.currency, usual.reserveClaude, usual.priceClaude], [22, 8, 20, 'USD', 0, null]);
});

test('hook: the note names the account that the chat runs in', { skip: linux ? false : 'needs a stand-in for ps' }, async () => {
  const dir = `${root}/programs-account`;
  put(`${dir}/data/config.json`, JSON.stringify({ accounts: [{ key: 'codex-2', name: 'Work', home: `${dir}/work` }] }));
  fs.mkdirSync(`${dir}/work`, { recursive: true });
  const mac = pretend(dir, 'darwin', `    1     0 /sbin/launchd\n${SELF} ${AI} /bin/zsh -lc node "/x/hook.js" codex\n${AI} 1 codex\n`);
  await hook(dir, 'codex', 'UserPromptSubmit', {}, { ...mac, env: { ...mac.env, CODEX_HOME: `${dir}/work` } });
  assert.deepStrictEqual(note(dir), ['codex-2', AI, false]);
});

test('alerts: countdown is recalculated from the timestamp and never goes negative', () => {
  const [{ present }] = load(root + '/times', 'notifications.js');
  const alert = { resetsAt: 10 * DAY, body: 'Resets 11 Jan, 12 am. Claude has 60% left.' };
  const body = min => present(alert, alert.resetsAt - min * MIN).body;
  assert.strictEqual(body(42), 'Resets in 42 min · 11 Jan, 12 am. Claude has 60% left.');
  assert.match(body(60.5), /^Resets in 1 h 1 min/);
  assert.match(body(3000), /^Resets in 2 d 2 h/);
  assert.match(body(0.1), /^Resets in 1 min/);
  assert.strictEqual(body(-1), 'Reset time · 11 Jan, 12 am. Claude has 60% left.');
  assert.match(alert.body, /^Resets 11 Jan/);
  assert.strictEqual(present({ ...alert, body: body(42) }).body, body(42));
  assert.deepStrictEqual(present({ body: 'Old message' }), { body: 'Old message' });
});

test('alerts: simultaneous warnings share one popup and keep their retry markers and priority', async () => {
  const dir = root + '/quota-batch';
  const [{ history, since }, { notifyBatch }] = load(dir, 'notifications.js', 'platform.js');
  const run = () => new Promise(resolve => notifyBatch([
    { id: 'limit-a', title: '5% left', body: 'Resets tomorrow.', meta: { severity: 'critical', kind: 'limit', tool: 'codex' } },
    { id: 'reserve-a', title: 'Reserve reached', body: 'You set aside 5%.', meta: { severity: 'warning', kind: 'reserve', tool: 'codex' } },
  ], {}, resolve));
  const old = process.env.PATH;
  if (linux) {
    Object.assign(process.env, failing(dir));
    assert.ok(await run());
    process.env.PATH = old;
  }
  assert.strictEqual(await run(), null);
  assert.strictEqual(names(dir + '/data/notifications').length, 2);
  assert.strictEqual(history().length, 1);
  const [a] = history();
  assert.deepStrictEqual(since(0), [a]);
  assert.deepStrictEqual([a.title, a.body, a.severity, a.count], ['5% left', 'Resets tomorrow. Reserve reached. You set aside 5%.', 'critical', 2]);
  if (linux) assert.deepStrictEqual(sent(dir), [a.title + ' ' + a.body]);
});
