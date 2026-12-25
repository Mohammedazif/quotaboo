'use strict';
// Both layouts of Grok's files: 1.x in sessions/, and 2.x in agent-host/. The samples follow what was reported for 2.0.7 to 2.0.25.
const { SOURCE, root, linux, put, lines, readJson, envOf, collectIn } = require('./helpers.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { parseUsage } = require('../grok.js');

const now = Date.now();
const MIN = 60e3;
const ago = ms => new Date(now - ms).toISOString().replace('Z', '000+00:00'); // six digits and an offset, like the real ones
const use = (input, cached, output) => ({ inputTokens: input, outputTokens: output, cachedReadTokens: cached, cacheCreationTokens: 0, reasoningTokens: 5, totalTokens: input + output, modelCalls: 2 });
const turn = (n, ms, input, cached, output, model = 'grok-4.7') => ({ turnNumber: n, endedAt: ago(ms), turnId: `t${n}`, ...use(input, cached, output), turnCount: 1, primaryModelId: model, modelUsage: { [model]: use(input, cached, output) } });
const ID = n => `0000000${n}-0000-4000-8000-000000000001`;
const host = (dir, id, { title = 'Paint the boat', cwd = path.join(dir, 'boat'), turns } = {}) => {
  fs.mkdirSync(path.join(dir, 'boat'), { recursive: true });
  put(`${dir}/grok/agent-host/sessions/${id}/meta.json`, JSON.stringify({ schemaVersion: 1, sessionId: id, origin: 'cli', createdAtMs: now - 9e6, updatedAtMs: now, title, isArchived: false, workspacePaths: cwd ? [cwd] : [] }));
  if (turns) put(`${dir}/grok/agent-host/sessions/${id}/usage.json`, JSON.stringify({ sessionId: id, updatedAt: ago(0), session: {}, turns }));
};
const said = (role, ...content) => ({ role, message: { content: content.map(c => (typeof c === 'string' ? { type: 'text', text: c } : c)) } });
const transcript = (dir, id, rows, ms = 0) => { const f = `${dir}/grok/agent-host/projects/boat/agent-transcripts/${id}/${id}.jsonl`; put(f, lines(rows)); fs.utimesSync(f, new Date(now - ms), new Date(now - ms)); return f; };
const usage = more => JSON.stringify({ status: 'ok', plan: 'Premium', period: 'weekly', usedPercent: 47.3, resetsAt: new Date(now + 3 * 864e5).toISOString(), payAsYouGo: { mode: 'unlimited', usedCents: 0 }, partialFailure: null, ...more });
const quiet = { tried: now }; // the command isn't asked
const read = (dir, limits = quiet) => { put(`${dir}/data/grok-limits.json`, JSON.stringify(limits)); return collectIn(dir, { now }); };
const inDir = (dir, code) => JSON.parse(execFileSync(process.execPath, ['-e', code], { cwd: SOURCE, env: envOf(dir), encoding: 'utf8' }));

test('grok 2: tokens, model and folder come from its new place, and empty turns do not count', () => {
  const dir = path.join(root, 'new');
  host(dir, ID(1), { turns: [turn(1, 50 * MIN, 1000, 800, 20), { turnNumber: 2, endedAt: ago(45 * MIN), turnId: 't2', ...use(0, 0, 0), modelUsage: {} }, turn(3, 40 * MIN, 500, 400, 10, 'grok-4.7-low-fast')] });
  const r = read(dir);
  assert.deepStrictEqual(r.tools.grok.all, { input: 300, cached: 1200, output: 30 });
  assert.deepStrictEqual(Object.keys(r.tools.grok.models).sort(), ['grok-4.7', 'grok-4.7-low-fast']);
  assert.deepStrictEqual(r.folders.map(f => f.name), ['boat']);
  // The file changes with every turn, and is counted anew.
  host(dir, ID(1), { turns: [turn(1, 50 * MIN, 1000, 800, 20), turn(4, 1 * MIN, 100, 0, 5)] });
  fs.utimesSync(`${dir}/grok/agent-host/sessions/${ID(1)}/usage.json`, new Date(now + 5000), new Date(now + 5000));
  assert.deepStrictEqual(read(dir).tools.grok.all, { input: 300, cached: 800, output: 25 });
});

test('grok 2: a chat that began in 1.x counts both lists of turns, and each turn once', () => {
  const dir = path.join(root, 'both');
  const before = [turn(1, 90 * MIN, 1000, 0, 10), turn(2, 80 * MIN, 2000, 0, 20)];
  put(`${dir}/grok/sessions/w/${ID(2)}/usage.json`, JSON.stringify({ turns: before }));
  put(`${dir}/grok/sessions/w/${ID(2)}/summary.json`, JSON.stringify({ info: { cwd: path.join(dir, 'boat') }, generated_title: 'Old title' }));
  host(dir, ID(2), { cwd: null, title: '', turns: [before[1], turn(1, 5 * MIN, 400, 0, 4)] });
  const r = read(dir);
  assert.deepStrictEqual(r.tools.grok.all, { input: 3400, cached: 0, output: 34 });
  assert.deepStrictEqual(r.folders.map(f => [f.name, f.by.grok.today.input + f.by.grok.d7.input > 0]), [['boat', true]]); // title and folder are still known from 1.x
  assert.deepStrictEqual(r.sessions.filter(s => s.tool === 'grok').map(s => s.name), ['Old title']);
  // When Grok clears its old folder away, what was used there stays counted.
  fs.rmSync(`${dir}/grok/sessions`, { recursive: true });
  assert.strictEqual(read(dir).tools.grok.all.input, 3400);
});

test('grok: what a subagent used counts once, in its own chat', () => {
  const dir = path.join(root, 'subs');
  const chat = (id, more, turns) => { put(`${dir}/grok/sessions/w/${id}/usage.json`, JSON.stringify({ turns })); put(`${dir}/grok/sessions/w/${id}/summary.json`, JSON.stringify({ info: { cwd: path.join(dir, 'boat') }, ...more })); };
  // Grok's own sum for the parent holds the subagent's 400, of which 100 came from its cache.
  chat(ID(1), {}, [turn(1, 60 * MIN, 50, 0, 1), turn(2, 10 * MIN, 1000, 300, 10), turn(3, 2 * MIN, 70, 0, 2)]);
  chat(ID(2), { session_kind: 'subagent' }, [turn(1, 20 * MIN, 400, 100, 4)]);
  put(`${dir}/grok/sessions/w/${ID(1)}/subagents/${ID(2)}/meta.json`, '{}');
  assert.deepStrictEqual(read(dir).tools.grok.all, { input: 50 + 700 + 70, cached: 300, output: 13 });
  const files = readJson(`${dir}/data/state-9.json`).files;
  const sum = id => Object.values(files[`grok:${id}`].rows).reduce((a, r) => a.map((n, i) => n + r[i]), [0, 0, 0]);
  assert.deepStrictEqual([sum(ID(1)), sum(ID(2)), files[`grok:${ID(2)}`].sub], [[50 + 400 + 70, 200, 9], [300, 100, 4], true]);
});

test('grok: a copy of a chat counts only its own turns, in 1.x, in 2.x and between them', () => {
  const dir = path.join(root, 'forks');
  const first = [turn(1, 60 * MIN, 1000, 0, 10)];
  put(`${dir}/grok/sessions/w/${ID(1)}/usage.json`, JSON.stringify({ turns: first }));
  put(`${dir}/grok/sessions/w/${ID(2)}/usage.json`, JSON.stringify({ turns: [...first, turn(2, 9 * MIN, 50, 0, 5)] }));
  host(dir, ID(3), { turns: [...first, turn(2, 8 * MIN, 30, 0, 3)] });
  host(dir, ID(4), { turns: [...first, turn(2, 8 * MIN, 30, 0, 3), turn(3, 7 * MIN, 20, 0, 2)] });
  assert.deepStrictEqual(read(dir).tools.grok.all, { input: 1100, cached: 0, output: 20 });
  // The same after one of them goes on.
  host(dir, ID(3), { turns: [...first, turn(2, 8 * MIN, 30, 0, 3), turn(5, 1 * MIN, 7, 0, 1)] });
  fs.utimesSync(`${dir}/grok/agent-host/sessions/${ID(3)}/usage.json`, new Date(now + 5000), new Date(now + 5000));
  assert.deepStrictEqual(read(dir).tools.grok.all, { input: 1107, cached: 0, output: 21 });
});

test('grok 2: its folder is found later, its size is known, and going back to 1.x leaves no error', () => {
  const dir = path.join(root, 'later');
  put(`${dir}/grok/agent-host/sessions/${ID(1)}/usage.json`, JSON.stringify({ turns: [turn(1, 5 * MIN, 100, 0, 5)] }));
  assert.deepStrictEqual(read(dir).folders, []);
  host(dir, ID(1));
  assert.deepStrictEqual(read(dir).folders.map(f => f.name), ['boat']);
  put(`${dir}/grok/agent-host/sessions/${ID(1)}/session.sqlite`, 'x'.repeat(3 << 20));
  assert.match(inDir(dir, "console.log(JSON.stringify(JSON.stringify(require('./storage.js').measure())))"), /"grok":\{[^}]*"chats":3\d{6}/);
  const failed = { tried: now, error: 'grok could not read limits', at: ago(300 * MIN) };
  assert.strictEqual(read(dir, failed).tools.grok.limitsError, 'grok could not read limits');
  put(`${dir}/grok/logs/unified.jsonl`, lines([{ ts: new Date(now).toISOString(), msg: 'billing: fetched credits config', ctx: { config: { creditUsagePercent: 40, currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: new Date(now - 4 * 864e5).toISOString(), end: new Date(now + 3 * 864e5).toISOString() } } } }]));
  const g = read(dir, failed).tools.grok;
  assert.deepStrictEqual([g.limitsError, g.limits.map(l => l.percent)], [undefined, [40]]);
});

