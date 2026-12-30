'use strict';
// Starting with the computer: the file that Linux reads, and what is asked of Windows and macOS.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { startup } = require('../startup.js');

test('Linux: a file in the autostart folder, which the system can turn off too', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quotaboo-startup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, '.config', 'autostart', 'quotaboo-app.desktop');
  const s = startup({ app: { isPackaged: true }, linux: true, env: { APPIMAGE: '/opt/My "apps"/100% Boo.AppImage' }, home });
  assert.equal(s.get(), false);
  s.set(false); // nothing there is fine
  s.set(true);
  assert.equal(s.get(), true);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^Exec="\/opt\/My \\"apps\\"\/100%% Boo\.AppImage" "--in-tray"$/m);
  try { execFileSync('desktop-file-validate', [file]); } catch (e) { if (e.code !== 'ENOENT') throw new Error(String(e.stdout)); }
  fs.appendFileSync(file, 'X-GNOME-Autostart-enabled=false\n');
  assert.equal(s.get(), false);
  s.set(true);
  assert.equal(s.get(), true);
  s.set(false);
  assert.equal(fs.existsSync(file), false);
  startup({ app: { isPackaged: true }, linux: true, env: { XDG_CONFIG_HOME: path.join(home, 'x') }, home }).set(true);
  assert.ok(fs.existsSync(path.join(home, 'x', 'autostart', 'quotaboo-app.desktop')));
});

test('Windows and macOS: their own list, always with the word that keeps the window away', () => {
  const asked = [];
  const app = { isPackaged: true, getLoginItemSettings: o => ({ openAtLogin: o.args.includes('--in-tray') }), setLoginItemSettings: o => asked.push(o) };
  const s = startup({ app, linux: false, env: {}, home: '/nowhere' });
  assert.equal(s.get(), true);
  s.set(true);
  s.set(false);
  assert.deepEqual(asked.map(o => [o.openAtLogin, o.args]), [[true, ['--in-tray']], [false, ['--in-tray']]]);
});
