'use strict';
// Several accounts of one AI in search, export, import, clean-up, automatic compacting and sharing between computers.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const { SOURCE, root, linux, put, lines, readJson, envOf, collectIn } = require('./helpers.js');

const DAY = 864e5;
const ID = n => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const iso = ms => new Date(ms).toISOString();
const recent = Date.now() - 3600e3;

// Runs code in a home of its own, and returns what it gives. DIR is that home.
const inDir = (dir, code) => JSON.parse(execFileSync(process.execPath, ['-e', `const DIR=${JSON.stringify(dir)};(async()=>{${code}})().then(r=>process.stdout.write(JSON.stringify(r===undefined?null:r)),e=>process.stdout.write(JSON.stringify({error:e.message})))`],
  { cwd: SOURCE, encoding: 'utf8', maxBuffer: 16 << 20, env: envOf(dir) }));
const work = (dir, ai) => `${dir}/${ai}-office`;
const setAccounts = (dir, accounts, more = {}) => put(`${dir}/data/config.json`, JSON.stringify({ accounts, ...more }));
const extras = (dir, ...ais) => ais.map(ai => ({ key: `${ai}-2`, name: 'Office', home: work(dir, ai) }));

const claudeChat = (home, id, cwd, text, at = recent) => {
  const file = `${home}/projects/p/${id}.jsonl`;
  put(file, lines([{ type: 'user', timestamp: iso(at), cwd, sessionId: id, message: { content: text } }, { type: 'assistant', timestamp: iso(at), cwd, message: { id: `m${text}`, model: 'opus', content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: 100, output_tokens: 10 } } }]));
  fs.utimesSync(file, at / 1000, at / 1000);
  return file;
};
const codexChat = (home, id, cwd, text) => {
  const item = (type, t) => ({ timestamp: iso(recent), type: 'event_msg', payload: { type: 'item_completed', item: { type, content: [{ type: 'text', text: t }] } } });
  put(`${home}/sessions/2026/12/01/rollout-2026-12-01T10-00-00-${id}.jsonl`, lines([{ timestamp: iso(recent), type: 'session_meta', payload: { id, cwd } }, item('UserMessage', text), item('AgentMessage', 'Done.')]));
};
const grokChat = (home, id, cwd, text) => {
  put(`${home}/sessions/f/${id}/summary.json`, JSON.stringify({ info: { id, cwd }, generated_title: text }));
  put(`${home}/sessions/f/${id}/chat_history.jsonl`, lines([{ type: 'user', content: `<user_query>${text}</user_query>` }, { type: 'assistant', content: 'Done.' }]));
};

test('accounts: search finds the chats of all, under their account', () => {
  const dir = `${root}/find`;
  const boat = `${dir}/boat`;
  setAccounts(dir, extras(dir, 'claude', 'codex', 'grok'));
  claudeChat(`${dir}/claude`, ID(1), boat, 'zebra one');
  claudeChat(work(dir, 'claude'), ID(2), boat, 'zebra two');
  codexChat(work(dir, 'codex'), ID(3), boat, 'zebra three');
  grokChat(work(dir, 'grok'), ID(4), boat, 'zebra four');
  const find = tool => inDir(dir, `return require('./search.js').search('zebra'${tool ? `,'${tool}'` : ''}).items.map(c=>[c.tool,c.id,c.folder,Boolean(c.notes)])`).sort();
  assert.deepStrictEqual(find(), [['claude', ID(1), 'boat', false], ['claude-2', ID(2), 'boat', false], ['codex-2', ID(3), 'boat', false], ['grok-2', ID(4), 'boat', false]]);
  assert.deepStrictEqual(find('claude-2'), [['claude-2', ID(2), 'boat', false]]);
  // Notes of a chat that is gone keep their account. When that was removed, they still are Claude's.
  fs.rmSync(`${work(dir, 'claude')}/projects`, { recursive: true });
  put(`${dir}/data/kept/claude-2-${ID(2)}.md`, `# Notes\n\n- Chat: zebra two\n- Folder: ${boat}\n`);
  assert.deepStrictEqual(find('claude-2'), [['claude-2', ID(2), 'boat', true]]);
  setAccounts(dir, [{ ...extras(dir, 'claude')[0], removed: true }]);
  assert.deepStrictEqual(find(), [['claude', ID(1), 'boat', false], ['claude', ID(2), 'boat', true]]);
});