test('grok 2: an open chat is busy while messages are newer than its last turn', () => {
  const dir = path.join(root, 'open');
  const turns = [turn(1, 8 * MIN, 100, 0, 5)];
  const rows = [said('user', '<user_query>Paint</user_query>'), said('assistant', 'Working')];
  for (const [n, title, ms, more] of [[1, 'writing', 1 * MIN, []], [2, 'finished', 8 * MIN, []], [3, 'stopped', 1 * MIN, [{ type: 'turn_ended', status: 'aborted' }]], [4, 'old', 50 * MIN, []]]) {
    host(dir, ID(n), { title, turns: title === 'old' ? [turn(1, 50 * MIN, 1, 0, 1)] : turns });
    transcript(dir, ID(n), [...rows, ...more], ms);
  }
  const seen = { writing: true, finished: false, stopped: false };
  assert.deepStrictEqual(Object.fromEntries(read(dir).sessions.map(s => [s.name, s.busy])), seen);
  // The same if Grok lists them as open, and then an old one is there too.
  put(`${dir}/grok/active_sessions.json`, JSON.stringify([1, 4].map(n => ({ session_id: ID(n), pid: process.pid, cwd: dir, opened_at: ago(90 * MIN) }))));
  const listed = read(dir).sessions;
  assert.deepStrictEqual(Object.fromEntries(listed.map(s => [s.name, s.busy])), { ...seen, old: false });
  assert.deepStrictEqual(listed.filter(s => s.pid).map(s => s.name).sort(), ['old', 'writing']);
});

