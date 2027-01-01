'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { root, linux, put, lines, readJson, sent, collectIn } = require('./helpers.js');
const activity = require('../activity.js');
const { slim, aged, stopped } = require('../collector.js');

const MIN = 60e3;
const NOW = Date.now(); // the same for a whole test, or times would differ by a millisecond now and then
const ago = ms => new Date(NOW - ms).toISOString();
const long = 'word '.repeat(3400);
const picture = 'iVBORw0KGgo'.repeat(3000);
const chat = r => Object.fromEntries(r.analysis.chats.map(c => [c.id, c]));
const states = r => Object.fromEntries(r.sessions.map(s => [s.id, [s.action, s.busy, Boolean(s.waiting), s.stall || '']]));
const signals = a => [a.count, a.repeats, a.large, a.failures];

// ---- Lines as each AI writes them

const claude = {
  user: (at, content, more) => ({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content }, timestamp: at, cwd: root, ...more }),
  reply: (at, content, stop_reason = 'tool_use', more) => ({ parentUuid: null, isSidechain: false, type: 'assistant', timestamp: at, cwd: root, message: { id: `m${at}${JSON.stringify(content).length}`, model: 'opus', content, stop_reason, usage: { input_tokens: 10, output_tokens: 5 }, ...more } }),
  use: (at, name, input) => claude.reply(at, [{ type: 'tool_use', id: 't', name, input }]),
  result: (at, content, is_error) => claude.user(at, [{ type: 'tool_result', tool_use_id: 't', content, ...(is_error ? { is_error } : {}) }]),
};
const event = (at, payload, type = 'event_msg') => ({ timestamp: at, type, payload });
const item = (at, i) => event(at, { type: 'item_completed', item: i });
const codex = {
  begin: at => [event(at, { cwd: root, originator: 'codex_cli' }, 'session_meta'), event(at, { type: 'task_started' }), event(at, { cwd: root, model: 'gpt' }, 'turn_context')],
  call: at => event(at, { type: 'custom_tool_call', name: 'exec', call_id: 'c', input: 'await tools.exec_command({ cmd: "…" })' }, 'response_item'),
  output: (at, output) => event(at, { type: 'custom_tool_call_output', call_id: 'c', output }, 'response_item'),
  ran: (at, command, exit_code, parsed_cmd = [{ type: 'unknown', cmd: command }]) => item(at, { type: 'CommandExecution', command: ['/bin/bash', '-lc', command], cwd: root, parsed_cmd, status: exit_code ? 'failed' : 'completed', aggregated_output: '', exit_code }),
  tokens: (at, n) => event(at, { type: 'token_count', info: { total_token_usage: { total_tokens: n }, last_token_usage: { input_tokens: n, cached_input_tokens: 0, output_tokens: 0, total_tokens: n }, model_context_window: 1e6 } }),
};
const read = (tool, rows) => { const st = { cwd: root }; for (const r of rows) activity.event(st, tool, r); return st; };

// ---- What the open chats are doing

const openClaude = (dir, chats) => Object.entries(chats).forEach(([id, { status, since = 0, rows = [], sent: at, asked }], i) => {
  put(`${dir}/claude/sessions/${i + 1}.json`, JSON.stringify({ pid: process.pid, sessionId: id, cwd: root, name: id, status, updatedAt: Date.now() - since, statusUpdatedAt: Date.now() - since }));
  put(`${dir}/claude/projects/p/${id}.jsonl`, lines(rows));
  notes(dir, id, at, asked);
});
function notes(dir, id, at, asked) {
  if (at) put(`${dir}/data/turns/${id}`, String(Date.now() - at));
  if (!asked) return;
  const file = `${dir}/data/turns/${id}-asked`;
  put(file, '');
  fs.utimesSync(file, (Date.now() - asked) / 1000, (Date.now() - asked) / 1000);
}

test('claude: its own status decides, also after a reply was stopped', () => {
  const dir = `${root}/status`;
  const turn = [claude.user(ago(40 * MIN), 'Paint it'), claude.use(ago(39 * MIN), 'Bash', { command: 'ls' })];
  put(`${dir}/data/config.json`, JSON.stringify({ sessionAlerts: true, stallMinutes: 30 }));
  openClaude(dir, {
    stopped: { status: 'idle', since: 30 * MIN, rows: turn, sent: 40 * MIN },
    'stopped-question': { status: 'idle', since: 5 * MIN, rows: turn, sent: 40 * MIN, asked: 10 * MIN },
    working: { status: 'busy', since: 40 * MIN, rows: turn, sent: 40 * MIN },
    asking: { status: 'waiting', since: 2 * MIN, rows: turn, sent: 40 * MIN },
    'asking-older-version': { status: 'busy', since: 40 * MIN, rows: turn, sent: 40 * MIN, asked: 2 * MIN },
    answered: { status: 'busy', since: 1 * MIN, rows: turn, sent: 3 * MIN, asked: 2 * MIN },
  });
  const r = collectIn(dir);
  assert.deepStrictEqual(states(r), {
    stopped: ['Idle', false, false, ''],
    'stopped-question': ['Idle', false, false, ''],
    working: ['Running a command', true, false, 'Long reply'],
    asking: ['Needs input', false, true, ''],
    'asking-older-version': ['Needs input', false, true, ''],
    answered: ['Running a command', true, false, ''],
  });
  const started = Object.fromEntries(r.sessions.map(s => [s.id, s.started && Math.round((Date.now() - s.started) / MIN)]));
  assert.deepStrictEqual([started.stopped, started.working, started.answered], [null, 40, 3]);
  if (linux) assert.deepStrictEqual(sent(dir).filter(l => /has been working/.test(l)), ['Claude has been working for 40 min working (' + r.sessions.find(s => s.name === 'working').folder + ')']);
});

// What Claude Code writes when a limit is used up, and its notes about going on after the reset.
claude.limit = (at, resetsAt, more) => ({ ...claude.reply(at, [{ type: 'text', text: "You've hit your 5-hour limit · resets 9pm" }], 'stop_sequence'), message: { id: 'x', model: '<synthetic>', content: [], usage: { input_tokens: 0, output_tokens: 0 } },
  error: 'rate_limit', apiError: 'usage_limit_reached', isApiErrorMessage: true, apiErrorParams: { rate_limit_info: { resetsAt: Math.round(resetsAt / 1000) } }, ...more });