test('accounts: a folder of chats that two share is searched once', { skip: process.platform === 'win32' }, () => {
  const dir = `${root}/shared`;
  setAccounts(dir, extras(dir, 'claude'));
  claudeChat(`${dir}/claude`, ID(1), dir, 'zebra one');
  fs.mkdirSync(work(dir, 'claude'), { recursive: true });
  fs.symlinkSync(`${dir}/claude/projects`, `${work(dir, 'claude')}/projects`);
  assert.deepStrictEqual(inDir(dir, "return require('./search.js').search('zebra').items.map(c=>c.tool)"), ['claude']);
});

test('accounts: notes of chats that expire follow the setting of their account', () => {
  const dir = `${root}/keep`;
  setAccounts(dir, extras(dir, 'claude'));
  const old = Date.now() - 26 * DAY;
  claudeChat(`${dir}/claude`, ID(1), dir, 'one', old);
  claudeChat(work(dir, 'claude'), ID(2), dir, 'two', old);
  put(`${work(dir, 'claude')}/settings.json`, '{"cleanupPeriodDays":300}');
  assert.deepStrictEqual(inDir(dir, "return require('./search.js').keepNotes()"), { made: 1 });
  put(`${work(dir, 'claude')}/settings.json`, '{}');
  assert.deepStrictEqual(inDir(dir, "return require('./search.js').keepNotes()"), { made: 1 });
  assert.deepStrictEqual(fs.readdirSync(`${dir}/data/kept`).sort(), [`claude-${ID(1)}.md`, `claude-2-${ID(2)}.md`].sort());
});

test('accounts: exported chats go back into their own account here, and into the first one elsewhere', () => {
  const dir = `${root}/export`;
  const boat = `${dir}/boat`;
  put(`${boat}/a.txt`, 'hello');
  setAccounts(dir, extras(dir, 'claude', 'codex', 'grok'));
  claudeChat(`${dir}/claude`, ID(1), boat, 'zebra one');
  claudeChat(work(dir, 'claude'), ID(2), boat, 'zebra two');
  claudeChat(`${dir}/claude`, ID(5), boat, 'zebra five');
  claudeChat(work(dir, 'claude'), ID(5), boat, 'zebra five and more'); // a copy that went on
  codexChat(work(dir, 'codex'), ID(3), boat, 'zebra three');
  grokChat(work(dir, 'grok'), ID(4), boat, 'zebra four');
  const file = `${dir}/out.tar.gz`;
  assert.strictEqual(inDir(dir, `return require('./transfer.js').exportTo({target:DIR+'/out.tar.gz',folders:[DIR+'/boat'],ids:'all',full:true,files:'exact'})`).chats, 6);
  // Neither the name nor the folder of an account is in it.
  const text = zlib.gunzipSync(fs.readFileSync(file)).toString('latin1');
  assert.ok(!/office/i.test(text) && text.includes('zebra two'));

  const peek = at => inDir(at, `return require('./transfer.js').peek(${JSON.stringify(file)})`);
  const what = (list, key) => list.map(c => [c.id[0], c.tool, c[key] || '']).sort((a, b) => `${a}`.localeCompare(`${b}`));
  assert.deepStrictEqual(what(peek(dir).chats, 'account'), [['1', 'claude', ''], ['2', 'claude', 'claude-2'], ['3', 'codex', 'codex-2'], ['4', 'grok', 'grok-2'], ['5', 'claude', ''], ['5', 'claude', 'claude-2']]);
  const bring = (at, folder, more = '') => inDir(at, `return require('./transfer.js').importFrom({file:${JSON.stringify(file)},into:[{project:0,folder:${JSON.stringify(folder)}}]${more}})`);

  const here = bring(dir, `${dir}/copy`);
  assert.deepStrictEqual(here.chats.map(c => c.tool).sort(), ['claude', 'claude', 'claude-2', 'claude-2', 'codex-2', 'grok-2']);
  assert.ok(here.chats.every(c => c.native && !c.away && c.id !== ID(c.id[0]) && c.file.startsWith(path.join(dir, c.tool.endsWith('-2') ? `${c.tool.slice(0, -2)}-office` : 'claude')) && path.basename(c.notesFile) === `${c.tool}-${c.id}.md`), JSON.stringify(here.chats, null, 1));

  // Another computer, where a second account is someone else's.
  const other = `${root}/elsewhere`;
  setAccounts(other, extras(other, 'claude'));
  for (const d of ['claude/projects', 'claude-office/projects', 'codex/sessions', 'grok/sessions']) fs.mkdirSync(`${other}/${d}`, { recursive: true });
  assert.ok(peek(other).chats.every(c => !c.account));
  const there = bring(other, `${other}/boat`);
  assert.deepStrictEqual(what(there.chats, 'away').map(([, tool, away]) => [tool, away]).sort(), [['claude', ''], ['claude', ''], ['claude', true], ['claude', true], ['codex', true], ['grok', true]]);
  assert.strictEqual(new Set(there.chats.map(c => c.id)).size, 6); // both copies are kept
  assert.ok(there.chats.every(c => c.native && fs.existsSync(c.file) && fs.existsSync(c.notesFile)));
  // Or into the one you choose.
  const chosen = bring(other, `${other}/again`, ",accounts:{claude:'claude-2'}");
  assert.deepStrictEqual([...new Set(chosen.chats.map(c => `${c.tool} ${Boolean(c.away)}`))].sort(), ['claude-2 false', 'codex true', 'grok true']);
  assert.ok(chosen.chats.filter(c => c.tool === 'claude-2').every(c => c.file.startsWith(path.join(other, 'claude-office'))));
  assert.strictEqual(bring(other, `${other}/no`, ",accounts:{claude:'claude-3'}").error, 'This account is gone.');
  // Without the AI only notes are left, and both copies are found.
  const bare = `${root}/bare`;
  const notes = bring(bare, `${bare}/boat`);
  assert.ok(notes.chats.length === 6 && notes.chats.every(c => c.notes && fs.existsSync(c.file)));
  assert.deepStrictEqual(inDir(bare, "return require('./search.js').search('zebra').items.map(c=>c.tool)").sort(), ['claude', 'claude', 'claude', 'claude', 'codex', 'grok']);
});