test('grok 2: its limit counts only when the answer is complete, and the newest reading wins', () => {
  assert.deepStrictEqual((({ plan, percent, weekly }) => [plan, percent, weekly])(parseUsage(usage())), ['Premium', 47.3, true]);
  for (const bad of ['', 'error: unrecognized subcommand', 'null', '[]', usage({ status: 'error' }), usage({ partialFailure: { reason: 'x' } }), usage({ usedPercent: null }), usage({ usedPercent: 140 }), usage({ usedPercent: '5' }), usage({ resetsAt: null }), usage({ period: 'fortnightly' })]) assert.throws(() => parseUsage(bad), /could not read limits/, bad);
  const dir = path.join(root, 'limit');
  host(dir, ID(1), { turns: [turn(1, 5 * MIN, 100, 0, 5)] });
  const log = (ms, percent) => put(`${dir}/grok/logs/unified.jsonl`, lines([{ ts: new Date(now - ms).toISOString(), msg: 'billing: fetched credits config', ctx: { subscriptionTier: 'SuperGrok', config: { creditUsagePercent: percent, currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: new Date(now - 4 * 864e5).toISOString(), end: new Date(now + 3 * 864e5).toISOString() } } } }]));
  const live = ms => ({ ...parseUsage(usage()), at: new Date(now - ms).toISOString(), tried: now });
  const shown = limits => { const t = read(dir, limits).tools.grok; return [t.plan, ...t.limits.map(l => [l.label, l.percent])]; };
  assert.deepStrictEqual(shown(live(MIN)), ['Premium', ['Week', 47.3]]);
  log(60 * MIN, 30);
  assert.deepStrictEqual(shown(live(MIN)), ['Premium', ['Week', 47.3]]);
  fs.rmSync(`${dir}/data`, { recursive: true });
  log(0, 55);
  assert.deepStrictEqual(shown(live(MIN)), ['SuperGrok', ['Week', 55]]);
});

