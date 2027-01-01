'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { root, put } = require('./helpers.js');
const { createRemote } = require('../remote.js');
const path = require('node:path');
const fs = require('node:fs');
const project = path.join(root, 'project');
const sub = path.join(project, 'my files');
const file = path.join(sub, 'a picture.png');
const bytes = Buffer.from([0, 255, 1, 255]);
put(file, bytes);
put(path.join(project, '.env'), 'hidden');
put(path.join(root, 'outside.txt'), 'private');
const remote = createRemote({ projects: [project], terminal: {
  list: async () => [], directory: async id => { assert.equal(id, 'pane'); return sub; },
} });
const open = (path, other = {}) => remote.action('files', { path, ...other }, () => {});

test('the phone can browse only with control, then read files relative to the live pane or by path', async () => {
  assert.equal((await remote.state(false)).files, undefined);
  assert.equal((await remote.state(true)).files, true);
  assert.deepEqual((await open('')).entries, [{ path: project, directory: true, name: 'project' }]);
  const first = await open(project);
  assert.deepEqual(first.entries, [{ path: sub, directory: true, name: 'my files' }]);
  assert.equal(first.parent, '');
  const next = await open(sub);
  assert.equal(next.parent, project);
  assert.equal(next.entries[0].path, file);
  assert.deepEqual(Buffer.from((await open(file)).bytes, 'base64'), bytes);
  assert.equal((await open('a picture.png', { id: 'pane' })).path, file);
  const shot = path.join(require('node:os').tmpdir(), 'shots', 'test.png');
  put(shot, bytes);
  assert.equal((await open(shot)).path, shot);
  assert.equal((await open(path.dirname(shot))).parent, '');
  await assert.rejects(open(path.dirname(path.dirname(shot))));
});

test('reject hidden paths, links outside the project, traversal, devices and oversized files', async () => {
  for (const p of [project + '/.env', project + '/../outside.txt', root + '/outside.txt', '/dev/null', '//server/share', 1, null]) {
    await assert.rejects(open(p), { public: true });
  }
  if (process.platform !== 'win32') {
    fs.symlinkSync(root, project + '/escape');
    await assert.rejects(open(project + '/escape/outside.txt'), { public: true });
    assert.ok(!(await open(project)).entries.find(e => e.name === 'escape'));
  }
  const folder = path.join(project, 'large');
  for (let i = 0; i < 101; i++) put(path.join(folder, i + '.txt'), '');
  assert.equal((await open(folder)).entries.length, 100);
  assert.equal((await open(folder, { offset: 100 })).entries.length, 1);
  fs.truncateSync(path.join(folder, '0.txt'), 6 * 1024 * 1024);
  await assert.rejects(open(path.join(folder, '0.txt')), /5 MB/);
});

test('a revoked phone receives no preview and privacy blocks directory listings', async () => {
  let checks = 0;
  await assert.rejects(remote.action('files', { path: file }, () => {
    if (++checks === 3) throw Error('revoked');
  }), /revoked/);
  put(root + '/data/config.json', '{"privacy":true}');
  await assert.rejects(open(''), /Privacy/);
});
