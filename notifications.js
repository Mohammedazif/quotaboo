'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID, createHash } = require('crypto');
const { readSettings } = require('./settings.js');
const dir = process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo');
const folder = path.join(dir, 'notifications');

function quiet(s, now = Date.now()) {
  const hour = new Date(now).getHours();
  const { quietStart: a, quietEnd: b } = s;
  return s.snoozeUntil > now || (s.quiet && (a < b ? hour >= a && hour < b : hour >= a || hour < b));
}

// Each notification has its own file so a hook and the collector can record events concurrently.
const newest = () => { try { return fs.readdirSync(folder).filter(n => /^\d+-[a-f0-9-]+\.json$/.test(n)).sort().reverse(); } catch { return []; } };
function history(clear = false) {
  const items = [];
  for (const name of newest()) {
    const file = path.join(folder, name);
    try {
      if (clear || items.length >= 100 || Date.now() - Number(name.split('-')[0]) > 30 * 864e5) fs.unlinkSync(file);
      else items.push(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch { /* another reader, or a write in progress */ }
  }
  return items;
}
// Those after a moment, oldest first. Their names begin with their time, so nothing else has to be read.
function since(at) {
  return newest().filter(n => parseInt(n, 10) > at).slice(0, 20).reverse().flatMap(n => { try { return [JSON.parse(fs.readFileSync(path.join(folder, n), 'utf8'))]; } catch { return []; } });
}
// id: tells alerts apart when one is tried again, because the numbers in its text can change until then.
function record(title, body, id = title + '\n' + body) {
  let config;
  try { config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); } catch { /* first run */ }
  const s = readSettings(config);
  const event = { at: Date.now(), title, body, muted: quiet(s) };
  if (s.privacy) Object.assign(event, { title: 'QuotaBoo', body: 'Something changed. See the dashboard.' });
  // One that couldn't be shown is tried again every minute. It stays a single entry, with the time of its first try.
  const failed = '-0-' + createHash('sha256').update(id).digest('hex').slice(0, 16) + '.json';
  const before = newest().find(n => n.endsWith(failed));
  if (before) event.at = parseInt(before, 10);
  const file = path.join(folder, event.at + '-' + randomUUID() + '.json');
  try {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(event), { mode: 0o600, flag: 'wx' });
    if (before) fs.rmSync(path.join(folder, before), { force: true });
  } catch { /* delivery can still work */ }
  return { ...event, failed() { try { fs.renameSync(file, path.join(folder, event.at + failed)); } catch { /* the history was cleared */ } } };
}
module.exports = { quiet, history, record, since };