claude.says = (at, content) => ({ parentUuid: null, isSidechain: false, type: 'system', subtype: 'informational', content, timestamp: at, cwd: root });
codex.limit = (at, text) => event(at, { type: 'task_complete', error: { message: `You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again ${text}.`, codex_error_info: 'usage_limit_exceeded' } });
const SOON = Math.round(NOW / 1000) * 1000 + 60 * MIN;

test('limit: a chat that one has stopped is known until its next reply', () => {
  const at = NOW - 30 * MIN;
  const begin = [claude.user(ago(40 * MIN), 'Paint it'), claude.limit(ago(30 * MIN), SOON)];
  const limit = (...more) => read('claude', [...begin, ...more]).activity.limit;
  assert.deepStrictEqual(limit(), { at, resetsAt: SOON });
  assert.strictEqual(read('claude', begin).activity.start, null);
  const promise = claude.says(ago(30 * MIN), 'Usage limit reached · set to continue automatically at 9pm');
  assert.deepStrictEqual(limit(promise), { at, resetsAt: SOON, self: true });
  assert.deepStrictEqual(limit(promise, claude.says(ago(5 * MIN), 'Usage limit has reset · enter to continue')), { at, resetsAt: SOON });
  // A background task that ends can't start a reply now, and neither does a command that Claude Code answers itself.
  const task = claude.user(ago(30 * MIN), '<task-notification>done</task-notification>');
  assert.deepStrictEqual(limit(task, claude.user(ago(20 * MIN), '<local-command-stdout>usage</local-command-stdout>')), { at, resetsAt: SOON });
  for (const next of [claude.user(ago(4 * MIN), 'Go on'), claude.reply(ago(4 * MIN), [{ type: 'text', text: 'Sure' }], 'end_turn')]) assert.strictEqual(limit(next), undefined);
  // Other errors are no limit of your plan.
  for (const more of [{ apiError: undefined }, { error: 'authentication_failed' }]) assert.strictEqual(read('claude', [claude.limit(ago(MIN), SOON, more)]).activity.limit, undefined);
});

test('limit: Codex only tells the time of the reset in its message', () => {
  const at = (...d) => new Date(...d).getTime();
  const evening = new Date(at(2026, 11, 24, 20, 15)).toISOString();
  const limit = text => { const st = { cwd: root }; activity.event(st, 'codex', codex.limit(evening, text), at(2026, 11, 24, 20, 16)); return st.activity.limit; };
  const known = { 'at 8:38 PM': at(2026, 11, 24, 20, 38), 'at 1:09 AM': at(2026, 11, 25, 1, 9), 'at 12:05 AM': at(2026, 11, 25, 0, 5), 'at Dec 30th, 2026 12:09 PM': at(2026, 11, 30, 12, 9) };
  for (const [text, resetsAt] of Object.entries(known)) assert.deepStrictEqual(limit(text), { at: at(2026, 11, 24, 20, 15), resetsAt }, text);
  assert.deepStrictEqual(limit('later'), { at: at(2026, 11, 24, 20, 15) });
  const after = more => read('codex', [codex.limit(ago(9 * MIN), 'later'), event(ago(MIN), more)]).activity.limit;
  assert.strictEqual(after({ type: 'task_started' }), undefined);
  assert.ok(after({ type: 'token_count' }));
  assert.strictEqual(read('codex', [event(ago(MIN), { type: 'task_complete', error: { message: 'No network' } })]).activity.limit, undefined);
});

test('limit: when a stopped chat can go on', () => {
  const now = NOW;
  const t = (percent, minutesAgo = 1, more = {}) => ({ limitsAt: ago(minutesAgo * MIN), limits: [{ label: 'Session (5h)', percent, expired: false, ...more }, { label: 'Week', percent: 40, expired: false }] });
  const ready = (limit, tool) => stopped({ at: now - 60 * MIN, ...limit }, tool, now)?.ready;
  assert.strictEqual(ready({ resetsAt: now + MIN }, t(100)), false);
  assert.strictEqual(ready({ resetsAt: now - MIN }, t(3)), true);
  assert.strictEqual(ready({ resetsAt: now - MIN }, t(100, 5, { expired: true })), true); // not read since
  const week = t(3); week.limits[1].percent = 100;
  assert.strictEqual(ready({ resetsAt: now - MIN }, week), false); // another limit still blocks it
  // It reset early, but a reading from before the stop doesn't show that.
  assert.strictEqual(ready({ resetsAt: now + 60 * MIN }, t(3)), true);
  assert.strictEqual(ready({ resetsAt: now + 60 * MIN }, t(3, 70)), false);
  assert.strictEqual(ready({ resetsAt: now + 60 * MIN }, t(97)), false);
  assert.strictEqual(ready({ resetsAt: now + 60 * MIN }, { limits: [] }), false);
  assert.deepStrictEqual([ready({}, t(97)), ready({}, t(3, 70)), ready({}, t(100))], [true, false, false]); // without a time
  // Claude goes on by itself, so it gets ten minutes for that.
  assert.deepStrictEqual([5, 11].map(m => ready({ self: true, resetsAt: now - m * MIN }, t(3))), [false, true]);
  assert.strictEqual(stopped({ at: now - 48 * 60 * MIN, resetsAt: now - 25 * 60 * MIN }, t(3), now), null); // left behind
  assert.ok(stopped({ at: now - 5 * 24 * 60 * MIN, resetsAt: now + 60 * MIN }, t(100), now)); // a weekly limit
});

