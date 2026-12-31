'use strict';
// Several accounts of one AI, in what runs outside VS Code: the hooks, the status line, their installer, the desktop monitor and Buddy.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { SOURCE, root, linux, put, lines, readJson, envOf, sent, collectIn } = require('./helpers.js');
const { cards, snapshot } = require('../desktop.js');
const card = require('../app/card.js');
const { tooltip } = require('../app/gauge.js');
const { mood } = require('../insights.js');

const h = 3600e3;
const later = Date.now() + 2 * h;
const names = dir => { try { return fs.readdirSync(dir); } catch { return []; } };
// A home with the usual folders and a second account for three AIs, all named the same.
function two(name, more = {}) {
  const dir = `${root}/${name}`;
  const work = ai => `${dir}/${ai}-work`;
  put(`${dir}/data/config.json`, JSON.stringify({ accounts: [{ key: 'claude', name: 'Own' }, { key: 'claude-2', name: 'My Work', home: work('claude') }, { key: 'codex-2', name: 'Work', home: work('codex') }, { key: 'grok-2', name: 'Work', home: work('grok') }], ...more }));
  for (const ai of ['claude', 'codex', 'grok']) for (const d of [`${dir}/${ai}`, work(ai)]) fs.mkdirSync(d, { recursive: true });
  return { dir, work };
}
const setup = (dir, ...a) => execFileSync(process.execPath, [path.join(SOURCE, 'claude-code/setup.js'), ...a], { encoding: 'utf8', env: envOf(dir) });
const plain = s => s.replace(/\x1b\[[\d;]*m/g, '').trim();
// Runs one of the scripts as the AI does, inside an account.
function script(dir, file, args, input, env = {}) {
  const r = spawnSync(process.execPath, [path.join(SOURCE, 'claude-code', file), ...args], { input: JSON.stringify(input), encoding: 'utf8', env: envOf(dir, env) });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout;
}
const limit = (short, percent, more) => ({ short, percent, resetsAt: later, ...more });

test('setup: every account gets the hooks in its own folder, and gives them back', () => {
  const { dir, work } = two('setup');
  fs.rmSync(work('grok'), { recursive: true }); // added, but never used
  const mine = { model: 'x' };
  for (const d of [`${dir}/claude`, work('claude')]) put(`${d}/settings.json`, JSON.stringify(mine));
  const has = d => ['settings.json', 'hooks.json', 'hooks/quotaboo.json'].some(f => { try { return fs.readFileSync(`${d}/${f}`, 'utf8').includes('hook.js'); } catch { return false; } });
  const which = () => ['claude', 'codex', 'grok'].flatMap(ai => [has(`${dir}/${ai}`) && ai, has(work(ai)) && `${ai}-2`]).filter(Boolean);
  setup(dir, '--update');
  assert.deepStrictEqual(which(), []); // nothing is added by an update
  setup(dir, '--only=claude');
  assert.deepStrictEqual(which(), ['claude']);
  const out = setup(dir, '--only=claude-2');
  assert.deepStrictEqual(which(), ['claude', 'claude-2']);
  assert.ok(out.includes(path.join(work('claude'), 'settings.json')) && !out.includes(path.join(dir, 'claude', 'settings.json')), out);
  assert.ok(fs.existsSync(`${work('claude')}/commands/continue-in.md`));
  assert.match(setup(dir, '--update'), /Claude · Own settings are already up to date[\s\S]*Claude · My Work settings are already up to date/);
  assert.deepStrictEqual(which(), ['claude', 'claude-2']);
  setup(dir);
  assert.deepStrictEqual(which(), ['claude', 'claude-2', 'codex', 'codex-2', 'grok']);
  setup(dir, '--only=grok-2'); // asked for by name: its folder is made
  assert.ok(has(work('grok')));
  assert.match(fs.readFileSync(`${work('grok')}/config.toml`, 'utf8'), /statusline\.js.* grok/);
  // Each copy of a changed file says whose it was.
  const copies = names(`${dir}/data`).filter(n => /settings-/.test(n));
  assert.deepStrictEqual(copies.map(n => n.split('-settings-')[0]).sort(), ['claude', 'claude-2-claude-work']);
  assert.deepStrictEqual(copies.map(n => readJson(`${dir}/data/${n}`)), [mine, mine]);
  setup(dir, '--only=claude', '--remove');
  assert.deepStrictEqual([has(`${dir}/claude`), has(work('claude'))], [false, true]);
  setup(dir, '--remove');
  assert.deepStrictEqual(which(), []);
  assert.deepStrictEqual([readJson(`${dir}/claude/settings.json`), readJson(`${work('claude')}/settings.json`)], [mine, mine]);
});

test('hook: limits, names and reserves are those of the account it runs in', { skip: !linux }, () => {
  const { dir, work } = two('hook', { 'reserveClaude-2': 20, 'blockClaude-2': true, projects: { '/srv/boat': { claude: { percent: 10, stop: true } } } });
  put(`${dir}/data/latest-3.json`, JSON.stringify({ generatedAt: new Date().toISOString(), tools: Object.fromEntries(['claude', 'claude-2'].map(k => [k, { limitsAt: new Date().toISOString(), limits: [limit('5h', 90)] }])),
    folders: [{ path: '/srv/boat', name: 'boat', by: { claude: { weekShare: 50 } } }] }));
  put(`${work('claude')}/sessions/1.json`, JSON.stringify({ sessionId: 'aaaaaaaa-1', name: 'Paint the boat' }));
  const ask = (cwd, env) => { const out = script(dir, 'hook.js', [], { hook_event_name: 'UserPromptSubmit', session_id: 'aaaaaaaa-1', prompt: 'hi', cwd }, env); return out && JSON.parse(out).reason; };
  const inWork = { CLAUDE_CONFIG_DIR: work('claude') };
  assert.match(ask('/srv/other', inWork), /Claude · My Work reached your 20% reserve/);
  assert.strictEqual(ask('/srv/other'), ''); // the first account keeps nothing aside
  assert.match(ask('/srv/boat'), /boat used 50% of your Claude · Own weekly limit/);
  // Privacy mode leaves out the name you gave it.
  const config = readJson(`${dir}/data/config.json`);
  put(`${dir}/data/config.json`, JSON.stringify({ ...config, privacy: true }));
  assert.match(ask('/srv/other', inWork), /QuotaBoo: Claude 2 reached/);
  put(`${dir}/data/config.json`, JSON.stringify({ ...config, 'blockClaude-2': false }));
  assert.strictEqual(ask('/srv/other', inWork), '');
  put(`${dir}/data/turns/aaaaaaaa-1`, String(Date.now() - 5 * 60e3));
  script(dir, 'hook.js', [], { hook_event_name: 'Stop', session_id: 'aaaaaaaa-1', cwd: '/srv/boat' }, inWork);
  assert.deepStrictEqual(sent(dir), ['Claude · My Work finished a reply Paint the boat (boat) · 5 min']);
});

test('continue-in: an account is chosen by its name or number, and never left by accident', { skip: !linux }, () => {
  const { dir, work } = two('move');
  const id = 'eeeeeeee-5';
  for (const n of ['claude', 'codex', 'x-terminal-emulator']) { put(`${dir}/bin/${n}`, n.startsWith('x') ? `#!/bin/sh\nprintf '%s ' "$@" > "${dir}/opened"\n` : '#!/bin/sh\nexit 1\n'); fs.chmodSync(`${dir}/bin/${n}`, 0o755); }
  for (const d of [`${dir}/claude`, work('claude')]) put(`${d}/projects/p/${id}.jsonl`, lines([{ type: 'user', timestamp: new Date().toISOString(), cwd: dir, message: { content: 'Paint the boat' } }]));
  put(`${work('codex')}/models_cache.json`, JSON.stringify({ models: [{ slug: 'gpt-6-luna', visibility: 'list', priority: 1 }] }));
  put(`${dir}/data/latest-3.json`, JSON.stringify({ tools: { claude: { room: '5% of week left' }, 'claude-2': { room: '90% of week left' }, 'codex-2': { signedOut: true } } }));
  const env = { PATH: `${dir}/bin:/usr/bin:/bin`, CLAUDE_CONFIG_DIR: work('claude') };
  const type = (words, more) => {
    fs.rmSync(`${dir}/opened`, { force: true });
    const { reason } = JSON.parse(script(dir, 'hook.js', [], { hook_event_name: 'UserPromptSubmit', session_id: id, cwd: dir, prompt: `/continue-in ${words}` }, { ...env, ...more }));
    for (let i = 0; i < 40 && /new terminal window/.test(reason) && !fs.existsSync(`${dir}/opened`); i++) execFileSync('sleep', ['0.05']);
    return [reason, fs.existsSync(`${dir}/opened`) ? fs.readFileSync(`${dir}/opened`, 'utf8') : ''];
  };
  const inWork = `env CLAUDE_CONFIG_DIR='${work('claude')}'`;
  let [said, ran] = type('claude'); // no name: it stays in this account
  assert.match(said, /Continuing in Claude · My Work in a new/);
  assert.ok(ran.includes(inWork), ran);
  [said, ran] = type('claude own sonnet');
  assert.match(said, /Continuing in Claude · Own \(Sonnet\)/);
  assert.ok(!ran.includes(inWork) && ran.includes('sonnet'), ran);
  for (const words of ['claude my work opus', 'claude my-work opus']) assert.match(type(words, { CLAUDE_CONFIG_DIR: `${dir}/claude` })[0], /Continuing in Claude · My Work \(Opus\)/);
  assert.match(type('codex')[0], /Continuing in Codex in a new/); // another AI: its first account
  [said, ran] = type('codex work luna');
  assert.match(said, /Continuing in Codex · Work \(gpt-6-luna\)/);
  assert.ok(ran.includes(`env CODEX_HOME='${work('codex')}'`), ran);
  assert.match(type('claude wrok')[0], /no model called "wrok"[\s\S]*Accounts: own, my-work\./);
  const [list] = type('');
  assert.match(list, /\n {2}\/continue-in claude own {3}\(5% of week left\)\n {6}models: opus, [^\n]*\n {2}\/continue-in claude my-work {3}\(90% of week left\) {3}\(this account\)\n/);
  assert.match(list, /\n {2}\/continue-in codex 1\n {2}\/continue-in codex work {3}\(signed out\)\n {6}models: gpt-6-luna\n/);
});

test('status line: the account it runs in comes first, and a shared limit is there once', () => {
  const { dir, work } = two('line');
  const latest = more => put(`${dir}/data/latest-3.json`, JSON.stringify({ settings: {}, tools: { claude: { name: 'Claude · Own', limits: [limit('wk', 30)] }, 'claude-2': { name: 'Claude · My Work', limits: [limit('wk', 60)] }, codex: { name: 'Codex', limits: [limit('wk', 5)] }, 'codex-2': { name: 'Codex · Work', limits: [limit('wk', 5)], sameAs: 'Codex' } }, ...more }));
  latest();
  const line = env => plain(script(dir, 'statusline.js', [], {}, env));
  assert.strictEqual(line(), 'Claude · Own wk 30%  |  Claude · My Work wk 60%  |  Codex wk 5%');
  assert.strictEqual(line({ CLAUDE_CONFIG_DIR: work('claude') }), 'Claude · My Work wk 60%  |  Claude · Own wk 30%  |  Codex wk 5%');
  latest({ settings: { 'showClaude-2': false, privacy: true } });
  assert.strictEqual(line(), 'Claude wk 30%  |  Codex wk 5%');
});

const ai = (key, name, limits, more) => ({ name, ai: key.split('-')[0], own: { claude: 'Claude', codex: 'Codex' }[key.split('-')[0]] + key.slice(key.split('-')[0].length), installed: true, limits, ...more });
const reading = (tools, settings = {}) => ({ generatedAt: new Date().toISOString(), updatedLabel: 'now', settings, tools });

test('monitor and tray: each account is a row, one sign-in is there once, and Privacy mode has numbers for names', () => {
  const tools = { claude: ai('claude', 'Claude · Own', [limit('5h', 10)]), 'claude-2': ai('claude-2', 'Claude · Secret GmbH', [limit('5h', 70)]), 'claude-3': ai('claude-3', 'Claude · Twin', [limit('5h', 10)], { sameAs: 'Claude · Own' }) };
  assert.deepStrictEqual(cards(reading(tools)).map(c => [c.id, c.name, c.color]), [['claude', 'Claude · Own', '#e76624'], ['claude-2', 'Claude · Secret GmbH', '#e76624']]);
  assert.match(snapshot(reading(tools)), /\n\nClaude · Own {3}5h 90%\nClaude · Secret GmbH {3}5h 30%\n\n/);
  for (const text of [snapshot(reading(tools, { privacy: true })), snapshot(reading(tools), Date.now(), true)]) assert.match(text, /\n\nClaude {3}5h 90%\nClaude 2 {3}5h 30%\n\n/);
  assert.deepStrictEqual(cards(reading(tools, { 'showClaude-2': false })).map(c => c.id), ['claude']);
  const out = reading({ codex: ai('codex', 'Codex', []), 'codex-2': ai('codex-2', 'Codex · Work', [], { signedOut: true }) });
  assert.match(snapshot(out), /\n\nCodex {3}No reading\nCodex · Work {3}Signed out\n\n/);
  for (const markup of [true, false]) assert.match(tooltip(cards(out), 'now', { system: 'linux', markup }), /Codex\b.*no reading[\s\S]*Codex · Work\b.*signed out/);
  // The native windows have room for seven lines.
  const many = Object.fromEntries(['', '-2', '-3', '-4', '-5', '-6', '-7', '-8'].map((n, i) => [`claude${n}`, ai(`claude${n}`, `Claude · ${'Account'.repeat(5)}${i}`, [limit('5h', 10)])]));
  const rows = snapshot(reading(many)).split('\n').slice(2, -2);
  assert.deepStrictEqual([rows.length, rows[6], Math.max(...rows.map(r => r.split('   ')[0].length))], [7, 'and 2 more', 26]);
  assert.match(card.html('quotaboo://app'), /h2 span:last-child\{[^}]*ellipsis/); // a long name takes one line, as the height expects
});

test('Buddy: a picture for every choice of AIs, not for every choice of accounts', () => {
  const { dir } = two('buddy');
  const c = readJson(`${dir}/data/config.json`);
  const extra = ['claude', 'codex', 'grok'].flatMap(k => [3, 4, 5].map(n => ({ key: `${k}-${n}`, name: `N${n}`, home: `${dir}/${k}-${n}` })));
  put(`${dir}/data/config.json`, JSON.stringify({ ...c, accounts: [...c.accounts, ...extra], 'showClaude-2': false }));
  for (const a of extra) fs.mkdirSync(a.home, { recursive: true });
  const at = new Date().toISOString();
  put(`${dir}/claude/projects/p/a.jsonl`, lines([{ type: 'assistant', timestamp: at, cwd: '/srv/boat', message: { id: 'a', model: 'opus', usage: { input_tokens: 100, output_tokens: 5 } } }]));
  const r = collectIn(dir);
  const keys = Object.keys(r.buddy);
  assert.ok(keys.length < 40, String(keys.length));
  assert.ok(['all', 'claude', 'claude-2', 'claude+claude-2+claude-3+claude-4+claude-5', 'claude+claude-3+claude-4+claude-5'].every(k => keys.includes(k)), keys.join(' '));
});

test('Buddy: another account of the same AI is never the way around a limit', () => {
  const t = (key, name, percent) => ({ name, ai: key, limits: [limit('wk', percent)] });
  const [own, work, codex] = [t('claude', 'Claude · Own', 100), t('claude', 'Claude · Work', 10), t('codex', 'Codex', 40)];
  assert.strictEqual(mood([own, work]).text, 'Claude · Own is used up');
  assert.strictEqual(mood([own, work, codex]).text, 'Claude · Own is used up. Codex has 60% left');
});

test('setup: an account that is removed leaves files alone that another one uses too', { skip: process.platform === 'win32' }, () => {
  const dir = `${root}/setup-shared`;
  const work = `${dir}/work`;
  put(`${dir}/data/config.json`, JSON.stringify({ accounts: [{ key: 'claude-2', name: 'Work', home: work }] }));
  put(`${dir}/claude/settings.json`, JSON.stringify({ model: 'opus' }));
  fs.mkdirSync(work, { recursive: true });
  fs.symlinkSync(`${dir}/claude/settings.json`, `${work}/settings.json`);
  setup(dir);
  const now = () => [Object.keys(readJson(`${dir}/claude/settings.json`)).sort(), fs.existsSync(`${dir}/claude/commands/continue-in.md`), fs.existsSync(`${work}/commands/continue-in.md`)];
  assert.deepStrictEqual(now(), [['hooks', 'model', 'statusLine'], true, true]);
  setup(dir, '--only=claude-2', '--remove', '--keep-shared');
  assert.deepStrictEqual(now(), [['hooks', 'model', 'statusLine'], true, false]);
  setup(dir, '--remove');
  assert.deepStrictEqual(now(), [['model'], false, false]);
});
