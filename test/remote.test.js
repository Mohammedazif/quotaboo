'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { root, put, lines, linux } = require('./helpers.js');
const { createRemote, dashboard } = require('../remote.js');
const { terminals } = require('../shared-terminals.js');

const project = root + '/my-project';
const logId = 'f51d4800-c1c0-4643-82b3-7a36acb9049e';
const reading = {
  settings: { privacy: false, privateOptions: 'SECRET' },
  generatedAt: new Date().toISOString(),
  tools: { claude: { bin: 'SECRET', name: 'Claude', today: { input: 17, output: 12, cached: 3 }, limits: [{ percent: 14, secret: 'SECRET' }] } },
  folders: [{ name: 'my-project', path: project, by: { hidden: 'SECRET' } }],
  sessions: [{ id: logId, tool: 'claude', name: 'New chat', pid: process.pid, path: project }],
  notifications: [{ at: 12, title: 'Reminder', body: 'Alert', details: 'SECRET' }],
};
const config = root + '/data/config.json';
const latest = root + '/data/latest-3.json';
const noCheck = () => {};
function stub() {
  const calls = [];
  const mock = { program: 'claude', pid: process.pid, calls };
  mock.terminal = terminals({ projects: [project], bin: 'tmux', system: 'linux', // tmux's own way, wherever the test runs
    execute: async (bin, args, input) => {
      assert.equal(bin, 'tmux');
      assert.deepEqual(args.slice(0, 2), ['-L', 'quotaboo']);
      calls.push({ args, input });
      const cmd = args[2];
      if (cmd === 'list-panes' || cmd === 'new-session') return '7878 $1 @2 %3 ' + mock.pid + ' /dev/pts/1 ' + (mock.chat || '-') + ' ' + mock.program + '\n';
      if (cmd === 'capture-pane') return (mock.output || 'Run npm test?\n') + '\nscroll ' + (mock.flags || '0 0 0 47 32 0') + ' ' + (mock.history || 0) + '\n';
      if (cmd === 'display-message') return mock.flags || '0 0 0 47 32 0';
      return '';
    } });
  return mock;
}

test('remote view has usage and reset percentages, no raw metadata or chat identifiers', async () => {
  put(latest, JSON.stringify(reading));
  const remote = createRemote({ terminal: stub().terminal });
  const view = await remote.state(false);
  assert.equal(view.tools[0].today, 29);
  assert.equal(view.tools[0].limits[0].percent, 14);
  const weekly = { budget: { used: 2, budget: 1, over: true } };
  assert.equal(dashboard({ ...reading, tools: { claude: { limits: [weekly] } } }).tools[0].limits[0].budget, 'Used today 2% · Budget 1%');
  assert.equal(view.sessions[0].name, 'New chat');
  assert.equal(view.terminal, undefined);
  assert.equal(view.sessions[0].id, undefined);
  assert.doesNotMatch(JSON.stringify(view), /SECRET|f51d4800|"pid"|"path"/);
  assert.equal(dashboard(null).generatedAt, null);
  const control = await remote.state(true);
  const p = control.terminal.shared[0];
  assert.equal(p.target, '%3');
  if (linux) {
    assert.equal(control.sessions[0].terminal, p.id);
  }
});

test('the phone gets the ghost of the AIs that are on, and a weekly reset while it is news', () => {
  const tools = { claude: { own: 'Claude', limits: [] }, codex: { own: 'Codex', limits: [] } };
  const face = (mood, level) => ({ mood, level, text: 'Enough left', svg: '<svg/>', file: '/SECRET/a.svg' });
  const d = { generatedAt: new Date().toISOString(), tools, buddy: { all: face('worried', 8), claude: face('happy', 60), codex: face('worried', 8), 'claude+codex': face('waiting', 60) }, party: { key: 'codex-1-2', tool: 'codex', name: 'Codex', at: 1 } };
  assert.deepEqual(dashboard(d).buddy, { mood: 'waiting', level: 60, text: 'Enough left' });
  assert.deepEqual(dashboard(d).party, { key: 'codex-1-2', tool: 'codex' });
  assert.deepEqual([dashboard(d, { showCodex: false }).buddy.mood, dashboard(d, { showCodex: false }).party], ['happy', null]);
  assert.equal(dashboard({ ...d, generatedAt: new Date(Date.now() - 3600e3).toISOString() }).party, null); // an old reading
  assert.deepEqual([dashboard(null).buddy, dashboard(null).party], [null, null]);
});

test('an alert is on the phone at once, not only with the next reading', async () => {
  const { record } = require('../notifications.js');
  put(config, '{}');
  put(latest, JSON.stringify(reading));
  record('Claude finished a reply', 'Paint the boat', 'done', { kind: 'done', severity: 'success', chat: logId, tool: 'claude', group: 'SECRET' });
  const remote = createRemote({ terminal: stub().terminal });
  const { alerts } = await remote.state(false);
  assert.deepEqual(alerts.map(a => a.title), ['Claude finished a reply', 'Reminder']);
  assert.equal(alerts[0].severity, 'success');
  assert.doesNotMatch(JSON.stringify(alerts), /SECRET|f51d4800/);
  const [item] = (await remote.state(true)).alerts;
  assert.deepEqual([item.chat, item.tool], [logId, 'claude']);
  assert.equal((await remote.state(false)).alerts[0].chat, undefined);
});

test('desktop privacy immediately blocks reads and control, including unreadable settings', async () => {
  const { terminal, calls } = stub();
  const r = createRemote({ terminal });
  for (const value of ['{"privacy":true}', '{']) {
    put(config, value);
    assert.equal((await r.state(true)).locked, true);
    await assert.rejects(r.action('create', { project: 0 }, noCheck), /Privacy/);
  }
  put(config, '{}');
  put(latest, JSON.stringify({ ...reading, settings: { privacy: true } }));
  assert.equal((await r.state(false)).locked, true);
  assert.equal(calls.length, 0);
  put(latest, JSON.stringify(reading));
  assert.equal(r.locked(), false);
});