test('limit: the open chats and the alert tell which ones stopped', () => {
  const dir = `${root}/stopped`;
  const resets = Math.floor((NOW - 2 * MIN) / MIN) * MIN;
  const rows = [claude.user(ago(80 * MIN), 'Paint it'), claude.limit(ago(70 * MIN), resets)];
  openClaude(dir, {
    'stopped-1': { status: 'idle', rows },
    'stopped-2': { status: 'idle', rows: [...rows, claude.says(ago(70 * MIN), 'Usage limit reached · set to continue automatically at 9pm')] },
    'went-on': { status: 'busy', rows: [...rows, claude.user(ago(MIN), 'Go on')] },
    menu: { status: 'waiting', rows },
    other: { status: 'idle', rows: [claude.user(ago(80 * MIN), 'Hi'), claude.reply(ago(79 * MIN), [], 'end_turn')] },
  });
  const clock = t => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(/\s([AP]M)$/, m => m.trim().toLowerCase()); // Dec 23, 6:30am
  const limits = (percent, at, end) => ({ claude: { at: new Date(at).toISOString(), plan: 'pro', limits: [{ label: 'session', percent, resetText: clock(end) }] } });
  collectIn(dir, { now: NOW - 60 * MIN, limits: limits(100, NOW - 60 * MIN, resets) });
  const r = collectIn(dir, { now: NOW, limits: limits(1, NOW, NOW + 298 * MIN) });
  assert.deepStrictEqual(Object.fromEntries(r.sessions.map(s => [s.id, [s.action, s.stopped]])), {
    'stopped-1': ['Ready to continue', { at: NOW - 70 * MIN, resetsAt: resets, ready: true }],
    'stopped-2': ['Stopped at the limit', { at: NOW - 70 * MIN, resetsAt: resets, self: true, ready: false }],
    'went-on': ['Thinking', undefined], menu: ['Needs input', undefined], other: ['Idle', undefined],
  });
  assert.ok(r.sessions.every(s => !('limit' in s)));
  if (linux) assert.deepStrictEqual(sent(dir).filter(l => /has reset/.test(l)), ['Claude: 5-hour limit has reset 1 chat stopped at the limit and can continue.']);
});

test('codex: a long silent reply stays busy, and a stopped one does not', { skip: !linux }, async () => {
  const dir = `${root}/locks`;
  const id = n => `0000000${n}-1111-4222-8333-444444444444`;
  const turn = (n, more = []) => [...codex.begin(ago(25 * MIN)), codex.tokens(ago(21 * MIN), 100), codex.call(ago(20 * MIN)), ...more];
  const holders = [];
  const chats = {
    1: { rows: turn(1), sent: 25 * MIN }, // nothing logged for 20 minutes
    2: { rows: turn(2) }, // the same, without the add-on
    3: { rows: turn(3, [event(ago(19 * MIN), { type: 'turn_aborted' })]), sent: 25 * MIN, asked: 19.5 * MIN },
    4: { rows: turn(4, [codex.tokens(ago(19.9 * MIN), 200)]), sent: 25 * MIN, asked: 19.95 * MIN }, // the count of its tokens comes after the question
  };
  try {
    for (const [n, c] of Object.entries(chats)) {
      put(`${dir}/codex/sessions/rollout-${id(n)}.jsonl`, lines(c.rows));
      notes(dir, id(n), c.sent, c.asked);
      const lock = `${dir}/codex/thread-writer-locks/${id(n)}.lock`;
      put(lock, '');
      holders.push(spawn('flock', [lock, 'sleep', '30'], { stdio: 'ignore', detached: true }));
      const { ino } = fs.statSync(lock);
      for (let i = 0; i < 50 && !fs.readFileSync('/proc/locks', 'utf8').includes(`:${ino} `); i++) await new Promise(ok => setTimeout(ok, 40));
    }
    assert.deepStrictEqual(states(collectIn(dir)), {
      [id(1)]: ['Running a command', true, false, 'Long reply'],
      [id(2)]: ['Idle', false, false, ''],
      [id(3)]: ['Idle', false, false, ''],
      [id(4)]: ['Needs input', false, true, ''],
    });
  } finally { for (const p of holders) try { process.kill(-p.pid); } catch { /* ended */ } }
});

// ---- Grok, which keeps times and contents in different files

const grokChat = (dir, id, { events, history = [], turns }) => {
  const at = `${dir}/grok/sessions/w/${id}`;
  put(`${at}/events.jsonl`, lines(events));
  put(`${at}/chat_history.jsonl`, lines(history));
  put(`${at}/summary.json`, JSON.stringify({ info: { cwd: root }, generated_title: id }));
  if (turns) put(`${at}/usage.json`, JSON.stringify({ turns }));
};
const ge = (ms, type, more) => ({ ts: ago(ms), type, ...more });
const done = (ms, tool_call_id, outcome = 'success', tool_name = 'read_file') => ge(ms, 'tool_completed', { tool_call_id, outcome, tool_name });
const asks = (id, name, args) => ({ type: 'assistant', content: '', tool_calls: [{ id, name, arguments: JSON.stringify(args) }] });
const gave = (tool_call_id, content) => ({ type: 'tool_result', tool_call_id, content });
const used = (ms, tokens = 100) => ({ endedAt: ago(ms), primaryModelId: 'grok-build', modelCalls: 1, modelUsage: { 'grok-build': { inputTokens: tokens, outputTokens: 1 } } });

test('grok: reads, failures and reply times come from its events and history together', () => {
  const dir = `${root}/grok-steps`;
  const file = 'src/a.js';
  const events = [ge(20 * MIN, 'turn_started', { model_id: 'grok' }), done(19 * MIN, 'a'), done(18 * MIN, 'b'), done(17 * MIN, 'c'), done(16.5 * MIN, 'd', 'error', 'run_terminal_command'),
    done(16.4 * MIN, 'e', 'error', 'run_terminal_command'), ge(16 * MIN, 'turn_ended', { outcome: 'completed' }), ge(10 * MIN, 'turn_started', {}), ge(9 * MIN, 'turn_ended', { outcome: 'cancelled' })];
  const history = [{ type: 'user', content: [{ type: 'text', text: 'Fix it' }] }, asks('a', 'read_file', { target_file: file }), gave('a', long), asks('b', 'read_file', { target_file: file, offset: 200, limit: 50 }), gave('b', 'x'),
    asks('c', 'read_file', { target_file: file }), gave('c', 'x'), asks('d', 'run_terminal_command', { command: 'npm test' }), gave('d', 'exit: 1\nfail'), asks('e', 'run_terminal_command', { command: 'cd src && rg "a|b"' }), gave('e', 'exit: 1\n')];
  grokChat(dir, 'gggggggg-1', { events, history, turns: [used(16 * MIN), used(9 * MIN)] });
  const first = collectIn(dir);
  const c = chat(first)['gggggggg-1'];
  assert.deepStrictEqual([c.calls, c.issues], [5, ['1 repeat read', '1 large result', '1 failed call']]);
  assert.deepStrictEqual(first.analysis.models.grok, { 'grok-build': { count: 1, ms: 4 * MIN } });
  // New lines are added to what is known, also when the usage file changed and part of a call comes later.
  const at = `${dir}/grok/sessions/w/gggggggg-1`;
  fs.appendFileSync(`${at}/events.jsonl`, lines([ge(3 * MIN, 'turn_started', {}), done(2 * MIN, 'f', 'error', 'search_replace')]));
  collectIn(dir);
  fs.appendFileSync(`${at}/chat_history.jsonl`, lines([asks('f', 'search_replace', { file_path: file }), gave('f', 'No match')]));
  put(`${at}/usage.json`, JSON.stringify({ turns: [used(16 * MIN), used(9 * MIN), used(1 * MIN)] }));
  assert.deepStrictEqual(chat(collectIn(dir))['gggggggg-1'].issues, ['1 repeat read', '1 large result', '2 failed calls']);
});

