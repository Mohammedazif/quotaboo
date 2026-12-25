'use strict';
// Usage from several computers: what is shared, how it adds up, and that a file from elsewhere can do no harm.
const { root, linux, put, lines, readJson, sent, collectIn } = require('./helpers.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { read, newerLimits, valid } = require('../sync.js');
const { display } = require('../display.js');

const now = new Date(2026, 11, 20, 12).getTime();
const iso = ms => new Date(ms).toISOString();
const [A, B] = ['a'.repeat(16), 'b'.repeat(16)];
const [MIN, DAY] = [60e3, 864e5];

// Two computers with one shared folder. Each has used Codex, and one Claude too.
function computer(name, id, folder, tokens, more = []) {
  const dir = path.join(path.dirname(folder), name);
  const project = path.join(dir, 'zebra-shop');
  fs.mkdirSync(project, { recursive: true });
  put(`${dir}/claude/projects/p/chat-${id}.jsonl`, lines([{ type: 'user', timestamp: iso(now - 3 * 3600e3), cwd: project, message: { role: 'user', content: 'Paint the zebra' } },
    ...[[tokens, 0], ...more].map(([n, days], i) => ({ type: 'assistant', timestamp: iso(now - 2 * 3600e3 - days * DAY), cwd: project, message: { id: `m${i}`, model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: n, output_tokens: 0 } } }))]));
  put(`${dir}/data/config.json`, JSON.stringify({ setupDone: true, unusual: true, sync: { folder, name, id } }));
  return dir;
}
const shared = name => { const f = path.join(root, name, 'shared'); fs.mkdirSync(f, { recursive: true }); return f; };
const fileIn = (folder, id) => path.join(folder, `quotaboo-usage-${id}.json`);

test('several computers: each sees the totals of the other, and no name leaves', () => {
  const folder = shared('two');
  const [one, two] = [computer('Desk', A, folder, 1000), computer('Laptop', B, folder, 500, [[70, 3], [9, 40]])];
  assert.deepStrictEqual(collectIn(one, { now }).sync.computers, []);
  const r = collectIn(two, { now });
  assert.deepStrictEqual(r.sync.computers.map(c => [c.name, c.tools.claude.daily[29].input, c.tools.claude.models['claude-opus-5-5'].input]), [['Desk', 1000, 1000]]);
  const back = collectIn(one, { now: now + MIN }).sync.computers[0].tools.claude;
  assert.deepStrictEqual([back.daily[29].input, back.daily[26].input, back.daily.reduce((n, d) => n + d.input, 0)], [500, 70, 570]);
  for (const id of [A, B]) assert.ok(!/zebra|Paint|chat-/i.test(fs.readFileSync(fileIn(folder, id), 'utf8')));
  assert.deepStrictEqual(fs.readdirSync(folder).sort(), [A, B].map(id => `quotaboo-usage-${id}.json`)); // nothing left over
  // Privacy mode shows no names of computers or folders.
  const open = display({ ...r, settings: { ...r.settings, privacy: true } }, []);
  assert.ok(!/Desk|Laptop|shared/.test(JSON.stringify(open.sync)));
  assert.strictEqual(open.sync.computers[0].tools.claude.daily[29].input, 1000);
});

test('several computers: a file is written again only when needed', () => {
  const folder = shared('calm');
  const dir = computer('Desk', A, folder, 1000);
  const at = () => readJson(fileIn(folder, A)).at;
  collectIn(dir, { now });
  collectIn(dir, { now: now + 30 * MIN });
  assert.strictEqual(at(), now); // nothing new
  fs.appendFileSync(`${dir}/claude/projects/p/chat-${A}.jsonl`, lines([{ type: 'assistant', timestamp: iso(now + 31 * MIN), cwd: dir, message: { id: 'new', model: 'm', content: [], usage: { input_tokens: 5, output_tokens: 0 } } }]));
  collectIn(dir, { now: now + 32 * MIN });
  assert.strictEqual(at(), now + 32 * MIN);
  collectIn(dir, { now: now + 100 * MIN });
  assert.strictEqual(at(), now + 100 * MIN); // still running
  // The folder is gone: said in the settings, and everything else works.
  fs.renameSync(folder, `${folder}-away`);
  const r = collectIn(dir, { now: now + 200 * MIN });
  assert.match(r.sync.error, /is missing/);
  assert.strictEqual(r.tools.claude.all.input, 1005);
  assert.ok(!fs.existsSync(folder));
});

test('several computers: a newer limit counts only for the same plan and the same reset', () => {
  const resetsAt = now + DAY;
  const mine = () => ({ grok: { plan: 'SuperGrok', limitsAt: iso(now - 60 * MIN), limits: [{ label: 'Week', main: true, percent: 40, minutes: 10080, resetsAt, exact: 40.4 }] } });
  const other = (more = {}, limit = {}) => [{ name: 'Laptop', tools: { grok: { plan: 'supergrok', limitsAt: now - 5 * MIN, limits: [{ label: 'Week', percent: 55, minutes: 10080, resetsAt: resetsAt + 1000, ...limit }], ...more } } }];
  const after = others => { const t = mine(); newerLimits(t, others); return [t.grok.limits[0].percent, t.grok.limits[0].exact, t.grok.limitsFrom]; };
  assert.deepStrictEqual(after(other()), [55, undefined, 'Laptop']);
  const unchanged = [40, 40.4, undefined];
  assert.deepStrictEqual(after(other({ plan: 'SuperGrok Heavy' })), unchanged);
  assert.deepStrictEqual(after(other({ limitsAt: now - 90 * MIN })), unchanged);
  assert.deepStrictEqual(after(other({}, { resetsAt: resetsAt + 10 * MIN })), unchanged); // another account
  assert.deepStrictEqual(after(other({}, { percent: 10 })), unchanged);
  assert.deepStrictEqual(after(other({ limits: [] })), unchanged);
});

