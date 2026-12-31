'use strict';
// Shared terminals with the real psmux and PowerShell. It only touches terminals that it opened itself.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { terminals, findTmux } = require('../shared-terminals.js');
const { quote } = require('../platform.js');

const noCheck = () => {};
const missing = process.platform !== 'win32' ? 'only for Windows' : !findTmux() ? 'psmux is missing' : false;
const until = async (what, f) => {
  let last;
  for (const end = Date.now() + 30e3; Date.now() < end;) {
    try { last = await f(); if (last) return last; } catch (e) { last = e; }
    await new Promise(r => setTimeout(r, 200));
  }
  assert.fail(`${what} did not happen: ${last?.stack || last}`);
};
// Stands in for Claude: it takes pasted text like Claude does, says what arrived, and runs a tool all the time.
const AI = `require('child_process').spawn('cmd.exe', ['/d', '/c', 'ping -n 90 127.0.0.1 >nul'], { stdio: 'ignore' });
process.stdin.setRawMode(true);
process.stdout.write('\\x1b[?2004hready\\r\\n');
let all = '';
process.stdin.on('data', d => { all += d; if (/\\r$/.test(all)) { process.stdout.write('got ' + JSON.stringify(all.replace(/\\x1b\\[20[01]~/g, '#')) + '\\r\\n'); all = ''; } });`;

test('windows: a phone\'s terminal works with the real psmux', { skip: missing, timeout: 170e3 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quotaboo test '));
  const terminal = terminals({ projects: [dir] });
  const mine = [];
  t.after(async () => {
    for (const p of mine) await terminal.end(p).catch(() => {});
    await new Promise(r => setTimeout(r, 1000));
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a program may still hold it */ }
  });
  const text = async (id, size) => (await terminal.screen(id, size)).text;
  const a = await terminal.open(dir, noCheck);
  mine.push(a);
  const b = await terminal.open(dir, noCheck);
  mine.push(b);
  assert.notEqual(a.id, b.id);
  await until('the prompt', async () => /PS .*>/.test(await text(a.id)));
  const { program } = await terminal.screen(a.id);
  assert.match(program, /^(?:pwsh|powershell)$/);
  assert.equal((await terminal.list()).find(p => p.id === a.id).folder, path.basename(dir));

  await terminal.input({ id: a.id, program, text: 'echo "sum $(40+2); it\'s"', submit: true }, noCheck);
  await until('the answer', async () => /^sum 42; it's\s*$/m.test(await text(a.id)));
  assert.doesNotMatch(await text(b.id), /sum 42/);

  const phone = { cols: 47, rows: 32 };
  await until('the phone\'s size', async () => (await terminal.screen(a.id, { ...phone, opened: true })).fits);
  await terminal.input({ id: a.id, program, text: 'echo "wide $($Host.UI.RawUI.WindowSize.Width)"', submit: true }, noCheck);
  await until('lines of the phone\'s width', async () => /^wide 47\s*$/m.test(await text(a.id, phone)));

  // An AI, found by its own name while its tool runs.
  const claude = path.join(dir, 'claude.exe'), script = path.join(dir, 'ai.js');
  fs.copyFileSync(process.execPath, claude);
  fs.writeFileSync(script, AI);
  await terminal.start(b, `& ${quote(claude)} ${quote(script)}`, 'claude:f51d4800-c1c0-4643-82b3-7a36acb9049e');
  await until('the AI', async () => /ready/.test(await text(b.id)));
  const seen = await until('its name', async () => (await terminal.list()).find(p => p.id === b.id && p.program === 'claude'));
  assert.equal(seen.pids.length, 1);
  assert.equal(seen.chat, 'claude:f51d4800-c1c0-4643-82b3-7a36acb9049e');
  assert.deepEqual((await terminal.seenIn([seen.pid]))?.session, b.session);
  await terminal.input({ id: b.id, program: 'claude', text: 'one\ntwo "three" ä', submit: true }, noCheck);
  const got = await until('the text', async () => /got (".*")/.exec((await text(b.id)).replace(/\n/g, ''))?.[1]);
  assert.match(JSON.parse(got), /^#one[\r\n]+two "three" ä#\r$/); // one text, and Enter by itself after it

  await terminal.close({ id: b.id, program: 'claude' }, noCheck);
  await until('its end', async () => !(await terminal.list()).some(p => p.id === b.id));
  assert.ok((await terminal.list()).some(p => p.id === a.id));
});