test('grok: a new chat, a silent reply and a question are shown as they are', () => {
  const dir = `${root}/grok-open`;
  const begin = ge(30 * MIN, 'turn_started', {});
  const chats = {
    'aaaaaaaa-new': { events: [ge(2 * MIN, 'turn_started', {}), ge(1 * MIN, 'tool_started', { tool_name: 'run_terminal_command' })] }, // no usage yet
    'aaaaaaaa-silent': { events: [begin, ge(25 * MIN, 'tool_started', { tool_name: 'read_file' })], sent: 30 * MIN },
    'aaaaaaaa-asking': { events: [begin, ge(20 * MIN, 'permission_requested', { tool_name: 'write' })] },
    'aaaaaaaa-ended': { events: [begin, ge(3 * MIN, 'turn_ended', { outcome: 'cancelled' }), ge(2 * MIN, 'yolo_toggled', { enabled: true })], sent: 30 * MIN, asked: 2 * MIN },
  };
  for (const [id, c] of Object.entries(chats)) { grokChat(dir, id, c); notes(dir, id, c.sent, c.asked); }
  put(`${dir}/grok/active_sessions.json`, JSON.stringify(Object.keys(chats).map(session_id => ({ session_id, pid: process.pid, cwd: root, opened_at: ago(40 * MIN) }))));
  assert.deepStrictEqual(states(collectIn(dir)), {
    'aaaaaaaa-new': ['Running a command', true, false, ''],
    'aaaaaaaa-silent': ['Reading files', true, false, 'Long reply'],
    'aaaaaaaa-asking': ['Needs input', false, true, ''],
    'aaaaaaaa-ended': ['Idle', false, false, ''],
  });
});

// ---- Reads, results and failures

test('codex: commands count once, and a search that finds nothing did not fail', () => {
  const reads = cmd => [{ type: 'read', cmd, name: 'a.js', path: 'a.js' }];
  const rows = [...codex.begin(ago(9 * MIN)),
    codex.call(ago(8 * MIN)), codex.ran(ago(8 * MIN), 'cat a.js', 0, reads('cat a.js')), codex.ran(ago(8 * MIN), 'npm test', 1), codex.output(ago(8 * MIN), 'exit code: 1'),
    codex.call(ago(7 * MIN)), codex.ran(ago(7 * MIN), "sed -n '1,9p' a.js", 0, reads("sed -n '1,9p' a.js")), codex.output(ago(7 * MIN), [{ type: 'input_text', text: 'ok' }, { type: 'input_image', image_url: `data:image/png;base64,${picture}` }]),
    codex.call(ago(6 * MIN)), codex.ran(ago(6 * MIN), 'cat a.js', 0, reads('cat a.js')), codex.output(ago(6 * MIN), long),
    codex.call(ago(5 * MIN)), codex.ran(ago(5 * MIN), 'cd src && rg "a|b" 2>&1', 1), codex.ran(ago(5 * MIN), 'npm start', 130), codex.output(ago(5 * MIN), ''),
    codex.call(ago(4 * MIN)), codex.output(ago(4 * MIN), 'patched')];
  assert.deepStrictEqual(signals(read('codex', rows).activity), [7, 1, 1, 1]);
  // Older versions only tell it in the result.
  const old = [event(ago(MIN), { type: 'function_call', name: 'shell', arguments: '{"cmd":"npm test"}' }), event(ago(MIN), { type: 'function_call_output', output: 'Exit code: 2\nOutput:' }),
    event(ago(MIN), { type: 'function_call', name: 'shell', arguments: '{"cmd":"rg x"}' }), event(ago(MIN), { type: 'function_call_output', output: 'Exit code: 1\nOutput:' })];
  assert.deepStrictEqual(signals(read('codex', old).activity), [2, 0, 0, 1]);
});

test('codex: three failures in a row are noticed, and a line of a new form costs no tokens', () => {
  const fail = [3, 2, 1].flatMap(n => [codex.call(ago(n * MIN)), codex.ran(ago(n * MIN), 'npm test', 1), codex.output(ago(n * MIN), 'x')]);
  assert.strictEqual(read('codex', [...codex.begin(ago(4 * MIN)), ...fail]).activity.streak, 3);
  const dir = `${root}/form`;
  put(`${dir}/codex/sessions/r.jsonl`, lines([...codex.begin(ago(MIN)), item(ago(MIN), { type: 'CommandExecution', parsed_cmd: { a: 1 } }), codex.tokens(ago(MIN), 50)]));
  assert.strictEqual(collectIn(dir).tools.codex.all.input, 50);
});

test('antigravity: exit codes, arguments in JSON of their own, and the time of the last reply', () => {
  const step = (ms, type, more) => ({ created_at: ago(ms), source: 'MODEL', type, ...more });
  const calls = (ms, name, args) => step(ms, 'PLANNER_RESPONSE', { model: 'gemini', tool_calls: [{ name, args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, JSON.stringify(v)])) }] });
  const st = read('antigravity', [step(9 * MIN, 'USER_INPUT', { content: 'Paint' }),
    calls(9 * MIN, 'run_command', { CommandLine: 'cat a.js' }), step(8 * MIN, 'GENERIC', { exit_code: 0, content: 'x' }),
    calls(8 * MIN, 'run_command', { CommandLine: 'cat a.js' }), step(7 * MIN, 'GENERIC', { exit_code: 0, content: 'x' }),
    calls(7 * MIN, 'read_file', { Path: 'a.js', StartLine: 1, EndLine: 9 }), step(7 * MIN, 'GENERIC', { content: 'x' }),
    calls(7 * MIN, 'read_file', { Path: 'a.js', StartLine: 10, EndLine: 19 }), step(7 * MIN, 'GENERIC', { content: 'x' }),
    calls(6 * MIN, 'run_command', { CommandLine: 'npm test' }), step(6 * MIN, 'GENERIC', { exit_code: 4, content: 'x' }),
    calls(6 * MIN, 'run_command', { CommandLine: 'grep -r "a;b" .' }), step(6 * MIN, 'GENERIC', { exit_code: 1, content: '' }),
    calls(5 * MIN, 'edit_file', { Path: 'b.js' }), step(5 * MIN, 'GENERIC', { content: 'x' }), step(4 * MIN, 'PLANNER_RESPONSE', { model: 'gemini', content: 'Done.' })]);
  assert.deepStrictEqual([...signals(st.activity), st.activity.edits[0].file], [7, 1, 0, 1, 'b.js']);
  assert.strictEqual(st.times, undefined); // steps only say when they began
  activity.written(st, Date.now() - 3 * MIN);
  assert.strictEqual(Math.round(st.times[0].ms / MIN), 6);
});

