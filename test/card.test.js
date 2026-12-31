'use strict';
// The page at the app's tray icon and in its small monitor, without Electron: its script runs with a small stand-in for a document.
const { test } = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const { html, SCRIPT, height } = require('../app/card.js');
const { cards } = require('../desktop.js');

const reading = { settings: {}, tools: {
  claude: { name: 'Claude', installed: true, limits: [{ short: '5h', label: 'Session (5h)', percent: 69, resetLabel: '25 Dec, 1 pm' }, { short: 'wk', label: '<b>Week</b>', percent: 85, level: 'high', resetLabel: '29 Dec, 2 am' }] },
  grok: { name: 'Grok', installed: true, limits: [] } } };
const state = { cards: cards(reading), updated: 'Updated 25 Dec, 11:53 am', stale: false, privacy: true };

// Only what the page uses. Setting HTML isn't there, so it would fail.
function start(kind, ids) {
  const node = (tag, more) => ({ tag, children: [], style: {}, at: {}, append(...c) { this.children.push(...c); }, replaceChildren(...c) { this.children = c; this.changed = (this.changed || 0) + 1; }, setAttribute(k, v) { this.at[k] = String(v); }, ...more });
  const main = node('main'), updated = node('div'), buttons = ids.map(id => node('button', { id })), on = {}, posts = [];
  const find = { main, '#updated': updated, '#privacy': buttons.find(b => b.id === 'privacy') };
  vm.runInNewContext(SCRIPT, { document: { body: { classList: { contains: c => c === kind } }, createElement: node, querySelector: q => find[q] || null, querySelectorAll: () => buttons },
    acquireVsCodeApi: () => ({ postMessage: m => posts.push(m) }), addEventListener: (type, f) => { on[type] = f; } });
  const text = n => [n.textContent, ...n.children.map(text)].filter(Boolean).join('|');
  const meters = n => (n.at.role === 'meter' ? [n] : n.children.flatMap(meters));
  return { main, updated, buttons, on, posts, text: () => text(main), meters: () => meters(main), send: data => on.message({ data }) };
}

test('card: the popup shows what is left of each limit, with its time and a warning', () => {
  const p = start('popup', ['open', 'refresh', 'privacy']);
  p.send(state);
  assert.strictEqual(p.text(), 'Claude|Session (5h)|31% left|Resets 25 Dec, 1 pm|<b>Week</b>|Low · 15% left|Resets 29 Dec, 2 am|Grok|No reading');
  assert.deepStrictEqual(p.meters().map(m => [m.at['aria-label'], m.at['aria-valuenow'], m.at['aria-valuetext'], m.children[0].style.width, m.children[0].style.background]),
    [['Claude, Session (5h)', '31', '31% left, Resets 25 Dec, 1 pm', '31%', '#e76624'], ['Claude, <b>Week</b>', '15', '15% left, Resets 29 Dec, 2 am', '15%', '#fbb315']]);
  assert.deepStrictEqual([p.updated.textContent, p.updated.className, p.buttons[2].at['aria-pressed']], ['Updated 25 Dec, 11:53 am', '', 'true']);
  p.send({ ...state });
  assert.strictEqual(p.main.changed, 1, 'the same state is not drawn again');
  p.send({ cards: [], updated: 'Waiting for a reading…', stale: true, privacy: false });
  assert.deepStrictEqual([p.text(), p.updated.className, p.buttons[2].at['aria-pressed']], ['', 'stale', 'false']);
});

test('card: buttons and Escape reach the app, and the monitor has only its close button', () => {
  const p = start('popup', ['open', 'refresh', 'privacy']);
  for (const b of p.buttons) b.onclick();
  for (const key of ['a', 'Escape']) p.on.keydown({ key });
  assert.deepStrictEqual(p.posts, ['ready', 'open', 'refresh', 'privacy', 'close']);
  const m = start('monitor', ['close']);
  m.send(state);
  m.buttons[0].onclick();
  assert.deepStrictEqual([m.posts, m.on.keydown], [['ready', 'close'], undefined]);
  assert.strictEqual(m.text(), 'Claude|5h|25 Dec, 1 pm|31% left|wk|29 Dec, 2 am|Low · 15% left|Grok|No reading');
});

test('card: only the app\'s own script may run, and each kind has its own buttons', () => {
  for (const popup of [true, false]) {
    const page = html('quotaboo://app', { popup });
    assert.match(page, /default-src 'none'; style-src 'unsafe-inline'; script-src quotaboo:\/\/app"/);
    assert.deepStrictEqual(page.match(/<script[^>]*>/g), ['<script src="quotaboo://app/card.js">']);
    assert.deepStrictEqual([...page.matchAll(/<button id="(\w+)"/g)].map(m => m[1]), popup ? ['open', 'refresh', 'privacy', 'close'] : ['close']);
    assert.strictEqual(/-webkit-app-region:drag/.test(page) && page.includes('<body class="monitor">'), !popup);
  }
});

// Measured in a real window: see the numbers in app/card.js.
test('card: the window is as high as its content', () => {
  const of = n => ({ cards: [state.cards[0], state.cards[1], state.cards[0], state.cards[0]].slice(0, n) });
  assert.deepStrictEqual([0, 1, 4].map(n => height(of(n), { popup: true })), [84, 224, 566]);
  assert.deepStrictEqual([0, 1, 4].map(n => height(of(n), { popup: false })), [46, 134, 361]);
});