test('grok 2: its usage command is asked when 2.x is there, and never for 1.x', { skip: !linux }, () => {
  const ask = isNew => {
    const dir = path.join(root, isNew ? 'asked' : 'not-asked');
    if (isNew) host(dir, ID(1), { turns: [turn(1, 5 * MIN, 100, 0, 5)] });
    else put(`${dir}/grok/sessions/w/${ID(1)}/usage.json`, JSON.stringify({ turns: [turn(1, 5 * MIN, 100, 0, 5)] }));
    put(`${dir}/bin/grok`, `#!/bin/sh\necho "$@" >> "${dir}/calls"\ncat <<'X'\n${usage()}\nX\n`);
    fs.chmodSync(`${dir}/bin/grok`, 0o755);
    const r = collectIn(dir, { now });
    collectIn(dir, { now }); // not again within five minutes
    return [fs.existsSync(`${dir}/calls`) && fs.readFileSync(`${dir}/calls`, 'utf8').trim(), r.tools.grok.limits.map(l => l.percent)];
  };
  assert.deepStrictEqual(ask(true), ['usage --json', [47.3]]);
  assert.deepStrictEqual(ask(false), [false, []]);
});

test('grok 2: its chats are found, continued from notes, and named in alerts', () => {
  const dir = path.join(root, 'words');
  host(dir, ID(1), { turns: [turn(1, 5 * MIN, 100, 0, 5)] });
  const log = transcript(dir, ID(1), [said('user', '<timestamp>now</timestamp>\n<user_query>Paint the boat blue</user_query>'), said('assistant', 'I will.', { type: 'tool_use', name: 'edit_file', input: { path: '/srv/boat/hull.txt' } }, { type: 'tool_use', name: 'read_file', input: { path: '/srv/boat/other.txt' } }),
    said('assistant', 'The hull is blue now.'), { type: 'turn_ended', status: 'completed' }, said('user', '<system_reminder>rules</system_reminder>')]);
  put(`${dir}/grok/agent-host/projects/boat/agent-transcripts/${ID(1)}/subagents/${ID(9)}.jsonl`, lines([said('user', 'Paint the boat blue')])); // no chat of yours
  const chat = inDir(dir, `const h = require('./handoff.js'); const f = h.findLog('grok', '${ID(1)}'); const c = h.readChat('grok', f); console.log(JSON.stringify([f, c.cwd, c.turns.map(t => [t.ask, t.reply]), [...c.files.keys()]]))`);
  assert.strictEqual(fs.realpathSync(chat[0]), fs.realpathSync(log));
  assert.deepStrictEqual(chat.slice(1, 3), [path.join(dir, 'boat'), [['Paint the boat blue', 'The hull is blue now.']]]);
  assert.deepStrictEqual(chat[3], ['/srv/boat/hull.txt']);
  const found = inDir(dir, "console.log(JSON.stringify(require('./search.js').search('blue')))");
  assert.deepStrictEqual(found.items.map(c => [c.tool, c.id, c.name, c.folder]), [['grok', ID(1), 'Paint the boat', 'boat']]);
  assert.deepStrictEqual(inDir(dir, `console.log(JSON.stringify([require('./grok.js').about('${ID(1)}').name, require('./grok.js').about('../../etc').name]))`), ['Paint the boat', '']);
  // A subagent of 1.x isn't one of your chats.
  put(`${dir}/grok/sessions/w/${ID(5)}/summary.json`, JSON.stringify({ session_kind: 'subagent', generated_title: 'Blue helper' }));
  put(`${dir}/grok/sessions/w/${ID(5)}/chat_history.jsonl`, lines([{ type: 'user', content: [{ type: 'text', text: 'Mix the blue' }] }]));
  assert.strictEqual(inDir(dir, "console.log(JSON.stringify(require('./search.js').search('blue')))").items.length, 1);
  // A chat that was carried on in 2.x continues from there.
  put(`${dir}/grok/sessions/w/${ID(1)}/chat_history.jsonl`, lines([{ type: 'user', content: [{ type: 'text', text: 'An older request' }] }]));
  fs.utimesSync(`${dir}/grok/sessions/w/${ID(1)}/chat_history.jsonl`, new Date(now - 9e6), new Date(now - 9e6));
  assert.match(inDir(dir, `console.log(JSON.stringify(require('./handoff.js').findLog('grok', '${ID(1)}')))`), /agent-transcripts/);
});

