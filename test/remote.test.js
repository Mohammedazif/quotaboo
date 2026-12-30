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
  mock.terminal = terminals({ projects: [project], bin: 'tmux',
    execute: async (bin, args, input) => {
      if (bin !== 'tmux') return ' pts/1 S+ excluded\n pts/3 S+ bash\n';
      assert.deepEqual(args.slice(0, 2), ['-L', 'quotaboo']);
      calls.push({ args, input });
      const cmd = args[2];
      if (cmd === 'list-panes' || cmd === 'new-session') return '7878 $1 @2 %3 ' + mock.pid + ' /dev/pts/1 ' + mock.program + '\n';
      if (cmd === 'capture-pane') return 'Run npm test?\n\n';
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
    assert.deepEqual(control.terminal.local, [{ tty: 'pts/3', program: 'bash' }]);
  }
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
  for (const invalid of [{ key: 'Enter;exit' }, { text: 'a\nb' }, { text: 'foo', key: 'Enter' }])
    await assert.rejects(terminal.input({ id, program: 'claude', ...invalid }, noCheck));
  await assert.rejects(terminal.create('../', noCheck));
  mock.program = 'bash';
  await assert.rejects(terminal.input({ id, program: 'claude', text }, noCheck), /foreground/);
  mock.pid++;
  await assert.rejects(terminal.screen(id), /closed/);
  await assert.rejects(terminal.screen('%3'), /closed/);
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
    // The test never connects to the laptop's live server, even if it is running.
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
  const { program } = await terminal.screen(id);
  await terminal.input({ id, program, text: 'echo $((647+839))', submit: true }, noCheck);
  for (let retry = 0; retry < 20; retry++) {
    if ((await terminal.screen(id)).text.includes('1486')) return;
    await wait();
  }
  assert.fail('Expected output from the isolated shared terminal');
});