test('claude: parts of a file, changed files, pictures and refused calls are no waste', () => {
  const reading = (ms, input) => claude.use(ago(ms), 'Read', { file_path: 'a.js', ...input });
  const rows = [claude.user(ago(9 * MIN), 'Go'), reading(8 * MIN), reading(7.9 * MIN, { offset: 100, limit: 50 }), reading(7.8 * MIN, { offset: 150, limit: 50 }),
    claude.use(ago(7 * MIN), 'Edit', { file_path: 'a.js' }), reading(6 * MIN), // changed since
    claude.result(ago(6 * MIN), [{ type: 'image', source: { type: 'base64', data: picture } }]), claude.result(ago(6 * MIN), "The user doesn't want to proceed with this tool use.", true)];
  assert.deepStrictEqual(signals(read('claude', rows).activity), [5, 0, 0, 0]);
  const more = [reading(5.9 * MIN), claude.use(ago(5 * MIN), 'NotebookRead', { notebook_path: 'n.ipynb' }), claude.use(ago(4 * MIN), 'NotebookRead', { notebook_path: 'n.ipynb' }),
    claude.use(ago(4 * MIN), 'mcp__box__read_file', { path: 'n.ipynb' }), claude.result(ago(3 * MIN), [{ type: 'text', text: long }]), claude.result(ago(3 * MIN), 'Exit code 2', true)];
  assert.deepStrictEqual(signals(read('claude', [...rows, ...more]).activity), [9, 2, 1, 1]);
});

test('claude: only real replies are timed', () => {
  const times = rows => (read('claude', rows).times || []).map(t => [t.model, Math.round(t.ms / MIN)]);
  const end = (ms, ...more) => claude.reply(ago(ms), [{ type: 'text', text: 'Done.' }], 'end_turn', ...more);
  assert.deepStrictEqual(times([claude.user(ago(9 * MIN), 'Go'), claude.user(ago(7 * MIN), '<task-notification>built</task-notification>'), end(5 * MIN), { type: 'system', subtype: 'turn_duration', timestamp: ago(4 * MIN) }]), [['opus', 4]]);
  const stopped = [claude.user(ago(9 * MIN), 'Go'), claude.use(ago(8 * MIN), 'Bash', {}), claude.user(ago(7 * MIN), [{ type: 'text', text: '[Request interrupted by user]' }])];
  const local = [claude.user(ago(6 * MIN), '<command-name>/model</command-name>'), claude.user(ago(6 * MIN), '<local-command-stdout>Set</local-command-stdout>')];
  for (const rows of [stopped, local, [...stopped, claude.reply(ago(MIN), [], 'stop_sequence', { model: '<synthetic>' })]]) assert.deepStrictEqual([read('claude', rows).activity.start, times([...rows, end(MIN)])], [null, []]);
});

test('log lines keep everything but their pictures', () => {
  const odd = { text: `a "quoted" ${'word '.repeat(2000)}`, path: `C:\\Users\\${'b'.repeat(9000)}\\"${'c'.repeat(9000)}"`, n: 1 };
  const all = { a: odd, source: { data: picture, type: 'base64' }, b: odd, url: `data:image/png;base64,${picture}==`, last: 'é' };
  const small = slim(Buffer.from(JSON.stringify(all)));
  assert.deepStrictEqual(JSON.parse(small), { ...all, source: { data: '', type: 'base64' }, url: '' });
  assert.ok(small.length < 60000);
});

// ---- Handoffs, the state file and the report

test('a handoff is recognised on Windows too, and only at the start of a chat', () => {
  const ask = file => `Read all of ${file}. It holds notes from my earlier chat. Then wait.`;
  const windows = 'C:\\Users\\me\\handoffs\\codex-1.md';
  const origin = rows => read('claude', rows).activity.origin;
  for (const text of [ask('/home/me/handoffs/codex-1.md'), ask(windows), JSON.stringify(ask(windows))]) assert.strictEqual(origin([claude.user(ago(MIN), text)]), 'codex-1.md');
  const later = [claude.user(ago(3 * MIN), 'Go'), claude.use(ago(2 * MIN), 'Bash', {})];
  assert.strictEqual(origin([...later, claude.user(ago(MIN), ask(windows))]), undefined);
  assert.strictEqual(origin([claude.user(ago(MIN), ask(windows), { isCompactSummary: true })]), undefined);
});

test('what is known of a chat leaves the state file when it is too old to matter', () => {
  const dir = `${root}/prune`;
  const rows = days => [claude.user(ago(days * 864e5 + 5 * MIN), 'Go'), claude.use(ago(days * 864e5 + 4 * MIN), 'Read', { file_path: 'a.js' }), claude.use(ago(days * 864e5 + 3 * MIN), 'Edit', { file_path: 'a.js' }), claude.reply(ago(days * 864e5 + 2 * MIN), [], 'end_turn')];
  put(`${dir}/claude/projects/p/old.jsonl`, lines(rows(20)));
  put(`${dir}/claude/projects/p/new.jsonl`, lines(rows(0)));
  collectIn(dir);
  const files = () => readJson(`${dir}/data/state-9.json`).files;
  const lists = st => [st.activity.reads.length, st.activity.edits.length, st.times.length];
  assert.deepStrictEqual([lists(files()['claude:p/old.jsonl']), lists(files()['claude:p/new.jsonl'])], [[0, 0, 1], [1, 1, 1]]);
  fs.rmSync(`${dir}/claude/projects/p/old.jsonl`); // also when its log is gone
  collectIn(dir, { now: Date.now() + 12 * 864e5 });
  assert.deepStrictEqual(['activity', 'times', 'sizes', 'rows'].map(k => k in files()['claude:p/old.jsonl']), [false, false, false, true]);
});

