'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotaboo-'));
const linux = process.platform === 'linux';
Object.assign(process.env, { QUOTABOO_GEMINI_DIR: `${root}/gemini`, HOME: root, USERPROFILE: root, ...Object.fromEntries(['TMPDIR', 'TEMP', 'TMP'].map(k => [k, path.join(root, 'tmp')])), ...(linux ? {} : { QUOTABOO_SILENT: '1' }), CLAUDE_CONFIG_DIR: `${root}/claude`, CODEX_HOME: `${root}/codex`, GROK_HOME: `${root}/grok`, QUOTABOO_DATA_DIR: `${root}/data`, QUOTABOO_OFFLINE: '1' });
const { shortTime, collect, parseClaudeUsage, parseCodexLimits, codexWindow, codexExtras, claudeOffers, dueReminder, dueAlert, parseResetText, track, forecast, dayTime, projectOf, resetIsWorth, whatIsLeft, toCsv, claudeWindow, limitName, markWorking, scanLogs } = require('../collector.js');
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

// Alerts from made-up data must never reach the real desktop.
fs.mkdirSync(`${root}/quiet`);
fs.writeFileSync(`${root}/quiet/notify-send`, '#!/bin/sh\n', { mode: 0o755 });
process.env.PATH = `${root}/quiet:${process.env.PATH}`;

const ts = new Date().toISOString();
const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const lines = a => a.map(x => JSON.stringify(x) + '\n').join('');
// A recent "tried" time keeps the tests from calling the real commands.
put(`${root}/data/claude-limits.json`, JSON.stringify({ limits: [], tried: Date.now() }));
put(`${root}/data/codex-limits.json`, JSON.stringify({ tried: Date.now() }));
put(`${root}/data/plan-dates.json`, JSON.stringify({ claude: '2027-01-28' }));

test('parses claude /usage and ignores the breakdown below it', () => {
  const r = parseClaudeUsage("Intro\n\nCurrent session: 19% used · 36m of 5h · resets Dec 23, 6:30am (Asia/Kolkata)\nCurrent week (all models): 23% used · resets Dec 29, 2:30am (Asia/Kolkata)\n\nWhat's contributing to your usage?\nX: 5% used");
  assert.deepStrictEqual(r, [{ label: 'session', percent: 19, resetText: 'Dec 23, 6:30am' }, { label: 'week (all models)', percent: 23, resetText: 'Dec 29, 2:30am' }]);
});

test('claude: counts a reply once, and finishes a half-written line later', async () => {
  const msg = (id, entrypoint) => ({ type: 'assistant', timestamp: ts, entrypoint, message: { id, model: 'm', usage: { input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 10, output_tokens: 4 } } });
  const f = `${root}/claude/projects/p/a.jsonl`;
  const next = JSON.stringify(msg('b', 'claude-vscode')) + '\n';
  put(f, lines([msg('a', 'cli'), msg('a', 'cli')]) + next.slice(0, 50));
  let t = (await collect()).tools.claude;
  assert.deepStrictEqual(t.today, { input: 3, cached: 10, output: 4 });
  fs.appendFileSync(f, next.slice(50));
  await collect();
  t = (await collect()).tools.claude;
  assert.deepStrictEqual(t.today, { input: 6, cached: 20, output: 8 });
  assert.deepStrictEqual(Object.keys(t.sources).sort(), ['cli', 'extension']);
});

test('codex: skips repeated totals and reads limits', async () => {
  const tc = total => ({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: total }, last_token_usage: { input_tokens: 10, cached_input_tokens: 8, output_tokens: 3 } },
    rate_limits: { limit_id: 'codex', plan_type: 'plus', primary: { used_percent: 17, window_minutes: 300, resets_at: 1 }, secondary: { used_percent: 38, window_minutes: 10080, resets_at: 9999999999 } } } });
  put(`${root}/codex/sessions/r.jsonl`, lines([{ timestamp: ts, type: 'session_meta', payload: { originator: 'codex_vscode' } }, { timestamp: ts, type: 'turn_context', payload: { model: 'g' } }, tc(13), tc(13), tc(26)]));
  const t = (await collect()).tools.codex;
  assert.deepStrictEqual(t.models, { g: { input: 4, cached: 16, output: 6 } });
  assert.deepStrictEqual(Object.keys(t.sources), ['extension']);
  assert.deepStrictEqual(t.limits.map(l => [l.label, l.percent, l.expired]), [['Session (5h)', 17, true], ['Week', 38, false]]);
});

test('grok: replaces a session when its usage file changes', async () => {
  const f = `${root}/grok/sessions/w/s/usage.json`;
  const turn = { endedAt: ts, modelUsage: { k: { inputTokens: 10, cachedReadTokens: 6, outputTokens: 2 } } };
  put(f, JSON.stringify({ turns: [turn] }));
  await collect();
  put(f, JSON.stringify({ turns: [turn, turn] }));
  fs.utimesSync(f, new Date(), new Date(Date.now() + 5000));
  assert.deepStrictEqual((await collect()).tools.grok.today, { input: 8, cached: 12, output: 4 });
});

test('grok: an open chat shows its title and size', async () => {
  const dir = `${root}/grok/sessions/w/dddddddd-4`;
  put(`${dir}/summary.json`, JSON.stringify({ info: { cwd: root }, session_summary: 'First words', generated_title: 'Fix the poster' }));
  put(`${dir}/signals.json`, JSON.stringify({ contextTokensUsed: 212057, contextWindowTokens: 500000 }));
  put(`${root}/grok/active_sessions.json`, JSON.stringify(['dddddddd-4', 'eeeeeeee-5'].map(id => ({ session_id: id, pid: process.pid, cwd: root, opened_at: ts }))));
  const open = (await collect()).sessions.filter(s => s.tool === 'grok');
  fs.rmSync(`${root}/grok/active_sessions.json`);
  fs.rmSync(dir, { recursive: true });
  const of = id => { const { name, context, contextMax } = open.find(s => s.id === id); return { name, context, contextMax }; };
  assert.deepStrictEqual(of('dddddddd-4'), { name: 'Fix the poster', context: 212057, contextMax: 500000 });
  assert.deepStrictEqual(of('eeeeeeee-5'), { name: 'Untitled', context: 0, contextMax: 0 });
});

test('codex live: resets, credits and a window that has not started', () => {
  const at = new Date().toISOString();
  const soon = Math.floor(Date.now() / 1000);
  const main = { planType: 'plus', credits: { hasCredits: true, unlimited: false, balance: '12' },
    primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: soon + 300 * 60 }, secondary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: soon + 3600 } };
  const r = parseCodexLimits({ rateLimits: main, rateLimitsByLimitId: { codex: main }, rateLimitResetCredits: { availableCount: 2, credits: [{ status: 'available', expiresAt: soon + 86400 }] } });
  assert.deepStrictEqual(r.windows.map(w => codexWindow(w, at).idle), [true, false]);
  const [credits, resets] = codexExtras(r);
  assert.strictEqual(credits.value, '12');
  assert.match(resets.value, /^2 available, use by /);
});

test('uses the plan date the user entered', async () => {
  const t = (await collect()).tools.claude;
  assert.strictEqual(t.planEnds, '2027-01-28T12:00:00');
  assert.strictEqual(t.planEndsManual, true);
});

test('claude offers: shown while they last, only for plans that began before them', () => {
  const offer = { from: '2026-12-21T19:00:00Z', to: '2027-01-04T00:00:00Z', label: '2x', notice: 'you get up to 2x usage until Jan 3, plus a limit reset to use by Dec 24 at x' };
  const config = created => ({ oauthAccount: { subscriptionCreatedAt: created }, cachedGrowthBookFeatures: { a: true, b: null, c: offer } });
  const labels = (created, now) => claudeOffers(config(created), Date.parse(now)).map(o => o.label);
  assert.deepStrictEqual(labels('2026-09-28T00:00:00Z', '2026-12-25T07:58:00Z'), ['2x usage', 'Free reset']);
  assert.deepStrictEqual(labels('2026-09-28T00:00:00Z', '2026-12-25T08:00:00Z'), ['2x usage']);
  assert.deepStrictEqual(labels('2026-09-28T00:00:00Z', '2027-01-04T00:01:00Z'), []);
  assert.deepStrictEqual(labels('2026-12-22T00:00:00Z', '2026-12-23T00:00:00Z'), []);
});

test('reminders: the most urgent one due, and none after expiry', () => {
  const end = 1e12;
  assert.deepStrictEqual([30, 23, 15, 3, 0.5, 0, -1].map(h => dueReminder(end, end - h * 3600e3)), [null, 24, 16, 4, 1, null, null]);
});

test('claude reset times are read as local time, across new year too', () => {
  const near = new Date(2026, 11, 30, 12).getTime();
  assert.strictEqual(parseResetText('Dec 29, 2:30am', near), new Date(2026, 11, 29, 2, 30).getTime());
  assert.strictEqual(parseResetText('Jan 2, 4pm', near), new Date(2027, 0, 2, 16).getTime());
  assert.strictEqual(parseResetText('12am', near), new Date(2026, 11, 31).getTime());
  assert.strictEqual(parseResetText('soon', near), null);
  assert.strictEqual(dayTime(new Date(2026, 11, 25, 13, 29)), '25 Dec, 1:29 pm');
});

test('forecast: early, on track, running out, and after a reset part-way through', () => {
  const h = 3600e3;
  const start = new Date(2026, 11, 22).getTime();
  const week = percent => ({ percent, minutes: 10080, resetsAt: start + 168 * h });
  const fresh = { from: 0, base: 0 };
  assert.strictEqual(forecast(week(5), start + 6 * h, fresh), null);
  assert.deepStrictEqual(forecast(week(25), start + 84 * h, fresh), { over: false, text: 'About 50% left at reset' });
  assert.deepStrictEqual(forecast(week(50), start + 48 * h, fresh), { over: true, text: 'Runs out Sat 26 Dec, 12 am', short: 'could run out Sat 12 am' });
  const history = {};
  track(history, 'k', week(70), start + 60 * h);
  const reset = track(history, 'k', week(0), start + 84 * h);
  assert.deepStrictEqual([reset.from, reset.base], [start + 84 * h, 0]);
  assert.strictEqual(forecast(week(10), start + 126 * h, reset).text, 'About 80% left at reset');
});

test('alerts at 80 and 95', () => {
  assert.deepStrictEqual([79, 80, 94, 95, 100].map(dueAlert), [null, 80, 80, 95, 95]);
});

// Runs the whole collector with a stand-in notify-send that records what it was asked to show.
const h = 3600e3;
const by = Date.parse('Dec 24, 2026 23:59 GMT-0800');
function runAt(now, dir, codex = {}) {
  const { execFileSync } = require('child_process');
  put(`${dir}/bin/notify-send`, `#!/bin/sh\necho "$4 $5" >> "${dir}/sent"\n`);
  fs.chmodSync(`${dir}/bin/notify-send`, 0o755);
  put(`${dir}/claude/.claude.json`, JSON.stringify({ oauthAccount: { subscriptionCreatedAt: '2026-09-28T00:00:00Z' }, cachedGrowthBookFeatures: { x: { from: '2026-12-21T19:00:00Z', to: '2027-01-04T00:00:00Z', notice: 'a limit reset to use by Dec 24' } } }));
  if (!fs.existsSync(`${dir}/data/config.json`)) put(`${dir}/data/config.json`, JSON.stringify({ budget: false }));
  put(`${dir}/data/claude-limits.json`, JSON.stringify({ tried: now }));
  fs.mkdirSync(`${dir}/codex`, { recursive: true });
  put(`${dir}/data/codex-limits.json`, JSON.stringify({ tried: now, at: new Date(now).toISOString(), ...codex }));
  const code = `const n=${now},D=Date;globalThis.Date=class extends D{constructor(...a){if(a.length)super(...a);else super(n)}static now(){return n}};require(${JSON.stringify(path.resolve(__dirname, '../collector.js'))}).collect()`;
  execFileSync(process.execPath, ['-e', code], { env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_DATA_DIR: `${dir}/data` } });
  try { return fs.readFileSync(`${dir}/sent`, 'utf8').trim().split('\n'); } catch { return []; }
}

test('reminders: sent once, and not after the reset is marked as used', { skip: !linux }, () => {
  assert.deepStrictEqual([30, 23, 22, 3].map(x => runAt(by - x * h, `${root}/r1`).length), [0, 1, 1, 2]);
  put(`${root}/r2/data/reminders/claude-reset-${by}-used`, '');
  assert.strictEqual(runAt(by - 3 * h, `${root}/r2`).length, 0);
});

test('limit alerts: once per level, and again after a reset or in a new window', { skip: !linux }, () => {
  const now = by - 100 * h;
  const at = (hours, used_percent, end = 60) => runAt(now + hours * h, `${root}/a1`, { windows: [{ name: '', used_percent, window_minutes: 10080, resets_at: (now + end * h) / 1000 }] });
  assert.deepStrictEqual([at(0, 70), at(1, 82), at(2, 85), at(3, 96), at(4, 0), at(5, 81), at(61, 81, 200)].map(s => s.length), [0, 1, 1, 2, 2, 3, 4]);
  assert.match(at(62, 81, 200)[0], /^Codex has 18% of the weekly limit left Resets in /);
});

test('folders: subfolders roll up to the project, containers do not swallow projects', { skip: !linux }, () => {
  const home = fs.mkdtempSync(path.join(os.homedir(), '.quotaboo-test-'));
  try {
    for (const d of ['docs/repo/.git', 'docs/repo/src/deep', 'docs/box/repo2/.git', 'docs/box/plain/sub']) fs.mkdirSync(`${home}/${d}`, { recursive: true });
    const at = d => path.relative(home, projectOf(path.join(home, d), new Map([[`container:${home}`, true], [`container:${home}/docs`, true]])));
    assert.strictEqual(at('docs/repo/src/deep'), 'docs/repo');
    assert.strictEqual(at('docs/box/repo2'), 'docs/box/repo2');
    assert.strictEqual(at('docs/box/plain/sub'), 'docs/box/plain');
    assert.strictEqual(at('docs/box'), 'docs/box');
    assert.strictEqual(at('docs/moved/away'), 'docs/moved');
    assert.strictEqual(projectOf(path.join(os.tmpdir(), 'x/y'), new Map()), os.tmpdir());
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('folders: totals and working now, with old totals carried over', async () => {
  const dir = `${root}/f1`;
  const msg = (id, cwd, min) => ({ type: 'assistant', timestamp: new Date(Date.now() - min * 60e3).toISOString(), cwd, message: { id, model: 'm', usage: { input_tokens: 5, output_tokens: 1 } } });
  put(`${dir}/claude/projects/p/a.jsonl`, lines([msg('a', '/srv/one', 1), msg('b', '/srv/one', 0), msg('c', '/srv/two', 30)]));
  for (const n of ['claude', 'codex']) put(`${dir}/data/${n}-limits.json`, JSON.stringify({ tried: Date.now() }));
  put(`${dir}/data/state.json`, JSON.stringify({ version: 1, files: { 'claude:gone.jsonl': { offset: 1, rows: { '2026-01-01|cli|m': [100, 0, 0] } }, 'claude:p/a.jsonl': { offset: 1, rows: { '2026-01-01|cli|m': [999, 0, 0] } } } }));
  const out = require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../collector.js')], { env: { ...process.env, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_DATA_DIR: `${dir}/data` } });
  const d = JSON.parse(out);
  assert.deepStrictEqual(d.folders.map(f => [f.name, f.d30.input, f.activeTools]), [['one', 10, ['claude']], ['two', 5, []]]);
  assert.strictEqual(d.tools.claude.all.input, 115);
  assert.deepStrictEqual(d.folders.map(f => [Object.keys(f.by), f.by.claude.d30.input]), [[['claude'], 10], [['claude'], 5]]);
});

test('an update from the last version keeps what its deleted logs said', () => {
  const dir = `${root}/f2`;
  for (const n of ['claude', 'codex']) put(`${dir}/data/${n}-limits.json`, JSON.stringify({ tried: Date.now() }));
  put(`${dir}/codex/sessions/r.jsonl`, '');
  const before = JSON.stringify({ version: 6, files: { 'codex:gone.jsonl': { offset: 1, rows: { '2026-01-01|cli|m': [100, 0, 0] } } }, peaks: { codex: { 1770000000000: 61 } } });
  put(`${dir}/data/state-6.json`, before);
  const out = require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../collector.js')], { env: { ...process.env, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_DATA_DIR: `${dir}/data` } });
  assert.strictEqual(JSON.parse(out).tools.codex.all.input, 100);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(`${dir}/data/state-9.json`, 'utf8')).peaks, { codex: { 1770000000000: 61 } });
  assert.strictEqual(fs.readFileSync(`${dir}/data/state-6.json`, 'utf8'), before); // a window with the old version may still use it
});

test('free reset advice: week nearly full, or session full on the last day', () => {
  const l = (week, session) => [{ label: 'Week', percent: week }, { label: 'Session (5h)', percent: session }];
  assert.deepStrictEqual([[84, 99, 48], [85, 0, 48], [40, 95, 23], [40, 94, 23]].map(([w, s, left]) => resetIsWorth(l(w, s), left * h, 0)), [false, true, true, false]);
});

test('what is left: compares like with like', () => {
  const tool = (name, week, session, extra) => ({ name, installed: true, limits: [{ label: 'Session (5h)', percent: session, resetLabel: 'Y' }, { label: 'Week', percent: week, resetLabel: 'X' }], ...extra });
  const texts = r => r.lines.map(l => `${l.label}: ${l.text}`);
  const r = whatIsLeft({ claude: tool('Claude', 29, 36), codex: tool('Codex', 46, 3) });
  assert.deepStrictEqual(texts(r), ['5-hour left: Codex 97% · Claude 64%', 'Weekly left: Claude 71% · Codex 54%']);
  assert.strictEqual(r.note, null);
  assert.strictEqual(whatIsLeft({ claude: tool('Claude', 29, 100), codex: tool('Codex', 46, 3) }).note, 'Claude is at its limit until Y');
  assert.strictEqual(whatIsLeft({ claude: tool('Claude', 29, 36), grok: tool('Grok', 0, 0, { dormant: true }) }), null);
  // Percentages of different plans can't be compared, so once it is known, how long each lasts.
  const lasts = (hours, short) => ({ lasts: { hours, short } });
  assert.deepStrictEqual(texts(whatIsLeft({ claude: tool('Claude', 60, 72, lasts(1.2, '~1 h')), codex: tool('Codex', 67, 49, lasts(1.5, '~1.5 h')), grok: tool('Grok', 8, 0, lasts(0.3, '~20 min')), antigravity: tool('Antigravity', 0, 0) })),
    ['Work left: Codex ~1.5 h · Claude ~1 h · Grok ~20 min']);
});

test('limit is back: only after it was used up, and once', { skip: !linux }, () => {
  const now = by - 200 * h;
  const at = (hours, used_percent, end) => runAt(now + hours * h, `${root}/b1`, { windows: [{ name: '', used_percent, window_minutes: 300, resets_at: (now + end * h) / 1000 }] });
  at(0, 97, 1);
  const sent = at(1.1, 0, 6);
  assert.match(sent[sent.length - 1], /^Codex: 5-hour limit has reset/);
  assert.strictEqual(at(1.2, 5, 6).length, sent.length);
  assert.strictEqual(at(6.1, 0, 11).length, sent.length);
});

test('weekly summary: Monday after 9, once, about the previous Monday to Sunday', { skip: !linux }, () => {
  const dir = `${root}/w1`;
  const monday = new Date(2026, 11, 28, 10).getTime();
  const msg = (id, days, n) => ({ type: 'assistant', timestamp: new Date(monday - days * 24 * h).toISOString(), cwd: '/srv/one', message: { id, model: 'm', usage: { input_tokens: n, output_tokens: 0 } } });
  put(`${dir}/claude/projects/p/a.jsonl`, lines([msg('a', 0, 9e6), msg('b', 1, 1e6), msg('c', 7, 2e6), msg('d', 8, 2e6)]));
  assert.strictEqual(runAt(monday - 2 * h, dir).length, 0);
  assert.deepStrictEqual(runAt(monday, dir), ['Last week: 3.0M tokens 50% more than the previous week. Top folders: one (3.0M).']);
  assert.strictEqual(runAt(monday + 26 * h, dir).length, 1);
});

test('csv: quotes awkward folder names', () => {
  assert.strictEqual(toCsv({ files: { 'claude:a': { rows: { '2026-12-01|cli|m|/x/a, "b"': [1, 2, 3] } } } }).split('\n')[1], '2026-12-01,claude,cli,m,"/x/a, ""b""",1,2,3');
});

const insights = require('../insights.js');

test('daily budget: an even share, counted from the start of the day', () => {
  const now = new Date(2026, 11, 23, 12).getTime();
  const l = percent => ({ percent, minutes: 10080, resetsAt: new Date(2026, 11, 27).getTime() });
  const mem = { from: 0, day: { midnight: new Date(2026, 11, 22).getTime(), percent: 10, since: 0 } };
  assert.deepStrictEqual(insights.dailyBudget(l(20), mem, now), { budget: 20, used: 0, over: false, text: 'Today: 0% of 20% daily budget used' });
  assert.deepStrictEqual([insights.dailyBudget(l(32), mem, now).used, insights.dailyBudget(l(41), mem, now).over], [12, true]);
  assert.strictEqual(insights.dailyBudget(l(2), mem, now).used, 0); // after a free reset
});

test('buddy: worried when one tool runs low, asleep only when all are used up', () => {
  const t = (name, ...p) => ({ name, limits: p.map(percent => ({ short: 'wk', percent })) });
  const m = (...a) => { const r = insights.mood(a); return [r.mood, r.level]; };
  assert.deepStrictEqual([m(t('A', 10, 30)), m(t('A', 85), t('B', 20)), m(t('A', 100), t('B', 20)), m(t('A', 100), t('B', 100)), m(t('A'))],
    [['happy', 70], ['worried', 80], ['worried', 80], ['asleep', 0], ['happy', 100]]);
});

test('headline: judges by how long the rest lasts on each plan, never by a percentage alone', () => {
  const t = (name, percent, hours, over) => ({ name, limits: [{ short: 'wk', percent, forecast: { over } }], lasts: hours && { hours, text: `about ${hours} h of work` } });
  const say = (...a) => insights.mood(a).text;
  assert.deepStrictEqual([say(t('A', 8, 0.5)), say(t('A', 8)), say(t('A', 8), t('B', 30)), say(t('A', 60, 20)), say(t('A', 8, 4)), say(t('A', 8, 0.5), t('B', 60, 2)),
    say(t('A', 40, 20, true)), say(t('A', 40, 20, true), t('B', 40, 9, true), t('C', 5, 50)), say(t('A', 40, 2, true), t('B', 40, 2, true), t('C', 40, 2, true)), say(t('A', 100), t('B', 8, 0.5), t('C', 60, 4))],
  ['About 0.5 h of work left', '92% left', 'A has 92% left', 'Plenty left', 'Enough left', 'B has about 2 h of work left',
    'A may run out early', 'A and B may run out early', '3 AIs may run out early', 'A is used up. C has 40% left']);
  assert.strictEqual(insights.mood([t('A', 8, 0.5), t('B', 60, 4)]).level, 40); // the tank shows the one that lasts longest
  // All that is true now, the most serious first. One that is nearly used up isn't also called early.
  const alerts = (...a) => insights.mood(a).alerts;
  assert.deepStrictEqual(alerts(t('A', 40, 20, true), t('B', 90, 1, true), t('C', 100, 0, true), t('D', 5, 50)), ['C is used up. D has 95% left', 'B is running low: 10% left', 'A may run out early']);
  assert.deepStrictEqual([alerts(t('A', 8, 0.5)), alerts(t('A', 100)), alerts()], [[], ['All limits used up'], []]);
});

test('how long it lasts: measured from your use, remembered per window, and rough numbers are left out', () => {
  const now = new Date(2026, 5, 10, 12, 30).getTime();
  const by = { '2026-06-10 09': 9e5, '2026-06-10 11': 4e5, '2026-06-10 12': 1e5 };
  const l = (percent, more) => ({ percent, minutes: 300, resetsAt: new Date(2026, 5, 10, 16, 0).getTime(), ...more });
  const h = () => ({ resetsAt: l(0).resetsAt, from: 0, base: 0 });
  const seen = {};
  // 500K used since 11:00 is 10%, so 90% is worth 4.5M: 9 hours at 500K an hour.
  assert.deepStrictEqual(insights.lasting(l(10), h(), by, 5e5, seen, now), { hours: 9, text: 'about 9 h of work', short: '~9 h' });
  assert.deepStrictEqual(seen, { [l(0).resetsAt]: 5e4 });
  assert.strictEqual(insights.lasting(l(4), h(), by, 5e5, {}, now), null); // too little to tell
  assert.strictEqual(insights.lasting(l(0.4, { exact: 0.4484 }), h(), by, 5e5, {}, now), null);
  assert.strictEqual(insights.lasting(l(2, { exact: 2 }), h(), by, 5e5, {}, now).hours, 49);
  assert.strictEqual(insights.lasting(l(0), null, {}, 5e5, seen, now).hours, 10); // a new window uses what earlier ones were worth
  assert.strictEqual(insights.lasting(l(100), h(), by, 5e5, seen, now), null);
  // From the first reading on it is exact, whatever was used elsewhere before.
  const mem = h();
  insights.lasting(l(40), mem, by, 5e5, {}, now);
  assert.strictEqual(insights.lasting(l(50), mem, { ...by, '2026-06-10 12': 6e5 }, 5e5, {}, now).hours, 3.75); // 50% at 50K each, at this window's faster pace
});

test('how long you can go on: until the first limit that runs out before it resets', () => {
  const l = (hours, reset) => ({ short: '5h', lasts: { hours }, resetsAt: reset * h });
  const go = (...limits) => (insights.staying({ limits }, 0) || {}).hours;
  assert.deepStrictEqual([go(l(1, 3), l(40, 90)), go(l(6, 3), l(40, 30)), go(l(6, 3), l(4, 30)), go({ short: 'wk' })], [1, 40, 4, undefined]);
  const pace = insights.usualPace({ a: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`2026-06-0${1 + (i % 9)} ${10 + i}`, i + 1])), b: { '2026-06-01 09': 500 } }, new Date(2026, 5, 9).getTime());
  assert.deepStrictEqual([pace('a'), pace('b'), insights.usualPace({ a: { '2026-06-01 09': 5 } }, new Date(2026, 5, 9).getTime())('a')], [6, 7, null]);
});