test('accounts: an account\'s folder inside a project is never exported, also after it was removed', () => {
  const dir = `${root}/inside`;
  const boat = `${dir}/boat`;
  put(`${boat}/a.txt`, 'hello');
  for (const d of ['.claude-w', '.codex-w']) put(`${boat}/${d}/${d === '.claude-w' ? '.credentials.json' : 'auth.json'}`, 'SECRET');
  if (process.platform !== 'win32') { put(`${boat}/real/.credentials.json`, 'SECRET'); fs.symlinkSync(`${boat}/real`, `${dir}/linked`); }
  setAccounts(dir, [{ key: 'claude-2', name: 'W', home: `${boat}/.claude-w` }, { key: 'codex-2', name: 'W', home: `${boat}/.codex-w`, removed: true }, { key: 'claude-3', name: 'L', home: `${dir}/linked` }]);
  const list = () => inDir(dir, "const {projectFiles}=require('./transfer.js');return [false,true].map(x=>projectFiles(DIR+'/boat',x).files.map(f=>f.rel).filter(f=>!f.startsWith('.git')))");
  assert.deepStrictEqual(list(), [['a.txt'], ['a.txt']]);
  execFileSync('git', ['init', '-q', boat]);
  assert.deepStrictEqual(list(), [['a.txt'], ['a.txt']]); // Git names files that aren't tracked yet
  assert.deepStrictEqual(inDir(dir, "return require('./transfer.js').plan([DIR+'/boat/.claude-w']).exact.files"), 0);
});

test('accounts: nor when the project is opened through a link', { skip: process.platform === 'win32' }, () => {
  const dir = `${root}/through`;
  put(`${dir}/disk/boat/a.txt`, 'hello');
  put(`${dir}/disk/boat/.claude-w/.credentials.json`, 'SECRET');
  fs.symlinkSync(`${dir}/disk/boat`, `${dir}/boat`);
  const files = home => {
    setAccounts(dir, [{ key: 'claude-2', name: 'W', home }]);
    return inDir(dir, "const t=require('./transfer.js');return [false,true].map(x=>t.projectFiles(DIR+'/boat',x).files.map(f=>f.rel)).concat(t.plan([DIR+'/boat/.claude-w']).exact.files)");
  };
  // Whichever way the account's folder was named.
  for (const at of ['disk/boat', 'boat']) assert.deepStrictEqual(files(`${dir}/${at}/.claude-w`), [['a.txt'], ['a.txt'], 0], at);
});

