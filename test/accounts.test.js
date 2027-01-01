'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { SOURCE, root, linux, put, lines, readJson, envOf, sent, collectIn } = require('./helpers.js');
const accounts = require('../accounts.js');

const h = 3600e3;
const now = Date.parse('2026-12-09T10:00:00Z');
const ago = hours => new Date(now - hours * h).toISOString();
const reply = (id, hours, output, more = {}) => ({ type: 'assistant', timestamp: ago(hours), cwd: '/srv/boat', message: { id, model: 'opus', usage: { input_tokens: 100, output_tokens: output } }, ...more });
const codexLog = (name, hours, input, used) => lines([{ type: 'session_meta', payload: { cwd: '/srv/boat' } }, { type: 'turn_context', payload: { model: 'luna', cwd: '/srv/boat' } },
  { timestamp: ago(hours), type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 5 }, total_token_usage: { total_tokens: input + 5 } },
    rate_limits: { limit_id: 'codex', plan_type: 'plus', primary: { used_percent: used, window_minutes: 10080, resets_at: (now + 48 * h) / 1000 } } } }]);
const turn = (hours, input) => ({ endedAt: ago(hours), inputTokens: input, outputTokens: 10, modelCalls: 1, modelUsage: { 'grok-4': { inputTokens: input, outputTokens: 10, modelCalls: 1 } } });
const ID = n => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const total = t => t.all.input + t.all.cached + t.all.output;

// A home with a second account for three AIs.
function two(name) {
  const dir = `${root}/${name}`;
  const work = ai => `${dir}/${ai}-work`;
  put(`${dir}/data/config.json`, JSON.stringify({ accounts: [{ key: 'claude', name: 'Own' }, { key: 'claude-2', name: 'Work', home: work('claude') }, { key: 'codex-2', name: 'Work', home: work('codex') }, { key: 'grok-2', name: 'Work', home: work('grok') }] }));
  for (const ai of ['claude', 'codex', 'grok']) for (const d of [`${dir}/${ai}`, work(ai)]) fs.mkdirSync(d, { recursive: true });
  return { dir, work };
}
const limits = (percent, who) => ({ at: ago(0.01), plan: 'pro', who, limits: [{ label: 'session', percent, resetText: '11pm' }] });
const tried = (dir, all) => { for (const [key, v] of Object.entries(all)) put(`${dir}/data/${key}-limits.json`, JSON.stringify({ tried: now, ...v })); };

test('accounts: each has its own limits, tokens and name', () => {
  const { dir, work } = two('own');
  put(`${dir}/claude/projects/p/${ID(1)}.jsonl`, lines([reply('a', 2, 10)]));
  put(`${work('claude')}/projects/p/${ID(2)}.jsonl`, lines([reply('b', 1, 1000)]));
  put(`${dir}/codex/sessions/rollout-1-${ID(3)}.jsonl`, codexLog('x', 3, 200, 10));
  put(`${work('codex')}/sessions/rollout-1-${ID(4)}.jsonl`, codexLog('y', 1, 3000, 60));
  put(`${dir}/grok/sessions/f/${ID(5)}/summary.json`, JSON.stringify({ info: { cwd: '/srv/boat' } }));
  put(`${dir}/grok/sessions/f/${ID(5)}/usage.json`, JSON.stringify({ turns: [turn(2, 40)] }));
  put(`${work('grok')}/sessions/f/${ID(6)}/summary.json`, JSON.stringify({ info: { cwd: '/srv/boat' } }));
  put(`${work('grok')}/sessions/f/${ID(6)}/usage.json`, JSON.stringify({ turns: [turn(1, 5000)] }));
  tried(dir, { 'claude-2': limits(70), 'codex-2': {} });
  const r = collectIn(dir, { now, limits: { claude: limits(20) } });
  assert.deepStrictEqual(Object.entries(r.tools).map(([k, t]) => [k, t.name, t.ai, total(t)]), [['claude', 'Claude · Own', 'claude', 110], ['claude-2', 'Claude · Work', 'claude', 1100],
    ['codex', 'Codex', 'codex', 205], ['codex-2', 'Codex · Work', 'codex', 3005], ['grok', 'Grok', 'grok', 50], ['grok-2', 'Grok · Work', 'grok', 5010], ['antigravity', 'Antigravity', 'antigravity', 0]]);
  assert.deepStrictEqual(['claude', 'claude-2', 'codex', 'codex-2'].map(k => r.tools[k].limits[0].percent), [20, 70, 10, 60]);
  assert.deepStrictEqual(Object.keys(r.folders[0].by).sort(), ['claude', 'claude-2', 'codex', 'codex-2', 'grok', 'grok-2']);
});