test('kinds of limits: a plan can have a 5-hour, daily, weekly or monthly one, or only some', () => {
  const kind = min => { const w = codexWindow({ used_percent: 10, window_minutes: min, resets_at: 9999999999 }, ts); return [w.label, limitName(w)]; };
  assert.deepStrictEqual([300, 299, 1440, 10080, 43200, 44640, 4320, 180].map(kind), [['Session (5h)', '5-hour limit'], ['Session (5h)', '5-hour limit'], ['Day', 'Daily limit'], ['Week', 'Weekly limit'],
    ['Month', 'Monthly limit'], ['Month', 'Monthly limit'], ['3-day', '3-day limit'], ['3-hour', '3-hour limit']]);
  assert.strictEqual(limitName(codexWindow({ name: 'Mini', used_percent: 1, window_minutes: 10080, resets_at: 9999999999 }, ts)), 'Mini Week');
  assert.deepStrictEqual(parseClaudeUsage('Current month: 23% used · resets Dec 29, 2:30am (Asia/Kolkata)').map(l => limitName(claudeWindow(l, ts))), ['Monthly limit']);
});

test('plans with other limits: a monthly plan and one with only a 5-hour limit work everywhere', { skip: !linux }, () => {
  const soon = Date.now() + 2 * h;
  const run = (name, windows) => {
    const dir = `${root}/${name}`;
    const line = (id, min) => ({ type: 'event_msg', timestamp: new Date(Date.now() - min * 60e3).toISOString(), payload: { type: 'token_count', info: { total_token_usage: { total_tokens: id }, last_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 0 } } } });
    put(`${dir}/codex/sessions/r.jsonl`, lines([{ timestamp: ts, type: 'session_meta', payload: { id: 'r', cwd: '/srv/one' } }, line(1, 3), line(2, 2)]));
    put(`${dir}/data/codex-limits.json`, JSON.stringify({ tried: Date.now(), at: ts, plan: 'free', windows }));
    put(`${dir}/data/claude-limits.json`, JSON.stringify({ limits: [], tried: Date.now() }));
    const out = require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../collector.js')], { env: { ...process.env, QUOTABOO_SILENT: '1', CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_GEMINI_DIR: `${dir}/gemini`, QUOTABOO_DATA_DIR: `${dir}/data` } });
    return JSON.parse(out);
  };
  const month = run('month', [{ name: '', used_percent: 20, window_minutes: 43200, resets_at: (Date.now() + 10 * 24 * h) / 1000 }]);
  const m = month.tools.codex;
  assert.deepStrictEqual([m.free, m.period, m.limits[0].short, m.limits[0].name, m.room], [true, 'month', 'mo', 'Monthly limit', '80% of month left']);
  assert.deepStrictEqual([m.limits[0].budget.budget > 0, month.folders[0].by.codex.weekShare, month.costs.codex.length], [true, 20, 1]);
  const day = run('hours', [{ name: '', used_percent: 20, window_minutes: 300, resets_at: soon / 1000 }]);
  const f = day.tools.codex;
  assert.deepStrictEqual([f.limits.map(l => l.short), f.room, f.limits[0].budget, day.folders[0].by.codex.weekShare, day.costs.codex, day.buddy.codex.text], [['5h'], '80% of 5h left', undefined, undefined, undefined, '80% left']);
});

test('saved reading: shown at once, without what is no longer true', { skip: !linux }, () => {
  const dir = `${root}/kept`;
  for (const n of ['claude', 'codex']) put(`${dir}/data/${n}-limits.json`, JSON.stringify({ tried: Date.now(), ...(n === 'codex' ? { at: ts, plan: 'plus', windows: [{ name: '', used_percent: 90, window_minutes: 300, resets_at: (Date.now() + h) / 1000 }, { name: '', used_percent: 40, window_minutes: 10080, resets_at: (Date.now() + 50 * h) / 1000 }] } : {}) }));
  put(`${dir}/codex/sessions/r.jsonl`, lines([{ timestamp: ts, type: 'session_meta', payload: { id: 'r', cwd: '/srv/one' } }, { type: 'event_msg', timestamp: ts, payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 1 }, last_token_usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 0 } } } }]));
  const env = { ...process.env, QUOTABOO_SILENT: '1', CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_GEMINI_DIR: `${dir}/gemini`, QUOTABOO_DATA_DIR: `${dir}/data` };
  const run = (...args) => require('child_process').spawnSync(process.execPath, [path.resolve(__dirname, '../collector.js'), ...args], { env, encoding: 'utf8' });
  assert.strictEqual(JSON.parse(run('--saved').stdout), null);
  const first = run('--progress');
  assert.match(first.stderr, /^(progress \d+\n)*progress 100\n$/);
  assert.strictEqual(JSON.parse(first.stdout).buddy.all.text, 'Codex is running low: 10% left');
  const file = `${dir}/data/latest-3.json`;
  const old = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(old.folders[0].activeTools, ['codex']);
  // Used again for a while, but not once a setting is another one.
  assert.strictEqual(JSON.parse(run().stdout).generatedAt, old.generatedAt);
  put(`${dir}/data/config.json`, JSON.stringify({ showGrok: false }));
  const other = JSON.parse(run().stdout);
  assert.deepStrictEqual([other.settings.showGrok, other.generatedAt === old.generatedAt], [false, false]);
  const reset = l => ({ ...l, ...(l.short === '5h' ? { resetsAt: Date.now() - 60e3 } : {}) });
  fs.writeFileSync(file, JSON.stringify({ ...old, generatedAt: new Date(Date.now() - 3 * h).toISOString(), tools: { ...old.tools, codex: { ...old.tools.codex, limits: old.tools.codex.limits.map(reset) } } }));
  const now = JSON.parse(run('--saved').stdout);
  assert.deepStrictEqual([now.tools.codex.limits.map(l => Boolean(l.expired)), now.buddy.all.text, now.folders[0].activeTools, now.folders[0].working], [[true, false], '60% left', [], []]);
});

test('start-up: Buddy loads the first time, later the last reading shows at once', { skip: !linux }, async () => {
  const dir = `${root}/start`;
  const windows = [{ name: '', used_percent: 40, window_minutes: 10080, resets_at: (Date.now() + 50 * h) / 1000 }];
  for (const n of ['claude', 'codex']) put(`${dir}/data/${n}-limits.json`, JSON.stringify({ tried: Date.now() + h, ...(n === 'codex' ? { at: ts, plan: 'plus', windows } : {}) }));
  put(`${dir}/data/config.json`, JSON.stringify({ setupDone: true, status: false }));
  put(`${dir}/codex/sessions/r.jsonl`, lines([{ timestamp: ts, type: 'session_meta', payload: { id: 'r', cwd: '/srv/one' } }, { type: 'event_msg', timestamp: ts, payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 1 }, last_token_usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 0 } } } }]));
  const env = { ...process.env, QUOTABOO_SILENT: '1', CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_GEMINI_DIR: `${dir}/gemini`, QUOTABOO_DATA_DIR: `${dir}/data` };
  const start = wait => new Promise((resolve, reject) => require('child_process').execFile(process.execPath, [path.join(__dirname, 'start-extension.js'), String(wait)], { env }, (err, out) => (err ? reject(err) : resolve(out.trim().split('\n')))));
  assert.deepStrictEqual(await start(0), ['Buddy is loading', 'progress false', 'progress true', 'new: 60% left, sizes false, bar $(graph) Codex wk 40%', 'new: 60% left, sizes true, bar $(graph) Codex wk 40%']);
  // Three hours later, with a limit check that has a different answer.
  const file = `${dir}/data/latest-3.json`;
  const old = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...old, generatedAt: new Date(Date.now() - 3 * h).toISOString() }));
  put(`${dir}/data/codex-limits.json`, JSON.stringify({ tried: Date.now() + h, at: ts, plan: 'plus', windows: [{ ...windows[0], used_percent: 45 }] }));
  for (const wait of [0, 1500]) { // the page is ready before or after the data
    const steps = await start(wait);
    if (!wait) assert.deepStrictEqual(steps.filter(s => !/^progress/.test(s)), ['Buddy is loading', 'saved: 60% left, sizes true, bar $(graph) Codex wk 40%', 'new: 55% left, sizes true, bar $(graph) Codex wk 45%']);
    else assert.deepStrictEqual(steps, ['Buddy is loading', 'new: 55% left, sizes true, bar $(graph) Codex wk 45%']);
  }
});

test('reading many logs pauses now and then, so limit checks get their answers in time', async () => {
  const files = Array.from({ length: 30 }, (_, i) => { put(`${root}/many/${i}.jsonl`, '{}\n'); return `${root}/many/${i}.jsonl`; });
  let turns = 0;
  const other = setInterval(() => { turns++; }, 1);
  const state = { files: {} };
  await scanLogs(state, 'claude', files, f => f, () => { const until = Date.now() + 20; while (Date.now() < until); });
  clearInterval(other);
  assert.ok(turns >= 2, `${turns} turns`);
  assert.strictEqual(Object.keys(state.files).length, 30);
});

test('first start and restart: the dashboard opens by itself once, and a tab that lost its connection is replaced', { skip: !linux }, async () => {
  const windows = [{ name: '', used_percent: 40, window_minutes: 10080, resets_at: (Date.now() + 50 * h) / 1000 }];
  const start = (name, config, ...how) => new Promise((resolve, reject) => {
    const dir = `${root}/${name}`;
    for (const n of ['claude', 'codex']) put(`${dir}/data/${n}-limits.json`, JSON.stringify({ tried: Date.now() + h, ...(n === 'codex' ? { at: ts, plan: 'plus', windows } : {}) }));
    if (config) put(`${dir}/data/config.json`, JSON.stringify(config));
    put(`${dir}/codex/sessions/r.jsonl`, lines([{ timestamp: ts, type: 'session_meta', payload: { id: 'r', cwd: '/srv/one' } }, { type: 'event_msg', timestamp: ts, payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 1 }, last_token_usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 0 } } } }]));
    const env = { ...process.env, QUOTABOO_SILENT: '1', CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_GEMINI_DIR: `${dir}/gemini`, QUOTABOO_DATA_DIR: `${dir}/data` };
    require('child_process').execFile(process.execPath, [path.join(__dirname, 'start-extension.js'), '0', ...how], { env }, (err, out) => (err ? reject(err) : resolve(out.trim().split('\n').filter(s => !/^progress/.test(s))))); // only shown when the first reading is slow
  });
  const [first, done, behind, left, kept] = await Promise.all([start('new1', null, 'new'), start('new2', { setupDone: true }, 'new'), start('new3', null, 'new', 'behind'), start('left', { setupDone: true }, 'left'), start('kept', { setupDone: true }, 'kept')]);
  // It is remembered as soon as there are numbers. On a busy computer that can be before the page is ready.
  assert.deepStrictEqual(first.filter(s => /^remembers/.test(s)), ['remembers setupShown']);
  assert.deepStrictEqual(first.filter(s => !/^remembers/.test(s)), ['opens by itself', 'Buddy is loading', 'page setup', 'new: 60% left, sizes false, bar $(graph) Codex wk 40%', 'new: 60% left, sizes true, bar $(graph) Codex wk 40%']);
  assert.deepStrictEqual([done, behind], Array(2).fill(['stays closed, bar $(graph) Codex wk 40%'])); // set up before, or another window is in use
  // Disabling and enabling the extension leaves its tab without a connection. It is replaced in the same place.
  assert.deepStrictEqual(left.slice(0, 3), ['new tab in {"viewColumn":2,"preserveFocus":true}', 'closes 1 tab', 'Buddy is loading']);
  assert.match(left[3], /^new: 60% left/);
  assert.ok(kept.some(x => /^new: 60% left/.test(x)) && !kept.some(x => /new tab|closes|closed/.test(x)), kept.join(', ')); // after a reload
});

test('working now: only where an AI is replying at this moment, others say when', () => {
  const now = Date.now();
  const own = last => ({ last, lastLabel: 'earlier' });
  const folders = [{ path: '/a', last: now, lastLabel: 'x', activeTools: ['claude'], by: { claude: own(now), codex: own(now - 5 * h) } }, { path: '/b', last: now - 4 * 60e3, lastLabel: 'y', activeTools: ['codex'], by: { codex: own(now - 4 * 60e3) } }];
  markWorking(folders, [{ tool: 'claude', at: '/a', busy: true }, { tool: 'codex', at: '/a', busy: true }, { tool: 'codex', at: '/b', busy: false }]);
  assert.deepStrictEqual(folders.map(f => [f.working, f.activeTools, f.agoLabel]), [[['claude', 'codex'], ['claude', 'codex'], '1 min ago'], [[], ['codex'], '4 min ago']]);
  assert.strictEqual(folders[0].by.codex.agoLabel, 'earlier');
});

test('where it went: folder shares count only this week, and split the used percentage', () => {
  const now = Date.now();
  const st = {};
  insights.note(st, new Date(now).toISOString(), '/a', 300, { size: 'Over 200K' });
  insights.note(st, new Date(now).toISOString(), '/b', 100, { size: 'Under 50K' });
  insights.note(st, new Date(now - 5 * 864e5).toISOString(), '/a', 900, {});
  insights.note(st, new Date(now - 40 * 864e5).toISOString(), '/a', 900, { size: 'Under 50K' });
  assert.deepStrictEqual(insights.folderShares({ 'claude:x': st }, 'claude', now - 864e5, 40, f => f), { '/a': 30, '/b': 10 });
  const w = insights.whereItWent({ 'claude:x': st }, 'claude', '2020-01-01');
  assert.deepStrictEqual([w.why.size, w.hours.reduce((a, b) => a + b)], [{ 'Over 200K': 300, 'Under 50K': 100 }, 1300]);
});