test('read and search real synthetic logs, remove recognized secrets and reject unknown chat ids', async () => {
  const r = createRemote({ terminal: stub().terminal });
  put(root + '/claude/projects/project/' + logId + '.jsonl', lines([
    { type: 'user', message: { content: 'Find the zebra' } },
    { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Found! password=SECRET123' }] } },
  ]));
  const search = await r.action('search', { query: 'zebra' }, noCheck);
  assert.equal(search.items[0].id, logId);
  assert.equal(search.items[0].file, undefined);
  const c = await r.action('chat', { id: logId, tool: 'claude' }, noCheck);
  assert.equal(c.turns[0].ask, 'Find the zebra');
  assert.doesNotMatch(c.turns[0].reply, /SECRET/);
  await assert.rejects(r.action('chat', { id: '../../fake', tool: 'claude' }, noCheck), /Choose an open/);
});

test('terminal input uses stdin and an explicit pane, rejects invalid keys, scripts in key names and stale targets', async () => {
  const mock = stub();
  const { terminal, calls } = mock;
  const { id } = await terminal.create(0, noCheck);
  assert.equal(calls.at(-1).args.at(-1), project);
  assert.equal((await terminal.screen(id)).text, 'Run npm test?');
  const text = 'literal ; $(noop) "quotes"';
  await terminal.input({ id, program: 'claude', text, submit: true }, noCheck);
  assert.equal(calls.find(c => c.input).input, text);
  assert.ok(calls.every(c => !c.args.includes(text)));
  assert.deepEqual(calls.at(-1).args.slice(-4), ['send-keys', '-t', '%3', 'Enter']);
  for (const invalid of [{ key: 'Enter;exit' }, { text: 'a\rb' }, { text: 'a\x1b[201~\nb' }, { text: 'foo', key: 'Enter' }])
    await assert.rejects(terminal.input({ id, program: 'claude', ...invalid }, noCheck));
  await assert.rejects(terminal.create('../', noCheck));
  await terminal.input({ id, program: 'claude', text: 'one\ntwo' }, noCheck);
  mock.program = 'python3'; // it would run each line at once
  await assert.rejects(terminal.input({ id, program: 'python3', text: 'one\ntwo' }, noCheck), /one line at a time/);
  mock.program = 'bash';
  await assert.rejects(terminal.input({ id, program: 'claude', text }, noCheck), /Another program/);
  mock.pid++;
  await assert.rejects(terminal.screen(id), /closed/);
  await assert.rejects(terminal.screen('%3'), /closed/);
});

test('phone swipes respect inline history, mouse tracking and full-screen paging for each AI', async () => {
  const mock = stub(), { terminal, calls } = mock;
  const [{ id }] = await terminal.list();
  const sent = () => calls.filter(c => c.args[2] === 'send-keys').map(c => c.args.slice(5));
  const push = (lines, verify = noCheck) => terminal.scroll({ id, program: mock.program, lines }, verify);
  for (const program of ['codex', 'grok', 'agy', 'antigravity']) {
    mock.program = program;
    calls.length = 0;
    mock.flags = '0 0 0 47 32 0';
    assert.equal((await terminal.screen(id)).scroll, 'local');
    await push(-5);
    assert.deepEqual(sent(), []);
    mock.flags = '0 1 1 47 32 0';
    assert.equal((await terminal.screen(id)).scroll, 'wheel');
    await push(-4);
    mock.flags = '1 1 1 47 32 0';
    await push(2);
    mock.flags = '1 1 0 47 32 0';
    await push(-3);
    const bytes = sent().map(([key, ...hex]) => {
      assert.equal(key, '-H');
      return Buffer.from(hex.join(''), 'hex').toString('latin1');
    });
    assert.deepEqual(bytes, ['\x1b[<64;24;16M'.repeat(2), '\x1b[<65;24;16M', '\x1b[M\x60\x38\x30']);
    calls.length = 0;
    mock.flags = '1 0 0 47 32 0';
    assert.equal((await terminal.screen(id)).scroll, 'page');
    await terminal.scroll({ id, program, lines: 2, mode: 'wheel' }, noCheck); // the screen has changed
    await push(-8);
    await push(6);
    await assert.rejects(push(-3, () => { throw Error('revoked'); }), /revoked/);
    mock.flags = '1 1 1 47 32 1'; // tmux copy mode
    await push(-2);
    assert.deepEqual(sent(), [['PageUp'], ['PageDown']]);
  }
  await assert.rejects(terminal.scroll({ id, program: 'old', lines: 1 }, noCheck), /Another program/);
  for (const invalid of [0, 61, -62, 1.2, '4']) await assert.rejects(push(invalid), /scrolled/);
});

test('phone history grows on request within the row and character limits', async () => {
  const mock = stub(), { terminal, calls } = mock;
  const [{ id }] = await terminal.list();
  mock.history = 1500;
  for (const [history, rows, more] of [[undefined, 400, true], ['800', 400, true], [800, 800, true], [9999, 2000, false]]) {
    const screen = await terminal.screen(id, { history });
    assert.equal(screen.text, 'Run npm test?');
    assert.equal(screen.more, more);
    const { args } = calls.findLast(c => c.args[2] === 'capture-pane');
    assert.equal(args[args.indexOf('-S') + 1], String(-rows));
  }
  mock.output = 'a'.repeat(140000);
  const screen = await terminal.screen(id);
  assert.equal(screen.text.length, 131072);
  assert.equal(screen.more, false);
});

test('only Codex and Grok chats opened for the phone request inline scrollback', async () => {
  const { continueHere } = require('../continue-here.js');
  const started = [];
  const terminal = { open: async () => ({ id: 'phone' }), start: (pane, line) => started.push(line) };
  for (const tool of ['codex', 'grok', 'claude', 'antigravity']) {
    await continueHere({ s: { id: logId, path: root, tool }, open: false, terminal, bin: tool, check: noCheck });
  }
  assert.deepEqual(started.map(line => line.endsWith(' --no-alt-screen')), [true, true, false, false]);
});

test('revocation while text is being prepared prevents the paste and removes its buffer', async () => {
  const { terminal, calls } = stub();
  const [{ id }] = await terminal.list();
  let n = 0;
  await assert.rejects(terminal.input({ id, program: 'claude', text: 'hello' }, () => { if (++n === 2) throw Error('revoked'); }), /revoked/);
  assert.equal(calls.at(-1).args[2], 'delete-buffer');
  assert.ok(!calls.some(c => c.args.includes('paste-buffer')));
});

test('real tmux can create, read and type in an isolated server', { skip: !linux || !require('../platform.js').findBin('tmux') }, async t => {
  const { execFile } = require('child_process');
  const socket = root + '/private-test.sock';
  const execute = (bin, args, input) => new Promise((resolve, reject) => {
    // The test never connects to the computer's live server, even if it is running.
    assert.deepEqual(args.slice(0, 2), ['-L', 'quotaboo']);
    const child = execFile(bin, ['-S', socket, '-f', '/dev/null', ...args.slice(2)], {
      timeout: 4000, env: { ...process.env, TMUX: '', SHELL: '/bin/sh' },
    }, (err, out, stderr) => err ? reject(Object.assign(err, { stderr })) : resolve(out));
    child.stdin.on('error', () => {}).end(input);
  });
  const bin = require('../platform.js').findBin('tmux');
  const terminal = terminals({ projects: [root], execute, bin });
  t.after(() => execute(bin, ['-L', 'quotaboo', 'kill-server']).catch(() => {}));
  const { id } = await terminal.create(0, noCheck);
  const wait = () => new Promise(resolve => setTimeout(resolve, 100));
  await wait();
  let { program } = await terminal.screen(id);
  assert.equal(await terminal.directory(id), require('node:fs').realpathSync(root));
  const url = 'https://example.org/' + 'long-path/'.repeat(16);
  await terminal.input({ id, program, text: 'echo ' + url, submit: true }, noCheck);
  await wait();
  assert.ok((await terminal.screen(id)).text.includes(url), 'soft-wrapped URLs stay whole');
  const text = 'echo $((647+839))\necho $((1000+747))';
  await assert.rejects(terminal.input({ id, program, text, submit: true }, noCheck), /one line at a time/); // plain sh
  await terminal.input({ id, program, text: 'exec bash --norc', submit: true }, noCheck);
  for (let retry = 0; retry < 20 && program !== 'bash'; retry++) { await wait(); ({ program } = await terminal.screen(id)); }
  await wait();
  await terminal.input({ id, program, text, submit: true }, noCheck);
  for (let retry = 0; retry < 20; retry++) {
    if (/1486[^]*1747/.test((await terminal.screen(id)).text)) return;
    await wait();
  }
  assert.fail('Expected output from the isolated shared terminal');
});

// ---- Windows, where psmux takes the place of tmux
const winLine = ({ server = 50, session = '0', pane = 1, pid = 700, chat = '', program = 'pwsh', folder = 'C:\\work\\my project' }) =>
  [server, '@1', '%' + pane, pid, '/dev/pty1', chat, program, folder, session].join('|') + '\r\n';

test('windows: reconnect with psmux, skip an attached session and resume only in a fresh PowerShell after a restart', async () => {
  const bin = "C:\\Program Files\\QuotaBoo\\psmux.exe", folder = 'C:\\work\\my project';
  const chat = 'claude:' + logId, line = `& 'C:\\bin\\claude.cmd' --resume '${logId}'`;
  let server = 50, viewer = 0;
  const calls = [], terminal = terminals({ bin, projects: [], system: 'win32', read: async () => new Map(),
    execute: async (program, args, input) => {
      assert.equal(program, bin);
      assert.deepEqual(args.slice(0, 2), ['-L', 'quotaboo']);
      calls.push([args[2], args.slice(3), input]);
      switch (args[2]) {
        case 'list-panes': return winLine({ server, session: "Sam's PC", program: 'claude' });
        case 'display-message': return viewer + '\r\n';
        case 'new-session': return winLine({ server: 99, pid: 800, session: '1' });
        case 'capture-pane': return 'PS ' + folder + '> ';
        default: return '';
      }
    } });
  const [old] = await terminal.list();
  const reconnect = () => terminal.restore(old.id, folder, chat, () => assert.fail('a live session needs no command'), noCheck);
  assert.equal(terminal.attach((await reconnect()).session), `& '${bin}' -L quotaboo attach-session -t 'Sam''s PC'`);
  viewer = 123;
  assert.equal(await reconnect(), null);
  assert.ok(calls.every(([cmd]) => ['list-panes', 'display-message'].includes(cmd)));
  server++; // the same session name and pane number now mean another session
  const fresh = await terminal.restore(old.id, folder, chat, () => line, noCheck);
  assert.equal(terminal.attach(fresh.session), `& '${bin}' -L quotaboo attach-session -t '1'`);
  assert.equal(calls.find(([cmd]) => cmd === 'new-session')[1].at(-1), folder);
  assert.equal(calls.find(([cmd]) => cmd === 'load-buffer')[2], line);
  assert.equal(calls.find(([cmd]) => cmd === 'set-option')[1].at(-1), chat);
  for (const [cmd, args] of calls.filter(([cmd]) => ['set-option', 'load-buffer', 'paste-buffer', 'send-keys'].includes(cmd)))
    assert.equal(args[args.indexOf('-t') + 1], '1:@1.%1', cmd);
});

test('windows: terminals of several psmux servers have the same numbers and stay apart', async () => {
  const calls = [];
  const out = winLine({}) + winLine({ server: 51, session: 'my work', pid: 800, folder: 'D:\\' }) + 'psmux: something else\r\n';
  const terminal = terminals({ projects: [project], bin: 'psmux', system: 'win32', read: async () => new Map(), runs: () => true,
    execute: async (bin, args, input) => { calls.push({ args: args.slice(2), input }); return args[2] === 'list-panes' ? out : ''; } });
  const [a, b, ...more] = await terminal.list();
  assert.equal(more.length, 0);
  assert.notEqual(a.id, b.id);
  assert.deepEqual([a.target, b.target, a.folder, a.program, a.chat], ['0:@1.%1', 'my work:@1.%1', 'my project', 'pwsh', undefined]);
  await terminal.input({ id: b.id, program: 'pwsh', text: 'dir', submit: true }, noCheck);
  await terminal.close({ id: b.id, program: 'pwsh' }, noCheck);
  const own = calls.filter(c => c.args[0] !== 'list-panes');
  assert.deepEqual(own.map(c => c.args[0]), ['load-buffer', 'paste-buffer', 'send-keys', 'kill-pane']);
  assert.ok(own.every(c => c.args[c.args.indexOf('-t') + 1] === 'my work:@1.%1' && !c.args.includes(';')));
  assert.equal(own[0].input, 'dir');
  await assert.rejects(terminal.input({ id: a.id, program: 'pwsh', text: 'one\ntwo' }, noCheck), /one line at a time/); // PowerShell runs each
  const none = terminals({ projects: [project], bin: null, system: 'win32' });
  assert.equal(none.available, false);
  await assert.rejects(none.open(project, noCheck), /Install psmux/);
});

test('windows: an AI stays the terminal\'s program while it runs its tools, and is looked up only once', async () => {
  let program = 'pwsh', reads = 0, now = new Map([[700, { parent: 1, command: 'pwsh.exe -NoLogo' }]]), running = new Set();
  const terminal = terminals({ projects: [project], bin: 'psmux', system: 'win32', read: async () => { reads++; return now; }, runs: pid => running.has(pid),
    execute: async (bin, args) => (args[2] === 'list-panes' ? winLine({ program }) : args[2] === 'display-message' ? args.at(-1).replace(/#.*/, '') + '1 1 1 80 30 0 0\r\n' : '') });
  const seen = async () => { const [p] = await terminal.list(); return [p.program, p.pids]; };
  assert.deepEqual(await seen(), ['pwsh', undefined]);
  assert.deepEqual([await seen(), reads], [['pwsh', undefined], 1]);
  // Codex from npm: a script that Node runs, and the program itself. Its tools have tools of their own.
  now = new Map([...now, [710, { parent: 700, command: '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\a b\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js"' }],
    [720, { parent: 710, command: 'C:\\x\\codex.exe' }], [730, { parent: 720, command: 'cmd.exe /c claude' }], [740, { parent: 730, command: 'C:\\y\\claude.exe' }]]);
  running = new Set([710, 720, 730, 740]);
  program = 'claude';
  const real = Date.now;
  Date.now = () => real() + 5000;
  try {
    assert.deepEqual([await seen(), reads], [['codex', [710, 720]], 2]);
    for (program of ['git', 'node', 'pwsh']) assert.deepEqual([await seen(), reads], [['codex', [710, 720]], 2]);
    const [{ id }] = await terminal.list();
    assert.equal((await terminal.screen(id)).scroll, 'page'); // the wheel doesn't arrive on every Windows
    now = new Map([[700, now.get(700)]]);
    running.clear();
    assert.deepEqual([await seen(), reads], [['pwsh', undefined], 3]);
  } finally { Date.now = real; }
  // A folder that is only named like an AI is none.
  now = new Map([[700, { parent: 1, command: 'pwsh.exe' }], [710, { parent: 700, command: 'node.exe C:\\work\\codex\\server.js' }], [711, { parent: 710, command: 'node.exe C:\\work\\claude-code\\x.js' }]]);
  const other = terminals({ projects: [project], bin: 'psmux', system: 'win32', read: async () => now, runs: () => true, execute: async () => winLine({ program: 'node' }) });
  assert.deepEqual((await other.list()).map(p => [p.program, p.pids]), [['node', undefined]]);
});

test('windows: a chat is linked to its shared terminal by the AI\'s own number', async () => {
  put(latest, JSON.stringify({ ...reading, sessions: [{ id: logId, tool: 'claude', name: 'New chat', pid: 710, path: project }, { id: logId.replace('f', 'a'), tool: 'claude', name: 'Other', pid: 711, path: project }] }));
  const terminal = terminals({ projects: [project], bin: 'psmux', system: 'win32', runs: () => true, execute: async () => winLine({ session: '4', program: 'git' }),
    read: async () => new Map([[700, { parent: 1, command: 'pwsh.exe' }], [710, { parent: 700, command: 'claude.exe' }]]) });
  const { sessions, terminal: { shared } } = await createRemote({ terminal }).state(true);
  assert.deepEqual([shared[0].target, shared[0].program], ['%4', 'claude']);
  assert.deepEqual(sessions.map(s => s.terminal), [shared[0].id, undefined]);
  assert.doesNotMatch(JSON.stringify(shared), /"pids"|"tty"/);
  put(latest, JSON.stringify(reading));
});

test('windows: every step also works for real, with a tmux that takes only what psmux takes', { skip: !linux || !require('../platform.js').findBin('tmux') }, async t => {
  const { execFile } = require('child_process');
  const bin = require('../platform.js').findBin('tmux'), socket = root + '/psmux-test.sock';
  const asked = new Set();
  const execute = (_, args, input) => new Promise((resolve, reject) => {
    assert.deepEqual(args.slice(0, 2), ['-L', 'quotaboo']);
    const [cmd, ...rest] = args.slice(2);
    asked.add(cmd);
    assert.ok(!rest.includes(';') && cmd !== 'list-clients', args.join(' '));
    const at = rest.indexOf('-t');
    // Its numbers are only clear together with the name of the session.
    if (!['list-panes', 'new-session'].includes(cmd)) assert.match(rest[at + 1], cmd === 'resize-window' || cmd === 'set-option' && !rest.includes('-p') ? /^\d+:@\d+$/ : /^\d+:@\d+\.%\d+$/);
    if (['load-buffer', 'delete-buffer'].includes(cmd)) rest.splice(at, 2); // here a text is there for all
    const child = execFile(bin, ['-S', socket, '-f', '/dev/null', cmd, ...rest], { timeout: 4000, env: { ...process.env, TMUX: '', SHELL: '/bin/bash', PS1: '$ ' } },
      (err, out, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(out.replace(/\n/g, '\r\n'))));
    child.stdin.on('error', () => {}).end(input);
  });
  t.after(() => new Promise(done => execFile(bin, ['-S', socket, 'kill-server'], done)));
  const terminal = terminals({ projects: [root], execute, bin, system: 'win32' });
  assert.deepEqual(await terminal.list(), []);
  const pane = await terminal.open(root, noCheck), other = await terminal.open(root, noCheck);
  const { id } = pane;
  assert.notEqual(id, other.id);
  const until = async f => { for (let i = 0; i < 60; i++) { const now = await f(); if (now) return now; await new Promise(r => setTimeout(r, 100)); } assert.fail('It did not happen: ' + f); };
  await terminal.start(pane, 'echo "$((40+2)) it\'s; here"', `claude:${logId}`);
  await until(async () => /^42 it's; here$/m.test((await terminal.screen(id)).text));
  assert.equal((await terminal.list()).find(p => p.id === id).chat, `claude:${logId}`);
  const { program, fits } = await terminal.screen(id, { cols: 47, rows: 32, opened: true });
  assert.deepEqual([program, fits], ['bash', true]);
  await terminal.input({ id, program, text: 'echo $COLUMNS-$LINES', submit: true }, noCheck);
  await until(async () => /^47-3\d$/m.test((await terminal.screen(id, { cols: 47, rows: 32 })).text));
  assert.deepEqual(await terminal.seenIn([pane.pid]), { session: pane.session, viewers: [] });
  await terminal.close({ id: other.id, program }, noCheck);
  await until(async () => (await terminal.list()).length === 1);
  assert.deepEqual([...asked].sort(), ['capture-pane', 'display-message', 'kill-pane', 'list-panes', 'load-buffer', 'new-session', 'paste-buffer', 'resize-window', 'send-keys', 'set-option']);
});

test('the moment after the last shared terminal has closed is no error', async () => {
  const ends = ['server exited unexpectedly', 'no current target'];
  const fail = stderr => Promise.reject(Object.assign(Error('tmux'), { stderr }));
  for (const text of ends) {
    let left = 2, made = 0;
    const terminal = terminals({ projects: [project], bin: 'tmux', system: 'linux', execute: async (bin, args) => {
      if (args[2] === 'list-panes') return fail(text);
      made++;
      return left-- ? fail(text) : '7878 $1 @2 %3 ' + process.pid + ' /dev/pts/1 - sh\n';
    } });
    assert.deepEqual(await terminal.list(), []);
    assert.equal((await terminal.open(project, noCheck)).program, 'sh');
    assert.equal(made, 3);
  }
  const broken = terminals({ projects: [project], bin: 'tmux', system: 'linux', execute: () => fail('permission denied') });
  await assert.rejects(broken.list(), /can't be read now/);
});

test('a program that changes while the phone reads its terminal is read once more', async () => {
  const mock = stub(), { terminal } = mock;
  const { id } = (await terminal.list())[0];
  const names = ['sh', 'claude', 'claude', 'claude'];
  Object.defineProperty(mock, 'program', { get: () => (names.length > 1 ? names.shift() : names[0]) });
  assert.equal((await terminal.screen(id)).program, 'claude');
  let n = 0;
  Object.defineProperty(mock, 'program', { get: () => 'p' + n++ }); // one that never stays the same
  await assert.rejects(terminal.screen(id), /Another program is running now/);
});

test('a terminal has the phone\'s size while it looks, and the laptop\'s again after that, with its colours', { skip: !linux || !require('../platform.js').findBin('tmux') }, async t => {
  const { execFile } = require('child_process');
  const socket = root + '/size-test.sock';
  const execute = (bin, args, input) => new Promise((resolve, reject) => {
    assert.deepEqual(args.slice(0, 2), ['-L', 'quotaboo']);
    const child = execFile(bin, ['-S', socket, '-f', '/dev/null', ...args.slice(2)], { timeout: 4000, env: { ...process.env, TMUX: '', SHELL: '/bin/sh' } },
      (err, out, stderr) => err ? reject(Object.assign(err, { stderr })) : resolve(out));
    child.stdin.on('error', () => {}).end(input);
  });
  const bin = require('../platform.js').findBin('tmux');
  const terminal = terminals({ projects: [root], execute, bin });
  const ask = (...args) => execute(bin, ['-L', 'quotaboo', ...args]).then(s => s.trim());
  t.after(() => ask('kill-server').catch(() => {}));
  const { id } = await terminal.create(0, noCheck);
  const size = () => ask('display-message', '-p', '#{window_width}x#{window_height}');
  const mode = () => ask('show-options', '-w', 'window-size');
  assert.equal(await size(), '84x30');
  assert.equal((await terminal.screen(id)).fits, false); // an older page says no size
  assert.equal((await terminal.screen(id, { cols: 47, rows: 32 })).fits, false); // nobody opened it yet
  assert.equal((await terminal.screen(id, { cols: 47, rows: 32, opened: true })).fits, true);
  assert.equal(await size(), '47x32');
  assert.equal((await terminal.screen(id, { cols: 90, rows: 40 })).fits, false); // a second phone that only looks
  assert.equal(await size(), '47x32');
  for (const cols of [5, 1000, 'x', undefined, 47.5]) assert.equal((await terminal.screen(id, { cols, rows: 32, opened: true })).fits, false);
  const { program } = await terminal.screen(id);
  await terminal.input({ id, program, text: "printf '\\033[31mred\\033[0m plain\\n'", submit: true }, noCheck);
  const until = async f => { for (let i = 0; i < 90; i++) { if (await f()) return; await new Promise(r => setTimeout(r, 100)); } assert.fail('It did not happen: ' + f); };
  // Programs that have the whole screen are scrolled themselves: with the mouse if they know it, or else with the keys.
  assert.deepEqual([(await terminal.screen(id)).own, await terminal.scroll({ id, program, lines: -5 }, noCheck)], [false, {}]);
  const heard = root + '/heard';
  put(root + '/wheel.py', `import sys,tty,os,termios
before = termios.tcgetattr(0)
tty.setraw(0)
sys.stdout.write('\\x1b[?1049h' + ('\\x1b[?1000h\\x1b[?1006h' if sys.argv[1] == 'mouse' else '') + 'READY-' + sys.argv[1]); sys.stdout.flush()
while True:
  b = os.read(0, 999)
  if b == b'q': break
  open('${heard}', 'ab').write(b)
sys.stdout.write('\\x1b[?1000l\\x1b[?1006l\\x1b[?1049l'); sys.stdout.flush()
termios.tcsetattr(0, termios.TCSANOW, before)
`);
  for (const [kind, up, down] of [['mouse', '\x1b[<64;24;16M'.repeat(2), '\x1b[<65;24;16M'], ['keys', '\x1b[A'.repeat(4), '\x1b[B'.repeat(2)]]) {
    await terminal.input({ id, program, text: 'python3 ' + root + '/wheel.py ' + kind, submit: true }, noCheck);
    let now;
    await until(async () => { now = await terminal.screen(id, { cols: 47, rows: 32, opened: true }); return now.own && now.text.includes('READY-' + kind); });
    await terminal.scroll({ id, program: now.program, lines: -4 }, noCheck);
    await terminal.scroll({ id, program: now.program, lines: 2 }, noCheck);
    await until(async () => require('fs').existsSync(heard) && require('fs').readFileSync(heard, 'latin1').length >= (up + down).length);
    assert.equal(require('fs').readFileSync(heard, 'latin1'), up + down);
    require('fs').rmSync(heard);
    for (const lines of [0, 1.5, 999, '3', undefined]) await assert.rejects(terminal.scroll({ id, program: now.program, lines }, noCheck), /scrolled/);
    await assert.rejects(terminal.scroll({ id, program: 'other', lines: 1 }, noCheck), /Another program/);
    await terminal.input({ id, program: now.program, text: 'q' }, noCheck);
    await until(async () => { const s = await terminal.screen(id); return !s.own && s.program === program; });
  }
  await terminal.input({ id, program, text: "printf '\\033[31mred\\033[0m plain\\n'", submit: true }, noCheck);
  await until(async () => /\x1b\[31mred\x1b\[(39|0)?m plain/.test((await terminal.screen(id)).text));
  assert.equal(await mode(), 'window-size manual');
  await until(async () => await mode() === ''); // the phone looked away
});

test('an AI that is off on the computer is off on the phone, and the phone can change it', async () => {
  const use = n => ({ today: { input: n }, d7: { input: n }, d30: { input: n } });
  const boat = root + '/boat';
  put(latest, JSON.stringify({ ...reading, tools: { claude: { name: 'Claude', own: 'Claude', ...use(5) }, grok: { name: 'Grok', own: 'Grok', ...use(7) }, codex: { name: 'Codex', own: 'Codex', installed: false } },
    folders: [{ name: 'boat', path: boat, tools: ['claude', 'grok'], ...use(12), by: { claude: use(5), grok: use(7) } }, { name: 'shed', path: root, tools: ['grok'], ...use(7), by: { grok: use(7) } }],
    sessions: [{ id: logId, tool: 'claude', name: 'One' }, { id: 'b', tool: 'grok', name: 'Two' }], storage: { tools: { claude: { total: 1 }, grok: { total: 2 } } },
    tips: ['claude', 'grok'].map(tool => ({ id: `effort-${tool}`, tool, save: null, title: 'Lower effort', text: 'Less.', action: 'effort' })) }));
  put(config, '{"showGrok":false,"showSpend":true}');
  const r = createRemote({ terminal: stub().terminal });
  const off = await r.state(false);
  assert.deepEqual(off.ais, [{ id: 'claude', name: 'Claude', on: true }, { id: 'grok', name: 'Grok', on: false }]);
  assert.deepEqual([off.tools.map(t => t.id), off.sessions.map(s => s.name), off.storage.map(s => s.id)], [['claude'], ['One'], ['claude']]);
  assert.deepEqual(off.folders.map(f => [f.name, f.tools, f.today]), [['boat', ['claude'], 5]]);
  assert.deepEqual(off.tips, [{ tool: 'claude', title: 'Lower effort', text: 'Less.', save: null }]); // with its AI, because two can have the same tip
  put(config, '{"coach":false,"showGrok":false,"showSpend":true}');
  assert.deepEqual((await r.state(false)).tips, []);
  put(config, '{"showGrok":false,"showSpend":true}');
  await r.action('show', { id: 'grok', on: true }, noCheck);
  assert.deepEqual((await r.state(false)).tools.map(t => t.id), ['claude', 'grok']);
  assert.deepEqual(JSON.parse(require('fs').readFileSync(config, 'utf8')), { showGrok: true, showSpend: true });
  for (const bad of [{ id: 'privacy', on: false }, { id: '__proto__', on: true }, { id: 'claude', on: 'x' }]) await assert.rejects(r.action('show', bad, noCheck), /Choose an AI/);
  put(config, '{}');
  put(latest, JSON.stringify(reading));
});

test('a phone closes only the terminal and program it shows', async () => {
  const mock = stub();
  const r = createRemote({ terminal: mock.terminal });
  const [{ id }] = await mock.terminal.list();
  await assert.rejects(r.action('close', { id, program: 'bash' }, noCheck), /Another program/);
  await assert.rejects(r.action('close', { id: '%3', program: 'claude' }, noCheck), /closed/);
  assert.ok(!mock.calls.some(c => c.args.includes('kill-pane')));
  await r.action('close', { id, program: 'claude' }, noCheck);
  assert.deepEqual(mock.calls.at(-1).args.slice(2), ['kill-pane', '-t', '%3']);
});

test('a chat that was opened in a shared terminal is found there again, until its AI ends', { skip: !linux }, async () => {
  const mock = stub();
  put(latest, JSON.stringify({ ...reading, sessions: [{ id: logId, tool: 'codex', name: 'Boat', path: project, host: 1 }] }));
  const r = createRemote({ terminal: mock.terminal });
  mock.program = 'codex';
  const go = async () => { const [s] = (await r.state(true)).sessions; return [Boolean(s.terminal), s.go]; };
  assert.deepEqual(await go(), [false, 'copy']); // a side panel has it
  mock.chat = 'codex:' + logId;
  assert.deepEqual(await go(), [true, undefined]);
  assert.equal((await r.action('continue', { tool: 'codex', id: logId }, noCheck)).id, (await mock.terminal.list())[0].id);
  mock.program = 'bash';
  assert.deepEqual(await go(), [false, 'copy']);
  await assert.rejects(r.action('continue', { tool: 'codex', id: 'other-chat-id' }, noCheck), /Choose an open chat/);
  put(latest, JSON.stringify(reading));
});

test('a chat moves from its own terminal to a shared one, and says so in the old one', { skip: !linux || !require('../platform.js').findBin('tmux') }, async t => {
  const fs = require('fs');
  const { execFile } = require('child_process');
  const { continueHere, way } = require('../continue-here.js');
  const { alive } = require('../platform.js');
  const tmux = socket => (bin, args, input) => new Promise((resolve, reject) => {
    const child = execFile(bin, ['-S', root + '/' + socket, '-f', '/dev/null', ...args.slice(2)], { timeout: 4000, env: { ...process.env, TMUX: '', SHELL: '/bin/sh' } },
      (err, out, stderr) => err ? reject(Object.assign(err, { stderr })) : resolve(out));
    child.stdin.on('error', () => {}).end(input);
  });
  const bin = require('../platform.js').findBin('tmux');
  const until = async look => { for (let n = 0; n < 60; n++) { const r = await look(); if (r) return r; await new Promise(ok => setTimeout(ok, 100)); } assert.fail('Waited too long'); };
  const fake = root + '/bin/claude';
  put(fake, '#!/bin/sh\necho "chat $*"\nwhile :; do sleep 0.1; done\n');
  fs.chmodSync(fake, 0o755);
  const own = terminals({ projects: [root], execute: tmux('old.sock'), bin }), shared = terminals({ projects: [root], execute: tmux('new.sock'), bin });
  t.after(() => Promise.all([own, shared].map((_, i) => tmux(['old.sock', 'new.sock'][i])(bin, ['-L', 'quotaboo', 'kill-server']).catch(() => {}))));

  const old = await own.open(root, noCheck);
  await own.start(old, `'${fake}' --resume ${logId}`, '');
  const pid = await until(async () => Number((fs.readFileSync(`/proc/${old.pid}/task/${old.pid}/children`, 'utf8').trim().split(' ').find(p => p && /^claude/.test(fs.readFileSync(`/proc/${p}/comm`, 'utf8'))))));
  const s = { tool: 'claude', id: logId, path: root, pid };
  assert.equal(way(s), 'move');
  assert.equal(way({ tool: 'claude', pid: 1 }), 'copy');
  assert.equal(way({ tool: 'antigravity', pid: 1 }), undefined);
  const note = status => put(`${root}/claude/sessions/${pid}.json`, JSON.stringify({ pid, sessionId: logId, status }));
  const move = more => continueHere({ s, open: true, bin: fake, terminal: shared, check: noCheck, ask: async () => false, ...more });

  // It stays where it is while it works, when another chat is open there, or when the phone was removed meanwhile.
  note('busy');
  await assert.rejects(move(), /working now/);
  note('idle');
  await assert.rejects(move({ s: { ...s, id: 'another-chat' } }), /Another chat/);
  let asked = 0;
  await assert.rejects(move({ check: () => { if (++asked === 2) throw Error('removed'); } }), /removed/);
  assert.ok(alive(pid));
  assert.equal((await shared.list()).length, 0);

  const requests = [];
  const { id } = await move({ ask: async r => { requests.push(r); return false; } });
  assert.ok(!alive(pid));
  const [pane] = await shared.list();
  assert.equal(pane.id, id);
  assert.equal(pane.chat, 'claude:' + logId);
  assert.ok(requests[0].pids.includes(old.pid) && requests[0].attach === pane.session);
  await until(async () => (await shared.screen(id)).text.includes(`chat --resume ${logId}`));
  await until(async () => (await own.screen(old.id)).text.replace(/\n/g, '').includes(`tmux -L quotaboo attach-session -t '$${pane.session}'`));
  fs.rmSync(`${root}/claude/sessions/${pid}.json`);

  // One that is closed just opens, and one in a side panel becomes a copy.
  const again = await move({ open: false });
  await until(async () => (await shared.screen(again.id)).text.includes('chat --resume'));
  const copy = await move({ s: { ...s, pid: 1 } });
  await until(async () => (await shared.screen(copy.id)).text.replace(/\n/g, '').includes('--fork-session'));
  assert.equal((await shared.list()).find(p => p.id === copy.id).chat, undefined);
});

test('old chats are closed with their terminals, and only when nothing else is in the way', { skip: !linux || !require('../platform.js').findBin('tmux') }, async t => {
  const fs = require('fs');
  const { execFile } = require('child_process');
  const { closeChats } = require('../close-chats.js');
  const { alive } = require('../platform.js');
  const tmux = (bin, args, input) => new Promise((resolve, reject) => {
    const child = execFile(bin, ['-S', root + '/close.sock', '-f', '/dev/null', ...args.slice(2)], { timeout: 4000, env: { ...process.env, TMUX: '', SHELL: '/bin/sh' } },
      (err, out, stderr) => err ? reject(Object.assign(err, { stderr })) : resolve(out));
    child.stdin.on('error', () => {}).end(input);
  });
  const bin = require('../platform.js').findBin('tmux');
  const until = async look => { for (let n = 0; n < 80; n++) { const r = await look(); if (r) return r; await new Promise(ok => setTimeout(ok, 50)); } return assert.fail('Waited too long'); };
  const fake = root + '/bin/claude';
  put(fake, '#!/bin/sh\nwhile :; do sleep 0.1; done\n');
  fs.chmodSync(fake, 0o755);
  const shared = terminals({ projects: [root], execute: tmux, bin });
  t.after(() => tmux(bin, ['-L', 'quotaboo', 'kill-server']).catch(() => {}));
  const children = pid => fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(' ').filter(Boolean);
  const ids = [1, 2, 3, 4].map(n => `${String(n).repeat(8)}-7d11-4c3e-9b7a-5a1d3c9e2b10`);
  const note = (s, more) => put(`${root}/claude/sessions/${s.pid}.json`, JSON.stringify({ pid: s.pid, sessionId: s.id, status: 'idle', ...more }));
  const log = (s, age) => { const f = `${root}/claude/projects/p/${s.id}.jsonl`; put(f, '{}\n'); const at = new Date(Date.now() - age); fs.utimesSync(f, at, at); };
  // before: a program that the same terminal already runs.
  const open = async (id, before = '') => {
    const pane = await shared.open(root, noCheck);
    await shared.start(pane, `${before}'${fake}'`, '');
    const pid = await until(() => Number(children(pane.pid).find(p => /^claude/.test(fs.readFileSync(`/proc/${p}/comm`, 'utf8')))));
    const s = { tool: 'claude', id, path: root, pid, inTerminal: true, name: id, last: 1 };
    note(s); log(s, 3600e3);
    return { s, pane };
  };
  const asked = [];
  const shut = (chats, more) => closeChats(chats, { sessions: chats, at: Date.now(), terminal: shared, ask: async r => { asked.push(r); return false; }, ...more });
  const why = r => r.open.map(o => o.why);

  const one = await open(ids[0]), two = await open(ids[1], 'sleep 60 & ');
  // Anything that says that it may be in use keeps it open.
  for (const change of [() => note(one.s, { status: 'busy' }), () => note(one.s, { status: 'waiting' }), () => log(one.s, 0)]) {
    change();
    assert.deepEqual(why(await shut([one.s])), ['It was used just now.']);
    note(one.s); log(one.s, 3600e3);
  }
  note(one.s, { sessionId: ids[3] });
  assert.match(why(await shut([one.s]))[0], /Another chat is open/);
  note(one.s);
  assert.match(why(await shut([{ ...one.s, inTerminal: false }]))[0], /can't tell which terminal/);
  let checks = 0;
  await assert.rejects(shut([one.s, two.s], { check: () => { if (++checks > 1) throw Object.assign(Error('removed'), { public: true }); } }), /removed/);
  assert.deepEqual([alive(one.s.pid), alive(two.s.pid), asked.length, (await shared.list()).length], [true, true, 0, 2]);

  // The first goes with its terminal. In the second, something else runs too, so only the chat ends.
  const done = await shut([one.s, two.s]);
  assert.deepEqual([done.closed.map(s => s.id), done.open], [ids.slice(0, 2), []]);
  await until(() => !alive(one.s.pid) && !alive(two.s.pid));
  assert.deepEqual((await shared.list()).map(p => p.id), [two.pane.id]);
  assert.equal(children(two.pane.pid).length, 1);
  await until(async () => /closed with QuotaBoo/.test((await shared.screen(two.pane.id)).text.replace(/\n/g, ' ')));

  // A window that shows a shared terminal is asked to close that one as well, once its viewer has ended.
  const three = await open(ids[2]);
  const viewer = require('child_process').spawn('script', ['-qfc', `TMUX= '${bin}' -S '${root}/close.sock' attach-session -t '$${three.pane.session}'; exec sleep 60`, '/dev/null'], { detached: true, stdio: 'ignore', env: { ...process.env, TERM: 'xterm' } });
  t.after(() => { try { process.kill(-viewer.pid); } catch { /* ended */ } });
  const [client] = await until(async () => { const v = await shared.viewers(three.pane); return v.length && v; });
  await shut([three.s]);
  assert.ok(!alive(three.s.pid) && !alive(client));
  assert.equal(asked.length, 1);
  assert.equal(asked[0].close, 0);
  assert.ok(asked[0].pids.length && !asked[0].pids.includes(client) && !asked[0].pids.includes(viewer.pid)); // only what is in that terminal

  // In a terminal that isn't shared, the window that has it is asked. When none has, the chat ends by itself.
  const own = terminals({ projects: [root], execute: async () => '', bin });
  const four = await open(ids[3]);
  asked.length = 0;
  const line = { pids: [four.s.pid, four.pane.pid], close: four.s.pid };
  assert.equal((await shut([four.s], { terminal: own, ask: async r => { asked.push(r); return true; } })).closed.length, 1);
  assert.deepEqual([asked, alive(four.s.pid)], [[line], true]); // that window does the rest
  assert.equal((await shut([four.s], { terminal: own })).closed.length, 1);
  assert.ok(!alive(four.s.pid) && alive(four.pane.pid));
});

test('a phone closes or keeps only the old chats that are suggested to it', { skip: !linux }, async t => {
  const child = require('child_process').spawn('script', ['-qfc', 'exec sleep 60', '/dev/null'], { detached: true, stdio: 'ignore' });
  t.after(() => { try { process.kill(-child.pid); } catch { /* ended */ } });
  const at = new Date(Date.now() - 20e3).toISOString();
  const chat = (id, more) => ({ id, tool: 'claude', name: id, path: project, last: 5, ...more });
  const write = when => put(latest, JSON.stringify({ ...reading, generatedAt: when, sessions: [chat('old-chat-1', { old: {} }), chat('old-chat-2', { old: { to: 'codex', command: true, secret: 1 } }), chat('new-chat-1')] }));
  write(at);
  const r = createRemote({ terminal: stub().terminal });
  const old = async control => (await r.state(control)).sessions.map(s => s.old);
  assert.deepEqual(await old(true), [{}, { to: 'codex', command: true }, undefined]);
  assert.deepEqual(await old(false), [undefined, undefined, undefined]);
  const ask = (what, ...ids) => r.action('tidy', { do: what, chats: ids.map(id => ({ tool: 'claude', id })) }, noCheck);
  for (const body of [{}, { do: 'close' }, { do: 'close', chats: [] }, { do: 'end', chats: [{}] }]) await assert.rejects(r.action('tidy', body, noCheck), /Choose the chats/);
  assert.deepEqual(await ask('close', 'new-chat-1', 'other'), { closed: 0, open: 0, why: undefined });
  assert.deepEqual(await ask('close', 'old-chat-1'), { closed: 0, open: 1, why: "QuotaBoo can't tell which terminal it is in." }); // it has no program any more
  await ask('keep', 'old-chat-1', 'new-chat-1');
  assert.deepEqual(Object.keys(require('../journal.js').staying()), ['claude:old-chat-1']);
  assert.deepEqual((await old(true)).filter(Boolean).length, 1); // at once
  write(new Date(Date.now() + 1000).toISOString());
  assert.deepEqual((await old(true)).filter(Boolean).length, 2); // the next reading decides again
  put(latest, JSON.stringify(reading));
});

test('a file from the phone gets a safe name of its own, for its owner only, and goes after 30 days', async () => {
  const fs = require('node:fs'), inbox = (root + '/data/from-phone').replace(/\\/g, '/');
  const own = createRemote({ terminal: stub().terminal });
  // Windows writes a place with other strokes, and so in quotes.
  const remote = { receive: async (...file) => (await own.receive(...file)).replace(/^(["'])(.*)\1$/, '$2').replace(/\\/g, '/') };
  const place = await remote.receive('../../.ssh/My photo (1).PNG', Buffer.from('one'));
  assert.equal(place, inbox + '/My-photo-1.PNG');
  assert.equal(fs.readFileSync(place, 'utf8'), 'one');
  assert.equal(await remote.receive('My photo (1).PNG', Buffer.from('two')), inbox + '/My-photo-1-2.PNG');
  assert.equal(fs.readFileSync(place, 'utf8'), 'one');
  for (const [name, safe] of [['', 'file'], ['.bashrc', 'file.bashrc'], ['a\n$(id);b.txt', 'a-id-b.txt'], ['Bär.jpg', 'Bär.jpg'], ['..', 'file']])
    assert.equal(await remote.receive(name, Buffer.from('x')), inbox + '/' + safe + (name === '..' ? '-2' : ''));
  if (linux) {
    assert.equal(fs.statSync(inbox).mode & 0o777, 0o700);
    assert.equal(fs.statSync(place).mode & 0o777, 0o600);
  }
  const old = Date.now() / 1000 - 31 * 86400;
  fs.utimesSync(place, old, old);
  await remote.receive('new.txt', Buffer.from('x'));
  assert.ok(!fs.existsSync(place) && fs.existsSync(inbox + '/My-photo-1-2.PNG'));
  await assert.rejects(createRemote({ terminal: { available: false } }).receive('a', Buffer.from('x')), /Install tmux/);
});

test('voice gets the answer without commands, and hears of errors, stops and background tasks', () => {
  const { readChat } = require('../handoff.js'), fs = require('fs');
  const file = root + '/voice.jsonl', at = new Date().toISOString();
  const read = (tool, all) => { put(file, lines(all)); const c = readChat(tool, file); return [c.turns.at(-1).reply, c.complete, c.failed, c.tasks.size]; };
  const said = (id, text, more) => ({ type: 'assistant', message: { id, stop_reason: 'end_turn', content: [{ type: 'text', text }], ...more } });
  const news = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>';
  const run = [
    { type: 'user', message: { content: 'Run the tests' } },
    said('one', '', { stop_reason: 'tool_use', content: [{ type: 'text', text: 'Next I’ll run them.' }, { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] }),
    { type: 'user', timestamp: at, toolUseResult: { stdout: '', backgroundTaskId: 'b1' }, message: { content: [{ type: 'tool_result', content: 'Command running in background with ID: b1' }] } },
  ];
  assert.deepEqual(read('claude', run), ['Next I’ll run them.', false, undefined, 1]);
  run.push(said('two', 'They are running.'));
  assert.deepEqual(read('claude', run), ['They are running.', true, undefined, 1]);
  const during = { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: news } };
  assert.equal(read('claude', [...run, during])[3], 0);
  run.push({ type: 'user', origin: { kind: 'task-notification' }, message: { content: news } });
  assert.deepEqual(read('claude', run), ['They are running.', false, undefined, 0]); // Claude answers this next
  const limit = said('three', 'You’ve hit your 5-hour limit', { model: '<synthetic>', stop_reason: 'stop_sequence' });
  assert.equal(read('claude', [...run, { ...limit, isApiErrorMessage: true, error: 'rate_limit' }])[2], 'You’ve hit your 5-hour limit');
  assert.equal(read('claude', [...run, { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }])[2], '');
  assert.deepEqual(read('claude', [...run, { ...limit, isApiErrorMessage: true }, said('four', 'All passed.')]), ['All passed.', true, undefined, 0]);

  const event = payload => ({ type: 'event_msg', payload });
  const item = (type, text, more) => event({ type: 'item_completed', item: { type, content: [{ type: 'text', text }], ...more } });
  const codex = [item('UserMessage', 'Run the tests'), item('AgentMessage', 'Let me look.', { phase: 'commentary' }), item('CommandExecution', 'npm test')];
  assert.deepEqual(read('codex', codex), ['Let me look.', false, undefined, 0]);
  assert.equal(read('codex', [...codex, event({ type: 'task_complete', last_agent_message: null, error: { message: 'No network' } })])[2], 'No network');
  assert.equal(read('codex', [...codex, event({ type: 'turn_aborted', reason: 'interrupted' })])[2], '');
  assert.equal(read('codex', [...codex, event({ type: 'turn_aborted' }), item('UserMessage', 'Again')])[2], undefined);
  assert.deepEqual(read('codex', [item('UserMessage', 'Hi'), item('AgentMessage', 'Hello.'), event({ type: 'task_complete', last_agent_message: 'Hello.' })]).slice(0, 3), ['Hello.', true, undefined]); // older versions

  const step = (type, more) => ({ type, status: 'DONE', ...more });
  const agy = [step('USER_INPUT', { content: '<USER_REQUEST>\nRun the tests\n</USER_REQUEST>' }), step('PLANNER_RESPONSE', { content: 'Let me look.', tool_calls: [{ name: 'run_command', args: {} }] })];
  assert.deepEqual(read('antigravity', agy).slice(0, 3), ['Let me look.', false, undefined]);
  assert.deepEqual(read('antigravity', [...agy, step('GENERIC', { content: 'ok' }), step('PLANNER_RESPONSE', { content: 'All passed.' })]).slice(0, 3), ['All passed.', true, undefined]);
  assert.equal(read('antigravity', [...agy, step('ERROR_MESSAGE', { content: 'No network' })])[2], 'No network');

  // Grok's events are in a file of their own.
  const grok = (all, events, late = 0) => {
    const f = root + '/grok-chat/chat_history.jsonl';
    put(f, lines(all));
    put(root + '/grok-chat/events.jsonl', lines(events.map(([type, outcome], i) => ({ ts: new Date(Date.now() - 60e3 + i).toISOString(), type, outcome }))));
    fs.utimesSync(f, new Date(Date.now() - 60e3 + late), new Date(Date.now() - 60e3 + late));
    const c = readChat('grok', f);
    return [c.turns.at(-1).reply, c.complete, c.failed];
  };
  const asked = { type: 'user', content: '<user_query>Run the tests</user_query>' }, looks = { type: 'assistant', content: 'Let me look.' }, passed = { type: 'assistant', content: 'All passed.' };
  const begun = ['turn_started'], other = ['yolo_toggled'];
  assert.deepEqual(grok([asked, looks], [begun, other]), ['Let me look.', false, undefined]);
  assert.deepEqual(grok([asked, looks, passed], [begun, ['turn_ended', 'completed'], other]), ['All passed.', true, undefined]);
  assert.deepEqual(grok([asked, looks], [begun, ['turn_ended', 'cancelled']]), ['Let me look.', undefined, '']);
  assert.match(grok([asked, looks], [begun, ['turn_ended', 'error']])[2], /terminal/);
  // The next question is there, but its turn has no event yet.
  for (const outcome of ['completed', 'cancelled']) assert.deepEqual(grok([asked, passed, asked], [begun, ['turn_ended', outcome]], 30e3), ['', undefined, undefined]);
  const now = [{ role: 'user', message: { content: [{ type: 'text', text: '<user_query>Run the tests</user_query>' }] } }, { role: 'assistant', message: { content: [{ type: 'text', text: 'All passed.' }] } }];
  assert.deepEqual(read('grok', now).slice(0, 3), ['All passed.', undefined, undefined]);
  assert.deepEqual(read('grok', [...now, { type: 'turn_ended', status: 'completed' }]).slice(0, 3), ['All passed.', true, undefined]);
  assert.equal(read('grok', [...now, { type: 'turn_ended', status: 'aborted' }])[2], '');
});

test('voice reads only the latest turn and sends to its linked AI, never a pending question or another chat', async () => {
  put(config, '{}');
  put(latest, JSON.stringify(reading));
  const mock = stub();
  mock.chat = 'claude:' + logId;
  const r = createRemote({ terminal: mock.terminal });
  const id = (await r.state(true)).terminal.shared[0].id;
  const voice = { tool: 'claude', id: logId };
  const path = root + '/claude/projects/project/' + logId + '.jsonl';
  const previous = [
    { type: 'user', message: { content: 'Again' } },
    { type: 'assistant', message: { id: 'one', content: [{ type: 'text', text: 'Old' }] } },
    { type: 'user', message: { content: 'Again' } },
    { type: 'assistant', message: { id: 'two', stop_reason: 'tool_use', content: [{ type: 'text', text: 'Checking' }] } },
  ];
  put(path, lines(previous));
  const last = () => r.action('chat', { ...voice, voice: true }, noCheck);
  assert.deepEqual(await last(), { count: 2, turns: [{ ask: 'Again', reply: 'Checking' }], complete: false });
  put(path, lines([...previous, { type: 'assistant', message: { id: 'three', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Ready' }] } }]));
  assert.deepEqual(await last(), { count: 2, turns: [{ ask: 'Again', reply: 'Ready' }], complete: true });
  const task = (backgroundTaskId, ago) => ({ type: 'user', timestamp: new Date(Date.now() - ago).toISOString(), toolUseResult: { backgroundTaskId }, message: { content: [{ type: 'tool_result' }] } });
  put(path, lines([...previous, task('server', 2 * 36e5), task('tests', 60e3), { type: 'assistant', isApiErrorMessage: true, message: { id: 'three', content: [{ type: 'text', text: 'x'.repeat(900) }] } }]));
  const { background, failed } = await last(); // the server from two hours ago doesn't count
  assert.equal(background, 1);
  assert.ok(failed.length < 350);
  const send = who => r.action('input', { id, text: 'Again', program: 'claude', submit: true, voice: who }, noCheck);
  await assert.rejects(send({ ...voice, id: 'other' }), /Check the chat/);
  assert.equal((await send(voice)).sent, true);
  put(latest, JSON.stringify({ ...reading, sessions: [{ ...reading.sessions[0], waiting: Date.now() }] }));
  await assert.rejects(send(voice), /Check the chat/);
  assert.equal(mock.calls.filter(c => c.input === 'Again').length, 1);
  put(latest, JSON.stringify(reading));
});

test('phone accounts select a specific account and do not send its folder or executable in account state', async () => {
  const home = project + '-work';
  const fixture = { ...reading, tools: {
    claude: { ...reading.tools.claude, own: 'Claude', bin: '/test/claude' },
    'claude-2': { ...reading.tools.claude, own: 'Claude-2', name: 'Claude · Work', bin: '/test/claude' },
  } };
  put(config, JSON.stringify({ accounts: [{ key: 'claude-2', name: 'Work', home }] }));
  put(latest, JSON.stringify(fixture));
  const calls = [];
  const remote = createRemote({ projects: [project], terminal: {
    available: true, list: async () => [],
    open: async (folder, verify) => { verify(); assert.equal(folder, project); return { id: 'test' }; },
    start: async (pane, cmd, marker, verify) => { verify(); calls.push([cmd, marker]); },
  } });
  const state = await remote.state(true);
  assert.equal(state.accounts.find(a => a.id === 'claude-2').canStart, true);
  assert.ok(!JSON.stringify(state.accounts).includes(home));
  assert.equal((await remote.state(false)).accounts, undefined);
  await remote.action('account', { do: 'setting', key: 'accountDefaults', value: ['claude-2'] }, noCheck);
  assert.equal((await remote.state(true)).accounts.find(a => a.id === 'claude-2').preferred, true);
  await assert.rejects(remote.action('account', { do: 'setting', key: 'privacy', value: false }, noCheck));
  assert.deepEqual(await remote.action('create', { project: 0, tool: 'claude-2' }, noCheck), { id: 'test' });
  assert.match(calls[0][0], /CLAUDE_CONFIG_DIR.*project-work/);
  assert.equal(calls[0][1], 'claude-2:');
  put(config, '{}');
  put(latest, JSON.stringify(reading));
});

test('phone search applies the account before the result limit', async () => {
  const fs = require('node:fs');
  const folder = root + '/search-work';
  const time = new Date().toISOString();
  put(config, JSON.stringify({ accounts: [{ key: 'claude-2', name: 'Work', home: folder }] }));
  put(latest, JSON.stringify({ ...reading, tools: {
    claude: { ...reading.tools.claude, own: 'Claude' },
    'claude-2': { ...reading.tools.claude, own: 'Claude-2', name: 'Claude · Work' },
  } }));
  for (let i = 0; i < 36; i++) {
    const id = i.toString(16).padStart(8, '0') + '-1111-4111-8111-111111111111';
    const file = (i ? root + '/claude' : folder) + '/projects/search/' + id + '.jsonl';
    put(file, lines([
      { type: 'user', timestamp: time, cwd: project, message: { role: 'user', content: 'Unique marigold example' } },
      { type: 'assistant', timestamp: time, cwd: project, message: { role: 'assistant', content: [{ type: 'text', text: 'Unique marigold result' }] } },
    ]));
    if (!i) fs.utimesSync(file, new Date('2026-01-01'), new Date('2026-01-01'));
  }
  const remote = createRemote({ terminal: { list: async () => [] } });
  const all = await remote.action('search', { query: 'marigold' }, noCheck);
  assert.ok(all.items.length === 35 && all.items.every(c => c.tool !== 'claude-2'));
  const one = await remote.action('search', { query: 'marigold', tool: 'claude-2' }, noCheck);
  assert.deepEqual(one.items.map(c => c.tool), ['claude-2']);
  put(config, '{}');
  put(latest, JSON.stringify(reading));
});