test('accounts: a chat that was copied to another account counts once, in both orders and after it grew', () => {
  const { dir, work } = two('copied');
  const file = home => `${home}/projects/p/${ID(1)}.jsonl`;
  const start = [reply('a', 5, 10), reply('b', 4, 20)];
  put(file(`${dir}/claude`), lines(start));
  put(file(work('claude')), lines([...start, reply('c', 3, 1000)]));
  const run = () => { const { tools } = collectIn(dir, { now }); return [total(tools.claude), total(tools['claude-2'])]; };
  assert.deepStrictEqual(run(), [230, 1100]);
  fs.appendFileSync(file(work('claude')), lines([reply('d', 2, 5000)]));
  assert.deepStrictEqual(run(), [230, 6200]);
  // Back to the first account, under a name that is new there.
  put(`${work('claude')}/projects/p/${ID(2)}.jsonl`, lines([reply('e', 2, 7)]));
  run();
  put(`${dir}/claude/projects/p/${ID(2)}.jsonl`, lines([reply('e', 2, 7), reply('f', 1, 300)]));
  assert.deepStrictEqual(run(), [630, 6307]);
});

test('accounts: chats in one folder that both use count for the first', { skip: process.platform === 'win32' }, () => {
  const { dir, work } = two('linked');
  put(`${dir}/claude/projects/p/${ID(1)}.jsonl`, lines([reply('a', 2, 10)]));
  fs.symlinkSync(`${dir}/claude/projects`, `${work('claude')}/projects`);
  const { tools } = collectIn(dir, { now });
  assert.deepStrictEqual([total(tools.claude), total(tools['claude-2'])], [110, 0]);
});

test('accounts: alerts name the account, and one sign-in in two folders alerts once', { skip: !linux }, () => {
  const { dir } = two('alerts');
  const at = (a, b, sameWho) => { tried(dir, { 'claude-2': limits(b, sameWho ? 'x' : 'y') }); return collectIn(dir, { now, limits: { claude: limits(a, 'x') } }); };
  const r = at(10, 97, false);
  assert.deepStrictEqual(sent(dir).filter(l => /5-hour limit left/.test(l)).map(l => l.split(' Resets')[0]), ['Claude · Work has only 3% of the 5-hour limit left']);
  assert.strictEqual(r.move, null); // never "go on in your other account"
  assert.ok(!sent(dir).some(l => /Claude · Own/.test(l)), sent(dir).join('\n'));
  const twin = two('twin').dir;
  tried(twin, { 'claude-2': limits(97, 'x') });
  const t = collectIn(twin, { now, limits: { claude: limits(97, 'x') } });
  assert.strictEqual(t.tools['claude-2'].sameAs, 'Claude · Own');
  assert.deepStrictEqual(sent(twin).filter(l => /5-hour limit left/.test(l)).map(l => l.split(' has only')[0]), ['Claude · Own']);
});