test('service status: the worst of the parts that matter', () => {
  const s = (...c) => insights.serviceState('codex', { components: c.map(([name, status]) => ({ name, status })) });
  assert.strictEqual(s(['Codex API', 'operational'], ['Sora', 'major_outage']).ok, true);
  assert.deepStrictEqual([s(['Codex API', 'partial_outage'], ['CLI', 'operational']).down, s(['CLI', 'degraded_performance']).down, s(['Sora', 'operational'])], [true, false, null]);
});

test('service status: Grok and Antigravity from lists of open incidents', () => {
  const item = (title, ...c) => `<item><title>${title}</title>${c.map(x => `<category>${x}</category>`).join('')}</item>`;
  const grok = (...items) => { const s = insights.serviceState('grok', `<?xml version="1.0"?><rss version="2.0">${items.join('')}</rss>`); return [s.state, s.down]; };
  assert.deepStrictEqual(grok(item('[Grok Build: Terminal UI] Down', 'outage', 'resolved'), item('[Grok Bot] Down', 'outage', 'investigating')), ['operational', false]);
  assert.deepStrictEqual(grok(item('[Grok Build: Terminal UI] Slow', 'disruption', 'monitoring')), ['disruption', false]);
  assert.deepStrictEqual(grok(item('[Grok API: Chat (Global, api.x.ai)] Errors', 'outage', 'investigating'), item('[Grok API: Chat] Slow', 'disruption', 'monitoring')), ['outage', true]);
  assert.strictEqual(insights.serviceState('grok', '<html>Not the feed</html>'), null);
  const google = (...list) => insights.serviceState('antigravity', list.map(([title, status_impact, end]) => ({ affected_products: [{ title }], status_impact, end }))).text;
  assert.strictEqual(google(['Vertex Gemini API', 'SERVICE_OUTAGE', '2026-02-27T14:35:00+00:00'], ['Cloud SQL', 'SERVICE_OUTAGE']), 'working normally');
  assert.strictEqual(google(['Vertex Gemini API', 'SERVICE_OUTAGE']), 'possibly down (Google Cloud reports an outage)');
  assert.strictEqual(insights.serviceState('antigravity', { error: 1 }), null);
});

test('unused week and new week: reminded once, celebrated for a day', { skip: !linux }, () => {
  const now = by - 300 * h;
  const dir = `${root}/u1`;
  const at = (hours, used_percent, end) => { const s = runAt(now + hours * h, dir, { windows: [{ name: '', used_percent, window_minutes: 10080, resets_at: (now + end * h) / 1000 }] }); return [s.length, Boolean(JSON.parse(fs.readFileSync(`${dir}/data/latest-3.json`)).party)]; };
  assert.deepStrictEqual([at(0, 40, 30), at(7, 40, 30), at(8, 41, 30), at(31, 1, 198), at(60, 5, 198)], [[0, false], [1, false], [1, false], [1, true], [1, false]]);
});

test('a new week is only news while it is new: not hours later, not once a part is used, and not when nothing came back', { skip: !linux }, () => {
  const now = by - 300 * h;
  let n = 0;
  const party = (...readings) => {
    const dir = `${root}/u3-${n++}`;
    for (const [hours, used_percent, end] of readings) runAt(now + hours * h, dir, { windows: [{ name: '', used_percent, window_minutes: 10080, resets_at: (now + end * h) / 1000 }] });
    const { party: p } = JSON.parse(fs.readFileSync(`${dir}/data/latest-3.json`));
    return p && p.tool;
  };
  const before = [0, 80, 30];
  assert.strictEqual(party(before, [31, 2, 198]), 'codex');
  assert.strictEqual(party(before, [31, 2, 198], [40, 9, 198]), 'codex'); // almost full the next morning
  assert.strictEqual(party(before, [31, 2, 198], [36, 50, 198]), null); // half of it is used by now
  assert.strictEqual(party(before, [31, 2, 198], [43, 3, 198]), null); // long ago
  assert.strictEqual(party(before, [36, 50, 198]), null); // first noticed when half was used
  assert.strictEqual(party(before, [80, 4, 198]), null); // first noticed two days later
  assert.strictEqual(party([0, 0, 30], [31, 0, 198]), null); // it was full before too
});

test('a free reset: noticed early in the week too, and the card tells when it was', { skip: !linux }, () => {
  const now = by - 300 * h;
  const dir = `${root}/u2`;
  const at = (hours, used_percent, end) => {
    runAt(now + hours * h, dir, { windows: [{ name: '', used_percent, window_minutes: 10080, resets_at: (now + end * h) / 1000 }] });
    const { party, tools } = JSON.parse(fs.readFileSync(`${dir}/data/latest-3.json`));
    const [week] = tools.codex.limits;
    if (week.lastReset) assert.match(week.lastReset, /^Last reset: \d+ \w{3}, [\d:]+ [ap]m(, .+ early)?$/);
    return [party && party.early, Math.round((week.from - now) / h), week.lastReset ? week.lastReset.split(', ')[2] || 'only the date' : null];
  };
  assert.deepStrictEqual([at(0, 40, 30), at(10, 0, 177), at(11, 7, 177)], [[null, -138, null], [true, 9, 'a day early'], [true, 9, 'a day early']]);
  assert.deepStrictEqual(at(12, 1, 177), [false, 12, 'only the date']); // an extra one, and the week still ends when it did
  assert.deepStrictEqual([at(20, 0, 187), at(60, 2, 187)], [[true, 19, '7 days early'], [null, 19, '7 days early']]); // and once more on the next day
  assert.deepStrictEqual(at(188, 1, 355), [false, 187, null]); // the usual one
});

// Runs a Claude Code script the way Claude Code does.
function claudeCode(script, dir, input, env = {}) {
  const r = require('child_process').spawnSync(process.execPath, [path.resolve(__dirname, '../claude-code', script)], { input: JSON.stringify(input), encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, CLAUDE_CONFIG_DIR: `${dir}/claude`, QUOTABOO_DATA_DIR: `${dir}/data`, ...env } });
  assert.strictEqual(r.status, 0);
  return r.stdout;
}
const pause = ms => new Promise(r => setTimeout(r, ms));

test('hook: tells you about long replies and questions, and can be switched off', { skip: !linux }, async () => {
  const dir = `${root}/h1`;
  const sent = () => { try { return fs.readFileSync(`${dir}/sent`, 'utf8').trim().split('\n').sort(); } catch { return []; } };
  put(`${dir}/bin/notify-send`, `#!/bin/sh\necho "$4 $5" >> "${dir}/sent"\n`);
  fs.chmodSync(`${dir}/bin/notify-send`, 0o755);
  put(`${dir}/claude/sessions/1.json`, JSON.stringify({ sessionId: 's1', name: 'Fix login' }));
  const run = (hook_event_name, more, env) => claudeCode('hook.js', dir, { hook_event_name, session_id: 's1', cwd: '/srv/one', ...more }, env);
  assert.strictEqual(run('UserPromptSubmit'), '');
  run('Stop'); // too quick to mention
  put(`${dir}/data/turns/s1`, String(Date.now() - 5 * 60e3));
  run('Stop', {}, { QUOTABOO_CHECK: '1' }); // the monitor's own check
  run('UserPromptSubmit', { prompt: '<task-notification>\n<task-id>b1</task-id>' }); // a background task ended during the reply
  run('UserPromptSubmit', { prompt: '<agent-message from="a1">' });
  run('Stop');
  run('Notification', { notification_type: 'permission_prompt' });
  run('PreToolUse', { tool_name: 'AskUserQuestion' }); // the same question again
  run('Notification', { notification_type: 'idle_prompt' });
  await pause(300);
  assert.deepStrictEqual(sent(), ['Claude finished a reply Fix login (one) · 5 min', 'Claude is waiting for you Fix login (one)']);
  put(`${dir}/data/config.json`, JSON.stringify({ ask: false }));
  run('Notification', { notification_type: 'permission_prompt' });
  await pause(300);
  assert.strictEqual(sent().length, 2);
});

test('hook: a folder limit warns or stops, for that folder only', { skip: !linux }, () => {
  const dir = `${root}/h2`;
  const set = stop => put(`${dir}/data/config.json`, JSON.stringify({ projects: { '/srv/one': { percent: 20, stop } } }));
  const latest = age => put(`${dir}/data/latest-3.json`, JSON.stringify({ generatedAt: new Date(Date.now() - age).toISOString(), folders: [{ path: '/srv/one', name: 'one', by: { claude: { weekShare: 21 } } }] }));
  const run = cwd => { const o = claudeCode('hook.js', dir, { hook_event_name: 'UserPromptSubmit', session_id: 's', cwd }); return o ? Object.keys(JSON.parse(o)) : null; };
  latest(0); set(true);
  assert.deepStrictEqual([run('/srv/one/sub'), run('/srv/one-more')], [['decision', 'reason'], null]);
  set(false);
  assert.deepStrictEqual(run('/srv/one'), ['systemMessage']);
  put(`${dir}/data/config.json`, '{}');
  assert.strictEqual(run('/srv/one'), null);
  set(true); latest(2 * h);
  assert.strictEqual(run('/srv/one'), null);
  // Each AI has its own limit. One from an older version was for Claude.
  const { folderLimits } = require('../settings.js');
  assert.deepStrictEqual(folderLimits({ projects: { '/a': { percent: 20, stop: true }, '/b': { grok: { percent: 5 }, codex: { percent: 9 } } } }), { '/a': { claude: { percent: 20, stop: true } }, '/b': { grok: { percent: 5 }, codex: { percent: 9 } } });
  assert.deepStrictEqual(folderLimits(null), {});
});

test('status line: live numbers first, saved ones otherwise, and never an error', () => {
  const dir = `${root}/s1`;
  const plain = s => s.replace(/\x1b\[[\d;]*m/g, '').trim();
  assert.strictEqual(plain(claudeCode('statusline.js', dir, {})), 'QuotaBoo');
  const later = Date.now() + h;
  put(`${dir}/data/latest-3.json`, JSON.stringify({ tools: { claude: { limits: [{ short: '5h', percent: 10, resetsAt: later }, { short: 'wk', percent: 30, resetsAt: later, budget: { used: 3, budget: 12 } }] }, codex: { limits: [{ short: 'wk', percent: 50, resetsAt: later }] } } }));
  assert.strictEqual(plain(claudeCode('statusline.js', dir, { rate_limits: { five_hour: { used_percentage: 48.4 } }, context_window: { current_usage: { input_tokens: 5, cache_read_input_tokens: 132995 } } })),
    'Claude 5h 48% · wk 30%  |  today 3/12%  |  chat 133K  |  Codex wk 50%');
});

test('setup: keeps other settings, can run twice, and can be undone', () => {
  const dir = `${root}/c1`;
  const mine = { model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] } };
  const file = `${dir}/claude/settings.json`;
  put(file, JSON.stringify(mine));
  const run = (...a) => require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../claude-code/setup.js'), ...a], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: `${dir}/claude`, QUOTABOO_DATA_DIR: `${dir}/data` } });
  run();
  const once = fs.readFileSync(file, 'utf8');
  assert.match(run(), /already up to date/);
  put(file, JSON.stringify({ statusLine: JSON.parse(once).statusLine, ...JSON.parse(once) }, null, 2) + '\n'); // another order
  assert.match(run(), /already up to date/);
  put(file, once);
  const s = JSON.parse(once);
  assert.deepStrictEqual([s.model, s.hooks.Stop.length, s.hooks.Stop[0], Object.keys(s.hooks).length], ['x', 2, mine.hooks.Stop[0], 4]);
  assert.match(run(), /already up to date/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), once);
  run('--remove');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), mine);
});

const { readSettings, problem } = require('../settings.js');
const { handoff, command, hide } = require('../handoff.js');

test('settings: defaults, bad values ignored, and alerts must be in order', () => {
  assert.deepStrictEqual([readSettings(null).warnAt, readSettings({ warnAt: 70 }).warnAt, readSettings({ warnAt: 'x', done: 1 }).warnAt, readSettings({ done: 1 }).done], [80, 70, 80, true]);
  assert.deepStrictEqual([problem({}, 'warnAt', 70), problem({}, 'budgetClaude', 12), problem({ budgetClaude: 12 }, 'budgetClaude', null), problem({}, 'notesSize', 'long'), problem({}, 'showAntigravity', false), problem({}, 'barLimits', 'wk')], [null, null, null, null, null, null]);
  for (const [k, v] of [['warnAt', 95], ['warnAt', null], ['warnAt', 0], ['urgentAt', 50], ['budgetClaude', 1.5], ['done', 1], ['notesSize', 'huge'], ['showGrok', 'no'], ['barLimits', 'day'], ['projects', {}], ['__proto__', 1]]) assert.ok(problem({}, k, v), `${k} ${v}`);
});

test('settings: own alert levels and own daily budget are used', { skip: !linux }, () => {
  const now = by - 100 * h;
  const dir = `${root}/s2`;
  put(`${dir}/data/config.json`, JSON.stringify({ warnAt: 50, urgentAt: 60, budgetCodex: 5 }));
  const at = (hours, used_percent) => runAt(now + hours * h, dir, { windows: [{ name: '', used_percent, window_minutes: 10080, resets_at: (now + 90 * h) / 1000 }] });
  assert.deepStrictEqual([at(0, 40), at(0.2, 44), at(0.4, 52)].map(s => s.length), [0, 0, 1]);
  assert.match(at(0.5, 52)[0], /48% of the weekly limit left.*daily budget reached. 12% used today, budget 5%/);
  const [combined] = JSON.parse(fs.readFileSync(`${dir}/data/latest-3.json`)).notifications;
  assert.deepStrictEqual([combined.kind, combined.severity, combined.count], ['limit', 'warning', 2]);
  put(`${dir}/data/config.json`, JSON.stringify({ limits: false, budget: false }));
  assert.strictEqual(at(0.6, 99).length, 1);
});

test('secrets are taken out of notes', () => {
  const s = hide('a sk-ant-api03-abcdefghijklmnopqrstu b ghp_abcdefghijklmnopqrst c password: hunter22x d Authorization: Bearer abcdefghijklmnop1234 e task-list-of-things');
  assert.strictEqual(s, 'a [removed] b [removed] c password: [removed] d Authorization: Bearer [removed] e task-list-of-things');
  for (const [text, name] of [['AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI', 'AWS_SECRET_ACCESS_KEY='], ['DB_PASS=hunter22x', 'DB_PASS='], ['AUTH_TOKEN: "abc123def"', 'AUTH_TOKEN: "'], ['"authToken":"abc123def"', '"authToken":"'],
    ['TOKEN=abc123def', 'TOKEN='], ['STRIPE_KEY=abc123def', 'STRIPE_KEY='], ['postgres://user:hunter22@db.local/shop', 'postgres://user:'], ['-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----', '']]) {
    const out = hide(text);
    assert.ok(out.startsWith(`${name}[removed]`) && !/hunter|abc|wJalr/.test(out), out);
    assert.strictEqual(hide(out), out);
  }
  // Counts, paths, references and test results are no secrets.
  for (const text of ['MAX_TOKENS=200000 input_tokens: 123456', 'PWD=/srv/project', 'PASS: TestLoginPage', 'DB_PASS=$DATABASE_PASSWORD', 'API_TOKEN=process.env.API_TOKEN', 'https://example.com:8080/a@b', 'KEY=arrow-left', 'see http://localhost:3000 or me@example.com']) assert.strictEqual(hide(text), text);
});

test('handoff: real requests, closing replies, files and the summary, from each tool', () => {
  const t = ts;
  const say = (id, text, more) => ({ type: 'assistant', timestamp: t, cwd: '/srv/one', message: { id, content: [...(text ? [{ type: 'text', text }] : []), ...(more || [])] } });
  const ask = (content, more) => ({ type: 'user', timestamp: t, cwd: '/srv/one', gitBranch: 'fix', message: { role: 'user', content }, ...more });
  put(`${root}/claude/projects/p/aaaaaaaa-1.jsonl`, lines([
    ask('Add a login page'), say('1', 'Looking first.'), say('2', '', [{ type: 'tool_use', name: 'Edit', input: { file_path: '/srv/one/login.js' } }]), ask([{ type: 'tool_result', content: 'x' }], { toolUseResult: {} }),
    say('3', 'The login page is ready.'), ask('hidden note', { isMeta: true }), ask('This session is being continued from before.\nSummary:\nWe chose cookies.\nIf you need specific details from before compaction, read X. Resume directly', { isCompactSummary: true }),
    ask('<command-name>/clear</command-name>'), { type: 'attachment', timestamp: t, attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: 'Now add <system-reminder>secret</system-reminder>logout' } },
    { ...say('4', 'From a helper'), isSidechain: true }]));
  const r = handoff({ tool: 'claude', id: 'aaaaaaaa-1', name: 'Login' });
  const n = fs.readFileSync(r.file, 'utf8');
  assert.deepStrictEqual([r.requests, r.cwd], [2, '/srv/one']);
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(r.file).mode & 0o777, 0o600);
  assert.match(n, /Git branch: fix[\s\S]*\*\*Last request:\*\*\n\nNow add logout\n\n\*\*There was no reply yet[\s\S]*Add a login page[\s\S]*The login page is ready\.[\s\S]*- \/srv\/one\/login\.js[\s\S]*We chose cookies\./);
  for (const no of ['Looking first', 'hidden note', 'secret', 'helper', 'Resume directly', '/clear']) assert.ok(!n.includes(no), no);

  const item = (type, more) => ({ timestamp: t, type: 'event_msg', payload: { type: 'item_completed', item: { type, ...more } } });
  put(`${root}/codex/sessions/rollout-bbbbbbbb-2.jsonl`, lines([{ timestamp: t, type: 'session_meta', payload: { cwd: '/srv/two', git: { branch: 'main' } } }, item('UserMessage', { content: [{ type: 'text', text: '# Context\nfile\n## My request for Codex:\nFix the bug' }] }),
    item('AgentMessage', { content: [{ type: 'Text', text: 'Fixed.' }] }), item('FileChange', { changes: { '/srv/two/a.js': {} } })]));
  assert.match(fs.readFileSync(handoff({ tool: 'codex', id: 'bbbbbbbb-2', name: 'Bug' }).file, 'utf8'), /Folder: \/srv\/two[\s\S]*Last request:\*\*\n\nFix the bug\n\n\*\*Last reply:\*\*\n\nFixed\.[\s\S]*a\.js/);

  put(`${root}/grok/sessions/w/cccccccc-3/summary.json`, JSON.stringify({ info: { cwd: '/srv/three' } }));
  put(`${root}/grok/sessions/w/cccccccc-3/chat_history.jsonl`, lines([{ type: 'user', synthetic_reason: 'system_reminder', content: [{ type: 'text', text: 'rules' }] }, { type: 'user', content: [{ type: 'text', text: '<user_query>\nMake a poster\n</user_query>' }] },
    { type: 'assistant', content: 'Done.', tool_calls: [{ name: 'write_file', arguments: '{"path":"p.html"}' }] }]));
  const g = fs.readFileSync(handoff({ tool: 'grok', id: 'cccccccc-3', name: 'Poster' }).file, 'utf8');
  assert.match(g, /Make a poster\n\n\*\*Last reply:\*\*\n\nDone\.[\s\S]*p\.html/);
  assert.ok(!g.includes('rules'));
  assert.throws(() => handoff({ tool: 'claude', id: '../../etc/passwd' }), /not found/);
});

test('handoff: stays within its size, keeping the newest', () => {
  const rows = [];
  for (let i = 0; i < 400; i++) rows.push({ type: 'user', timestamp: ts, message: { content: `Request ${i} ${'x'.repeat(500)}` } }, { type: 'assistant', timestamp: ts, message: { id: `m${i}`, content: [{ type: 'text', text: `Reply ${i} ${'y'.repeat(5000)}` }] } });
  put(`${root}/claude/projects/p/dddddddd-4.jsonl`, lines(rows));
  for (const [size, max] of [['short', 24e3], ['normal', 60e3], ['long', 90e3]]) {
    const n = fs.readFileSync(handoff({ tool: 'claude', id: 'dddddddd-4', name: 'Big', size }).file, 'utf8');
    assert.ok(n.length <= max && n.length > max * 0.7, `${size}: ${n.length}`);
    assert.ok(n.includes('Request 399') && n.includes('Reply 398') && /older requests left out/.test(n));
  }
});

