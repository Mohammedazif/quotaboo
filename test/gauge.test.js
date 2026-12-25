'use strict';
// The tray's gauges and hover text, without a window.
const { SOURCE } = require('./helpers.js');
const test = require('node:test');
const assert = require('node:assert');
const { pixels, bar, tooltip } = require(`${SOURCE}/app/gauge.js`);

const color = '#e76624', orange = [0x24, 0x66, 0xe7, 255]; // blue, green, red, alpha
const card = (name, ...limits) => ({ name, limits: limits.map(([short, left]) => ({ short, left })) });
const four = [card('Claude', ['5h', 100], ['wk', 100]), card('Codex', ['5h', 100], ['wk', 100]), card('Grok', ['wk', 100]), card('Antigravity', ['5h', 100], ['wk', 100])];

test('gauge: a ring that is filled clockwise by what is left', () => {
  for (const size of [16, 20, 32]) {
    const [middle, edge] = [size / 2, Math.round(size * 0.12)];
    const at = (left, x, y) => [...pixels({ left, color }, size).subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];
    const [right, side] = [[size - 1 - edge, middle], [edge, middle]];
    assert.strictEqual(pixels({ left: 50, color }, size).length, size * size * 4);
    assert.deepStrictEqual([at(100, ...right), at(100, ...side)], [orange, orange]);
    assert.deepStrictEqual([at(50, ...right), at(50, ...side)], [orange, at(0, ...side)]);
    assert.strictEqual(new Set(at(0, ...right).slice(0, 3)).size, 1, 'the empty part is grey');
    assert.deepStrictEqual([at(100, middle, middle), at(100, 0, 0)], [[0, 0, 0, 0], [0, 0, 0, 0]]);
    // A little can be told from nothing, and nearly all from all.
    assert.ok(!pixels({ left: 1, color }, size).equals(pixels({ left: 0, color }, size)));
    assert.ok(!pixels({ left: 99, color }, size).equals(pixels({ left: 100, color }, size)));
  }
});

test('gauge: no colour is stronger than its alpha, whatever comes in', () => {
  for (const left of [-5, 0, 1, 50, 99, 100, 140]) {
    const p = pixels({ left, color: '#ffffff' }, 16);
    for (let i = 0; i < p.length; i += 4) assert.ok(Math.max(p[i], p[i + 1], p[i + 2]) <= p[i + 3], `${left}% at ${i / 4}`);
  }
});

test('gauge: a bar in text is always equally long', () => {
  assert.deepStrictEqual([0, 1, 31, 50, 99, 100].map(n => bar(n, 10)), ['▱▱▱▱▱▱▱▱▱▱', '▰▱▱▱▱▱▱▱▱▱', '▰▰▰▱▱▱▱▱▱▱', '▰▰▰▰▰▱▱▱▱▱', '▰▰▰▰▰▰▰▰▰▱', '▰▰▰▰▰▰▰▰▰▰']);
});

test('gauge: the hover text has a line for each limit, and nothing that is read as markup', () => {
  const cards = [card('Claude', ['5h', 31], ['wk', 100]), card('Codex')];
  for (const system of ['linux', 'darwin']) assert.strictEqual(tooltip(cards, 'Updated 1 pm', { system }), 'QuotaBoo\n▰▰▰▱▱▱▱▱▱▱  \u200731% left  Claude 5h\n▰▰▰▰▰▰▰▰▰▰  100% left  Claude wk\nCodex: no reading\nUpdated 1 pm');
  assert.doesNotMatch(tooltip([card('<b>A & B', ['5h', 1])], '<i>', { system: 'linux' }), /[<>&]/);
  for (const system of ['linux', 'win32']) assert.deepStrictEqual([tooltip([], '', { system }), tooltip([], 'Updated 1 pm', { system })], ['QuotaBoo\nWaiting for a reading…', 'QuotaBoo\nNo AI to show\nUpdated 1 pm']);
});

test('gauge: on Windows the hover text is short, and only whole lines are left out', () => {
  assert.strictEqual(tooltip(four, 'Updated 25 Dec, 11:53 am', { system: 'win32' }), 'Quota left\nClaude 5h 100%, wk 100%\nCodex 5h 100%, wk 100%\nGrok wk 100%\nAntigravity 5h 100%, wk 100%');
  for (let n = 0; n < 12; n++) {
    const cards = Array.from({ length: n }, (_, i) => card('A'.repeat(3 + i * 4), ['5h', 50], ['wk', i]));
    const text = tooltip(cards, 'Updated 25 Dec, 11:53 am', { system: 'win32' });
    assert.ok(text.length <= 120, `${text.length}`);
    for (const line of text.split('\n').slice(1)) assert.match(line, /^(A+ 5h 50%, wk \d+%|Updated 25 Dec, 11:53 am|No AI to show)$/);
  }
});

test('gauge: where the text is read as markup, all lines are equally long', () => {
  const lines = tooltip([card('Claude', ['5h', 31], ['wk', 100]), card('<Antigravity>'), card('Grok', ['wk', 5])], 'Updated 1 pm', { system: 'linux', markup: true }).split('\n');
  assert.deepStrictEqual([lines[0], lines.at(-1)], ['<b>QuotaBoo</b>', 'Updated 1 pm']);
  const rows = lines.slice(1, -1).map(l => l.match(/^<tt>([^<>&]+)<\/tt>$/)[1]);
  assert.strictEqual(rows[0], 'Claude 5h    ▰▰▰▱▱▱▱▱▱▱   31% left');
  assert.deepStrictEqual([rows.length, new Set(rows.map(r => r.length)).size], [4, 1]);
});
