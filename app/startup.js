'use strict';
// Starts QuotaBoo with the computer, only in the tray. Linux has a file for that, Windows and macOS keep a list of their own.
const fs = require('fs');
const os = require('os');
const path = require('path');

const FLAG = '--in-tray';
const word = s => `"${s.replace(/(["\\`$])/g, '\\$1').replace(/%/g, '%%')}"`;

function startup({ app, linux = process.platform === 'linux', env = process.env, home = os.homedir(), run = app.isPackaged ? [env.APPIMAGE || process.execPath] : [process.execPath, app.getAppPath()] }) {
  const file = path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'autostart', 'quotaboo-app.desktop');
  const mine = { path: run[0], args: [...run.slice(1), FLAG] };
  return {
    get() {
      if (!linux) return app.getLoginItemSettings(mine).openAtLogin;
      try { return !/^(Hidden=true|X-GNOME-Autostart-enabled=false)$/m.test(fs.readFileSync(file, 'utf8')); } catch { return false; } // the system's own settings can turn it off too
    },
    set(on) {
      if (!linux) { app.setLoginItemSettings({ ...mine, openAtLogin: on }); return; }
      if (!on) { fs.rmSync(file, { force: true }); return; }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=QuotaBoo\nComment=Know what's left\nIcon=quotaboo-app\nExec=${[...run, FLAG].map(word).join(' ')}\nTerminal=false\nX-GNOME-Autostart-Delay=5\n`);
    },
    inTray: () => process.argv.includes(FLAG) || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin === true),
  };
}
module.exports = { startup };