test('handoff: the command survives odd paths and refuses odd model names', { skip: !linux }, () => {
  const out = (o, bin = 'printf') => require('child_process').execFileSync('bash', ['-c', command({ bin, ...o }).replace(/^'printf'/, "printf '%s\\n'")], { encoding: 'utf8' }).trim().split('\n');
  const file = "/tmp/it's $(x) `y`/n.md";
  const c = out({ tool: 'claude', model: 'opus', file });
  assert.ok(c[0].startsWith(`Read all of ${file}.`));
  assert.deepStrictEqual(c.slice(1), ['--model', 'opus', '--add-dir', path.dirname(file)]);
  assert.deepStrictEqual(out({ tool: 'codex', model: 'gpt-6-luna', file }).slice(1), ['-m', 'gpt-6-luna']);
  assert.throws(() => command({ tool: 'codex', model: "x'; rm -rf y", file }));
});

const { findModel } = require('../handoff.js');

test('short times: only the time today, the weekday within a week', () => {
  const now = new Date(2026, 11, 23, 16, 30).getTime();
  const at = (d, h, m = 0) => shortTime(new Date(2026, 11, d, h, m).getTime(), now);
  assert.deepStrictEqual([at(23, 21), at(23, 9), at(29, 2, 30), at(24, 0), at(30, 21), at(22, 9)], ['9 pm', '9 am', 'Tue 2:30 am', 'Thu 12 am', '30 Dec, 9 pm', '22 Dec, 9 am']);
});

