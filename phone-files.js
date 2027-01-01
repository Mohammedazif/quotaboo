'use strict';
// Read-only, on demand. Neither the file path nor its contents belong in the dashboard or a GET URL.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { promises: disk, constants } = fs;
const MB = 1024 * 1024;
const once = 5 * MB; // for a phone page that takes a file in one answer: another computer passes on 8 MB, and base64 adds a third
const part = 2 * MB; // small enough for a slow connection
const max = 100 * MB;
const problem = message => Object.assign(new Error(message), { public: true });
const denied = () => problem('Choose a visible file or folder in a shared project.');
const within = (base, file) => {
  const rel = path.relative(base, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
};
const win = process.platform === 'win32';
const visible = name => !name.startsWith('.') && !/[\p{Cc}\p{Cf}]/u.test(name) &&
  !(win && (/:|[ .]$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)));

async function browse(projects, terminal, { path: requested = '', id, offset = 0, from, stamp }, verify) {
  const roots = [...new Set(projects.filter(p => path.isAbsolute(p) && !(win && !/^[a-z]:[\\/]/i.test(p))).map(p => path.resolve(p)))];
  if (requested === '') {
    const entries = roots.map(p => ({ name: path.basename(p) || p, path: p, directory: true }));
    return { entries };
  }
  // from: the phone takes the file in parts, and wants the one that starts at this byte.
  const parts = from !== undefined;
  if (typeof requested !== 'string' || requested.length > 4096 || !Number.isSafeInteger(offset) || offset < 0 || (parts && (!Number.isSafeInteger(from) || from < 0)) ||
      /^(?:[\\/]{2}|[a-z]:(?![\\/]))/i.test(requested) || requested.split(/[\\/]/).includes('..')) throw denied();
  if (/^~[\\/]/.test(requested)) requested = path.join(os.homedir(), requested.slice(2));
  let file;
  if (win && /^[\\/]/.test(requested)) throw denied();
  if (path.isAbsolute(requested)) file = path.resolve(requested);
  else {
    const cwd = id ? await terminal.directory(id) : roots.length === 1 ? roots[0] : null;
    if (!cwd || !path.isAbsolute(cwd)) throw problem('Open Files and choose a project first.');
    file = path.resolve(cwd, requested);
  }
  const tmp = path.resolve(os.tmpdir());
  const root = roots.find(r => within(r, file));
  // AI tools also return absolute paths to screenshots in their own temporary directories.
  const temporary = !root && within(tmp, file) && file !== tmp;
  if (!root && !temporary) throw denied();
  const base = root || tmp;
  const names = path.relative(base, file).split(path.sep).filter(Boolean);
  if (!names.every(visible)) throw denied();
  const canonical = await disk.realpath(base);
  let current = canonical, stat = await disk.stat(current);
  for (const name of names) {
    current = path.join(current, name);
    stat = await disk.lstat(current);
    if (stat.isSymbolicLink() || (temporary && process.getuid && stat.uid !== process.getuid())) throw denied();
  }
  if (!within(canonical, await disk.realpath(current))) throw denied();
  verify();
  const info = { path: file, name: path.basename(file) || file, parent: names.length > Number(temporary) ? path.dirname(file) : '' };
  if (stat.isDirectory()) {
    const items = (await disk.readdir(current, { withFileTypes: true }))
      .filter(e => visible(e.name) && (e.isFile() || e.isDirectory()))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    const entries = items.slice(offset, offset + 100).map(e => ({ name: e.name, directory: e.isDirectory(), path: path.join(file, e.name) }));
    return { ...info, entries, more: offset + entries.length < items.length };
  }
  if (!stat.isFile()) throw denied();
  const most = parts ? max : once;
  if (stat.size > most) throw problem(`Choose a file up to ${most / MB} MB.`);
  const changed = () => problem('The file changed. Open it again.');
  const mark = [stat.dev, stat.ino, stat.size, stat.mtimeMs].join('-'); // all parts must be of the same file
  if (parts && from && (stamp !== mark || from >= stat.size)) throw changed();
  const handle = await disk.open(current, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) throw denied();
    const start = from || 0, bytes = Buffer.alloc(parts ? Math.min(part, stat.size - start) : stat.size);
    let read = 0;
    while (read < bytes.length) {
      const { bytesRead } = await handle.read(bytes, read, bytes.length - read, start + read);
      if (!bytesRead) throw changed();
      read += bytesRead;
    }
    return { ...info, bytes: bytes.toString('base64'), ...(parts ? { size: stat.size, stamp: mark } : {}) };
  } finally { await handle.close(); }
}

module.exports = async (...args) => {
  try { return await browse(...args); }
  catch (e) {
    if (e.public) throw e;
    throw problem('This file or folder can’t be opened on the computer.');
  }
};
