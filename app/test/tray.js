'use strict';
// Runs inside Electron, started like the computer does it: only the tray, and the window once somebody asks for it.
const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const say = (step, value) => process.stdout.write(`${JSON.stringify({ [step]: value })}\n`);
const failed = message => { say('failed', message); app.exit(1); };
dialog.showErrorBox = (title, text) => failed(`${title}: ${text}`);
setTimeout(() => failed('It took too long'), 60e3).unref();
const wait = ms => new Promise(ok => setTimeout(ok, ms));
async function until(what, look) {
  for (const end = Date.now() + 25e3; Date.now() < end; await wait(60)) { const r = await Promise.resolve().then(look).catch(() => null); if (r) return r; }
  throw new Error(`Waited too long for ${what}`);
}
const file = path.join(process.env.XDG_CONFIG_HOME, 'autostart', 'quotaboo-app.desktop');
const started = () => (process.platform === 'linux' ? fs.existsSync(file) : null);

async function run() {
  const w = await until('the window', () => BrowserWindow.getAllWindows()[0]);
  await until('the dashboard', () => w.webContents.executeJavaScript("document.querySelectorAll('.tabs button').length > 3"));
  await wait(800);
  say('hidden', !w.isVisible());
  app.emit('second-instance');
  await until('the window to show', () => w.isVisible());
  const send = m => ipcMain.emit('page', { sender: w.webContents, senderFrame: w.webContents.mainFrame }, m);
  const box = () => w.webContents.executeJavaScript("(() => { const l = [...document.querySelectorAll('label')].find(l => /Start with the computer/.test(l.textContent)); return l ? l.querySelector('input').checked : null; })()");
  await w.webContents.executeJavaScript("[...document.querySelectorAll('.tabs button')].find(b => /Settings/.test(b.textContent)).click()");
  await until('the part of Settings with it', () => w.webContents.executeJavaScript("(() => { const b = document.querySelector('[data-place=settings-general]'); if (b) b.click(); return Boolean(b); })()"));
  await until('the setting', async () => await box() === false);
  if (process.platform === 'linux') {
    send({ startup: true });
    await until('the change', async () => started() && await box() === true);
    send({ startup: false });
    await until('the way back', async () => !started() && await box() === false);
  }
  say('done', true);
  app.quit();
}
app.whenReady().then(run).catch(e => failed(e.message));
require('../main.js');