test('a model can be named by one word, if it fits only one', () => {
  const list = ['gpt-6-luna', 'gpt-5.6-luna', 'gpt-6-sol'].map(id => ({ id, label: id.toUpperCase() }));
  const pick = (w, to = 'codex') => findModel(list, w, to).id;
  assert.deepStrictEqual([pick(''), pick('sol'), pick('GPT-6-LUNA'), pick('gpt 5.6 luna'), pick('claude-opus-5-6', 'claude')], ['', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna', 'claude-opus-5-6']);
  assert.throws(() => pick('luna'), /more than one Codex model: gpt-6-luna, gpt-5\.6-luna/);
  assert.throws(() => pick('opus'), /no model called "opus"/);
  assert.throws(() => pick("claude-x'; rm", 'claude'), /no model/);
});

test('/continue-in: opens a terminal without the old chat in its environment, or the window it was typed in', { skip: !linux }, async () => {
  const dir = `${root}/c1`;
  const bin = `${dir}/bin`;
  const stub = (n, body) => { put(`${bin}/${n}`, `#!/bin/bash\n${body}\n`); fs.chmodSync(`${bin}/${n}`, 0o755); };
  stub('codex', 'exit 1');
  stub('claude', 'exit 1');
  stub('grok', 'echo "You are not authenticated."; echo "  * grok-1 (default)"');
  stub('x-terminal-emulator', `{ printf '%s\\n' "$@"; env | grep -E '^CLAUDE' ; } > "${dir}/opened.tmp"; mv "${dir}/opened.tmp" "${dir}/opened"`);
  put(`${dir}/claude/projects/p/eeeeeeee-5.jsonl`, lines([{ type: 'user', timestamp: ts, cwd: dir, message: { content: 'Paint the boat' } }, { type: 'user', timestamp: ts, message: { content: '/continue-in codex' } }]));
  put(`${dir}/codex/models_cache.json`, JSON.stringify({ models: [{ slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', visibility: 'list', priority: 1 }] }));
  const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin`, HOME: dir, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, QUOTABOO_DATA_DIR: `${dir}/data`, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x' };
  const type = prompt => new Promise(resolve => {
    const p = require('child_process').execFile(process.execPath, [path.resolve(__dirname, '../claude-code/hook.js')], { env }, (e, out) => resolve(out ? JSON.parse(out) : null));
    p.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'eeeeeeee-5', cwd: dir, prompt }));
  });
  const r = await type('/continue-in codex luna');
  assert.strictEqual(r.decision, 'block');
  assert.match(r.reason, /Continuing in Codex \(GPT-6-Luna\) in a new terminal window/);
  for (let i = 0; i < 50 && !fs.existsSync(`${dir}/opened`); i++) await new Promise(ok => setTimeout(ok, 40));
  const opened = fs.readFileSync(`${dir}/opened`, 'utf8');
  assert.match(opened, new RegExp(`^-e\nbash\n-lic\ncd '${dir}' && '${bin}/codex' 'Read all of ${dir}/data/handoffs/`));
  assert.match(opened, /'-m'|-m 'gpt-6-luna'/);
  assert.ok(!/CLAUDECODE|SESSION_ID/.test(opened) && /CLAUDE_CONFIG_DIR/.test(opened));
  const [note] = fs.readdirSync(`${dir}/data/handoffs`);
  assert.ok(!fs.readFileSync(`${dir}/data/handoffs/${note}`, 'utf8').includes('/continue-in'));

  assert.match((await type('/continue-in grok')).reason, /signed out of Grok/);
  assert.match((await type('/continue-in codex sol')).reason, /no model called "sol"/);
  assert.match((await type('/continue-in')).reason, /Continue this chat in:\n {2}\/continue-in claude[\s\S]*models: gpt-6-luna[\s\S]*signed out/);
  assert.strictEqual(await type('please /continue-in codex'), null);

  // A window that holds this chat takes it; others say no.
  fs.rmSync(`${dir}/opened`);
  fs.mkdirSync(`${dir}/data/windows`, { recursive: true });
  let got = null;
  const window = (n, reply) => new Promise(ok => { const s = require('net').createServer(c => c.on('error', () => {}).on('data', d => { got = JSON.parse(d); c.end(reply); })); s.listen(`${dir}/data/windows/${n}.sock`, () => ok(s)); });
  const open = [await window(1, 'no'), await window(2, 'opened')];
  assert.match((await type('/continue-in claude opus')).reason, /Claude \(Opus\) in a new VS Code terminal/);
  open.forEach(s => s.close());
  assert.ok(got.pids.includes(process.pid) && got.to === 'claude' && got.model === 'opus' && !fs.existsSync(`${dir}/opened`));
});

test('the /continue-in command file is added, kept if it is not ours, and removed', () => {
  const dir = `${root}/c2`;
  const setup = (...a) => require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../claude-code/setup.js'), ...a], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: `${dir}/claude`, QUOTABOO_DATA_DIR: `${dir}/data` } });
  const f = `${dir}/claude/commands/continue-in.md`;
  assert.match(setup(), /Added the \/continue-in command/);
  assert.doesNotMatch(setup(), /Added/);
  setup('--remove');
  assert.ok(!fs.existsSync(f));
  put(f, 'mine');
  setup(); setup('--remove');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'mine');
});

test('daily budget: never outside 1 to 100, and none for a window that is not today', () => {
  const { dailyBudget } = require('../insights.js');
  const now = new Date(2026, 11, 23, 12).getTime();
  const day = 864e5;
  const b = (percent, resetsAt, minutes = 10080) => dailyBudget({ percent, resetsAt, minutes }, { from: 0, base: 0 }, now);
  assert.strictEqual(b(0, now + 400 * day), null);
  assert.strictEqual(b(0, now - day), null);
  assert.strictEqual(b(99, now + 6 * day).budget, 1);
  for (let d = 0.1; d < 7; d += 0.3) for (const p of [0, 40, 98]) { const r = b(p, now + d * day); assert.ok(r.budget >= 1 && r.budget <= 100, `${d} ${p} ${r.budget}`); }
});

test('popup size saved from the panel icon keeps the other settings', () => {
  const dir = `${root}/s3`;
  put(`${dir}/config.json`, JSON.stringify({ budgetClaude: 20, popup: 'normal' }));
  const save = (...a) => { try { require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../settings.js'), ...a], { stdio: 'pipe', env: { ...process.env, QUOTABOO_DATA_DIR: dir } }); return true; } catch { return false; } };
  const now = () => JSON.parse(fs.readFileSync(`${dir}/config.json`, 'utf8'));
  assert.ok(save('popup', 'compact'));
  assert.deepStrictEqual(now(), { budgetClaude: 20, popup: 'compact' });
  assert.ok(!save('popup', 'huge') && !save('nothing', 'x'));
  assert.deepStrictEqual(now(), { budgetClaude: 20, popup: 'compact' });
});

test('compact: asks the window that holds the chat, and says what to do when there is none', { skip: !linux }, async () => {
  const { compact, WINDOWS } = require('../handoff.js');
  await assert.rejects(compact({ pid: process.pid, busy: true }), /still running/);
  await assert.rejects(compact({ pid: process.pid }), /Type \/compact/);
  fs.mkdirSync(WINDOWS, { recursive: true });
  let got = null;
  const s = require('net').createServer(c => c.on('error', () => {}).on('data', d => { got = JSON.parse(d); c.end('opened'); }));
  await new Promise(ok => s.listen(path.join(WINDOWS, '9.sock'), ok));
  assert.match((await compact({ pid: process.pid })).text, /press Enter/);
  s.close();
  assert.ok(got.compact && got.pids[0] === process.pid && got.pids.includes(process.ppid));
});

test('codex: continue-in without a slash, alerts, and its own folder limit', { skip: !linux }, async () => {
  const dir = `${root}/x1`;
  const bin = `${dir}/bin`;
  const stub = (n, body) => { put(`${bin}/${n}`, `#!/bin/bash\n${body}\n`); fs.chmodSync(`${bin}/${n}`, 0o755); };
  for (const n of ['codex', 'claude']) stub(n, 'exit 1');
  stub('x-terminal-emulator', `printf '%s\\n' "$@" > "${dir}/opened.tmp"; mv "${dir}/opened.tmp" "${dir}/opened"`);
  stub('notify-send', `printf '%s ' "\${@:4}" >> "${dir}/sent"; echo >> "${dir}/sent"`);
  const id = '01a2-codex-test';
  put(`${dir}/codex/sessions/2026/rollout-${id}.jsonl`, lines([{ timestamp: ts, type: 'session_meta', payload: { id, cwd: dir } },
    ...['Paint the boat', 'continue-in claude'].map(text => ({ timestamp: ts, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text }] } } }))]));
  put(`${dir}/codex/session_index.jsonl`, lines([{ id, thread_name: 'Old name' }, { id, thread_name: 'Boat' }]));
  put(`${dir}/data/config.json`, JSON.stringify({ doneMinutes: 0, projects: { [dir]: { percent: 1, stop: true } } }));
  put(`${dir}/data/latest-3.json`, JSON.stringify({ generatedAt: new Date().toISOString(), folders: [{ name: 'x1', path: dir, by: { claude: { weekShare: 50 }, codex: { weekShare: 7 } } }] }));
  const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin`, HOME: dir, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, QUOTABOO_DATA_DIR: `${dir}/data` };
  const fire = (event, more) => new Promise(resolve => {
    const p = require('child_process').execFile(process.execPath, [path.resolve(__dirname, '../claude-code/hook.js'), 'codex'], { env }, (e, out) => resolve(out ? JSON.parse(out) : null));
    p.stdin.end(JSON.stringify({ hook_event_name: event, session_id: id, cwd: dir, ...more }));
  });
  const wait = async f => { for (let i = 0; i < 50 && !fs.existsSync(f); i++) await new Promise(ok => setTimeout(ok, 40)); return fs.readFileSync(f, 'utf8'); };
  assert.strictEqual(await fire('UserPromptSubmit', { prompt: 'please continue-in the same style as before' }), null);
  assert.strictEqual(await fire('UserPromptSubmit', { prompt: 'continue-in the same style as before, but shorter this time' }), null);
  assert.strictEqual(await fire('Stop', {}), null);
  assert.match(await wait(`${dir}/sent`), /Codex finished a reply Boat \(x1\)/);
  fs.rmSync(`${dir}/sent`);
  assert.strictEqual(await fire('PermissionRequest', { tool_name: 'Bash' }), null);
  assert.match(await wait(`${dir}/sent`), /Codex is waiting for you Boat/);
  const list = await fire('UserPromptSubmit', { prompt: 'continue-in' });
  assert.ok(list.decision === 'block' && !list.hookSpecificOutput);
  assert.match(list.reason, /\n {2}continue-in claude[\s\S]*example: continue-in claude sonnet/);
  const r = await fire('UserPromptSubmit', { prompt: 'continue-in claude opus' });
  assert.match(r.reason, /Continuing in Claude \(Opus\) in a new terminal window/);
  assert.match(await wait(`${dir}/opened`), /'--model'|--model 'opus'/);
  const note = fs.readFileSync(`${dir}/data/handoffs/${fs.readdirSync(`${dir}/data/handoffs`)[0]}`, 'utf8');
  assert.ok(note.includes('Paint the boat') && !note.includes('continue-in') && note.includes('earlier Codex chat'));
  put(`${dir}/data/config.json`, JSON.stringify({ projects: { [dir]: { codex: { percent: 7, stop: true } } } }));
  assert.match((await fire('UserPromptSubmit', { prompt: 'hi' })).reason, /x1 used 7% of your Codex weekly limit \(folder limit 7%\)/);
});

test('codex setup: adds only its own lines, keeps a chosen status line, and undoes everything', () => {
  const make = (name, config, hooks) => {
    const dir = `${root}/${name}`;
    put(`${dir}/codex/config.toml`, config);
    if (hooks) put(`${dir}/codex/hooks.json`, JSON.stringify(hooks));
    const read = f => (fs.existsSync(`${dir}/codex/${f}`) ? fs.readFileSync(`${dir}/codex/${f}`, 'utf8') : null);
    const setup = (...a) => require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../claude-code/setup.js'), ...a], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, QUOTABOO_DATA_DIR: `${dir}/data` } });
    return { read, setup, dir };
  };
  const config = 'model = "m"\n\n[tui]\nsidebar = 1\n\n[projects."/x"]\ntrust_level = "trusted"\n';
  const a = make('y1', config);
  assert.match(a.setup(), /Hooks need review/);
  assert.match(a.read('config.toml'), /\[tui\]\nstatus_line = \[[^\]]*"weekly-limit"\] # added by QuotaBoo\nsidebar = 1\n/);
  assert.deepStrictEqual(Object.keys(JSON.parse(a.read('hooks.json')).hooks), ['UserPromptSubmit', 'Stop', 'PermissionRequest']);
  const once = a.read('config.toml') + a.read('hooks.json');
  assert.doesNotMatch(a.setup(), /review|updated/);
  assert.strictEqual(a.read('config.toml') + a.read('hooks.json'), once);
  a.setup('--remove');
  assert.deepStrictEqual([a.read('config.toml'), a.read('hooks.json')], [config, null]);

  const mine = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } };
  const b = make('y2', '[tui]\nstatus_line = ["git-branch"]\n', mine);
  assert.match(b.setup(), /left as it is/);
  assert.strictEqual(b.read('config.toml'), '[tui]\nstatus_line = ["git-branch"]\n');
  assert.strictEqual(JSON.parse(b.read('hooks.json')).hooks.Stop.length, 2);
  b.setup('--remove');
  assert.deepStrictEqual(JSON.parse(b.read('hooks.json')), mine);

  const c = make('y3', 'model = "m"');
  c.setup();
  assert.match(c.read('config.toml'), /^model = "m"\n\n\[tui\]\nstatus_line = .*\n$/);
});

test('automatic compacting: set, changed and put back exactly as it was', () => {
  const dir = `${root}/ac`;
  const claude = { model: 'opus', modelSettings: { 'claude-opus-5-5': { effortLevel: 'xhigh', autoCompactWindow: 'auto' }, 'claude-fable-5-2': { autoCompactWindow: 1000000 }, 'claude-haiku-5-5': { effortLevel: 'low' } } };
  const toml = 'model = "m"\n\n[tui]\nx = 1\n';
  put(`${dir}/claude/settings.json`, JSON.stringify(claude));
  put(`${dir}/codex/config.toml`, toml);
  put(`${dir}/data/config.json`, JSON.stringify({ budgetClaude: 20 }));
  const run = code => JSON.parse(require('child_process').execFileSync(process.execPath, ['-e', `const c=require(${JSON.stringify(path.resolve(__dirname, '../compact.js'))});const t=(...a)=>{try{c.setCompact(...a);return 'ok'}catch(e){return e.message}};console.log(JSON.stringify(${code}))`], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, QUOTABOO_DATA_DIR: `${dir}/data` } }));
  const now = () => JSON.parse(fs.readFileSync(`${dir}/claude/settings.json`, 'utf8'));
  const codex = () => fs.readFileSync(`${dir}/codex/config.toml`, 'utf8');
  const start = run('c.status()');
  delete start.grok;
  assert.deepStrictEqual(start, { claude: { at: null, since: null, now: 'Now automatic for Opus 5.5; 1M for Fable 5.2; about 400K for newer models not listed' }, codex: { at: null, since: null, now: 'Now automatic, set by the model' } });
  assert.deepStrictEqual(run("[t('claude',99),t('claude',1.5),t('claude','200'),t('codex',49),t('x',200),t('claude',null)]"), ['Enter 100 to 1000', 'Enter 100 to 1000', 'Enter 100 to 1000', 'Enter 50 to 1000', 'Unknown tool', 'ok']);
  assert.deepStrictEqual([now(), codex()], [claude, toml]);

  assert.deepStrictEqual(run("[t('claude',200),t('codex',200),t('claude',300),t('codex',150)]"), ['ok', 'ok', 'ok', 'ok']);
  assert.deepStrictEqual([now().autoCompactWindow, ...Object.values(now().modelSettings).map(m => m.autoCompactWindow)], [300000, 300000, 300000, undefined]);
  assert.strictEqual(codex(), `model_auto_compact_token_limit = 150000 # set in QuotaBoo\n${toml}`);
  const set = run('c.status()');
  delete set.grok;
  assert.ok(Math.abs(Date.now() - set.claude.since) < 60e3 && set.codex.since);
  assert.deepStrictEqual(set, { claude: { at: 300, since: set.claude.since, now: '' }, codex: { at: 150, since: set.codex.since, now: '' } });
  assert.strictEqual(JSON.parse(fs.readFileSync(`${dir}/data/config.json`, 'utf8')).budgetClaude, 20);

  assert.deepStrictEqual(run("[t('claude',null),t('codex',null)]"), ['ok', 'ok']);
  assert.deepStrictEqual([now(), codex(), JSON.parse(fs.readFileSync(`${dir}/data/config.json`, 'utf8'))], [claude, toml, { budgetClaude: 20 }]);

  // A size chosen in Claude Code afterwards is shown, and kept when ours is taken back.
  run("t('claude',200)");
  const s = now(); s.modelSettings['claude-opus-5-5'].autoCompactWindow = 500000; put(`${dir}/claude/settings.json`, JSON.stringify(s));
  assert.strictEqual(run('c.status()').claude.now, 'Except 500K for Opus 5.5');
  run("t('claude',null)");
  assert.deepStrictEqual([now().modelSettings['claude-opus-5-5'].autoCompactWindow, now().modelSettings['claude-fable-5-2'].autoCompactWindow, now().autoCompactWindow], [500000, 1000000, undefined]);

  // Your own Codex line comes back, and a broken Claude file is not touched.
  put(`${dir}/codex/config.toml`, 'model_auto_compact_token_limit = 180_000\n');
  assert.strictEqual(run('c.status()').codex.now, 'Now 180K');
  run("t('codex',100)");
  run("t('codex',null)");
  assert.strictEqual(codex(), 'model_auto_compact_token_limit = 180_000\n');
  put(`${dir}/claude/settings.json`, '{ broken');
  assert.match(run("t('claude',200)"), /left as it is/);
  assert.strictEqual(fs.readFileSync(`${dir}/claude/settings.json`, 'utf8'), '{ broken');
});

test('storage: sorted by kind, links not followed, nothing counted twice', { skip: !linux }, () => {
  const dir = `${root}/st`;
  const file = (p, kb) => put(`${dir}/${p}`, Buffer.alloc(kb * 1024, 1).toString('latin1'));
  file('tmp/claude-1000/s/1/scratchpad/a', 400);
  file('tmp/codex-daemon/b', 80);
  file('tmp/claudette/c', 120);
  file('tmp/other/d', 120);
  file('.claude/projects/p/x.jsonl', 200);
  file('.claude/jobs/j', 40);
  file('.local/share/claude/versions/1', 600);
  file('.local/share/claude/versions/2', 700);
  file('.vscode/extensions/anthropic.claude-code-1/e', 300);
  file('.vscode/extensions/anthropic.claude-code-2/e', 320);
  put(`${dir}/.vscode/extensions/.obsolete`, '{"anthropic.claude-code-1":true}');
  file('.codex/packages/standalone/releases/5/bin/codex', 500);
  file('.codex/sessions/s.jsonl', 60);
  file('big', 5000);
  fs.symlinkSync(`${dir}/big`, `${dir}/.claude/projects/link`);
  fs.linkSync(`${dir}/.claude/projects/p/x.jsonl`, `${dir}/.claude/projects/p/same.jsonl`);
  const run = (code, bins) => JSON.parse(require('child_process').execFileSync(process.execPath, ['-e', `const s=require(${JSON.stringify(path.resolve(__dirname, '../storage.js'))});console.log(JSON.stringify(${code}))`], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, TMPDIR: `${dir}/tmp`, QUOTABOO_DATA_DIR: `${dir}/data` } }));
  const r = run(`s.measure(${JSON.stringify({ claude: `${dir}/.local/share/claude/versions/2`, codex: `${dir}/.codex/packages/standalone/releases/5/bin/codex` })})`);
  const near = (n, kb) => assert.ok(n >= kb * 1024 && n <= (kb + 45) * 1024, `${n / 1024} KB instead of about ${kb}`);
  const c = r.tools.claude;
  near(c.temp, 400); near(c.chats, 200); near(c.programs, 1020); near(c.old, 900); near(c.other, 40);
  assert.strictEqual(c.total, c.temp + c.chats + c.programs + c.old + c.other);
  near(r.tools.codex.temp, 80); near(r.tools.codex.programs, 500); near(r.tools.codex.chats, 60);
  assert.strictEqual(r.tools.codex.old, 0);
  assert.strictEqual(r.tools.grok, undefined);
  near(r.otherTemp, 240);
  assert.ok(r.disk.total > r.disk.free);
  // Not knowing which version is in use must not make every version look old.
  near(run('s.measure({})').tools.claude.old, 300);
  // Shared for ten minutes, measured again after that.
  const first = run('s.storage({})');
  file('tmp/codex-new', 300);
  assert.strictEqual(run('s.storage({})').at, first.at);
  put(`${dir}/data/storage.json`, JSON.stringify({ ...first, at: Date.now() - 11 * 60e3 }));
  assert.ok(run('s.storage({})').tools.codex.temp > first.tools.codex.temp + 290 * 1024);
});

// These tests delete nothing: remove() gets an erase function that only notes the paths.
test('clean-up: only offers leftovers, and refuses what is in use', { skip: !linux }, async () => {
  const { spawn, execFileSync } = require('child_process');
  const dir = `${root}/cl`;
  const MB = 1.2 * 1024 * 1024;
  const file = (p, bytes = MB) => put(`${dir}/${p}`, 'x'.repeat(bytes));
  const age = p => { const t = Date.now() / 1000 - 2 * 86400; for (const f of fs.readdirSync(`${dir}/${p}`, { recursive: true })) fs.lutimesSync(`${dir}/${p}/${f}`, t, t); };
  const versions = '.local/share/claude/versions';
  fs.mkdirSync(`${dir}/${versions}`, { recursive: true });
  for (const v of ['1.0.1', '1.0.2', '1.0.3']) {
    fs.copyFileSync('/bin/sh', `${dir}/${versions}/${v}`);
    fs.appendFileSync(`${dir}/${versions}/${v}`, Buffer.alloc(MB));
    fs.chmodSync(`${dir}/${versions}/${v}`, 0o755);
  }
  fs.mkdirSync(`${dir}/.local/bin`, { recursive: true });
  fs.symlinkSync(`${dir}/${versions}/1.0.3`, `${dir}/.local/bin/claude`);
  file('.vscode/extensions/anthropic.claude-code-1.0.1-linux-x64/a');
  await new Promise(r => setTimeout(r, 30));
  file('.vscode/extensions/anthropic.claude-code-1.0.2-linux-x64/a');
  put(`${dir}/.vscode/extensions/.obsolete`, '{"anthropic.claude-code-1.0.1-linux-x64":true}');

  const ids = [1, 2].map(n => `0000000${n}-0000-4000-8000-000000000000`);
  const mention = (n, times) => `{"x":"claude-1000/s/${n}/scratchpad"}\n`.repeat(times);
  put(`${dir}/claude/projects/p/${ids[0]}.jsonl`, `{"type":"ai-title","aiTitle":"Closed \\"one\\""}\n${mention(111111, 20)}`);
  put(`${dir}/claude/projects/p/${ids[1]}.jsonl`, `${mention(222222, 20)}${mention(111111, 1)}`);
  put(`${dir}/claude/sessions/${process.pid}.json`, JSON.stringify({ pid: process.pid, sessionId: ids[1], name: 'Open one' }));
  file('tmp/claude-1000/s/111111/scratchpad/big');
  file('tmp/claude-1000/s/111111/scratchpad/copy/.git/x', 10);
  file(`tmp/claude-1000/-p/${ids[0]}/tasks/t`);
  file('tmp/claude-1000/s/222222/scratchpad/big');
  file('tmp/claude-1000/s/333333/scratchpad/big');
  file('tmp/claude-1000/s/444444/scratchpad/small', 100);
  file('tmp/mine/important');
  for (const p of ['s/111111', 's/222222', '-p']) age(`tmp/claude-1000/${p}`);

  const env = { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: `${dir}/tmp`, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_DATA_DIR: `${dir}/data` };
  const run = (code, more) => JSON.parse(execFileSync(process.execPath, ['-e', `const c=require(${JSON.stringify(path.resolve(__dirname, '../cleanup.js'))});const now=Date.now();const gone=[];const erase=f=>{gone.push(f)};console.log(JSON.stringify(${code}))`], { encoding: 'utf8', env: { ...env, ...more } }));
  const chosen = list => run(`(()=>{const r=c.remove(${JSON.stringify(list.map(p => `${dir}/${p}`))},{hosts:[],erase});return {...r,gone}})()`);
  const chat = 'tmp/claude-1000/s/111111';
  const programs = [spawn(`${dir}/${versions}/1.0.2`, ['-c', 'read x'], { stdio: ['pipe', 'ignore', 'ignore'] })];
  try {
    const items = run('c.find({hosts:[now+36e5]})');
    const by = Object.fromEntries(items.map(i => [i.id.replace(`${dir}/`, ''), i]));
    assert.deepStrictEqual(Object.fromEntries(Object.entries(by).map(([k, i]) => [k, i.inUse])), {
      [`${versions}/1.0.1`]: null,
      [`${versions}/1.0.2`]: 'Yes, by 1 running program (1.0.2)',
      '.vscode/extensions/anthropic.claude-code-1.0.1-linux-x64': null,
      [chat]: null,
      'tmp/claude-1000/s/222222': 'Yes, chat is open',
      'tmp/claude-1000/s/333333': 'Maybe. Changed in the last hour',
    });
    assert.strictEqual(by[chat].name, 'Files from the chat “Closed "one"”');
    assert.deepStrictEqual([by[chat].paths.length, by[chat].repo], [2, true]);
    const ext = hosts => run(`c.find({hosts:${hosts}})`).find(i => i.id.includes('extensions')).inUse;
    assert.match(ext('[now+36e5,now]'), /^Maybe\. Reload 1 VS Code window$/);
    assert.match(ext('[null]'), /^Maybe/);

    // The same home, reached through a link.
    fs.symlinkSync(dir, `${dir}-link`);
    const linked = run('c.find({hosts:[now+36e5]})', { HOME: `${dir}-link`, TMPDIR: `${dir}-link/tmp` });
    assert.deepStrictEqual(linked.filter(i => /running/.test(i.inUse)).map(i => i.id), [`${dir}-link/${versions}/1.0.2`]);

    // Not offered, or in use: nothing would be deleted.
    const no = chosen(['tmp/mine', 'claude/projects', `${versions}/1.0.3`, `${versions}/1.0.2`, 'tmp/claude-1000/s/222222']);
    assert.deepStrictEqual([no.deleted, no.kept.length, no.gone.filter(f => !f.endsWith('storage.json'))], [[], 5, []]);
    // Free: exactly its own folders would go.
    const yes = chosen([chat, `${versions}/1.0.1`]);
    assert.deepStrictEqual([yes.kept, yes.gone.map(f => f.replace(`${dir}/`, '')).sort()], [[], [`tmp/claude-1000/-p/${ids[0]}`, chat, `${versions}/1.0.1`, 'data/storage.json'].sort()]);
    // Came into use after the list was made: kept.
    programs.push(spawn('/bin/sleep', ['60'], { cwd: `${dir}/${chat}/scratchpad`, stdio: 'ignore' }));
    await new Promise(r => setTimeout(r, 100));
    const late = chosen([chat]);
    assert.match(late.kept[0].why, /1 running program \(/);
    assert.deepStrictEqual(late.gone.filter(f => !f.endsWith('storage.json')), []);

    fs.symlinkSync(`${dir}/tmp/mine`, `${dir}/tmp/claude-1000/s/555555`);
    const ok = list => run(`${JSON.stringify(list.map(p => `${dir}/${p}`))}.map(c.allowed)`);
    assert.deepStrictEqual(ok([chat, `tmp/claude-1000/-p/${ids[0]}`, `${versions}/1.0.1`, '.vscode/extensions/anthropic.claude-code-1.0.1-linux-x64']), [true, true, true, true]);
    assert.deepStrictEqual(ok(['tmp', 'tmp/mine', 'tmp/claude-1000', 'tmp/claude-1000/s', `${chat}/scratchpad`, `${chat}/../../../mine`, 'tmp/claude-1000/s/555555', versions, 'claude/projects', '.vscode/extensions']), Array(10).fill(false));
  } finally { for (const p of programs) p.kill(); }
});

test('clean-up: a VS Code window counts from the time in its own log', { skip: !linux }, () => {
  const dir = `${root}/win/logs/20260101T000000/window1`;
  put(`${dir}/renderer.log`, '2026-01-01 10:00:00.123 [info] Started local extension host with pid 77.\n2026-01-02 11:30:00.000 [info] Started local extension host with pid 78.\n');
  const { windows } = require('../cleanup.js');
  const p = (pid, command) => ({ pid, name: 'code', command, files: [`${dir}/exthost/x.log`] });
  assert.deepStrictEqual(windows([p('78', 'code --type=utility'), p('79', 'code --type=utility'), p('77', 'bash')]), [new Date('2026-01-02T11:30:00').getTime(), null]);
  assert.deepStrictEqual(windows([{ pid: '5', name: 'code', command: 'code', files: ['/usr/share/code/code'] }]), [null]);
  assert.deepStrictEqual(windows([{ pid: '5', name: 'bash', command: 'bash', files: ['/bin/bash'] }]), []);
});

test('auto-compact savings: compares replies before and after, without the day it changed', () => {
  const { savings, noteOwn, prune } = require('../insights.js');
  const now = new Date(2026, 5, 30, 12).getTime();
  const since = new Date(2026, 5, 20, 9).getTime();
  const files = { 'claude:a': { own: { '2026-06-01': [500, 5e6], '2026-06-10': [100, 4e6], '2026-06-20': [100, 9e6], '2026-06-25': [60, 18e5] } }, 'codex:b': { own: { '2026-06-25': [90, 9e6] } } };
  const r = savings(files, 'claude', since, now);
  assert.deepStrictEqual([r.before, r.after, r.change], [{ replies: 100, each: 40000 }, { replies: 60, each: 30000 }, -25]);
  files['claude:a'].own['2026-06-25'] = [49, 1e6];
  assert.strictEqual(savings(files, 'claude', since, now).change, null);
  assert.strictEqual(savings(files, 'claude', null, now).on, false);
  assert.strictEqual(savings({}, 'claude', null, now).before.each, 0);
  const st = { own: { '2020-01-01': [1, 1] } };
  noteOwn(st, new Date().toISOString(), 10); noteOwn(st, new Date().toISOString(), 20); prune(st);
  assert.deepStrictEqual(Object.values(st.own), [[2, 30]]);
});

const platform = require('../platform.js');
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();

test('saving tips: largest first, only with enough replies and only what is not already on', () => {
  const files = { 'claude:p/a.jsonl': { own: { [today]: [200, 1] }, coach: { [today]: [1000, 220, 300, 80] } } };
  const tools = { claude: { name: 'Claude', bin: 'x' } };
  const ids = at => insights.tips(files, tools, { claude: { at } }).map(t => [t.id, t.save]);
  assert.deepStrictEqual(ids(null), [['compact-claude', 22], ['return-claude', 8], ['effort-claude', null]]);
  assert.deepStrictEqual(ids(200), [['return-claude', 8], ['effort-claude', null]]);
  files['claude:p/a.jsonl'].own[today] = [99, 1];
  assert.deepStrictEqual(ids(null), []);
});

test('saving tips: only long chats, high effort and returns after an hour are counted', () => {
  const st = {};
  const at = min => new Date(Date.now() - 5 * 3600e3 + min * 60e3).toISOString();
  insights.noteCoach(st, at(0), { tool: 'claude', weight: 100, size: 90e3, output: 10, effort: 'high' });
  insights.noteCoach(st, at(30), { tool: 'claude', weight: 100, size: 90e3, output: 10, effort: 'xhigh', rewritten: 80e3 });
  const sum = i => Object.values(st.coach).reduce((n, c) => n + c[i], 0);
  assert.deepStrictEqual([0, 1, 2, 3].map(sum), [200, 0, 50, 0]);
  insights.noteCoach(st, at(120), { tool: 'claude', weight: 100, size: 300e3, output: 0, effort: 'high', rewritten: 95e3 });
  assert.ok(sum(1) > 14e3 && sum(1) < 17e3);
  assert.strictEqual(sum(3), 100e3);
});

test('saving tips: Grok gets a percentage that fits its model, and a turn counts all its replies', () => {
  const st = {};
  const at = h => new Date(Date.now() - h * 3600e3).toISOString();
  insights.noteCoach(st, at(4), { tool: 'grok', weight: 1e6, size: 300e3, output: 0, replies: 10 });
  const one = {};
  insights.noteCoach(one, at(4), { tool: 'grok', weight: 1e6, size: 300e3, output: 0 });
  const sum = (s, i) => Object.values(s.coach).reduce((n, c) => n + c[i], 0);
  assert.strictEqual(sum(st, 1), 10 * sum(one, 1));
  // A turn that ended hours later but began right away was no break.
  insights.noteCoach(st, at(1), { tool: 'grok', weight: 1, size: 300e3, output: 0, rewritten: 90e3, began: at(3.9) });
  assert.strictEqual(sum(st, 3), 0);
  st.at = Date.now() - 4 * 3600e3;
  insights.noteCoach(st, at(1), { tool: 'grok', weight: 1, size: 300e3, output: 0, rewritten: 90e3, began: at(1.1) });
  assert.strictEqual(sum(st, 3), 75e3);
  const files = { 'grok:a': { own: { [today]: [200, 1] }, coach: { [today]: [1000, 220, 0, 0] } } };
  const [t] = insights.tips(files, { grok: { name: 'Grok', bin: 'x' } }, { grok: { at: null, unit: '%', suggest: 40 } });
  assert.deepStrictEqual([t.id, t.value, t.unit, t.text], ['compact-grok', 40, '%', 'Auto-compact Grok chats at 40% of the maximum, about 200K tokens.']);
});

test('cost per chat: subagents count for their chat, and earlier use does not count', () => {
  const now = new Date();
  const hour = `${today} ${String(now.getHours()).padStart(2, '0')}|/srv/one`;
  const files = { 'claude:p/chat-one.jsonl': { hours: { [hour]: 30, '2020-01-01 10|/srv/one': 900 } }, 'claude:p/chat-one/subagents/x.jsonl': { hours: { [hour]: 30 } }, 'claude:p/chat-two.jsonl': { hours: { [hour]: 40 } }, 'codex:rollout-2026-01-01-11111111-2222-3333-4444-555555555555.jsonl': { hours: { [hour]: 5 } } };
  assert.deepStrictEqual(insights.chatShares(files, 'claude', now - 60e3, 50).map(c => [c.id, c.share]), [['chat-one', 30], ['chat-two', 20]]);
  assert.strictEqual(insights.chatShares(files, 'codex', now - 60e3, 10)[0].id, '11111111-2222-3333-4444-555555555555');
});

test('plan check: tight, roomy or fine, and nothing from too few weeks', () => {
  const fit = (...peaks) => { const f = insights.planFit([...peaks.map(peak => ({ peak })), { peak: 100, current: true }], 'X'); return f && f.fit; };
  assert.deepStrictEqual([fit(100, 99, 60, 50), fit(10, 20, 49, 30), fit(60, 70, 96, 20), fit(100, 100, 100)], ['tight', 'roomy', 'good', null]);
  assert.strictEqual(insights.planFit([10, 20, 49, 30, 5].map(peak => ({ peak })), 'X', true).fit, 'good'); // there is nothing smaller than a free plan
});

test('switch: only when one is nearly used up and another has room', () => {
  const l = (short, percent, expired) => ({ short, percent, expired, resetsAt: 5 });
  const tools = (a, b, more) => ({ claude: { name: 'Claude', bin: 'x', limits: a }, codex: { name: 'Codex', bin: 'x', limits: b, ...more } });
  const go = (...a) => { const m = insights.switchTo(tools(...a), 'claude', 95); return m && [m.to, m.left, m.limit]; };
  assert.deepStrictEqual(go([l('5h', 96), l('wk', 40)], [l('5h', 3), l('wk', 60)]), ['codex', 40, '5h limit']);
  assert.strictEqual(go([l('5h', 90)], [l('5h', 3)]), null);
  assert.strictEqual(go([l('5h', 96)], [l('5h', 3), l('wk', 85)]), null); // its week is nearly used up too
  assert.strictEqual(go([l('5h', 96)], [l('5h', 3, true)]), null); // no current reading
  assert.strictEqual(go([l('5h', 96)], [l('5h', 3)], { service: { down: true } }), null);
  assert.strictEqual(go([l('5h', 96)], [l('5h', 3)], { bin: null }), null);
  assert.strictEqual(go([l('5h', 96)], [l('5h', 3)], { dormant: true }), null); // installed, but not in use
  // One that is off in the settings is passed over, for the next best or for none. Each account has its own switch.
  const own = { ...tools([l('5h', 96)], [l('5h', 40)], { own: 'Codex' }), antigravity: { name: 'Antigravity', own: 'Antigravity', bin: 'x', limits: [l('5h', 0)] } };
  const off = (...names) => insights.switchTo(own, 'claude', 95, Object.fromEntries(names.map(n => [`show${n}`, false])))?.to;
  assert.deepStrictEqual([off(), off('Antigravity'), off('Antigravity', 'Codex'), off('Codex-2')], ['antigravity', 'codex', undefined, 'antigravity']);
  // By how long it lasts, not by percentage: 95% of a small plan can be less than 40% of a big one.
  const t = (name, percent, hours, free) => ({ name, bin: 'x', free, limits: [l('wk', percent)], lasts: hours && { hours, text: `about ${hours} h of work` } });
  const to = o => { const m = insights.switchTo({ claude: t('Claude', 96), ...o }, 'claude', 95); return m && [m.to, m.left, m.lasts]; };
  assert.deepStrictEqual(to({ grok: t('Grok', 5, 0.3, true), codex: t('Codex', 60, 4) }), ['codex', 40, 'about 4 h of work']);
  assert.strictEqual(to({ grok: t('Grok', 5, 0.3, true) }), null);
  assert.deepStrictEqual(to({ grok: t('Grok', 5, null, true), codex: t('Codex', 60) }), ['codex', 40, null]);
});

test('search: sends each chat as it is found, newest first', () => {
  const dir = fs.mkdtempSync(path.join(root, 'live-'));
  fs.mkdirSync(`${dir}/projects/p`, { recursive: true });
  for (const [id, day, ask] of [['old', 1, 'boat race'], ['new', 9, 'paint the boat'], ['mid', 5, 'boat shed'], ['none', 7, 'a car']]) {
    fs.writeFileSync(`${dir}/projects/p/${id}.jsonl`, `${JSON.stringify({ type: 'user', cwd: '/srv', message: { content: ask } })}\n`);
    fs.utimesSync(`${dir}/projects/p/${id}.jsonl`, new Date(2026, 0, day), new Date(2026, 0, day));
  }
  const env = { ...process.env, CLAUDE_CONFIG_DIR: dir, CODEX_HOME: `${dir}/x`, GROK_HOME: `${dir}/y`, QUOTABOO_DATA_DIR: `${dir}/d` };
  const out = require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../search.js'), JSON.stringify({ query: 'boat', live: true })], { encoding: 'utf8', env }).trim().split('\n').map(l => JSON.parse(l));
  assert.deepStrictEqual(out.slice(0, -1).map(r => r.found.id), ['new', 'mid', 'old']);
  assert.deepStrictEqual(out[3].items.map(c => c.id), ['new', 'mid', 'old']);
  assert.strictEqual(out[3].total, 3);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('search: finds chats of each tool by name or words, hides secrets, and keeps notes before a chat is deleted', async () => {
  const dir = `${root}/s1`;
  const run = a => JSON.parse(require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../search.js'), JSON.stringify(a)], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_DATA_DIR: `${dir}/data` } }));
  const old = `${dir}/claude/projects/p/aaaaaaaa-1.jsonl`;
  put(old, lines([{ type: 'user', timestamp: ts, cwd: '/srv/boat', message: { content: 'Paint the BOAT blue, password: hunter22x' } }, { type: 'assistant', timestamp: ts, message: { id: 'm', content: [{ type: 'text', text: 'The hull is done.' }] } }]));
  put(`${dir}/claude/projects/p/aaaaaaaa-1/subagents/z.jsonl`, lines([{ type: 'user', timestamp: ts, message: { content: 'boat helper' } }]));
  const codex = '11111111-2222-3333-4444-555555555555';
  put(`${dir}/codex/sessions/rollout-1-${codex}.jsonl`, lines([{ type: 'session_meta', payload: { cwd: '/srv/x' } }, { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'Fix the login' }] } } }]));
  put(`${dir}/codex/session_index.jsonl`, lines([{ id: codex, thread_name: 'Boat login' }]));
  assert.deepStrictEqual(run({ query: 'boat' }).items.map(i => [i.tool, i.id]), [['codex', codex], ['claude', 'aaaaaaaa-1']]);
  const [hit] = run({ query: 'blue hull' }).items;
  assert.deepStrictEqual([hit.id, hit.score, hit.path], ['aaaaaaaa-1', 1, '/srv/boat']);
  assert.ok(!/hunter22x/.test(JSON.stringify(run({ query: 'paint' }))));
  assert.strictEqual(run({ query: 'nothinglikethis' }).total, 0);

  assert.deepStrictEqual(run({ keep: true }), { made: 0 });
  const then = new Date(Date.now() - 25 * 864e5);
  fs.utimesSync(old, then, then);
  assert.deepStrictEqual([run({ keep: true }), run({ keep: true })], [{ made: 1 }, { made: 0 }]);
  fs.rmSync(old);
  const [note] = run({ query: 'hull' }).items;
  assert.ok(note.notes && note.id === 'aaaaaaaa-1' && note.path === '/srv/boat');
  assert.ok(!/hunter22x|Full log/.test(fs.readFileSync(note.file, 'utf8')));
});

test('setup: one tool at a time, and an update only touches what was added before', () => {
  const dir = `${root}/c9`;
  fs.mkdirSync(`${dir}/codex`, { recursive: true });
  const run = (...a) => require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../claude-code/setup.js'), ...a], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, QUOTABOO_DATA_DIR: path.join(dir, 'data') } });
  const there = () => ['claude/settings.json', 'codex/hooks.json'].map(f => fs.existsSync(`${dir}/${f}`));
  run('--update');
  assert.deepStrictEqual(there(), [false, false]);
  run('--only=codex');
  assert.deepStrictEqual(there(), [false, true]);
  run('--update');
  assert.deepStrictEqual(there(), [false, true]);
  run('--only=claude');
  assert.match(run('--update'), /already up to date/);
  run('--only=codex', '--remove');
  assert.deepStrictEqual(there(), [true, false]);
});

test('systems: quoting, notifications and starting programs', () => {
  assert.strictEqual(platform.quote("it's $HOME", 'win32'), "'it''s $HOME'");
  assert.strictEqual(platform.quote("it's $HOME", 'linux'), "'it'\\''s $HOME'");
  const evil = '"; rm -rf ~ $(x)';
  const shared = require('../shared-terminals.js');
  assert.strictEqual(shared.attach('C:\\my apps\\psmux.exe', "it's", 'win32'), "& 'C:\\my apps\\psmux.exe' -L quotaboo attach-session -t 'it''s'");
  assert.strictEqual(shared.command('C:\\my apps\\psmux.exe', 'win32'), "& 'C:\\my apps\\psmux.exe' -L quotaboo new-session");
  assert.strictEqual(platform.programName('"C:\\Program Files\\nodejs\\node.exe" x.js'), 'node');
  const PATH = process.env.PATH;
  try { // what an installer added after QuotaBoo started
    Object.assign(process.env, { PATH: 'C:\\Windows;C:\\a', QB_HOME: 'C:\\Users\\me' });
    platform.newFolders(key => { if (key.startsWith('HKLM')) throw new Error('no'); return `\r\n${key}\r\n    Path    REG_EXPAND_SZ    c:\\windows;%QB_HOME%\\tools;%QB_NONE%\\x;\r\n\r\n`; });
    assert.deepStrictEqual(process.env.PATH.split(';').slice(0, 4), ['C:\\Windows', 'C:\\a', 'C:\\Users\\me\\tools', '%QB_NONE%\\x']);
  } finally { process.env.PATH = PATH; delete process.env.QB_HOME; }
  const mac = platform.notifyCommand('T', evil, { system: 'darwin' });
  assert.ok(mac[0] === 'osascript' && mac[1].at(-1) === evil && !mac[1].slice(0, -2).join().includes('rm'));
  const win = platform.notifyCommand('T', evil, { system: 'win32' });
  assert.ok(!Buffer.from(win[1].at(-1), 'base64').toString('utf16le').includes('rm -rf') && win[2].QUOTABOO_BODY === evil);
  assert.ok(platform.alive(process.pid) && !platform.alive(2 ** 22 + 5));
  assert.strictEqual(platform.ancestors(process.pid)[0], process.pid);
  assert.ok(platform.ancestors(process.pid).includes(process.ppid));
  assert.ok(platform.findBin('node'));
  const [file, args, options] = platform.launch(platform.findBin('npm'), ['--version'], { encoding: 'utf8' });
  assert.match(require('child_process').execFileSync(file, args, options), /^\d+\.\d+/);
});

test('export and import: chats and files arrive in a new folder, and nothing private or outside it', async () => {
  const { plan, exportTo, peek, importFrom, head, padding } = require('../transfer.js');
  const { search } = require('../search.js');
  const dir = `${root}/trip/my app`;
  const deep = `src/${'long-folder-name/'.repeat(8)}é.js`;
  for (const [f, s] of [['a.txt', 'hello'], [deep, 'x'.repeat(1500)], ['empty', ''], ['.env', 'KEY=1'], ['.env.example', 'KEY='], ['node_modules/m/i.js', 'no']]) put(`${dir}/${f}`, s);
  fs.chmodSync(`${dir}/a.txt`, 0o755);
  if (linux) fs.symlinkSync('/etc/passwd', `${dir}/link`);
  const id = 'aaaabbbb-trip';
  put(`${root}/claude/projects/trip/${id}.jsonl`, lines([{ type: 'user', timestamp: ts, cwd: `${dir}/src`, sessionId: id, message: { content: `Zebra crossing in ${dir}/a.txt, password: hunter22x` } }, { type: 'assistant', timestamp: ts, message: { id: 'm', content: [{ type: 'text', text: 'Painted.' }] } }, { type: 'permission-mode', permissionMode: 'auto', sessionId: id }]));
  put(`${root}/claude/projects/trip/ccccdddd-near.jsonl`, lines([{ type: 'user', timestamp: ts, cwd: `${dir} two`, message: { content: 'Another project' } }]));
  const p = plan([dir]);
  assert.deepStrictEqual([p.chats.map(c => c.id), p.clean.files], [[id], 4]);

  const target = `${root}/trip/out.tar.gz`;
  assert.deepStrictEqual((r => [r.chats, r.files, r.skipped])(await exportTo({ target, folders: [dir], ids: [id], full: true, files: 'clean' })), [1, 4, 0]);
  if (linux) assert.match(require('child_process').execFileSync('tar', ['tzf', target], { encoding: 'utf8' }), /^quotaboo\.json\nchats\/claude-aaaabbbb-trip\.md\n/);
  assert.deepStrictEqual((a => [a.projects[0].name, a.files, a.full, a.chats.length])(await peek(target)), ['my app', 4, true, 1]);

  const to = `${root}/trip/new place`;
  const r = await importFrom({ file: target, into: [{ project: 0, folder: to }], files: true });
  assert.strictEqual(r.files, 4);
  assert.strictEqual(fs.readFileSync(`${to}/${deep}`, 'utf8').length, 1500);
  assert.ok(!fs.existsSync(`${to}/.env`) && fs.existsSync(`${to}/.env.example`) && !fs.existsSync(`${to}/link`));
  if (process.platform !== 'win32') assert.ok(fs.statSync(`${to}/a.txt`).mode & 0o100);
  // A full chat goes back into Claude Code, under the new folder and with its own id.
  const back = r.chats[0];
  assert.ok(back.native && back.id !== id && path.dirname(back.file) === path.join(root, 'claude', 'projects', fs.realpathSync(to).replace(/[^a-zA-Z0-9]/g, '-')));
  const [said] = fs.readFileSync(back.file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepStrictEqual([path.normalize(said.cwd), said.sessionId], [path.join(fs.realpathSync(to), 'src'), back.id]);
  assert.ok(said.message.content.includes(`Zebra crossing in ${dir}/a.txt`)); // what was said is untouched
  assert.ok(!fs.readFileSync(back.file, 'utf8').includes('permission-mode'));
  // Its notes stay too, on their own, and aren't found as a second chat.
  const kept = fs.readFileSync(back.notesFile, 'utf8');
  assert.strictEqual(path.normalize(/^- Folder: (.*)$/m.exec(kept)[1]), path.join(to, 'src'));
  assert.ok(!/Full log|essential is missing/.test(kept));
  assert.strictEqual(search('zebra').items.filter(c => c.id === back.id).length, 1);
  const { resume } = require('../handoff.js');
  assert.match(resume({ tool: 'claude', bin: '/x/claude', id: back.id, copy: true }), /--resume .*--fork-session$/);
  assert.match(resume({ tool: 'codex', bin: '/x/codex', id: back.id, copy: true }), / fork /);
  const counted = JSON.parse(fs.readFileSync(`${root}/data/imported/logs.json`, 'utf8'))[back.file];
  assert.strictEqual(counted.offset, fs.statSync(back.file).size); // so its history isn't counted as usage

  await exportTo({ target, folders: [dir], ids: [id], files: 'clean' });
  const text = fs.readFileSync((await importFrom({ file: target, into: [{ project: 0, folder: to }] })).chats[0].file, 'utf8');
  assert.strictEqual(path.normalize(/^- Folder: (.*)$/m.exec(text)[1]), path.join(to, 'src'));
  assert.ok(text.includes(`Zebra crossing in ${to}/a.txt`) && !text.includes('hunter22x') && !text.includes(dir));
  await assert.rejects(importFrom({ file: target, into: [{ project: 0, folder: to }], files: true }), /already exists/);
  // A chat that began elsewhere counts for every folder it worked in.
  const state = `${root}/data/state-9.json`;
  const saved = fs.existsSync(state) ? fs.readFileSync(state) : null;
  put(state, JSON.stringify({ files: { 'claude:trip/ccccdddd-near.jsonl': { last: { [`${dir}/src`]: 1 } } } }));
  assert.deepStrictEqual(plan([dir]).chats.map(c => c.id).sort(), [id, 'ccccdddd-near']);
  if (saved) fs.writeFileSync(state, saved); else fs.rmSync(state);
  // Exported on Windows, imported here.
  const win = Buffer.from(JSON.stringify({ quotaboo: 1, name: 'app', root: 'C:\\Users\\me\\app', chats: [{ tool: 'claude', id: 'eeeeffff-win', name: 'W' }], files: 0, bytes: 200 }));
  const note = Buffer.from('# N\n- Folder: c:\\Users\\me\\app\\src\n\nSee C:/Users/me/app/a.txt and C:\\Users\\me\\app-two');
  fs.writeFileSync(target, require('zlib').gzipSync(Buffer.concat([...head('quotaboo.json', win.length), win, padding(win.length), ...head('chats/claude-eeeeffff-win.md', note.length), note, padding(note.length), Buffer.alloc(1024)])));
  const [w] = (await importFrom({ file: target, into: [{ project: 0, folder: to }] })).chats;
  assert.strictEqual(path.normalize(w.path), path.join(to, 'src'));
  assert.ok(fs.readFileSync(w.file, 'utf8').endsWith(`See ${to}/a.txt and C:\\Users\\me\\app-two`));
  await exportTo({ target, folders: [dir], ids: [id], full: true, files: 'clean' });
  fs.rmSync(`${root}/claude/projects`, { recursive: true });
  const left = search('zebra').items; // only notes are left now, each chat once
  assert.ok(left.some(c => c.id === id) && left.every(c => c.notes) && new Set(left.map(c => c.id)).size === left.length);

  assert.strictEqual(plan([root]).exact.files, 0); // the home folder

  // Notes only: no log, and no files.
  put(`${root}/claude/projects/trip/${id}.jsonl`, lines([{ type: 'user', timestamp: ts, cwd: dir, message: { content: 'Again' } }]));
  await exportTo({ target, folders: [dir], ids: [id] });
  fs.rmSync(`${root}/data/imported`, { recursive: true });
  const n = await importFrom({ file: target, into: [{ project: 0, folder: to }] });
  assert.ok(n.files === 0 && !fs.existsSync(n.chats[0].file.replace(/md$/, 'jsonl')) && !/Full log/.test(fs.readFileSync(n.chats[0].file, 'utf8')));
  await assert.rejects(exportTo({ target, folders: [dir] }), /nothing to export/);

  // A file made to escape the folder, one that is cut off, and one that is something else.
  const about = Buffer.from(JSON.stringify({ quotaboo: 1, name: '../x', chats: [], files: 2, bytes: 10 }));
  const pack = (...items) => require('zlib').gzipSync(Buffer.concat([...items.flatMap(([name, body]) => [...head(name, body.length), body, padding(body.length)]), Buffer.alloc(1024)]));
  fs.writeFileSync(target, pack(['quotaboo.json', about], ['project/../../evil', Buffer.from('x')], ['project//evil', Buffer.from('x')], ['../evil', Buffer.from('x')], ['project/ok', Buffer.from('x')]));
  const e = await importFrom({ file: target, into: [{ project: 0, folder: `${root}/trip/safe` }], files: true });
  assert.deepStrictEqual([e.files, e.skipped, fs.readdirSync(`${root}/trip/safe`), fs.existsSync(`${root}/evil`) || fs.existsSync(`${root}/trip/evil`)], [1, 2, ['ok'], false]);
  assert.ok(!/[\\/]/.test((await peek(target)).projects[0].name));
  fs.writeFileSync(target, pack(['quotaboo.json', about], ['project/big', Buffer.alloc(70e6)]));
  await assert.rejects(importFrom({ file: target, into: [{ project: 0, folder: `${root}/trip/trap` }], files: true }), /larger than it says/);
  assert.ok(!fs.existsSync(`${root}/trip/trap`));
  fs.writeFileSync(target, 'hello');
  await assert.rejects(peek(target), /not a QuotaBoo export/);
});

test('export and import: several projects at once, as exact copies', async () => {
  const { projects, plan, exportTo, peek, importFrom, head, padding } = require('../transfer.js');
  const base = `${root}/many`;
  const [one, two] = [`${base}/x/app`, `${base}/y/app`]; // the same name twice
  const git = (dir, ...a) => require('child_process').execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...a], { encoding: 'utf8' });
  for (const [f, s] of [['a.js', 'one'], ['.gitignore', '.env\nnode_modules\ndata.db\n.next\nvenv\nfar\nweb/bin/*\n!web/bin/keep.txt\n'], ['.env', 'KEY=1'], ['data.db', 'rows'], ['node_modules/m/i.js', 'no'], ['.next/x', 'no'], ['venv/pyvenv.cfg', ''], ['web/A.csproj', ''], ['web/bin/A.dll', 'no'], ['web/bin/keep.txt', 'in Git'], ['tool/bin/run', 'yes'], ['target/plan.txt', 'yes']]) put(`${one}/${f}`, s);
  fs.mkdirSync(`${one}/empty`);
  git(one, 'init', '-q'); git(one, 'add', '.'); git(one, 'commit', '-qm', 'First'); git(one, 'branch', 'bin');
  put(`${one}/a.js`, 'changed');
  if (linux) { fs.symlinkSync('a.js', `${one}/near`); fs.symlinkSync('/etc/passwd', `${one}/far`); }
  put(`${two}/b.js`, 'two');
  for (const [id, dir] of [['11112222-one', one], ['33334444-two', two]]) put(`${root}/claude/projects/many/${id}.jsonl`, lines([{ type: 'user', timestamp: ts, cwd: dir, sessionId: id, message: { content: 'Hello' } }]));
  assert.ok(projects().every(p => p.path !== os.tmpdir() && p.chats > 0));
  assert.strictEqual(plan([`${root}/claude`]).exact.files, 0); // it may hold a sign-in

  const p = plan([one, two, `${one}/web`]); // web is inside the first one
  assert.deepStrictEqual([p.folders, p.chats.map(c => c.project).sort(), p.exact.without.sort()], [[one, two], [0, 1], ['.next', 'bin', 'node_modules', 'venv']]);
  const target = `${base}/out.tar.gz`;
  const x = await exportTo({ target, folders: [one, two], ids: ['11112222-one', '33334444-two'], full: true, files: 'exact' });
  assert.deepStrictEqual([x.projects, x.chats, x.skipped], [2, 2, 0]);
  assert.deepStrictEqual((await peek(target)).projects.map(q => q.name), ['app', 'app-2']);
  if (linux) assert.match(require('child_process').execFileSync('tar', ['tvzf', target], { encoding: 'utf8' }), /projects\/app\/near -> a\.js/);

  const to = [`${base}/new-one`, `${base}/new-two`];
  const r = await importFrom({ file: target, into: to.map((folder, project) => ({ project, folder })), files: true });
  assert.deepStrictEqual([r.files, r.skipped, r.chats.map(c => c.path).sort()], [x.files, 0, to]);
  assert.strictEqual(git(to[0], 'log', '--format=%s').trim(), 'First');
  assert.strictEqual(git(to[0], 'status', '--porcelain'), git(one, 'status', '--porcelain'));
  assert.ok(git(to[0], 'branch').includes('bin'));
  assert.deepStrictEqual(['.env', 'data.db', 'empty', 'tool/bin/run', 'target/plan.txt', 'node_modules', '.next', 'venv', 'web/bin/A.dll', 'far', 'web/bin/keep.txt'].map(f => fs.existsSync(`${to[0]}/${f}`)), [true, true, true, true, true, false, false, false, false, false, true]);
  assert.strictEqual(Math.floor(fs.statSync(`${to[0]}/a.js`).mtimeMs / 1000), Math.floor(fs.statSync(`${one}/a.js`).mtimeMs / 1000));
  if (linux) assert.strictEqual(fs.readlinkSync(`${to[0]}/near`), 'a.js');
  assert.strictEqual(fs.readFileSync(`${to[1]}/b.js`, 'utf8'), 'two');

  // Only one of them, chats only.
  const only = await importFrom({ file: target, into: [{ project: 1, folder: `${base}/third` }] });
  assert.deepStrictEqual([only.files, only.chats.map(c => c.path), fs.readdirSync(`${base}/third`)], [0, [`${base}/third`], []]);

  // Links that lead out, and files for a project said to have none.
  const pack = (about, ...items) => require('zlib').gzipSync(Buffer.concat([['quotaboo.json', Buffer.from(JSON.stringify(about))], ...items].flatMap(([name, body, type, link]) => [...head(name, body.length, 0o600, 0, type, link), body, padding(body.length)]).concat(Buffer.alloc(1024))));
  const none = Buffer.alloc(0);
  const about = { quotaboo: 2, chats: [], bytes: 10, projects: [{ name: 'p', files: 3 }, { name: 'q', files: 0 }] };
  fs.writeFileSync(target, pack(about, ['projects/p/up', none, '2', '..'], ['projects/p/abs', none, '2', '/etc'], ['projects/p/l', none, '2', 's'], ['projects/p/l/f', Buffer.from('x')], ['projects/q/evil', Buffer.from('x')]));
  const e = await importFrom({ file: target, into: [{ project: 0, folder: `${base}/p` }, { project: 1, folder: base }], files: true });
  assert.deepStrictEqual([e.files, e.skipped, fs.readdirSync(`${base}/p`), fs.existsSync(`${base}/evil`)], [1, 3, ['l'], false]);
  assert.ok(fs.lstatSync(`${base}/p/l`).isDirectory());
});

test('grok: hooks and status line are added, updated, and taken out again', () => {
  const dir = `${root}/gk1`;
  const toml = '[ui]\ncompact_mode = false\n\n[models]\ndefault = "m"\n';
  put(`${dir}/grok/config.toml`, toml);
  const setup = (...a) => require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../claude-code/setup.js'), ...a], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_DATA_DIR: `${dir}/data` } });
  const config = () => fs.readFileSync(`${dir}/grok/config.toml`, 'utf8');
  const hooks = `${dir}/grok/hooks/quotaboo.json`;
  setup('--update');
  assert.ok(!fs.existsSync(hooks) && config() === toml); // nothing is added unasked
  setup('--only=grok');
  assert.ok(!fs.existsSync(`${dir}/claude/settings.json`));
  const h = JSON.parse(fs.readFileSync(hooks, 'utf8')).hooks;
  assert.deepStrictEqual(Object.keys(h), ['UserPromptSubmit', 'Stop', 'StopCancelled', 'StopFailure', 'PreToolUse', 'Notification']);
  assert.match(h.Stop[0].hooks[0].command, /hook\.js" grok$/);
  const once = config();
  assert.ok(once.startsWith(toml) && /\[ui\.status_line\]\ntype = "command"\ncommand = ".*statusline\.js\\" grok"\nrefresh_interval = 60\n$/.test(once));
  setup('--only=grok');
  assert.strictEqual(config(), once);
  put(`${dir}/grok/config.toml`, `${once}\n[later]\nx = 1\n`);
  setup('--only=grok', '--remove');
  assert.ok(!fs.existsSync(hooks));
  assert.strictEqual(config(), `${toml}\n[later]\nx = 1\n`);
  const own = `${toml}\n[ui.status_line]\ntype = "builtin"\n`;
  put(`${dir}/grok/config.toml`, own);
  assert.match(setup('--only=grok'), /already have a status line/);
  setup('--only=grok', '--remove');
  assert.strictEqual(config(), own);
});

test('grok: its own hooks answer, and the Claude ones it also runs stay quiet', () => {
  const dir = `${root}/gk2`;
  const later = Date.now() + 36e5;
  const week = percent => [{ short: 'wk', percent, resetsAt: later }];
  put(`${dir}/data/latest-3.json`, JSON.stringify({ generatedAt: ts, folders: [{ path: dir, name: 'gk2', by: { claude: { weekShare: 90 }, grok: { weekShare: 4 } } }], tools: { claude: { limits: week(30) }, codex: { dormant: true, limits: week(5) }, grok: { limits: [{ ...week(12)[0], budget: { used: 9, budget: 6, over: true } }] }, antigravity: { limits: week(1) } }, settings: { showAntigravity: false } }));
  put(`${dir}/data/config.json`, JSON.stringify({ projects: { [dir]: { percent: 10, stop: true } } }));
  const env = { ...process.env, GROK_HOME: `${dir}/grok`, QUOTABOO_DATA_DIR: `${dir}/data`, GROK_HOOK_EVENT: 'x' };
  const run = (f, args, input, e = env) => require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, `../claude-code/${f}`), ...args], { encoding: 'utf8', input: JSON.stringify(input), env: e });
  const ask = { hook_event_name: 'UserPromptSubmit', session_id: 'gggggggg-1', cwd: dir, prompt: 'hi' };
  const turn = `${dir}/data/turns/gggggggg-1`;
  assert.strictEqual(run('hook.js', [], ask), ''); // the limit is a share of the Claude week, so it must not stop Grok
  assert.ok(!fs.existsSync(turn));
  assert.match(run('hook.js', [], ask, { ...env, GROK_HOOK_EVENT: '' }), /"block"/);
  assert.strictEqual(run('hook.js', ['grok'], ask), ''); // that limit is for Claude only
  assert.ok(fs.existsSync(turn));
  put(`${dir}/data/config.json`, JSON.stringify({ projects: { [dir]: { grok: { percent: 4, stop: false } } } }));
  assert.match(JSON.parse(run('hook.js', ['grok'], ask)).systemMessage, /gk2 used 4% of your Grok weekly limit/);
  run('hook.js', ['grok'], { ...ask, hook_event_name: 'StopCancelled' });
  assert.ok(!fs.existsSync(turn));
  for (const prompt of ['continue-in nothing', '/continue-in nothing']) assert.match(JSON.parse(run('hook.js', ['grok'], { ...ask, prompt })).reason, /"nothing" isn't available/);
  const line = run('statusline.js', ['grok'], { context_window: { context_tokens: 212057, context_window_size: 500000 } }).replace(/\x1b\[[\d;]*m/g, '').trim();
  assert.strictEqual(line, 'Grok wk 12%  |  today 9/6%  |  chat 212K, /compact to shorten  |  Claude wk 30%');
});

test('grok: automatic compacting is set in its [session] table and put back', () => {
  const dir = `${root}/gk3`;
  const run = code => JSON.parse(require('child_process').execFileSync(process.execPath, ['-e', `const c=require(${JSON.stringify(path.resolve(__dirname, '../compact.js'))});const t=v=>{try{c.setCompact('grok',v);return 'ok'}catch(e){return e.message}};console.log(JSON.stringify(${code}))`], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_DATA_DIR: `${dir}/data` } }));
  const f = `${dir}/grok/config.toml`;
  for (const [toml, now] of [['[ui]\nx = 1\n', 85], ['[session]\nauto_compact_threshold_percent = 70\nother = 2\n\n[ui]\nx = 1\n', 70], ['[session]\nother = 2\n', 85]]) {
    put(f, toml);
    assert.strictEqual(run('c.status().grok').now, `Now ${now}% of the model's maximum`);
    assert.deepStrictEqual(run('[t(19),t(96),t(60),t(50)]'), ['Enter 20 to 95', 'Enter 20 to 95', 'ok', 'ok']);
    assert.strictEqual(fs.readFileSync(f, 'utf8').match(/^auto_compact_threshold_percent = 50 /gm).length, 1);
    const { at, unit } = run('c.status().grok');
    assert.deepStrictEqual([at, unit], [50, '%']);
    run('t(null)');
    assert.strictEqual(fs.readFileSync(f, 'utf8'), toml);
  }
});

