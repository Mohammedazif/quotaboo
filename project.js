#!/usr/bin/env node
'use strict';
// Starts a page of notes about a project from its files. Nothing in the project is run, and only a few small text files
// are read. It has its own process, because a folder can be very large or on a slow drive.
const fs = require('fs');
const path = require('path');
const { hide } = require('./handoff.js');

// Left out at every level: hidden names and names of things that usually hold passwords or keys.
const PRIVATE = /^\.|secret|credential|passw(?:or)?d|private|(?:^|[-_.])keys?(?:[-_.]|$)|^id_(?:rsa|dsa|ecdsa|ed25519)|\.(?:pem|p12|pfx|jks|keystore)$/i;
const MADE = /^(?:node_modules|venv|build|bin|obj|target|dist|coverage|vendor|out|__pycache__)$/i; // by a tool, so not worth a line
const CODE = /\.(?:[cm]?[jt]sx?|py|go|rs|cs|java|kt|cpp|swift)$/i;
const KEY_FILE = /\.(?:[cm]?[jt]sx?|py|go|rs|cs|md|java|swift|kt|toml|sln|csproj|rb|cpp|h)$|^(?:Makefile|Dockerfile|package\.json|go\.mod)$/i;
const visible = list => list.filter(e => !PRIVATE.test(e.name) && !MADE.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));

// The headings of a README. A line in a code sample can start with # too.
function headings(text) {
  let fence = '';
  return text.split(/\r?\n/).flatMap(line => {
    const [, mark = ''] = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(line) || [];
    if (fence) { if (mark.startsWith(fence)) fence = ''; return []; }
    fence = mark;
    const [, title] = /^#{1,3}\s+(.+)/.exec(line) || [];
    return title ? [title] : [];
  });
}

function projectNotes(root) {
  const entries = fs.readdirSync(root, { withFileTypes: true });
  const has = name => entries.some(e => e.isFile() && e.name === name);
  // A file that is too large or can't be read counts as missing.
  const read = name => {
    const file = path.join(root, name);
    try { return has(name) && fs.statSync(file).size <= 128 * 1024 ? fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : ''; } catch { return ''; }
  };
  let pkg;
  try { pkg = JSON.parse(read('package.json')); } catch { /* another stack */ }
  const main = typeof pkg?.main === 'string' ? path.posix.normalize(pkg.main.replace(/\\/g, '/')) : '';
  const shown = visible(entries);
  const sections = [];
  const line = s => hide(String(s)).replace(/\s+/g, ' ').trim().slice(0, 160);
  const part = (label, rows) => { if (rows.length) sections.push('## ' + label, ...rows.map(s => '- ' + line(s)), ''); };
  part('Architecture', headings(read('README.md')).slice(0, 10));
  part('Folders', shown.filter(e => e.isDirectory()).slice(0, 24).map(d => {
    let items = [];
    try { items = visible(fs.readdirSync(path.join(root, d.name), { withFileTypes: true })).filter(e => e.isDirectory() || CODE.test(e.name)).slice(0, 6); } catch { /* unavailable */ }
    return d.name + '/' + (items.length ? ' — ' + items.map(e => e.name).join(', ') : '');
  }));
  part('Key files', [...new Set([...(main && !main.split('/').some(n => PRIVATE.test(n)) ? [main] : []), ...shown.filter(e => e.isFile() && KEY_FILE.test(e.name)).map(e => e.name)])].slice(0, 30));
  part('Project scripts', Object.keys(pkg?.scripts || {}).slice(0, 24));
  part('Conventions', [
    ...read('.editorconfig').split(/\r?\n/).filter(l => /^\s*(indent_style|indent_size|end_of_line|insert_final_newline)\s*=/.test(l)).slice(0, 10),
    ...['CONTRIBUTING.md', 'AGENTS.md', 'CLAUDE.md', '.prettierrc', 'eslint.config.js'].filter(has).map(n => 'See ' + n),
  ]);
  return ['# ' + line(path.basename(root)), '', 'Local project inventory. Check the current files before relying on it.', '', ...sections, '## Decisions and open work', ''].join('\n');
}

module.exports = { projectNotes };
if (require.main === module) {
  try { process.stdout.write(projectNotes(process.argv[2])); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