test('accounts: someone else signing in starts the forecast again', () => {
  const { dir } = two('switch');
  const at = (time, percent, who) => { collectIn(dir, { now: time, limits: { claude: { ...limits(percent, who), at: new Date(time - 1e3).toISOString() } } }); return readJson(`${dir}/data/limit-history.json`); };
  const key = Object.keys(at(now, 80, 'x')).find(k => k.startsWith('claude:'));
  assert.strictEqual(at(now + 6e4, 81, 'x')[key].from, 0);
  const after = at(now + 12e4, 5, 'y');
  assert.deepStrictEqual([after[key].from, after[key].last, after.who.claude], [0, 5, 'y']);
  assert.ok(!JSON.stringify(readJson(`${dir}/data/latest-3.json`)).includes('"who"')); // the mark stays out of what is shown
});

test('accounts: with one, nothing about accounts is shown', () => {
  const dir = `${root}/single`;
  put(`${dir}/claude/projects/p/${ID(1)}.jsonl`, lines([reply('a', 2, 10)]));
  const r = collectIn(dir, { now });
  assert.deepStrictEqual(Object.entries(r.tools).map(([k, t]) => [k, t.name]), [['claude', 'Claude'], ['codex', 'Codex'], ['grok', 'Grok'], ['antigravity', 'Antigravity']]);
  assert.ok(!Object.keys(r.settings).some(k => /-\d$/.test(k)));
});

test('accounts: the totals of the version before are taken over', () => {
  const dir = `${root}/before`;
  put(`${dir}/data/state-8.json`, JSON.stringify({ version: 8, files: { [`claude:p/${ID(1)}.jsonl`]: { offset: 9, ids: [], rows: { '2026-12-08|cli|opus|/srv/boat': [7, 0, 1] } } }, peaks: { codex: { 1770000000000: 60 } } }));
  const r = collectIn(dir, { now });
  assert.strictEqual(total(r.tools.claude), 8);
  const kept = readJson(`${dir}/data/state-9.json`);
  assert.deepStrictEqual([kept.version, kept.peaks.codex[1770000000000]], [9, 60]);
  assert.ok(fs.existsSync(`${dir}/data/state-8.json`)); // a window with the old version still uses it
});

test('accounts: adding, naming and removing', () => {
  const dir = `${root}/list`;
  fs.mkdirSync(`${dir}/other`, { recursive: true });
  put(`${dir}/photos/one.jpg`, 'x');
  const c = {};
  const problem = f => { try { f(); return null; } catch (e) { return e.message; } };
  assert.strictEqual(accounts.add(c, 'claude', '  Work \n', `${dir}/a`), 'claude-2');
  assert.deepStrictEqual(accounts.accountsOf('claude', c).map(a => [a.key, a.name]), [['claude', 'Claude'], ['claude-2', 'Claude · Work']]);
  assert.strictEqual(problem(() => accounts.add(c, 'claude', 'work', `${dir}/b`)), 'This name is already used');
  assert.strictEqual(problem(() => accounts.add(c, 'claude', '', `${dir}/b`)), 'Enter a name');
  assert.strictEqual(problem(() => accounts.add(c, 'claude', 'B', `${dir}/a/`)), 'This folder already belongs to an account');
  assert.strictEqual(problem(() => accounts.add(c, 'claude', 'B', `${dir}/photos`)), 'This folder has other files in it, not Claude\'s');
  assert.strictEqual(problem(() => accounts.add(c, 'claude', 'B', 'relative')), 'Choose a folder');
  assert.strictEqual(problem(() => accounts.add(c, 'antigravity', 'B', `${dir}/b`)), 'This AI keeps one account');
  assert.strictEqual(accounts.add(c, 'codex', 'Work', `${dir}/other`), 'codex-2'); // an empty folder is fine
  assert.strictEqual(accounts.add(c, 'claude', 'B', `${dir}/b`), 'claude-3');
  // A removed one keeps its key, and gets it back with its folder.
  accounts.remove(c, 'claude-2');
  assert.deepStrictEqual(accounts.accountsOf('claude', c).map(a => a.key), ['claude', 'claude-3']);
  assert.strictEqual(accounts.add(c, 'claude', 'C', `${dir}/c`), 'claude-4');
  assert.strictEqual(accounts.add(c, 'claude', 'Work', `${dir}/a`), 'claude-2');
  accounts.rename(c, 'claude', 'Own');
  accounts.rename(c, 'claude-2', 'Office');
  assert.deepStrictEqual(accounts.accountsOf('claude', c).map(a => a.name), ['Claude · Own', 'Claude · Office', 'Claude · B', 'Claude · C']);
  assert.strictEqual(problem(() => accounts.remove(c, 'claude')), 'The first account can\'t be removed');
  // Damaged settings are left out.
  assert.deepStrictEqual(accounts.list({ accounts: [null, 5, { key: 'claude-2' }, { key: 'claude-3', home: 'x' }, { key: '__proto__', home: '/a' }, { key: 'antigravity-2', home: '/a' }] }).map(a => a.key), ['claude', 'codex', 'grok', 'antigravity']);
});