test('grok: a full chat goes back into Grok in the new folder', async () => {
  const { exportTo, importFrom } = require('../transfer.js');
  const id = '01a2a78d-0774-7ab1-91e6-27c1ce02f7aa';
  const from = `${root}/gk4/old`;
  fs.mkdirSync(from, { recursive: true });
  const chat = `${root}/grok/sessions/old/${id}`;
  const text = lines([{ type: 'system', content: 's' }, { type: 'user', content: [{ type: 'text', text: '<user_query>\nDraw a poster\n</user_query>' }] }, { type: 'assistant', content: 'Done.' }]);
  put(`${chat}/chat_history.jsonl`, text);
  put(`${chat}/summary.json`, JSON.stringify({ info: { id, cwd: from }, generated_title: 'Poster', current_model_id: 'grok-4.7' }));
  const target = `${root}/gk4/x.tar.gz`;
  await exportTo({ target, folders: [from], ids: [id], full: true, files: 'none' });
  fs.rmSync(chat, { recursive: true });
  const to = `${root}/gk4/new`;
  const [back] = (await importFrom({ file: target, into: [{ project: 0, folder: to }] })).chats;
  assert.ok(back.native && back.id === id && fs.existsSync(back.notesFile));
  assert.strictEqual(path.basename(path.dirname(path.dirname(back.file))), encodeURIComponent(fs.realpathSync(to)));
  assert.strictEqual(fs.readFileSync(back.file, 'utf8'), text);
  const s = JSON.parse(fs.readFileSync(path.join(path.dirname(back.file), 'summary.json'), 'utf8'));
  assert.deepStrictEqual([s.info, s.generated_title, s.current_model_id], [{ id, cwd: fs.realpathSync(to) }, 'Poster', 'grok-4.7']);
  const shown = fs.readFileSync(path.join(path.dirname(back.file), 'updates.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l).params.update);
  assert.deepStrictEqual(shown.map(u => [u.sessionUpdate, u.content.text]), [['user_message_chunk', 'Draw a poster'], ['agent_message_chunk', 'Done.']]);
});

// Runs the collector on made-up data of its own, away from the other tests.
const collectIn = (dir, more = {}) => JSON.parse(require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../collector.js'), '--fresh'], { encoding: 'utf8', maxBuffer: 16 << 20,
  env: { ...process.env, HOME: dir, USERPROFILE: dir, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_GEMINI_DIR: `${dir}/gemini`, QUOTABOO_DATA_DIR: `${dir}/data`, QUOTABOO_OFFLINE: '1', ...more } }));

