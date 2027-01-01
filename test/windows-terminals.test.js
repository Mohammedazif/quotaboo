'use strict';
// Shared terminals with the real psmux and PowerShell. It only touches terminals that it opened itself.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { terminals, run, findTmux } = require('../shared-terminals.js');
const { quote } = require('../platform.js');

const noCheck = () => {};
const missing = process.platform !== 'win32' ? 'only for Windows' : !findTmux() ? 'psmux is missing' : false;
const CHAT = 'claude:f51d4800-c1c0-4643-82b3-7a36acb9049e';
// Stands in for Claude: it takes pasted text like Claude does, says what arrived, and runs a tool all the time.
const AI = `require('child_process').spawn('cmd.exe', ['/d', '/c', 'ping -n 90 127.0.0.1 >nul'], { stdio: 'ignore' });
process.stdin.setRawMode(true);
process.stdout.write('\\x1b[?2004hready\\r\\n');
let all = '', quiet;
process.stdin.on('data', d => { all += d; clearTimeout(quiet); quiet = setTimeout(() => { process.stdout.write('got ' + JSON.stringify(all.replace(/\\x1b\\[20[01]~/g, '#')) + '\\r\\n'); all = ''; }, 1500); });`;

test('windows: a phone\'s terminal works with the real psmux', { skip: missing, timeout: 280e3 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quotaboo test '));
  const mine = [], did = []; // what psmux was asked, to see what went wrong
  const terminal = terminals({ projects: [dir], execute: async (bin, args, input) => {
    const at = Date.now();
    const note = out => { did.push(`${args.slice(2).join(' ').slice(0, 160)}${input ? ` <- ${JSON.stringify(input)}` : ''} (${Date.now() - at} ms) -> ${JSON.stringify(out).slice(0, 260)}`); };
    try { const out = await run(bin, args, input); note(out); return out; } catch (e) { note(`${e.message} ${e.stderr}`); throw e; }
  } });
  t.after(async () => {
    for (const p of mine) await terminal.end(p).catch(() => {});
    await new Promise(r => setTimeout(r, 1000));
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a program may still hold it */ }
  });
  const screen = async (p, size) => { const s = await terminal.screen(p.id, size); return { ...s, plain: s.text.replace(/\x1b\[[\d;:]*m/g, '') }; };
  const until = async (what, p, f) => {
    let last;
    for (const end = Date.now() + 25e3; Date.now() < end;) {
      try { last = await f(); if (last) return last; } catch (e) { last = e; }
      await new Promise(r => setTimeout(r, 200));
    }
    const shown = await terminal.screen(p.id).then(s => s.text, e => e.message);
    assert.fail(`${what} did not happen: ${last?.stack || last}\nThe screen: ${JSON.stringify(shown).slice(-1500)}\nThe last steps:\n${did.slice(-14).join('\n')}`);
  };
  const says = (what, p, pattern, size) => until(what, p, async () => pattern.exec((await screen(p, size)).plain));

  const a = await terminal.open(dir, noCheck);
  mine.push(a);
  const b = await terminal.open(dir, noCheck);
  mine.push(b);
  assert.notEqual(a.id, b.id);
  await says('the prompt', a, /PS .*>/);
  const { program } = await screen(a);

  // Each part by itself, so one that fails doesn't hide the rest.
  await t.test('PowerShell in the right folder', async () => {
    assert.match(program, /^(?:pwsh|powershell)$/);
    assert.equal((await terminal.list()).find(p => p.id === a.id).folder, path.basename(dir));
  });
  await t.test('a command and its answer', async () => {
    await terminal.input({ id: a.id, program, text: 'echo "sum $(40+2); it\'s"', submit: true }, noCheck);
    await says('the answer', a, /^sum 42; it's\s*$/m);
    assert.doesNotMatch((await screen(b)).plain, /sum 42/);
  });
  await t.test('keys', async () => {
    await terminal.input({ id: a.id, program, text: 'echo not-this' }, noCheck);
    await says('the typed text', a, /> echo not-this/);
    await terminal.input({ id: a.id, program, key: 'C-c' }, noCheck);
    await terminal.input({ id: a.id, program, text: 'echo "key $(1+1)x"' }, noCheck);
    await terminal.input({ id: a.id, program, key: 'BSpace' }, noCheck);
    await terminal.input({ id: a.id, program, key: 'BSpace' }, noCheck);
    await terminal.input({ id: a.id, program, text: '"' }, noCheck);
    await terminal.input({ id: a.id, program, key: 'Enter' }, noCheck);
    await says('the answer', a, /^key 2\s*$/m);
    assert.doesNotMatch((await screen(a)).plain, /^not-this/m);
  });
  await t.test('the size of the phone', async () => {
    const phone = { cols: 47, rows: 32 };
    await until('the phone\'s size', a, async () => (await screen(a, { ...phone, opened: true })).fits);
    await terminal.input({ id: a.id, program, text: 'echo "wide $($Host.UI.RawUI.WindowSize.Width)"', submit: true }, noCheck);
    await says('lines of the phone\'s width', a, /^wide 47\s*$/m, phone);
  });
  await t.test('earlier lines', async () => {
    await terminal.input({ id: a.id, program, text: '1..90 | % { "line $_" }', submit: true }, noCheck);
    await says('the last line', a, /^line 90\s*$/m);
    const { plain, scroll } = await screen(a);
    assert.match(plain, /^line 1\s*$/m);
    assert.equal(scroll, 'local'); // the phone scrolls these itself
  });

  // An AI, found by its own name while its tool runs.
  const claude = path.join(dir, 'claude.exe'), script = path.join(dir, 'ai.js');
  fs.copyFileSync(process.execPath, claude);
  fs.writeFileSync(script, AI);
  await terminal.start(b, `& ${quote(claude)} ${quote(script)}`, CHAT);
  await says('the AI', b, /^ready/m);
  let seen;
  await t.test('an AI keeps its name while its tool runs', async () => {
    seen = await until('its name', b, async () => (await terminal.list()).find(p => p.id === b.id && p.program === 'claude'));
    assert.equal(seen.pids.length, 1);
    assert.equal(seen.chat, CHAT);
  });
  await t.test('where it can be seen', async () => {
    assert.deepEqual(await terminal.seenIn([b.pid]), { session: b.session, viewers: [] });
    const same = await terminal.restore(b.id, dir, CHAT, () => assert.fail('the AI is still there'), noCheck);
    assert.equal(same.id, b.id);
    assert.match(terminal.attach(same.session), /^& '.*psmux\.exe' -L quotaboo attach-session -t '/i);
  });
  await t.test('several lines are one message', async () => {
    await terminal.input({ id: b.id, program: 'claude', text: 'one\ntwo "three" ä', submit: true }, noCheck);
    const got = await until('the text', b, async () => /got (".*")/.exec((await screen(b)).plain.replace(/\n/g, ''))?.[1]);
    assert.match(JSON.parse(got), /^#one[\r\n]+two "three" ä#\r$/, `It got ${got}`); // Enter comes by itself after the text
  });
  await t.test('closing one leaves the other', async () => {
    await terminal.close({ id: b.id, program: (await terminal.list()).find(p => p.id === b.id).program }, noCheck);
    await until('its end', a, async () => !(await terminal.list()).some(p => p.id === b.id));
    assert.ok((await terminal.list()).some(p => p.id === a.id));
  });
  await t.test('resume in a new PowerShell when the saved session is gone', async () => {
    const fresh = await terminal.restore(b.id, dir, CHAT, () => 'Write-Output (40+2)', noCheck);
    mine.push(fresh);
    assert.notEqual(fresh.id, b.id);
    await says('the new shell', fresh, /^42\s*$/m);
    assert.equal((await terminal.list()).find(p => p.id === fresh.id).chat, CHAT);
  });
});