test('a chat in two logs is one chat, and only two chats can be in conflict', () => {
  const edits = [claude.user(ago(3 * MIN), 'Go'), claude.use(ago(2 * MIN), 'Edit', { file_path: 'a.js' })];
  const st = () => ({ ...read('claude', edits), rows: { '2026-01-01|cli|opus|x': [10, 0, 5] }, last: { x: Date.now() } });
  const report = (files, sessions) => activity.report(files, sessions, {}, { stallMinutes: 30 });
  const busy = id => ({ id, tool: 'claude', name: id, busy: true });
  const twice = [busy('one')];
  const same = report({ 'claude:p/one.jsonl': st(), 'claude:q/one.jsonl': st() }, twice);
  assert.deepStrictEqual([same.conflicts, same.chats.map(c => [c.id, c.tokens, c.calls]), twice[0].tokens], [[], [['one', 30, 2]], 30]);
  const both = report({ 'claude:p/one.jsonl': st(), 'claude:p/two.jsonl': st() }, [busy('one'), busy('two')]);
  assert.deepStrictEqual(both.conflicts.map(c => [c.file, c.sessions, typeof c.at]), [['a.js', ['one', 'two'], 'number']]);
  const unknown = [busy('fresh')];
  report({}, unknown);
  assert.strictEqual(unknown[0].action, 'Working');
});

test('a saved reading that is old no longer says what the chats are doing', () => {
  const s = { id: 'a', tool: 'claude', busy: true, action: 'Editing files', stall: 'Long reply', started: 1, last: 0 };
  const r = aged({ generatedAt: ago(20 * MIN), tools: {}, folders: [], sessions: [s], analysis: { conflicts: [{}] } });
  assert.deepStrictEqual([s.action, s.stall, s.started, s.busy, r.analysis.conflicts], ['Idle', undefined, null, false, []]);
});

// ---- Limits

const week = Math.floor(Date.now() / 1000) + 3 * 86400;
const limit = (now, used_percent) => ({ codex: { at: new Date(now).toISOString(), plan: 'plus', windows: [{ name: '', used_percent, window_minutes: 10080, resets_at: week }] } });
const unusual = r => r.tools.codex.limits[0].unusual;

test('tokens used between two limit checks explain the difference', () => {
  const dir = `${root}/between`;
  const log = `${dir}/codex/sessions/r.jsonl`;
  const [t0, t1, t2] = [Date.now() - 6 * MIN, Date.now() - 3 * MIN, Date.now()];
  put(`${dir}/data/config.json`, JSON.stringify({ unusual: true }));
  put(log, lines([...codex.begin(ago(9 * MIN)), codex.tokens(ago(8 * MIN), 100), event(ago(8 * MIN), { type: 'task_complete' })]));
  collectIn(dir, { now: t0, limits: limit(t0, 20) });
  fs.appendFileSync(log, lines([codex.tokens(ago(4 * MIN), 5000)]));
  collectIn(dir, { now: t1 }); // reads the log, and no new limit
  assert.strictEqual(unusual(collectIn(dir, { now: t2, limits: limit(t2, 27) })), undefined);
  // Nothing was used here this time.
  assert.match(unusual(collectIn(dir, { now: t2 + 4 * MIN, limits: limit(t2 + 4 * MIN, 34) })), /^7 percentage points used without matching/);
});

test('a reply that is still being written can explain it too', () => {
  const now = Date.now();
  const before = { at: now - 5 * MIN, plan: 'p', resetsAt: 1, last: 20, local: 10 };
  const check = replying => activity.anomaly(before, { percent: 26, resetsAt: 1 }, now, 10, 'p', replying);
  assert.deepStrictEqual([Boolean(check(false)), check(true)], [true, null]);
});

test('a reserve is announced again after a free reset', { skip: !linux }, () => {
  const dir = `${root}/reserve`;
  const t0 = Date.now() - 20 * MIN;
  put(`${dir}/data/config.json`, JSON.stringify({ reserveCodex: 20 }));
  put(`${dir}/codex/sessions/r.jsonl`, lines([...codex.begin(ago(30 * MIN)), codex.tokens(ago(29 * MIN), 100)]));
  [82, 84, 5, 83].forEach((percent, i) => collectIn(dir, { now: t0 + i * 5 * MIN, limits: limit(t0 + i * 5 * MIN, percent) }));
  assert.strictEqual(sent(dir).filter(l => /reserve reached/.test(l)).length, 2);
});

test('what needs attention keeps the time it came up, also when it goes away for a moment', { skip: !linux }, () => {
  const dir = `${root}/came-up`;
  const t0 = Date.now() - 5 * 60 * MIN;
  put(`${dir}/data/config.json`, JSON.stringify({ reserveCodex: 20 }));
  put(`${dir}/codex/sessions/r.jsonl`, lines([...codex.begin(ago(301 * MIN)), codex.tokens(ago(300 * MIN), 100)]));
  // Minutes after the first reading, how much is used, and since when the reserve and the alert are there.
  for (const [min, percent, reserve, urgent] of [[0, 82, 0], [5, 97, 0, 5], [10, 5], [20, 97, 0, 5], [200, 97, 0, 5], [205, 5], [240, 97, 240, 240]]) {
    const { since } = collectIn(dir, { now: t0 + min * MIN, limits: limit(t0 + min * MIN, percent) });
    const of = kind => { const at = since[Object.keys(since).find(k => k.startsWith(`${kind}-codex`))]; return at && (at - t0) / MIN; };
    assert.deepStrictEqual([min, of('reserve'), of('urgent')], [min, reserve, urgent]);
  }
});

test('an alert that could not be shown stays one entry while its numbers change', { skip: !linux }, () => {
  const dir = `${root}/retry`;
  const t0 = Date.now() - 20 * MIN;
  put(`${dir}/codex/sessions/r.jsonl`, lines([...codex.begin(ago(30 * MIN)), codex.tokens(ago(29 * MIN), 100)]));
  const broken = `${dir}/broken`;
  put(`${broken}/notify-send`, '#!/bin/sh\nexit 1\n');
  fs.chmodSync(`${broken}/notify-send`, 0o755);
  const env = { PATH: `${broken}${path.delimiter}${process.env.PATH}` };
  const entries = r => r.notifications.filter(n => n.kind === 'limit').map(n => n.title);
  collectIn(dir, { now: t0, limits: limit(t0, 91), env });
  collectIn(dir, { now: t0 + 5 * MIN, limits: limit(t0 + 5 * MIN, 92), env });
  assert.deepStrictEqual(entries(collectIn(dir, { now: t0 + 6 * MIN, env })), ['Codex has 8% of the weekly limit left']);
});