test('grok: breakdown, daily budget, folder limit, savings and suggestion like the others', () => {
  const dir = `${root}/gk5`;
  const cwd = path.join(dir, 'boat');
  const at = hours => new Date(Date.now() - hours * 3600e3).toISOString();
  const turn = (hours, modelCalls, inputTokens, cachedReadTokens, outputTokens) => ({ endedAt: at(hours), modelCalls, inputTokens, cachedReadTokens, outputTokens });
  const chat = (id, turns, more) => {
    put(`${dir}/grok/sessions/w/${id}/usage.json`, JSON.stringify({ turns }));
    put(`${dir}/grok/sessions/w/${id}/summary.json`, JSON.stringify({ info: { cwd }, reasoning_effort: 'xhigh', head_branch: 'sails', context_window: 256000, ...more }));
  };
  // The second turn began hours after the first ended. The third only took long.
  chat('aaaaaaaa-1', [turn(6, 100, 23e6, 22e6, 1000), turn(3, 10, 23e5, 20e5, 1000), turn(0.01, 10, 23e5, 20e5, 1000)]);
  put(`${dir}/grok/sessions/w/aaaaaaaa-1/events.jsonl`, lines([6.1, 3.1, 2.9].map(h => ({ ts: at(h), type: 'turn_started' }))));
  chat('bbbbbbbb-2', [turn(0.02, 1, 1000, 0, 10)], { session_kind: 'subagent' });
  put(`${dir}/grok/logs/unified.jsonl`, lines([{ ts: at(0), msg: 'billing: fetched credits config', ctx: { subscriptionTier: 'Free', config: { currentPeriod: { type: 'WEEKLY', end: new Date(Date.now() + 5 * 864e5).toISOString() }, creditUsagePercent: 40, prepaidBalance: { val: 0 } } } }]));
  put(`${dir}/data/config.json`, JSON.stringify({ budgetGrok: 9, projects: { [cwd]: { grok: { percent: 30, stop: true } } } }));
  const r = collectIn(dir);
  const { grok } = r.tools;
  assert.strictEqual(grok.limits[0].budget.budget, 9);
  assert.deepStrictEqual(Object.keys(grok.why.size), ['Over 200K', 'Under 50K']);
  assert.deepStrictEqual([Object.keys(grok.why.effort), Object.keys(grok.why.source).sort(), Object.keys(grok.why.branch)], [['xhigh'], ['Subagents', 'Your chats'], ['boat: sails']]);
  assert.ok(grok.hours.some(Boolean));
  const own = r.folders.find(f => f.path === cwd).by.grok;
  assert.deepStrictEqual([own.weekShare, own.limit], [40, { percent: 30, stop: true, reached: true }]);
  assert.deepStrictEqual(r.folderLimits, [{ path: cwd, tool: 'grok', name: 'boat', percent: 30, stop: true, used: 40 }]);
  assert.ok(r.costs.grok[0].share > 39 && r.autoCompact.grok.savings.before.replies === 120);
  assert.deepStrictEqual([r.autoCompact.grok.max, r.autoCompact.grok.suggest], [256000, 78]);
  assert.deepStrictEqual(grok.extras, [{ label: 'Credits', value: 'none', none: true }]);
  const st = JSON.parse(fs.readFileSync(`${dir}/data/state-9.json`, 'utf8')).files['grok:aaaaaaaa-1'];
  assert.strictEqual(Object.values(st.coach).reduce((n, c) => n + c[3], 0), 215000); // 230K read again, and notes would have been 15K
});

test('every script can be read, the widget and panel icon included', () => {
  const root = path.resolve(__dirname, '..');
  const files = ['', 'media', 'claude-code', 'applet/quotaboo-panel@local', 'desklet/quotaboo@local'].flatMap(d => fs.readdirSync(path.join(root, d)).filter(n => n.endsWith('.js')).map(n => path.join(root, d, n)));
  assert.ok(files.length > 15);
  for (const f of files) new (require('vm').Script)(`(function () {${fs.readFileSync(f, 'utf8').replace(/^#!.*/, '')}\n})`, { filename: f });
});

const steps = (cwd, id) => [
  { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: ts, content: `<USER_REQUEST>\nPaint the gate ${id}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nhidden detail\n</ADDITIONAL_METADATA>` },
  { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: ts, model: 'gemini-9-test-high', input_tokens: 100, cache_read_tokens: 40, output_tokens: 7, tool_calls: [{ name: 'edit_file', args: { Path: JSON.stringify(`${cwd}/gate.txt`) } }] },
  { step_index: 2, source: 'MODEL', type: 'GENERIC', created_at: ts, content: 'tool output' },
  { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: ts, model: 'gemini-9-test-high', input_tokens: 10, cache_read_tokens: 130, output_tokens: 3, content: 'The gate is green.' }];
let sqlite = null;
try { sqlite = require('node:sqlite'); } catch { /* older Node */ }

test('antigravity: tokens, folder, notes and search come from its own files', { skip: !sqlite }, async () => {
  const id = 'abababab-1111-4222-8333-444444444444';
  const home = `${root}/gemini/antigravity`;
  const log = `${home}/brain/${id}/.system_generated/logs/transcript.jsonl`;
  const cwd = path.join(root, 'gate');
  put(log, lines(steps(cwd, 'x')));
  const first = (await collect({ force: true })).tools.antigravity;
  assert.deepStrictEqual(first.today, { input: 110, cached: 170, output: 10 });
  // Its database names the chat a little later. Nothing is counted twice.
  const db = new sqlite.DatabaseSync(`${home}/conversation_summaries.db`);
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT, status TEXT, parent_conversation_id TEXT, preview TEXT)');
  const row = [JSON.stringify([require('url').pathToFileURL(cwd).href]), 'CASCADE_RUN_STATUS_IDLE', ''];
  db.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?)').run(id, '', ...row, 'Paint the\n gate');
  db.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?)').run('typed-first', '', ...row, 'continue-in claude opus');
  const { about } = require('../antigravity.js');
  assert.deepStrictEqual([about()[id].name, about()['typed-first'].name], ['Paint the gate', '']); // until it has a title
  db.exec("UPDATE conversation_summaries SET title = 'Gate colours'");
  db.close();
  fs.appendFileSync(log, lines([{ ...steps(cwd, 'x')[3], step_index: 4, output_tokens: 5 }, { ...steps(cwd, 'x')[0], step_index: 5, content: '<USER_REQUEST>\ncontinue-in claude\n</USER_REQUEST>' }]));
  const r = await collect({ force: true });
  assert.deepStrictEqual(r.tools.antigravity.today, { input: 120, cached: 300, output: 15 });
  assert.strictEqual(r.tools.antigravity.dormant, false);
  assert.ok(r.folders.some(f => f.path === projectOf(cwd, new Map())));
  const { file } = handoff({ tool: 'antigravity', id, name: 'Gate colours' });
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /Antigravity chat[\s\S]*Paint the gate x[\s\S]*The gate is green\.[\s\S]*gate\.txt/);
  assert.doesNotMatch(text, /hidden detail|continue-in/);
  const { search } = require('../search.js');
  assert.deepStrictEqual(search('gate green', 'antigravity').items.map(c => [c.id, c.name, c.path]), [[id, 'Gate colours', cwd]]);
  assert.match(require('../handoff.js').resume({ tool: 'antigravity', bin: 'agy', id }), /--app_data_dir=antigravity --resume .?abababab/);
});

test('antigravity: what is left is turned into what is used', () => {
  const { parseLimits } = require('../antigravity.js');
  const bucket = (window, remaining_fraction, more) => ({ window, remaining_fraction, reset_time: '2026-12-31T10:00:00Z', ...more });
  const answer = groups => `note\n${JSON.stringify({ command: { data: { groups } } })}`;
  const at = Date.parse('2026-12-31T10:00:00Z') / 1000;
  assert.deepStrictEqual(parseLimits(answer([{ name: 'Other Models', buckets: [bucket('weekly', 0.5)] }, { name: 'Gemini Models', buckets: [bucket('weekly', 0.877), bucket('5h', 0), bucket('5h', 1, { disabled: true })] }])).windows, [
    { name: '', used_percent: 100, exact: 100, window_minutes: 300, resets_at: at }, { name: '', used_percent: 12.3, exact: 12.3, window_minutes: 10080, resets_at: at }, { name: 'Other', used_percent: 50, exact: 50, window_minutes: 10080, resets_at: at }]);
  assert.throws(() => parseLimits(answer([{ name: 'Gemini Models', buckets: [{ window: 'weekly' }] }])), /no limits/);
  assert.throws(() => parseLimits('Error: Please sign in'));
});