test('accounts: automatic compacting is set for each, and put back', () => {
  const dir = `${root}/compact`;
  setAccounts(dir, extras(dir, 'claude', 'codex', 'grok'));
  for (const ai of ['claude', 'codex', 'grok']) for (const d of [`${dir}/${ai}`, work(dir, ai)]) fs.mkdirSync(d, { recursive: true });
  put(`${work(dir, 'claude')}/settings.json`, '{\n  "theme": "dark"\n}\n');
  const status = code => inDir(dir, `const c=require('./compact.js');${code || ''};return Object.fromEntries(Object.entries(c.status()).map(([k,a])=>[k,a.at]))`);
  assert.deepStrictEqual(status(), { claude: null, 'claude-2': null, codex: null, 'codex-2': null, grok: null, 'grok-2': null });
  assert.deepStrictEqual(status("c.setCompact('claude-2',200);c.setCompact('codex-2',150);c.setCompact('grok-2',40)"), { claude: null, 'claude-2': 200, codex: null, 'codex-2': 150, grok: null, 'grok-2': 40 });
  assert.ok(!fs.existsSync(`${dir}/claude/settings.json`) && !fs.existsSync(`${dir}/codex/config.toml`));
  assert.deepStrictEqual(readJson(`${work(dir, 'claude')}/settings.json`), { theme: 'dark', autoCompactWindow: 200000 });
  assert.deepStrictEqual(Object.keys(readJson(`${dir}/data/config.json`).compactSince).sort(), ['claude-2', 'codex-2', 'grok-2']);
  assert.deepStrictEqual(status("for(const k of ['claude-2','codex-2','grok-2'])c.setCompact(k,null)"), { claude: null, 'claude-2': null, codex: null, 'codex-2': null, grok: null, 'grok-2': null });
  assert.strictEqual(fs.readFileSync(`${work(dir, 'claude')}/settings.json`, 'utf8'), '{\n  "theme": "dark"\n}\n');
  for (const [tool, size, says] of [['claude-3', 200, 'Unknown tool'], ['claude-2', 20, 'Enter 100 to 1000'], ['constructor', 200, 'Unknown tool']]) assert.strictEqual(inDir(dir, `require('./compact.js').setCompact('${tool}',${size})`).error, says);
  // Grok's advice depends on the model that each account used last.
  put(`${dir}/grok/sessions/f/${ID(1)}/usage.json`, JSON.stringify({ turns: [{ endedAt: iso(recent), inputTokens: 5, outputTokens: 5, modelUsage: { 'grok-4': { inputTokens: 5, outputTokens: 5 } } }] }));
  const a = collectIn(dir).autoCompact;
  assert.deepStrictEqual([a.grok.max, a.grok.suggest, a['grok-2'].max, a['grok-2'].suggest], [500e3, 40, 500e3, 40]);
});

test('accounts: other computers get one total for each AI, and the limits of every account', () => {
  const folder = `${root}/cloud`;
  fs.mkdirSync(folder);
  const now = new Date(2026, 11, 20, 12).getTime();
  const computer = (name, id, accounts, tokens, limits) => {
    const dir = `${root}/${name}`;
    setAccounts(dir, accounts(dir), { sync: { folder, name, id: id.repeat(16) } });
    for (const [key, n] of Object.entries(tokens)) put(`${key === 'claude' ? `${dir}/claude` : work(dir, 'claude')}/projects/p/${id.repeat(8)}-${key}.jsonl`, lines([{ type: 'assistant', timestamp: iso(now - 3600e3), cwd: '/srv/boat', message: { id: key, model: 'opus', usage: { input_tokens: n, output_tokens: 0 } } }]));
    const read = () => {
      for (const [key, [percent, hour, age]] of Object.entries(limits)) put(`${dir}/data/${key}-limits.json`, JSON.stringify({ at: iso(now - age * 60e3), tried: now, plan: 'pro', limits: [{ label: 'session', percent, resetText: hour }] }));
      return collectIn(dir, { now });
    };
    return { dir, read };
  };
  // The office account is the second one here and the only one on the laptop.
  const desk = computer('desk', 'a', d => extras(d, 'claude'), { claude: 1000, 'claude-2': 300 }, { claude: [20, '3pm', 1], 'claude-2': [70, '4pm', 1] });
  const laptop = computer('laptop', 'b', () => [], { claude: 50 }, { claude: [60, '4pm', 9] });
  desk.read();
  const file = readJson(`${folder}/quotaboo-usage-${'a'.repeat(16)}.json`);
  assert.deepStrictEqual([file.tools.claude.all, Object.values(file.tools.claude.days), file.tools.claude.models.opus, file.tools.claude.limits.map(l => l.percent), file.tools.claude.more.map(m => [m.plan, m.limits.map(l => l.percent)])],
    [1300, [[1300, 0, 0]], [1300, 0, 0], [20], [['pro', [70]]]]);
  assert.ok(!/office/i.test(JSON.stringify(file)));
  const there = laptop.read();
  assert.deepStrictEqual([there.tools.claude.limits[0].percent, there.tools.claude.limitsFrom], [70, 'desk']); // its own account, though it is the second one there
  assert.strictEqual(there.sync.computers[0].tools.claude.daily[29].input, 1300);
  const here = desk.read();
  assert.deepStrictEqual(Object.entries(here.sync.computers[0].tools).map(([k, t]) => [k, t.daily[29].input]), [['claude', 50]]); // once, not for each account
  assert.deepStrictEqual([here.tools.claude.limitsFrom, here.tools['claude-2'].limitsFrom], [undefined, undefined]);
  assert.ok(!('more' in readJson(`${folder}/quotaboo-usage-${'b'.repeat(16)}.json`).tools.claude));
  // Damage in the new part does no harm.
  put(`${folder}/quotaboo-usage-${'c'.repeat(16)}.json`, JSON.stringify({ ...file, name: 'Bad', tools: { claude: { ...file.tools.claude, more: [null, 5, { plan: {}, limits: 'x' }, { limits: [{}] }] } } }));
  assert.strictEqual(laptop.read().sync.computers.length, 2);
});