test('several computers: use on another one explains a drop, so there is no alert', { skip: !linux }, () => {
  const alerts = explained => {
    const folder = shared(explained ? 'explained' : 'unexplained');
    const [one, two] = [computer('Desk', A, folder, 1000), computer('Laptop', B, folder, 500)];
    const limit = (percent, at) => ({ codex: { at: iso(at), plan: 'plus', windows: [{ used_percent: percent, window_minutes: 10080, resets_at: (now + 2 * DAY) / 1000 }] } });
    const codex = (dir, at, n) => put(`${dir}/codex/sessions/2026/12/20/rollout-2026-12-20T10-00-00-${'1'.repeat(8)}-1111-4111-8111-${n.toString().padStart(12, '0')}.jsonl`, lines([
      { timestamp: iso(at), type: 'session_meta', payload: { id: `x${n}`, cwd: dir, source: 'cli' } }, { timestamp: iso(at), type: 'turn_context', payload: { cwd: dir, model: 'gpt-5.5-codex' } },
      { timestamp: iso(at), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: n }, last_token_usage: { input_tokens: n, cached_input_tokens: 0, output_tokens: 0 } } } }]));
    codex(one, now - 3600e3, 100); codex(two, now - 3600e3, 200);
    collectIn(two, { now, limits: limit(20, now) });
    collectIn(one, { now, limits: limit(20, now) });
    if (explained) codex(two, now + 8 * MIN, 300);
    collectIn(two, { now: now + 9 * MIN, limits: limit(30, now + 9 * MIN) });
    const r = collectIn(one, { now: now + 10 * MIN, limits: limit(30, now + 10 * MIN) });
    assert.strictEqual(r.tools.codex.all.input, 100);
    return sent(one).filter(l => /changed quickly/.test(l)).length;
  };
  assert.deepStrictEqual([alerts(false), alerts(true)], [1, 0]);
});

test('several computers: a damaged or made-up file does no harm', () => {
  const folder = shared('hostile');
  const good = { quotaboo: 'usage', version: 1, name: 'Laptop', at: now, tools: { claude: { all: 5, days: { '2026-12-20': [5, 0, 0] }, models: { m: [5, 0, 0] }, limits: [], limitsAt: null } } };
  const c = n => n.toString(16).padStart(16, '0');
  const bad = ['', '{', '[]', 'null', '7', '{"quotaboo":"usage"}', JSON.stringify({ ...good, version: 2 }), JSON.stringify({ ...good, tools: null }), JSON.stringify({ ...good, at: 'x' }), JSON.stringify({ ...good, at: now - 40 * DAY }), ' '.repeat(600 << 10) + JSON.stringify(good)];
  bad.forEach((text, i) => put(fileIn(folder, c(i + 1)), text));
  put(path.join(folder, `quotaboo-usage-${c(50)} (conflicted copy).json`), JSON.stringify(good)); // counting it would double the totals
  if (linux) { put(path.join(root, 'outside.json'), JSON.stringify(good)); fs.symlinkSync(path.join(root, 'outside.json'), fileIn(folder, c(60))); }
  assert.deepStrictEqual(read({ folder, id: A }, now), []);
  // Odd values inside a usable file.
  const odd = JSON.stringify({ ...good, name: 'Lap\u202etop\n\u0007 <b>x</b> '.padEnd(200, 'y'), at: now + 9 * DAY, tools: { evil: {}, claude: { plan: 7, all: -5, days: { '2026-12-20': [1e300, 'x', null], today: [1, 1, 1], '2026-12-19': 'no' }, models: { constructor: [1, 2, 3], 'a|b': [1, 1, 1] }, limitsAt: iso(now + DAY), limits: [null, 'x', { label: 'Week', percent: 900, minutes: 1, resetsAt: 1 }] } } }).replace('"claude":', '"__proto__":{"all":1},"claude":');
  put(fileIn(folder, c(70)), odd);
  const [r] = read({ folder, id: A }, now);
  assert.strictEqual(r.name.length, 40);
  assert.ok(r.name.startsWith('Laptop <b>'));
  assert.deepStrictEqual([r.at, Object.keys(r.tools), r.tools.claude], [now, ['claude'], { plan: '', all: 0, days: [['2026-12-20', [0, 0, 0]], ['2026-12-19', [0, 0, 0]]], models: [['constructor', [1, 2, 3]]], limitsAt: 0, limits: [] }]);
  const dir = computer('Desk', A, folder, 10);
  assert.strictEqual(collectIn(dir, { now }).sync.computers.length, 1);
  for (const s of [null, {}, { folder: 'x', id: A }, { folder: '/x', id: '../../x' }, { folder: 7, id: A }]) assert.ok(!valid(s));
});