test('antigravity: its add-on is added, answers, and is taken out again', { skip: !linux }, () => {
  const dir = `${root}/gem2`;
  const g = `${dir}/gemini`;
  const theirs = { lint: { Stop: [{ command: './lint.sh' }] } };
  put(`${g}/config/hooks.json`, JSON.stringify(theirs));
  fs.mkdirSync(`${g}/antigravity-cli`, { recursive: true });
  put(`${dir}/data/latest-3.json`, JSON.stringify({ generatedAt: ts, folders: [], tools: {} }));
  const env = { ...process.env, QUOTABOO_GEMINI_DIR: g, QUOTABOO_DATA_DIR: `${dir}/data` };
  const node = (f, args, input = '') => require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../claude-code', f), ...args], { encoding: 'utf8', env, input });
  node('setup.js', ['--only=antigravity']);
  const hooks = JSON.parse(fs.readFileSync(`${g}/config/hooks.json`, 'utf8'));
  assert.deepStrictEqual(hooks.lint, theirs.lint);
  // A tool hook would count as your approval, so there must never be one.
  assert.deepStrictEqual(Object.keys(hooks.quotaboo), ['PreInvocation', 'Stop']);
  assert.match(JSON.parse(fs.readFileSync(`${g}/antigravity-cli/settings.json`, 'utf8')).statusLine.command, /statusline\.js" antigravity$/);
  const say = d => JSON.parse(node('hook.js', ['antigravity'], JSON.stringify({ conversationId: 'c1c1c1c1-2', rootConversationId: 'c1c1c1c1-2', cwd: dir, invocationNum: 0, ...d })));
  const stopped = say({ hookEventName: 'PreInvocation', lastUserInput: 'continue-in nothing' });
  assert.strictEqual(stopped.terminationBehavior, 'terminate');
  assert.match(stopped.injectSteps[1].errorMessage.userMessage, /"nothing" isn't available/);
  assert.match(stopped.injectSteps[0].systemMessage.systemMessage, /has answered it\. Ignore it/); // Antigravity keeps the message in the chat
  const inPanel = app => say({ hookEventName: 'PreInvocation', lastUserInput: 'continue-in nothing', transcriptPath: `/x/.gemini/${app}/brain/t.jsonl` });
  assert.match(inPanel('antigravity').injectSteps[0].systemMessage.metadata.user_markdown, /isn't available/);
  assert.strictEqual(inPanel('antigravity').terminationBehavior, 'terminate');
  assert.ok(inPanel('antigravity-cli').injectSteps[1].errorMessage);
  assert.ok(!fs.existsSync(`${dir}/data/turns/c1c1c1c1-2`));
  assert.deepStrictEqual(say({ hookEventName: 'PreInvocation', lastUserInput: 'paint it' }), {});
  assert.ok(fs.existsSync(`${dir}/data/turns/c1c1c1c1-2`));
  assert.deepStrictEqual(say({ hookEventName: 'Stop', terminationReason: 'USER_CANCELED', fullyIdle: true }), {});
  assert.ok(!fs.existsSync(`${dir}/data/turns/c1c1c1c1-2`));
  // A folder limit stops the prompt, or only tells you.
  put(`${dir}/data/latest-3.json`, JSON.stringify({ generatedAt: ts, folders: [{ path: dir, name: 'gem2', by: { antigravity: { weekShare: 30 } } }], tools: {} }));
  const limit = stop => { put(`${dir}/data/config.json`, JSON.stringify({ projects: { [dir]: { antigravity: { percent: 25, stop } } } })); return say({ hookEventName: 'PreInvocation', lastUserInput: 'paint it' }); };
  assert.deepStrictEqual([limit(true).terminationBehavior, limit(true).injectSteps[1].errorMessage.userMessage.slice(0, 63)], ['terminate', 'QuotaBoo: gem2 used 30% of your Antigravity weekly limit (folde']);
  const { injectSteps: [{ systemMessage: told }], ...rest } = limit(false);
  assert.deepStrictEqual([told.systemMessage, /gem2 used 30%/.test(told.metadata.user_markdown), rest], ['', true, {}]);
  const line = node('statusline.js', ['antigravity'], JSON.stringify({ quota: { 'gemini-5h': { remaining_fraction: 0.75 }, 'gemini-weekly': { remaining_fraction: 0.9 } }, context_window: { current_usage: { input_tokens: 1000, cache_read_input_tokens: 20000 } } })).replace(/\x1b\[[\d;]*m/g, '').trim();
  assert.strictEqual(line, 'Antigravity 5h 25% · wk 10%  |  chat 21K');
  node('setup.js', ['--only=antigravity', '--remove']);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(`${g}/config/hooks.json`, 'utf8')), theirs);
  assert.ok(!fs.existsSync(`${g}/antigravity-cli/settings.json`));
});

test('open chats: on Windows and macOS the notes of the add-on say which program has one open', { skip: !linux }, () => {
  const dir = `${root}/noted`;
  const ago = h => new Date(Date.now() - h * 36e5).toISOString();
  const id = n => `${String(n).repeat(8)}-1111-4222-8333-444444444444`;
  const codex = (n, hours) => put(`${dir}/codex/sessions/rollout-x-${id(n)}.jsonl`, lines([{ type: 'session_meta', timestamp: ago(hours), payload: { id: id(n), cwd: dir } }, { type: 'turn_context', timestamp: ago(hours), payload: { model: 'g' } },
    { type: 'event_msg', timestamp: ago(hours), payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 5, output_tokens: 5 }, total_token_usage: { total_tokens: 10 } } } }]));
  const note = (n, more) => put(`${dir}/data/programs/${id(n)}.json`, JSON.stringify({ id: id(n), tool: 'codex', pid: process.pid, server: false, at: Date.now() - n * 1000, ...more }));
  for (const [n, hours] of [[1, 5], [2, 0], [3, 0], [4, 0], [5, 0], [6, 5], [7, 5]]) codex(n, hours);
  note(1); // in a terminal, not used for hours
  note(2); // the same terminal went on with chat 1
  note(3, { pid: 2 ** 22 + 5 }); // its program ended just now
  // 4: no note, as without the add-on
  note(5, { pid: process.ppid, server: true }); // a side panel
  note(6, { pid: process.ppid, server: true }); // the same one, but not used for hours
  put(`${dir}/system.js`, "Object.defineProperty(process, 'platform', { value: 'darwin' });");
  const log = path.resolve(`${dir}/gemini/antigravity-cli/brain/${id(8)}/.system_generated/logs/transcript.jsonl`);
  put(log, lines(steps(dir, 'x').map(s => ({ ...s, created_at: ago(5) }))));
  put(`${dir}/data/imported/logs.json`, JSON.stringify({ [log]: { name: 'Gate', cwd: dir } }));
  note(8, { pid: 1, tool: 'antigravity' });
  const seen = collectIn(dir, { NODE_OPTIONS: `--require ${dir}/system.js` }).sessions.map(s => [Number(s.id[0]), s.pid, s.host]);
  assert.deepStrictEqual(seen.sort((a, b) => a[0] - b[0]), [[1, process.pid, undefined], [2, undefined, undefined], [4, undefined, undefined], [5, undefined, process.ppid], [8, 1, undefined]]);
  // Linux sees the locks of both, so there the notes change nothing.
  assert.deepStrictEqual(collectIn(dir).sessions, []);
});

test('antigravity: a chat that waits for you is shown, told once, and can be compacted in its terminal', { skip: !linux || !sqlite }, async () => {
  const dir = `${root}/gem4`;
  const cwd = path.join(dir, 'gate');
  const g = `${dir}/gemini/antigravity-cli`;
  const [mine, panel] = ['cdcdcdcd-1111-4222-8333-444444444444', 'efefefef-1111-4222-8333-444444444444'];
  const db = f => { fs.mkdirSync(path.dirname(f), { recursive: true }); const d = new sqlite.DatabaseSync(f); d.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT, status TEXT, has_waiting_steps NUMERIC, last_modified_time TEXT)'); return d; };
  const add = (d, id, waits) => d.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?)').run(id, 'Gate', JSON.stringify([`file://${cwd}`]), 'CASCADE_RUN_STATUS_RUNNING', waits, `${new Date(Date.now() - 6e4).toISOString().replace('T', ' ').replace('Z', '')}571219+00:00`);
  const holders = [];
  try {
    for (const [home, id, waits, tty] of [[g, mine, 1, true], [`${dir}/gemini/antigravity`, panel, 0, false]]) {
      put(`${home}/brain/${id}/.system_generated/logs/transcript.jsonl`, lines(steps(cwd, 'x')));
      const d = db(`${home}/conversation_summaries.db`); add(d, id, waits); d.close();
      const lock = `${home}/presence/${id}.lock`;
      put(lock, '');
      const hold = `flock '${lock}' sleep 20`;
      holders.push(require('child_process').spawn(tty ? 'script' : 'bash', tty ? ['-qfc', hold, '/dev/null'] : ['-c', hold], { stdio: 'ignore', detached: true }));
    }
    const { ino } = fs.statSync(`${g}/presence/${mine}.lock`);
    for (let i = 0; i < 50 && !fs.readFileSync('/proc/locks', 'utf8').includes(`:${ino} `); i++) await new Promise(ok => setTimeout(ok, 40));
    const open = () => collectIn(dir).sessions.map(s => [s.id, Boolean(s.waiting), s.busy, Boolean(s.pid), Boolean(s.host)]);
    assert.deepStrictEqual(open(), [[mine, true, false, true, false], [panel, false, true, false, true]]);
    open();
    assert.strictEqual(fs.readdirSync(`${dir}/data/reminders`).filter(n => n.startsWith(`ask-antigravity-${mine}`)).length, 1);
  } finally { for (const p of holders) try { process.kill(-p.pid); } catch { /* ended */ } }
});

test('antigravity: a full chat moves to another folder, under a new id when its own is taken', { skip: !sqlite }, async () => {
  const { exportTo, importFrom, plan } = require('../transfer.js');
  const id = 'babababa-1111-4222-8333-444444444444';
  const home = `${root}/gemini/antigravity`;
  const dir = `${root}/sail`;
  const uri = f => require('url').pathToFileURL(f).href;
  put(`${dir}/a.txt`, 'x');
  put(`${home}/brain/${id}/.system_generated/logs/transcript.jsonl`, lines(steps(dir, 'sail')));
  // One length-prefixed field after another, like the real ones: folder, id, folder, and one nobody knows.
  const field = (n, v) => { const [b, tag] = [Buffer.isBuffer(v) ? v : Buffer.from(v), n * 8 + 2]; const size = b.length > 127 ? [(b.length % 128) | 128, b.length >> 7] : [b.length]; return Buffer.concat([Buffer.from(tag > 127 ? [(tag % 128) | 128, tag >> 7] : [tag]), Buffer.from(size), b]); };
  const about = at => Buffer.concat([field(1, field(1, uri(at))), Buffer.from([0x10, 0x05]), field(6, id), field(7, uri(`${at}/src`)), field(15, Buffer.alloc(300, 0xff)), field(18, 'default')]);
  fs.mkdirSync(`${home}/conversations`, { recursive: true });
  const db = new sqlite.DatabaseSync(`${home}/conversations/${id}.db`);
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE trajectory_meta (cascade_id TEXT); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_payload BLOB); CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB)');
  db.prepare('INSERT INTO trajectory_meta VALUES (?)').run(id);
  db.prepare('INSERT INTO steps VALUES (0, ?)').run(Buffer.concat([Buffer.from([0xff, 0x00]), Buffer.from(`Paint ${dir} in ${id}`)]));
  db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?, ?)').run('main', about(dir));
  const list = new sqlite.DatabaseSync(`${home}/conversation_summaries.db`);
  list.exec('CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT, status TEXT, parent_conversation_id TEXT, preview TEXT)');
  list.prepare('INSERT INTO conversation_summaries (conversation_id, title, workspace_uris) VALUES (?,?,?)').run(id, 'Sail colours', JSON.stringify([uri(dir)]));
  list.close();
  const used = async () => (await collect({ force: true })).tools.antigravity.today;
  const before = await used();
  assert.ok(plan([dir]).chats[0].bytes > 8192);
  const target = `${root}/sail.tar.gz`;
  await exportTo({ target, folders: [dir], ids: [id], full: true }); // while the chat is open
  db.close();
  const to = `${root}/new sail`;
  fs.mkdirSync(`${to}/src`, { recursive: true });
  const [chat] = (await importFrom({ file: target, into: [{ project: 0, folder: to }] })).chats;
  assert.ok(chat.native && chat.id !== id && fs.existsSync(chat.notesFile));
  const copy = new sqlite.DatabaseSync(`${root}/gemini/antigravity-cli/conversations/${chat.id}.db`, { readOnly: true });
  const real = fs.realpathSync(to);
  assert.strictEqual(copy.prepare('SELECT cascade_id AS c FROM trajectory_meta').get().c, chat.id);
  assert.strictEqual(Buffer.from(copy.prepare('SELECT step_payload AS p FROM steps').get().p).toString('latin1', 2), `Paint ${dir} in ${chat.id}`); // what was said stays
  assert.deepStrictEqual(Buffer.from(copy.prepare('SELECT data FROM trajectory_metadata_blob').get().data), Buffer.from(about(real).toString('latin1').split(id).join(chat.id), 'latin1'));
  copy.close();
  assert.deepStrictEqual((({ name, cwd }) => [name, cwd])(require('../antigravity.js').about()[chat.id]), ['Sail colours', real]);
  assert.strictEqual(JSON.parse(fs.readFileSync(`${root}/data/imported/logs.json`, 'utf8'))[chat.file].offset, fs.statSync(chat.file).size); // its history isn't counted again
  assert.match(require('../handoff.js').resume({ tool: 'antigravity', bin: 'agy', id: chat.id }), new RegExp(`agy\\S* --resume .?${chat.id}`));
  assert.deepStrictEqual(await used(), before);
  // A damaged one still arrives as notes, and leaves nothing behind.
  const { restoreChat } = require('../antigravity.js');
  put(`${root}/bad.db`, 'not a database');
  const kept = fs.readdirSync(`${root}/gemini/antigravity-cli/conversations`).length;
  assert.strictEqual(restoreChat({ db: `${root}/bad.db`, log: chat.file, id: 'dadadada-1111-4222-8333-444444444444', folder: real, map: (a, b) => b }), null);
  assert.strictEqual(fs.readdirSync(`${root}/gemini/antigravity-cli/conversations`).length, kept);
  for (const f of [`${root}/gemini/antigravity-cli/brain/${chat.id}`, `${home}/brain/${id}`]) fs.rmSync(f, { recursive: true });
});

test('antigravity: its compacting size is saved here and given to chats that open in a terminal', () => {
  const dir = `${root}/gem5`;
  fs.mkdirSync(`${dir}/gemini/antigravity-cli`, { recursive: true });
  put(`${dir}/data/config.json`, JSON.stringify({ popup: 'compact' }));
  const run = code => JSON.parse(require('child_process').execFileSync(process.execPath, ['-e', `const c=require(${JSON.stringify(path.resolve(__dirname, '../compact.js'))}),h=require(${JSON.stringify(path.resolve(__dirname, '../handoff.js'))});console.log(JSON.stringify(${code}))`], { encoding: 'utf8', env: { ...process.env, QUOTABOO_DATA_DIR: `${dir}/data`, QUOTABOO_GEMINI_DIR: `${dir}/gemini` } }));
  const line = "h.command({tool:'antigravity',bin:'agy',file:'/n/a.md'}).slice(0,60)";
  assert.deepStrictEqual(run('[c.variable(),c.status().antigravity.at]'), [null, null]);
  assert.doesNotMatch(run(line), /AUTO_COMPACT/);
  run("c.setCompact('antigravity',200)||1");
  assert.deepStrictEqual(run('[c.variable(),c.status().antigravity.at,c.status().antigravity.since>0]'), ['200K', 200, true]);
  assert.match(run(line), process.platform === 'win32' ? /^\$env:AGY_CLI_AUTO_COMPACT_OVERRIDE='200K'; & 'agy'/ : /^env AGY_CLI_AUTO_COMPACT_OVERRIDE=200K 'agy' -i/);
  run("c.setCompact('antigravity',null)||1");
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(`${dir}/data/config.json`, 'utf8')), { popup: 'compact' });
  assert.throws(() => run("c.setCompact('antigravity',20)"));
});

test('antigravity: the list of models is saved, so asking again is instant', { skip: !linux }, () => {
  const dir = `${root}/gem3`;
  put(`${dir}/bin/agy`, `#!/bin/sh\necho x >> ${dir}/asked\nprintf 'Fetching...\\ngem-9-high\\tGem 9 (High)\\n'\n`);
  fs.chmodSync(`${dir}/bin/agy`, 0o755);
  const list = () => JSON.parse(require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../handoff.js'), '{"models":"antigravity"}'], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, QUOTABOO_DATA_DIR: `${dir}/data` } }));
  for (let i = 0; i < 2; i++) assert.deepStrictEqual(list().models, [{ id: 'gem-9-high', label: 'Gem 9 (High)' }]);
  assert.strictEqual(fs.readFileSync(`${dir}/asked`, 'utf8'), 'x\n');
});

test('continue-in moves a chat from every AI to Antigravity, and from Antigravity to Claude', { skip: !linux }, async () => {
  const dir = `${root}/ci4`;
  const bin = `${dir}/bin`;
  const stub = (n, body) => { put(`${bin}/${n}`, `#!/bin/bash\n${body}\n`); fs.chmodSync(`${bin}/${n}`, 0o755); };
  stub('agy', "printf 'gem-9-high\\tGem 9 (High)\\n'");
  stub('claude', '');
  stub('x-terminal-emulator', `printf '%s\\n' "$@" > "${dir}/opened.tmp"; mv "${dir}/opened.tmp" "${dir}/opened"`);
  const said = 'Paint the shed';
  const ids = { claude: 'eeeeeeee-6', codex: '11111111-2222-4333-8444-555555555555', grok: 'cccccccc-6', antigravity: 'abababab-6' };
  put(`${dir}/claude/projects/p/${ids.claude}.jsonl`, lines([{ type: 'user', timestamp: ts, cwd: dir, message: { content: said } }]));
  put(`${dir}/codex/sessions/rollout-x-${ids.codex}.jsonl`, lines([{ type: 'session_meta', timestamp: ts, payload: { id: ids.codex, cwd: dir } }, { type: 'event_msg', timestamp: ts, payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: said }] } } }]));
  put(`${dir}/grok/sessions/w/${ids.grok}/summary.json`, JSON.stringify({ info: { cwd: dir } }));
  put(`${dir}/grok/sessions/w/${ids.grok}/chat_history.jsonl`, lines([{ type: 'user', content: [{ type: 'text', text: `<user_query>${said}</user_query>` }] }]));
  put(`${dir}/gemini/antigravity/brain/${ids.antigravity}/.system_generated/logs/transcript.jsonl`, lines([{ step_index: 0, type: 'USER_INPUT', created_at: ts, content: `<USER_REQUEST>${said}</USER_REQUEST>` }]));
  const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin`, HOME: dir, CLAUDE_CONFIG_DIR: `${dir}/claude`, CODEX_HOME: `${dir}/codex`, GROK_HOME: `${dir}/grok`, QUOTABOO_GEMINI_DIR: `${dir}/gemini`, QUOTABOO_DATA_DIR: `${dir}/data` };
  for (const [from, prompt] of [['claude', '/continue-in antigravity'], ['codex', 'continue-in gemini'], ['grok', 'continue-in antigravity gem-9-high'], ['antigravity', 'continue-in claude']]) {
    fs.rmSync(`${dir}/opened`, { force: true });
    const input = from === 'antigravity' ? { hookEventName: 'PreInvocation', invocationNum: 0, conversationId: ids[from], cwd: dir, lastUserInput: prompt } : { hook_event_name: 'UserPromptSubmit', session_id: ids[from], cwd: dir, prompt };
    const answer = require('child_process').execFileSync(process.execPath, [path.resolve(__dirname, '../claude-code/hook.js'), ...(from === 'claude' ? [] : [from])], { encoding: 'utf8', env, input: JSON.stringify(input) });
    assert.match(answer, from === 'antigravity' ? /Continuing in Claude/ : /Continuing in Antigravity/, from);
    for (let i = 0; i < 100 && !fs.existsSync(`${dir}/opened`); i++) await new Promise(ok => setTimeout(ok, 40));
    const opened = fs.readFileSync(`${dir}/opened`, 'utf8');
    assert.ok(opened.includes(from === 'antigravity' ? `${bin}/claude` : `'${bin}/agy' -i 'Read all of `), `${from}: ${opened}`);
    if (from === 'grok') assert.match(opened, /--model 'gem-9-high'/);
    const note = /Read all of (\S+\.md)/.exec(opened)[1];
    assert.match(fs.readFileSync(note, 'utf8'), /Paint the shed/, from);
  }
});