test('accounts: sizes and clean-up take in every account, and leave each folder alone', { skip: !linux }, () => {
  const dir = `${root}/sizes`;
  const file = (p, kb) => put(`${dir}/${p}`, 'x'.repeat(kb * 1024));
  setAccounts(dir, [...extras(dir, 'claude'), { key: 'claude-3', name: 'Inner', home: `${dir}/claude/inner` }, { key: 'claude-4', name: 'Gone', home: `${dir}/gone`, removed: true }]);
  file('claude/projects/p/a.jsonl', 400);
  file('claude/inner/projects/p/b.jsonl', 200);
  file('claude-office/projects/p/c.jsonl', 800);
  file('claude-office/cache/x', 300);
  fs.symlinkSync(`${dir}/claude/projects`, `${dir}/claude-office/linked`);
  const near = (n, kb) => assert.ok(n >= kb * 1024 && n <= (kb + 60) * 1024, `${n / 1024} KB instead of about ${kb}`);
  const c = inDir(dir, "return require('./storage.js').measure().tools.claude");
  near(c.chats, 1200); near(c.temp, 300); near(c.other, 200); near(c.total, 1700);
  near(c.accounts.claude, 600); near(c.accounts['claude-2'], 1100);
  assert.deepStrictEqual(Object.keys(c.accounts), ['claude', 'claude-2']); // the third is part of the first one's folder

  // A chat that is open in another account, or in one that was removed here, keeps its files.
  const scratch = (n, home, id, open) => {
    file(`tmp/claude-1000/s/${n}/scratchpad/big`, 1200);
    put(`${dir}/${home}/projects/p/${id}.jsonl`, `${`{"x":"claude-1000/s/${n}/scratchpad"}\n`.repeat(9)}`);
    if (open) put(`${dir}/${home}/sessions/${process.pid}.json`, JSON.stringify({ pid: process.pid, sessionId: id }));
    const old = Date.now() / 1000 - 2 * 86400;
    fs.utimesSync(`${dir}/tmp/claude-1000/s/${n}/scratchpad/big`, old, old);
  };
  scratch(111111, 'claude-office', ID(1), true);
  scratch(222222, 'gone', ID(2), true);
  scratch(333333, 'claude-office', ID(3), false);
  const find = () => Object.fromEntries(inDir(dir, "return require('./cleanup.js').find({hosts:[]})").map(i => [path.basename(i.id), i.inUse]));
  assert.deepStrictEqual(find(), { 111111: 'Yes, chat is open', 222222: 'Yes, chat is open', 333333: null });
  // Whatever is in a place that is cleaned up: never a folder with an account in it.
  const allowed = () => inDir(dir, "return require('./cleanup.js').allowed(DIR+'/tmp/claude-1000/s/333333')");
  assert.strictEqual(allowed(), true);
  setAccounts(dir, [{ key: 'claude-5', name: 'Odd', home: `${dir}/tmp/claude-1000/s/333333/home`, removed: true }]);
  assert.strictEqual(allowed(), false);
});

test('accounts: the folder of the first account stays out of an exact copy too, when it is a link into the project', { skip: process.platform === 'win32' }, () => {
  const dir = `${root}/dotfiles`;
  put(`${dir}/dots/readme.md`, 'mine');
  put(`${dir}/dots/claude/.credentials.json`, '{}');
  put(`${dir}/dots/claude/settings.json`, '{}');
  fs.symlinkSync(`${dir}/dots/claude`, `${dir}/claude`);
  const out = execFileSync(process.execPath, ['-e', `process.stdout.write(JSON.stringify(require('./transfer.js').projectFiles(${JSON.stringify(`${dir}/dots`)}, true).files.map(f => f.rel)))`], { cwd: SOURCE, encoding: 'utf8', env: envOf(dir) });
  assert.deepStrictEqual(JSON.parse(out), ['readme.md']);
});
