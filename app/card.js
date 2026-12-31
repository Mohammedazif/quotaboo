'use strict';
// The page with what is left of each limit: it opens at the tray icon, and the small monitor shows it too. It gets
// { cards, updated, stale, privacy }: the cards of desktop.js, and a line for below them. Without cards that line is all there is.

// The heights are fixed, so the window has its size before the page is there. body has its class in the rules, because
// preload.js has a font for every page.
const EDGE = 13; // the border and the space inside it
const LINE = 18;
const SPACE = { popup: { top: 0, limit: 8, card: 14, below: 12 }, monitor: { top: 2, limit: 4, card: 9, below: 8 } };
const BAR = { popup: 7, monitor: 5 };
const RESET = 16; // the line with the time, which the monitor has beside the name
const BUTTONS = 40;

function height({ cards }, { popup } = {}) {
  const kind = popup ? 'popup' : 'monitor';
  const space = SPACE[kind];
  const limit = space.limit + LINE + 4 + BAR[kind] + (popup ? 2 + RESET : 0);
  const all = cards.reduce((sum, c) => sum + LINE + (c.limits.length * limit || space.limit + LINE), 0) + Math.max(0, cards.length - 1) * space.card;
  return 2 * EDGE + space.top + all + (cards.length ? space.below : 0) + LINE + (popup ? BUTTONS : 0);
}

function html(origin, { popup } = {}) {
  const kind = popup ? 'popup' : 'monitor';
  const space = SPACE[kind];
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src ${origin}"><title>QuotaBoo</title>
<style>html,body{height:100%}body.${kind}{display:flex;flex-direction:column;margin:0;padding:${EDGE - 1}px;box-sizing:border-box;overflow:hidden;user-select:none;border:1px solid var(--vscode-widget-border);font-size:13px;line-height:${LINE}px;font-variant-numeric:tabular-nums}
main{flex:1;min-height:0;overflow:auto;padding-top:${space.top}px}section+section{margin-top:${space.card}px}h2{display:flex;align-items:center;gap:8px;margin:0;font-size:13px;line-height:${LINE}px;font-weight:600}h2 span:last-child{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.mark{width:10px;height:10px;border-radius:3px}
.limit{margin-top:${space.limit}px}.row{display:flex;align-items:baseline;gap:8px;height:${LINE}px;white-space:nowrap}.row>:first-child{flex:1}.row>*{line-height:${LINE}px;overflow:hidden;text-overflow:ellipsis}.row b{flex:none}
.bar{height:${BAR[kind]}px;margin-top:4px;border-radius:4px;overflow:hidden;background:rgba(128,128,128,.3);forced-color-adjust:none}.bar div{height:100%;border-radius:4px}
.quiet,#updated{color:var(--vscode-descriptionForeground);font-size:12px}.reset{height:${RESET}px;margin-top:2px;line-height:${RESET}px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#updated{height:${LINE}px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}main:not(:empty)+#updated{margin-top:${space.below}px}main:empty{flex:none}#updated.stale{color:var(--vscode-editorWarning-foreground)}
button{font:inherit;border:0;border-radius:4px;cursor:pointer}button:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:1px}
footer{display:flex;gap:6px;height:28px;margin-top:${BUTTONS - 28}px}footer button{padding:0 11px;color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}footer #open{flex:1;color:var(--vscode-button-foreground);background:var(--vscode-button-background)}
footer [aria-pressed=true]{box-shadow:inset 0 0 0 2px var(--vscode-focusBorder)}
body.monitor{-webkit-app-region:drag}#close{position:fixed;top:7px;right:7px;z-index:1;-webkit-app-region:no-drag;padding:2px 7px;color:inherit;background:none}#close:hover{background:var(--vscode-toolbar-hoverBackground)}</style></head>
<body class="${kind}"><main></main><div id="updated" role="status"></div>${popup
    ? '<footer><button id="open">Open QuotaBoo</button><button id="refresh">Refresh</button><button id="privacy" aria-pressed="false">Privacy</button></footer>'
    : ''}<button id="close" aria-label="Close">✕</button><script src="${origin}/card.js"></script></body></html>`;
}

// Runs in the page. Names are only ever set as text.
function page() {
  const api = acquireVsCodeApi();
  const popup = document.body.classList.contains('popup');
  const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
  function limit(name, l) {
    const fill = el('div');
    fill.style.width = `${l.left}%`;
    fill.style.background = l.color;
    const bar = el('div', { className: 'bar' }, fill);
    const about = { role: 'meter', 'aria-label': `${name}, ${l.label}`, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': l.left, 'aria-valuetext': [`${l.left}% left`, l.reset].filter(Boolean).join(', ') };
    for (const [k, v] of Object.entries(about)) bar.setAttribute(k, v);
    const left = el('b', { textContent: `${l.level === 'urgent' ? 'Critical · ' : l.level ? 'Low · ' : ''}${l.left}% left` });
    if (popup) return el('div', { className: 'limit' }, el('div', { className: 'row' }, el('span', { textContent: l.label }), left), bar, el('div', { className: 'reset quiet', textContent: l.reset }));
    return el('div', { className: 'limit' }, el('div', { className: 'row' }, el('span', { textContent: l.short }), el('span', { className: 'quiet', textContent: l.reset.replace(/^Resets /, '') }), left), bar);
  }
  let last = '';
  addEventListener('message', ({ data }) => {
    if (JSON.stringify(data) === last) return; // it comes every few seconds, and a screen reader would begin again
    last = JSON.stringify(data);
    document.querySelector('main').replaceChildren(...data.cards.map(c => {
      const mark = el('span', { className: 'mark' });
      mark.style.background = c.color;
      return el('section', {}, el('h2', {}, mark, el('span', { textContent: c.name })), ...(c.limits.length ? c.limits.map(l => limit(c.name, l)) : [el('div', { className: 'limit quiet', textContent: c.out ? 'Signed out' : 'No reading' })]));
    }));
    const updated = document.querySelector('#updated');
    updated.textContent = data.updated;
    updated.className = data.stale ? 'stale' : '';
    document.querySelector('#privacy')?.setAttribute('aria-pressed', Boolean(data.privacy));
  });
  for (const b of document.querySelectorAll('button')) b.onclick = () => api.postMessage(b.id);
  if (popup) addEventListener('keydown', e => { if (e.key === 'Escape') api.postMessage('close'); });
  api.postMessage('ready');
}
const SCRIPT = `(${page})()`;

module.exports = { html, SCRIPT, height };