test('an AI that is switched off, or only installed, is never suggested in an alert or an offer', { skip: !linux }, () => {
  const now = Date.now();
  const of = (used_percent, resets_at) => ({ at: new Date(now).toISOString(), windows: [{ name: '', used_percent, window_minutes: 300, resets_at }] });
  const end = Math.round((now + 240 * MIN) / 1000);
  const told = (name, { used, config }) => {
    const dir = `${root}/suggest-${name}`;
    put(`${dir}/codex/sessions/r.jsonl`, lines([...codex.begin(ago(30 * MIN)), codex.tokens(ago(29 * MIN), 100)]));
    fs.mkdirSync(`${dir}/gemini/antigravity`, { recursive: true });
    if (used) put(`${dir}/gemini/antigravity/brain/abababab-1111-4222-8333-444444444444/.system_generated/logs/transcript.jsonl`,
      lines([{ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: ago(60 * MIN), model: 'gemini-9-test-high', input_tokens: 100, output_tokens: 7, content: 'Done.' }]));
    for (const bin of ['agy', 'codex']) { put(`${dir}/bin/${bin}`, '#!/bin/sh\nexit 1\n'); fs.chmodSync(`${dir}/bin/${bin}`, 0o755); }
    put(`${dir}/data/config.json`, JSON.stringify(config));
    const r = collectIn(dir, { now, limits: { codex: of(95, end), antigravity: of(0, end) } });
    const alert = r.notifications.find(n => n.kind === 'limit');
    assert.match(alert.title, /^Codex has only 5% of the 5-hour limit left$/); // the alert itself always comes
    return [r.move?.to, alert.target, /Antigravity/.test(alert.body + sent(dir).join())];
  };
  assert.deepStrictEqual(told('on', { used: true, config: {} }), ['antigravity', 'antigravity', true]);
  assert.deepStrictEqual(told('off', { used: true, config: { showAntigravity: false } }), [undefined, undefined, false]);
  assert.deepStrictEqual(told('unused', { used: false, config: {} }), [undefined, undefined, false]);
  // An offer from before it was switched off goes away with the saved reading.
  const kept = config => {
    put(`${process.env.QUOTABOO_DATA_DIR}/config.json`, JSON.stringify(config));
    return aged({ generatedAt: ago(0), move: { from: 'codex', to: 'antigravity' }, tools: { antigravity: { own: 'Antigravity', limits: [] } }, folders: [], sessions: [] }).move;
  };
  assert.deepStrictEqual([kept({})?.to, kept({ showAntigravity: false }), kept({ switch: false })], ['antigravity', null, null]);
  fs.rmSync(`${process.env.QUOTABOO_DATA_DIR}/config.json`);
});

test('old: only the programs that show this chat and no other one may be closed with it', () => {
  const { programsOnlyFor } = require('../platform.js');
  const [A, B, C] = ['a', 'b', 'c'].map(x => `${x.repeat(8)}-cfd3-46c2-ace5-70887fee114c`);
  const running = [{ pid: 10, folder: '/srv', chat: A, start: 1000 }, { pid: 20, folder: '/srv', chat: B, start: 1000 }];
  const chat = (id, last, more) => ({ tool: 'codex', id, path: '/srv', host: 5, last, ...more });
  const of = (s, others = [], all = running) => programsOnlyFor(s, [s, ...others], all);
  assert.deepStrictEqual(of(chat(A, 500), [chat(B, 900)]), [10]);
  // C is open in one of the two since /new or /resume there, and nobody knows in which.
  assert.deepStrictEqual(of(chat(A, 500), [chat(B, 900), chat(C, 2000)]), []);
  assert.deepStrictEqual(of(chat(A, 500), [chat(C, 900)]), [10]); // not used since these began
  assert.deepStrictEqual(of(chat(A, 500), [chat(C, 2000, { host: 6 })]), [10]); // that one is in a side panel
  assert.deepStrictEqual(of(chat(C, 500)), []); // it can be in either
  // The only Codex in a folder, which two chats can be in.
  const one = [{ pid: 30, folder: '/srv', start: 1000 }];
  assert.deepStrictEqual([of(chat(A, 1500), [], one), of(chat(A, 1500), [chat(C, 2000)], one), of(chat(C, 2000), [chat(A, 900)], one)], [[30], [], [30]]);
  assert.deepStrictEqual([of(chat(A, 1, { pid: 7, inTerminal: true })), of(chat(A, 1, { pid: 7, inTerminal: false })), of({ ...chat(A, 1), tool: 'claude' })], [[7], [], []]);
});

test('old: on Windows and macOS a terminal counts as free for closing only when the whole list of programs says so', () => {
  const { inSameTerminal, runsOnly } = require('../platform.js');
  // VS Code > PowerShell > the small program that npm installs > node > Claude, and next to it a shell with a server.
  const all = new Map([[10, 0, 'C:\\Windows\\explorer.exe'], [20, 10, '"C:\\Programs\\Code.exe" --type=ptyHost'], [30, 20, 'C:\\Windows\\powershell.exe -NoExit'], [40, 30, 'cmd.exe /c claude.cmd'],
    [50, 40, '"C:\\Program Files\\nodejs\\node.exe" cli.js'], [60, 50, 'C:\\bin\\claude.exe'], [70, 20, 'pwsh.exe'], [80, 70, 'C:\\bin\\codex.exe'], [90, 70, 'python.exe -m http.server']]
    .map(([pid, parent, command]) => [pid, { parent, command }]));
  const line = inSameTerminal(60, all);
  assert.deepStrictEqual([line, inSameTerminal(80, all)], [[60, 50, 40, 30], [80, 70]]); // never VS Code itself
  assert.deepStrictEqual([runsOnly(30, line, all), runsOnly(70, [80, 70], all), runsOnly(70, line, all)], [true, false, false]);
  assert.strictEqual(runsOnly(30, line, new Map()), false); // the list couldn't be read
  // After a shared terminal was closed: the shell that showed it must be empty.
  const after = new Map([...all].filter(([pid]) => ![40, 50, 60].includes(pid)));
  assert.deepStrictEqual([runsOnly(30, [0, 30], after), runsOnly(30, [0, 30], all), runsOnly(70, [0, 70], after)], [true, false, false]);
});