test('grok 2: a full export keeps its notes, and leaves nothing half made in Grok', () => {
  const dir = path.join(root, 'moved');
  host(dir, ID(1), { turns: [turn(1, 5 * MIN, 100, 0, 5)] });
  transcript(dir, ID(1), [said('user', 'Paint the boat blue'), said('assistant', 'Done.')]);
  fs.mkdirSync(`${dir}/grok/sessions`, { recursive: true });
  const r = inDir(dir, `const t = require('./transfer.js'); (async () => { const target = ${JSON.stringify(path.join(dir, 'x.tar.gz'))}, folder = ${JSON.stringify(path.join(dir, 'boat'))};
    const out = await t.exportTo({ target, folders: [folder], ids: ['${ID(1)}'], full: true }); const back = await t.importFrom({ file: target, into: [{ project: 0, folder }] }); console.log(JSON.stringify([out.chats, back.chats])); })()`);
  assert.strictEqual(r[0], 1);
  assert.deepStrictEqual(r[1].map(c => [c.tool, c.notes, c.native]), [['grok', true, undefined]]);
  assert.match(fs.readFileSync(r[1][0].file, 'utf8'), /Paint the boat blue/);
  assert.deepStrictEqual(fs.readdirSync(`${dir}/grok/sessions`), []);
});

test('grok 2: damaged and unexpected files are passed over', () => {
  const dir = path.join(root, 'odd');
  host(dir, ID(1), { turns: [turn(1, 5 * MIN, 100, 0, 5), null, 7, { endedAt: 'never', inputTokens: 9 }] });
  for (const [n, text] of [[2, ''], [3, '{'], [4, '[]'], [5, '{"turns":{}}']]) put(`${dir}/grok/agent-host/sessions/${ID(n)}/usage.json`, text);
  put(`${dir}/grok/agent-host/sessions/${ID(6)}/meta.json`, '{"title":7,"workspacePaths":"x"}');
  put(`${dir}/grok/agent-host/sessions/notes.txt`, 'x');
  put(`${dir}/grok/agent-host/sessions/${ID(7)}/meta.json`, JSON.stringify({ title: 'File address', workspacePaths: ['file:///srv/my%20boat'] }));
  assert.deepStrictEqual(read(dir).tools.grok.all, { input: 100, cached: 0, output: 5 });
  if (linux) assert.strictEqual(inDir(dir, `console.log(JSON.stringify(require('./grok.js').about('${ID(7)}').cwd))`), '/srv/my boat');
});
