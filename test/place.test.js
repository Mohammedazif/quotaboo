'use strict';
// Where the popup opens for a click on the tray icon.
const { SOURCE } = require('./helpers.js');
const { test } = require('node:test');
const assert = require('node:assert');
const place = require(`${SOURCE}/app/place.js`);
const size = { width: 300, height: 220 };
const D = (b, a) => ({ bounds: { x: b[0], y: b[1], width: b[2], height: b[3] }, workArea: { x: a[0], y: a[1], width: a[2], height: a[3] } });
const at = (x, y, d, s = size) => { const r = place({ point: { x, y }, size: s, display: d }); return [r.x, r.y]; };
test('popup: against the panel, on each side', () => {
  const b = [0, 0, 1728, 1080];
  assert.deepStrictEqual(at(1500, 1060, D(b, [0, 0, 1728, 1040])), [1350, 812]);  // bottom
  assert.deepStrictEqual(at(1500, 10, D(b, [0, 40, 1728, 1040])), [1350, 48]);     // top
  assert.deepStrictEqual(at(10, 900, D(b, [40, 0, 1688, 1080])), [48, 790]);       // left
  assert.deepStrictEqual(at(1720, 900, D(b, [0, 0, 1688, 1080])), [1380, 790]);    // right
});
test('popup: never beyond the edges', () => {
  const d = D([0, 0, 1728, 1080], [0, 0, 1728, 1040]);
  assert.deepStrictEqual(at(1725, 1079, d), [1420, 812]); assert.deepStrictEqual(at(3, 1079, d), [8, 812]);
  assert.deepStrictEqual(at(10, 1075, D([0, 0, 1728, 1080], [40, 0, 1688, 1080])), [48, 852]);
});
test('popup: other screens: at the left with negative places, above, and a smaller one', () => {
  assert.deepStrictEqual(at(-200, 1070, D([-1920, 0, 1920, 1080], [-1920, 0, 1920, 1040])), [-350, 812]);
  assert.deepStrictEqual(at(900, -10, D([0, -1080, 1920, 1080], [0, -1080, 1920, 1040])), [750, -268]);
  assert.deepStrictEqual(at(1928, 700, D([1920, 200, 1280, 720], [1960, 200, 1240, 720])), [1968, 590]);
});
test('popup: a panel that hides itself, two panels, and a popup higher than the screen', () => {
  assert.deepStrictEqual(at(1500, 1060, D([0, 0, 1728, 1080], [0, 0, 1728, 1080])), [1350, 812]);
  const second = D([1728, 0, 1920, 1080], [1728, 0, 1920, 1080]); // a second screen: bottom, top, left, right
  assert.deepStrictEqual([at(3000, 1060, second), at(3000, 20, second), at(1748, 500, second), at(3628, 500, second)], [[2850, 812], [2850, 48], [1776, 390], [3300, 390]]);
  assert.deepStrictEqual(at(1500, 10, D([0, 0, 1728, 1080], [0, 30, 1728, 1010])), [1350, 38]);
  assert.deepStrictEqual(at(1500, 1060, D([0, 0, 1728, 1080], [0, 0, 1728, 1040]), { width: 300, height: 2000 }), [1350, 8]);
});
