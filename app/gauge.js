'use strict';
// The tray's small pictures and its hover text. Plain numbers and text, so the tests need no window.

// How much of the pixel at (x, y) is inside a shape: smooth edges, from how far its middle is from the edge.
const cover = away => Math.min(1, Math.max(0, 0.5 - away));

// A ring that is filled clockwise from the top by what is left, as BGRA with the colours already multiplied by the alpha:
// what nativeImage.createFromBitmap takes. The grey of the rest shows on light and dark menus.
const GREY = 0.6;
function pixels({ left, color }, size) {
  const out = Buffer.alloc(size * size * 4);
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  const [middle, width] = [size / 2, size * 0.2];
  const radius = middle - width / 2 - size / 32;
  const part = left <= 0 ? 0 : left >= 100 ? 1 : Math.min(0.94, Math.max(0.06, left / 100)); // a little, and nearly all, can be seen
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const [dx, dy] = [x + 0.5 - middle, y + 0.5 - middle];
    const far = Math.hypot(dx, dy);
    const ring = cover(Math.abs(far - radius) - width / 2);
    if (!ring) continue;
    const turn = (Math.atan2(dx, -dy) / (2 * Math.PI) + 1) % 1; // 0 at the top, then clockwise
    // The distance to the nearer end of the filled part, along the ring.
    const ends = Math.min(Math.abs(turn - part), turn, 1 - turn) * 2 * Math.PI * far;
    const full = part === 1 ? 1 : part === 0 ? 0 : cover(turn < part ? -ends : ends);
    const alpha = ring * (full + (1 - full) * GREY);
    const mix = c => Math.round(ring * (c * full + 128 * GREY * (1 - full)));
    out.set([mix(b), mix(g), mix(r), Math.round(255 * alpha)], (y * size + x) * 4);
  }
  return out;
}
// Both signs are equally wide in every font that has them, so bars of the same length line up.
function bar(left, width = 10) {
  const full = left <= 0 ? 0 : left >= 100 ? width : Math.min(width - 1, Math.max(1, Math.round(left * width / 100)));
  return '▰'.repeat(full) + '▱'.repeat(width - full);
}

// updated: the line that says when. Cinnamon reads this text as markup, so its signs are left out of names. It also puts every
// line in the middle, so with markup the lines get columns of a fixed width.
function tooltip(cards, updated, { system = process.platform, markup = false } = {}) {
  const plain = text => String(text || '').replace(/[<>&]/g, '').replace(/\s+/g, ' ').trim();
  const lines = !cards.length ? [updated ? 'No AI to show' : 'Waiting for a reading…'] : cards.flatMap(({ name, limits, out }) => {
    if (!limits.length) return [`${plain(name)}: ${out ? 'signed out' : 'no reading'}`];
    if (system === 'win32') return [`${plain(name)} ${limits.map(l => `${plain(l.short)} ${l.left}%`).join(', ')}`];
    return limits.map(l => `${bar(l.left)}  ${String(l.left).padStart(3, '\u2007')}% left  ${plain(name)} ${plain(l.short)}`); // that space is as wide as a digit
  });
  if (markup && cards.length) {
    const rows = cards.flatMap(({ name, limits, out }) => (limits.length ? limits.map(l => [`${plain(name)} ${plain(l.short)}`, bar(l.left), `${String(l.left).padStart(3)}% left`]) : [[plain(name), (out ? 'signed out' : 'no reading').padEnd(10), ' '.repeat(9)]]));
    const wide = Math.max(...rows.map(r => r[0].length));
    return ['<b>QuotaBoo</b>', ...rows.map(([name, ...rest]) => `<tt>${[name.padEnd(wide), ...rest].join('  ')}</tt>`), plain(updated)].join('\n');
  }
  const all = [system === 'win32' && cards.length ? 'Quota left' : 'QuotaBoo', ...lines, ...(updated ? [plain(updated)] : [])];
  if (system !== 'win32') return all.join('\n');
  let text = ''; // Windows cuts a longer one off, so only whole lines that fit
  for (const line of all) if (text.length + line.length < 120) text += (text && '\n') + line;
  return text;
}

module.exports = { pixels, bar, tooltip };