test('old: chats not used for days or continued elsewhere are marked, never one that works, waits, stays or has no terminal', { skip: !linux }, async t => {
  const { execFileSync, spawn } = require('child_process');
  const dir = `${root}/old`;
  const now = Date.now();
  const names = ['resting', 'recent', 'moved', 'working', 'waiting', 'serving', 'kept', 'used', 'back', 'panel'];
  const id = n => `${String(names.indexOf(n)).repeat(8)}-1111-4222-8333-444444444444`;
  const procs = [];
  t.after(() => { for (const p of procs) try { process.kill(-p.pid); } catch { /* ended */ } });
  // Each one runs in a terminal of its own, except for the side panel.
  const open = async (name, line) => {
    const p = spawn(name === 'panel' ? 'setsid' : 'script', name === 'panel' ? ['sleep', '60'] : ['-qfc', `echo $$ > '${dir}/${name}.pid'; ${line || 'exec sleep 60'}`, '/dev/null'], { detached: true, stdio: 'ignore' });
    procs.push(p);
    if (name === 'panel') return p.pid;
    for (let i = 0; i < 200; i++) { const pid = Number(readJson(`${dir}/${name}.pid`, 0)); if (pid) return pid; await new Promise(ok => setTimeout(ok, 20)); }
    return assert.fail('no terminal');
  };
  fs.mkdirSync(dir, { recursive: true });
  const ages = { resting: 30 * 60, recent: 20 * 60, moved: 30, working: 30 * 60, waiting: 30 * 60, serving: 80 * 60, kept: 30 * 60, used: 30 * 60, back: 10, panel: 30 * 60 };
  for (const n of names) {
    const last = now - ages[n] * MIN;
    const pid = await open(n, n === 'serving' && 'bash -c "sleep 60; true" & exec sleep 60');
    const start = execFileSync('sh', ['-c', `sed 's/.*) //' /proc/${pid}/stat | cut -d' ' -f20`], { encoding: 'utf8' }).trim();
    put(`${dir}/claude/sessions/${pid}.json`, JSON.stringify({ pid, procStart: start, sessionId: id(n), cwd: dir, name: n, entrypoint: n === 'panel' ? 'claude-vscode' : 'cli', status: n === 'working' ? 'busy' : n === 'waiting' ? 'waiting' : 'idle', updatedAt: last }));
    put(`${dir}/claude/projects/p/${id(n)}.jsonl`, lines([{ type: 'assistant', timestamp: new Date(last).toISOString(), cwd: dir, message: { id: n, model: 'claude-opus-5-5', content: [], usage: { input_tokens: 10, output_tokens: 5 } } }]));
  }
  // Two went on in Codex, which has read the notes. One of them was used again since. A third was only meant to.
  const went = (n, minutes, target) => put(`${dir}/data/timeline/${n}.json`, JSON.stringify({ at: now - minutes * MIN, tool: 'claude', id: id(n), name: n, to: 'codex', target, notes: `${n}.md` }));
  went('moved', 29, 'x'); went('back', 20, 'y'); went('recent', 5);
  const last = n => now - ages[n] * MIN;
  put(`${dir}/data/stay-open.json`, JSON.stringify({ [`claude:${id('kept')}`]: { last: last('kept'), at: now }, [`claude:${id('used')}`]: { last: last('used') - 60e3, at: now } }));
  const marked = config => {
    put(`${dir}/data/config.json`, JSON.stringify(config));
    const r = collectIn(dir, { now });
    assert.strictEqual(r.sessions.length, names.length);
    assert.strictEqual(Boolean(r.since.old), r.sessions.some(s => s.old));
    return Object.fromEntries(r.sessions.filter(s => s.old).map(s => [s.name, s.old]).sort());
  };
  assert.deepStrictEqual(marked({}), { moved: { to: 'codex' }, resting: {}, serving: { command: true }, used: {} });
  assert.deepStrictEqual(marked({ closeAfter: '3' }), { moved: { to: 'codex' }, serving: { command: true } });
  assert.deepStrictEqual(marked({ closeAfter: 'off' }), {});
});

test('a chat gets a score from ten calls on, and its signals from the first', () => {
  const at = Date.now();
  const chat = count => ({ [`grok:chat-${count}`]: { rows: {}, last: { '/srv/boat': at }, activity: { at, reads: [], edits: [], count, repeats: 0, failures: 1, large: 0 } } });
  const scored = count => activity.report(chat(count), [], {}, { stallMinutes: 20 }).chats.map(c => [c.score, c.issues]);
  assert.deepStrictEqual(scored(1), [[null, ['1 failed call']]]);
  assert.deepStrictEqual(scored(9), [[null, ['1 failed call']]]);
  assert.deepStrictEqual(scored(10), [[90, ['1 failed call']]]);
});

test('the usual reply time is the middle one, so a reply that waited for you does not change it', () => {
  const at = Date.now();
  const times = [...Array(4).fill(MIN), 9 * 60 * MIN].map(ms => ({ model: 'opus', end: at, ms }));
  assert.deepStrictEqual({ ...activity.report({ 'claude:p/one.jsonl': { rows: {}, last: { x: at }, times } }, [], {}, { stallMinutes: 20 }).models.claude }, { opus: { count: 5, ms: MIN } });
});

test('right after a reset the pace of a limit is still known, for the planner', () => {
  const dir = `${root}/after-reset`;
  const t0 = Date.now();
  const use = (hours, n) => ({ timestamp: new Date(t0 - hours * 60 * MIN).toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: n }, last_token_usage: { input_tokens: 100000, cached_input_tokens: 0, output_tokens: 1000 } } } });
  put(`${dir}/codex/sessions/r.jsonl`, lines([{ timestamp: new Date(t0 - 30 * 60 * MIN).toISOString(), type: 'session_meta', payload: { id: 'r', cwd: '/srv/boat' } }, ...Array.from({ length: 20 }, (_, i) => use(20 - i, i + 1))]));
  const reset = Math.round((t0 + 60 * MIN) / 1000);
  const limits = { codex: { at: new Date(t0).toISOString(), plan: 'plus', windows: [{ used_percent: 40, window_minutes: 300, resets_at: reset }] } };
  const session = now => collectIn(dir, { now, limits }).tools.codex.limits.find(l => l.short === '5h');
  const before = session(t0);
  assert.ok(before.lasts.hours > 0 && before.perPercent > 0, JSON.stringify(before));
  const after = session(t0 + 62 * MIN);
  assert.ok(after.expired && !after.lasts && after.perPercent > 0, JSON.stringify(after));
});
