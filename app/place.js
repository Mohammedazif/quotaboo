'use strict';
// Where a popup goes for a click at `point`: against the panel that was clicked, on that screen, and never beyond its edges.
// All in Electron's own points (DIP), so scaling needs nothing extra. `display` is screen.getDisplayNearestPoint(point).
function place({ point, size, display, gap = 8 }) {
  const { bounds: b, workArea: a } = display;
  const fit = (v, from, room, need) => Math.round(Math.max(from, Math.min(v, from + room - need)));
  // The panel is where the click is outside the work area. Electron knows no work area for a second screen on X11, and a panel
  // that hides itself takes no room: then the nearest edge counts, and the popup keeps clear of the icon.
  const beyond = { bottom: point.y - (a.y + a.height) + 1, top: a.y - point.y, right: point.x - (a.x + a.width) + 1, left: a.x - point.x };
  const near = { bottom: b.y + b.height - point.y, top: point.y - b.y, right: b.x + b.width - point.x, left: point.x - b.x };
  let side = Object.keys(beyond).filter(k => beyond[k] > 0).sort((x, y) => beyond[y] - beyond[x])[0];
  const clear = side ? null : 28;
  if (!side) side = Object.keys(near).sort((x, y) => near[x] - near[y])[0];
  const across = side === 'bottom' || side === 'top';
  const x = across ? point.x - size.width / 2 : side === 'left' ? (clear ? point.x + clear : a.x + gap) : (clear ? point.x - clear : a.x + a.width - gap) - size.width;
  const y = !across ? point.y - size.height / 2 : side === 'top' ? (clear ? point.y + clear : a.y + gap) : (clear ? point.y - clear : a.y + a.height - gap) - size.height;
  return { x: fit(x, a.x + gap, a.width - 2 * gap, size.width), y: fit(y, a.y + gap, a.height - 2 * gap, size.height), width: size.width, height: size.height };
}
module.exports = place;