test('accounts: commands run in the right folder', () => {
  const dir = `${root}/env`;
  const code = `const a=require('./accounts.js'),h=require('./handoff.js');process.stdout.write(JSON.stringify([a.list().map(x=>x.key+' '+x.home),a.change('claude'),a.change('claude-2'),a.change('codex'),h.resume({tool:'claude-2',bin:'claude',id:'${ID(1)}'}),h.resume({tool:'claude',bin:'claude',id:'${ID(1)}'}),h.resume({tool:'codex',bin:'codex',id:'${ID(1)}'}),h.login('claude-2','claude'),a.current('claude'),a.unlisted().map(u=>u.ai)]))`;
  const run = (config, env) => { put(`${dir}/data/config.json`, JSON.stringify(config)); const e = envOf(dir); for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GROK_HOME']) delete e[k]; return JSON.parse(execFileSync(process.execPath, ['-e', code], { cwd: SOURCE, encoding: 'utf8', env: { ...e, ...env } })); };
  const work = path.join(dir, 'my work');
  const config = { accounts: [{ key: 'claude-2', name: 'Work', home: work }] };
  const [list, first, second, codex, resume, resumeFirst, resumeCodex, login, current] = run(config);
  assert.ok(list.includes(`claude ${path.join(dir, '.claude')}`) && list.includes(`claude-2 ${work}`));
  assert.deepStrictEqual([first, second, codex, current], [{ CLAUDE_CONFIG_DIR: null }, { CLAUDE_CONFIG_DIR: work }, {}, 'claude']);
  if (process.platform !== 'win32') {
    assert.strictEqual(resume, `env CLAUDE_CONFIG_DIR='${work}' 'claude' --resume '${ID(1)}'`);
    assert.strictEqual(resumeFirst, `env -u CLAUDE_CONFIG_DIR 'claude' --resume '${ID(1)}'`);
    assert.strictEqual(resumeCodex, `'codex' resume '${ID(1)}'`); // one account: as it always was
    assert.strictEqual(login, `env CLAUDE_CONFIG_DIR='${work}' 'claude' auth login`);
  } else assert.match(resume, /^\$env:CLAUDE_CONFIG_DIR='.*my work'; /);
  // A window that was started in the second account still knows which is the first.
  const inside = run(config, { CLAUDE_CONFIG_DIR: work });
  assert.deepStrictEqual([inside[0].find(l => l.startsWith('claude ')), inside[8], inside[9]], [`claude ${path.join(dir, '.claude')}`, 'claude-2', []]);
  // One that isn't in the list is offered, when the usual folder is in use as well.
  put(`${dir}/.codex/config.toml`, '');
  assert.deepStrictEqual(run(config, { CODEX_HOME: `${dir}/c2` })[9], ['codex']);
});

test('accounts: open chats belong to the account they run in', { skip: !linux }, async () => {
  const { dir, work } = two('open');
  const at = new Date().toISOString();
  const said = (id, output) => lines([{ ...reply(id, 0, output), timestamp: at }]);
  put(`${work('claude')}/sessions/1.json`, JSON.stringify({ pid: process.pid, sessionId: ID(1), cwd: dir, name: 'Mast', status: 'idle' }));
  put(`${work('claude')}/projects/p/${ID(1)}.jsonl`, said('a', 10));
  put(`${work('codex')}/sessions/rollout-1-${ID(2)}.jsonl`, codexLog('x', 0, 200, 10));
  put(`${work('codex')}/session_index.jsonl`, lines([{ id: ID(2), thread_name: 'Keel' }]));
  put(`${work('grok')}/sessions/f/${ID(3)}/summary.json`, JSON.stringify({ info: { cwd: dir }, generated_title: 'Oar' }));
  put(`${work('grok')}/sessions/f/${ID(3)}/usage.json`, JSON.stringify({ turns: [turn(0, 40)] }));
  put(`${work('grok')}/active_sessions.json`, JSON.stringify([{ session_id: ID(3), pid: process.pid, cwd: dir, opened_at: at }]));
  const lock = `${work('codex')}/thread-writer-locks/${ID(2)}.lock`;
  put(lock, '');
  const holder = spawn('flock', ['-o', lock, 'sleep', '20'], { stdio: 'ignore', detached: true });
  const open = () => collectIn(dir).sessions.map(s => [s.tool, s.name, Boolean(s.pid), Boolean(s.host)]).sort();
  try {
    const { ino } = fs.statSync(lock);
    for (let i = 0; i < 50 && !fs.readFileSync('/proc/locks', 'utf8').includes(`:${ino} `); i++) await new Promise(ok => { setTimeout(ok, 40); });
    assert.deepStrictEqual(open(), [['claude-2', 'Mast', true, false], ['codex-2', 'Keel', false, true], ['grok-2', 'Oar', true, false]]);
  } finally { try { process.kill(-holder.pid); } catch { /* ended */ } }

  // With one folder of chats for both accounts, the chat is still found and is open in the second.
  fs.renameSync(`${work('claude')}/projects`, `${dir}/claude/projects`);
  fs.symlinkSync(`${dir}/claude/projects`, `${work('claude')}/projects`);
  const shared = collectIn(dir).sessions.find(s => s.name === 'Mast');
  assert.deepStrictEqual([shared.tool, shared.last > 0], ['claude-2', true]);
});

test('accounts: a program noted for one account says nothing about the other', { skip: !linux }, () => {
  const { dir, work } = two('noted-accounts');
  for (const [folder, n] of [[`${dir}/codex`, 1], [work('codex'), 2]]) put(`${folder}/sessions/rollout-1-${ID(n)}.jsonl`, codexLog('x', 0, 200, 10));
  put(`${dir}/system.js`, "Object.defineProperty(process, 'platform', { value: 'darwin' });");
  for (const [n, tool] of [[1, 'codex-2'], [2, 'codex-2']]) put(`${dir}/data/programs/${ID(n)}.json`, JSON.stringify({ id: ID(n), tool, pid: process.pid, server: true, at: Date.now() - n }));
  assert.deepStrictEqual(collectIn(dir, { now, env: { NODE_OPTIONS: `--require ${dir}/system.js` } }).sessions.map(s => [s.tool, s.host]).sort(), [['codex', undefined], ['codex-2', process.pid]]);
});

test('accounts: removing one in a window that runs in it leaves the first account alone', () => {
  const { dir, work } = two('removed-inside');
  put(`${dir}/claude/projects/p/${ID(1)}.jsonl`, lines([reply('a', 2, 10)]));
  put(`${work('claude')}/projects/p/${ID(2)}.jsonl`, lines([reply('b', 1, 1000)]));
  tried(dir, { 'claude-2': limits(70, 'y') });
  const run = env => collectIn(dir, { now, limits: { claude: limits(20, 'x') }, env }).tools;
  const totals = tools => [total(tools.claude), tools['claude-2'] && total(tools['claude-2'])];
  assert.deepStrictEqual(totals(run()), [110, 1100]);
  const config = readJson(`${dir}/data/config.json`);
  const without = { accounts: config.accounts.map(a => ({ ...a, removed: a.key === 'claude-2' })) };
  put(`${dir}/data/config.json`, JSON.stringify(without));
  // The usual folder is empty here, which only shows that the removed one isn't read in its place.
  assert.deepStrictEqual(totals(run({ CLAUDE_CONFIG_DIR: work('claude'), HOME: `${dir}/nobody`, USERPROFILE: `${dir}/nobody` })), [110, undefined]);
  assert.deepStrictEqual(totals(run()), [110, undefined]);
  put(`${dir}/data/config.json`, JSON.stringify(config));
  assert.deepStrictEqual(totals(run()), [110, 1100]);
});

test('accounts: a folder that counted as the first account\'s takes its chats along when it is added', () => {
  const { dir, work } = two('found');
  const config = readJson(`${dir}/data/config.json`);
  put(`${dir}/data/config.json`, '{}');
  put(`${dir}/claude/projects/p/${ID(1)}.jsonl`, lines([reply('a', 2, 10)]));
  put(`${work('claude')}/projects/p/${ID(2)}.jsonl`, lines([reply('b', 1, 1000)]));
  put(`${work('grok')}/sessions/f/${ID(6)}/summary.json`, JSON.stringify({ info: { cwd: '/srv/boat' } }));
  put(`${work('grok')}/sessions/f/${ID(6)}/usage.json`, JSON.stringify({ turns: [turn(1, 5000)] }));
  const run = env => { const { tools } = collectIn(dir, { now, env }); return ['claude', 'claude-2', 'grok', 'grok-2'].map(k => tools[k] && total(tools[k])); };
  assert.deepStrictEqual(run(), [110, undefined, 0, undefined]);
  assert.deepStrictEqual(run({ CLAUDE_CONFIG_DIR: work('claude'), GROK_HOME: work('grok') }), [1210, undefined, 5010, undefined]);
  put(`${dir}/data/config.json`, JSON.stringify(config));
  assert.deepStrictEqual([run(), run()], [[110, 1100, 0, 5010], [110, 1100, 0, 5010]]);
});

test('accounts: past weeks stay when a window was started with another folder, and go with another sign-in', () => {
  const { dir, work } = two('weeks');
  put(`${dir}/data/config.json`, '{}');
  const run = (who, env) => { collectIn(dir, { now, limits: { claude: limits(20, who) }, env }); return readJson(`${dir}/data/limit-history.json`).peaks || {}; };
  run('x');
  const history = readJson(`${dir}/data/limit-history.json`);
  put(`${dir}/data/limit-history.json`, JSON.stringify({ ...history, peaks: { claude: { 1765000000000: 42 } } }));
  const kept = peaks => Boolean(peaks.claude && Object.values(peaks.claude).includes(42));
  assert.deepStrictEqual([kept(run('y', { CLAUDE_CONFIG_DIR: work('claude') })), kept(run('x')), kept(run('z'))], [true, true, false]);
});

test('accounts: Grok turns that were copied to the first account still count once', () => {
  const { dir, work } = two('grok-back');
  const chat = (home, id) => { put(`${home}/sessions/f/${ID(id)}/summary.json`, JSON.stringify({ info: { cwd: '/srv/boat' } })); put(`${home}/sessions/f/${ID(id)}/usage.json`, JSON.stringify({ turns: [turn(1, 1000)] })); };
  const run = () => { const { tools } = collectIn(dir, { now }); return [total(tools.grok), total(tools['grok-2'])]; };
  chat(work('grok'), 6);
  assert.deepStrictEqual(run(), [0, 1010]);
  chat(`${dir}/grok`, 7);
  assert.deepStrictEqual([run(), run()], [[0, 1010], [0, 1010]]);
});

test('accounts: the folder of this window can be added, and the usual one never', () => {
  const dir = `${root}/add-here`;
  const [here, usual] = [path.join(dir, 'x'), path.join(dir, '.claude')];
  for (const d of [here, usual]) put(`${d}/settings.json`, '{}');
  const code = `const a=require('./accounts.js');const c={};const say=f=>{try{return f()}catch(e){return e.message}};
    const found=a.unlisted(c),before=say(()=>a.add(c,'claude','Old',${JSON.stringify(usual)})),key=say(()=>a.add(c,'claude','Here',found[0].home));
    process.stdout.write(JSON.stringify([found.length,before,key,a.homeOf('claude',c),a.unlisted(c).length,say(()=>a.add(c,'claude','Again',found[0].home))]));`;
  const out = JSON.parse(execFileSync(process.execPath, ['-e', code], { cwd: SOURCE, encoding: 'utf8', env: { ...envOf(dir), HOME: dir, USERPROFILE: dir, CLAUDE_CONFIG_DIR: here } }));
  const taken = 'This folder already belongs to an account';
  assert.deepStrictEqual(out, [1, taken, 'claude-2', usual, 0, taken]);
});

test('accounts: a folder that you set yourself stays set, also when it is the usual one', () => {
  const dir = `${root}/explicit`;
  const usual = path.join(dir, '.claude');
  const change = (config, given) => { put(`${dir}/data/config.json`, JSON.stringify(config)); return JSON.parse(execFileSync(process.execPath, ['-e', "process.stdout.write(JSON.stringify(require('./accounts.js').change('claude')))"], { cwd: SOURCE, encoding: 'utf8', env: { ...envOf(dir), HOME: dir, USERPROFILE: dir, CLAUDE_CONFIG_DIR: given } })); };
  const second = more => ({ accounts: [{ key: 'claude-2', name: 'Work', home: path.join(dir, 'work'), ...more }] });
  assert.deepStrictEqual([change({}, usual), change(second(), usual), change(second(), path.join(dir, 'work')), change(second({ removed: true }), path.join(dir, 'work'))],
    [{}, { CLAUDE_CONFIG_DIR: usual }, { CLAUDE_CONFIG_DIR: null }, { CLAUDE_CONFIG_DIR: null }]);
});

test('account display order uses provider preferences, then signed-in, pinned and default accounts', () => {
  const tools = {
    'claude-3': { name: 'Claude · Alpha', signedOut: true },
    'claude-2': { name: 'Claude · Work' },
    claude: { name: 'Claude · Personal' },
    codex: { name: 'Codex' },
  };
  const preferences = { providerOrder: ['codex'], accountPins: ['claude-2', 'claude-3'], accountDefaults: ['claude-3'] };
  assert.deepStrictEqual(Object.keys(accounts.ordered(tools, preferences)), ['codex', 'claude-2', 'claude', 'claude-3']);
  assert.deepStrictEqual(Object.keys(tools), ['claude-3', 'claude-2', 'claude', 'codex']);
  assert.strictEqual(accounts.prefer(preferences, 'claude'), 'claude-3');
  tools['claude-3'].signedOut = false;
  tools['claude-2'].limits = [{ short: '5h', percent: 71, minutes: 300 }];
  tools['claude-3'].limits = [{ short: '5h', percent: 19, minutes: 300 }];
  assert.deepStrictEqual(Object.keys(accounts.ordered(tools, { accountSort: 'least' })), ['claude', 'claude-2', 'claude-3', 'codex']);
  assert.deepStrictEqual(Object.keys(accounts.ordered(tools, { accountSort: 'most' })), ['claude', 'claude-3', 'claude-2', 'codex']);
});
