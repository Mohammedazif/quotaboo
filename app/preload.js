'use strict';
// Runs beside each page of the app, in a world the page can't reach. It gives the page the two things it knows from VS Code
// (messages and a memory), VS Code's names for colours, and in the main window the questions that extension.js asks.
const { contextBridge, ipcRenderer } = require('electron');

const { type, main, asks } = JSON.parse(decodeURIComponent((process.argv.find(a => a.startsWith('--quotaboo-page=')) || '').slice(16) || '%7B%7D'));

let state;
if (main) try { state = JSON.parse(localStorage.getItem(type)) ?? undefined; } catch { /* nothing kept */ }
contextBridge.exposeInMainWorld('acquireVsCodeApi', () => ({
  postMessage: m => ipcRenderer.send('page', m),
  getState: () => state,
  setState: s => { state = s; if (main) try { localStorage.setItem(type, JSON.stringify(s)); } catch { /* kept until the window closes */ } return s; },
}));
ipcRenderer.on('page', (e, m) => window.postMessage(m, location.origin));

const sheet = text => { const s = new CSSStyleSheet(); s.replaceSync(text); return s; };
const COLORS = `
:root { color-scheme:light dark; --vscode-font-size:14px; --vscode-font-family:system-ui,"Segoe UI",Ubuntu,Cantarell,sans-serif; --vscode-editor-font-size:13px; --vscode-editor-font-family:ui-monospace,Consolas,"Ubuntu Mono",monospace;
  --vscode-editor-background:#fff; --vscode-foreground:#2b2b2b; --vscode-descriptionForeground:#616161; --vscode-widget-border:#d8d8d8; --vscode-focusBorder:#0067c0; --vscode-textLink-foreground:#005fb8;
  --vscode-toolbar-hoverBackground:rgba(120,120,120,.16); --vscode-button-background:#005fb8; --vscode-button-foreground:#fff; --vscode-button-secondaryBackground:#e5e5e5; --vscode-button-secondaryForeground:#2b2b2b;
  --vscode-input-background:#fff; --vscode-input-foreground:#2b2b2b; --vscode-input-border:#c4c4c4; --vscode-dropdown-background:#fff; --vscode-dropdown-foreground:#2b2b2b; --vscode-editorWarning-foreground:#a86500; --vscode-errorForeground:#b3261e;
  --vscode-editorHoverWidget-background:#f8f8f8; --vscode-editorHoverWidget-border:#c8c8c8; --vscode-contrastBorder:#2b2b2b; }
@media (prefers-color-scheme:dark) { :root {
  --vscode-editor-background:#1f1f1f; --vscode-foreground:#d0d0d0; --vscode-descriptionForeground:#a0a0a0; --vscode-widget-border:#3a3a3a; --vscode-focusBorder:#3794ff; --vscode-textLink-foreground:#4daafc;
  --vscode-toolbar-hoverBackground:rgba(110,118,129,.24); --vscode-button-background:#0078d4; --vscode-button-foreground:#fff; --vscode-button-secondaryBackground:#3a3a3a; --vscode-button-secondaryForeground:#e0e0e0;
  --vscode-input-background:#313131; --vscode-input-foreground:#d0d0d0; --vscode-input-border:#4a4a4a; --vscode-dropdown-background:#313131; --vscode-dropdown-foreground:#d0d0d0; --vscode-editorWarning-foreground:#e2b340; --vscode-errorForeground:#f88070;
  --vscode-editorHoverWidget-background:#282828; --vscode-editorHoverWidget-border:#4a4a4a; --vscode-contrastBorder:#d0d0d0; } }
html { background:var(--vscode-editor-background); } body { color:var(--vscode-foreground); font:var(--vscode-font-size)/1.45 var(--vscode-font-family); }`;
document.adoptedStyleSheets = [sheet(COLORS)]; // the pages' own rules forbid other styles, but not these

const LOOK = `
:host { all:initial; } * { box-sizing:border-box; } [hidden] { display:none !important; }
.box,.toast { color:var(--vscode-foreground); font:var(--vscode-font-size)/1.45 var(--vscode-font-family); background:var(--vscode-editorHoverWidget-background); border:1px solid var(--vscode-editorHoverWidget-border); border-radius:8px; }
.box { width:min(620px,92vw); max-height:84vh; padding:18px 20px; flex-direction:column; gap:12px; box-shadow:0 12px 40px rgba(0,0,0,.35); } .box[open] { display:flex; } .box::backdrop { background:rgba(0,0,0,.4); }
h2,p { margin:0; } h2 { font-size:1.08em; font-weight:600; overflow-wrap:anywhere; } p { white-space:pre-wrap; overflow-wrap:anywhere; } .detail { color:var(--vscode-descriptionForeground); overflow:auto; }
.problem { color:var(--vscode-errorForeground); min-height:1.45em; }
input:not([type=checkbox]) { width:100%; font:inherit; padding:7px 9px; color:var(--vscode-input-foreground); background:var(--vscode-input-background); border:1px solid var(--vscode-input-border); border-radius:4px; }
.rows { overflow:auto; display:grid; gap:2px; min-height:40px; } .row { display:flex; gap:10px; align-items:flex-start; width:100%; padding:7px 9px; border:0; border-radius:5px; background:none; color:inherit; font:inherit; text-align:left; cursor:pointer; }
.row:hover,.row:focus-visible,.row:focus-within { background:var(--vscode-toolbar-hoverBackground); } .row input { margin-top:4px; } .row span { min-width:0; overflow-wrap:anywhere; } .row small { color:var(--vscode-descriptionForeground); font-size:.92em; } .row .more { display:block; }
.line { padding:9px 9px 2px; color:var(--vscode-descriptionForeground); font-size:.92em; font-weight:600; }
footer { display:flex; justify-content:flex-end; gap:8px; flex-wrap:wrap; } footer .side { margin-right:auto; }
button.act { font:inherit; padding:6px 13px; border:0; border-radius:4px; cursor:pointer; color:var(--vscode-button-secondaryForeground); background:var(--vscode-button-secondaryBackground); } button.first { color:var(--vscode-button-foreground); background:var(--vscode-button-background); } button.act:disabled { opacity:.5; cursor:default; }
:focus-visible { outline:2px solid var(--vscode-focusBorder); outline-offset:1px; }
.toasts { position:fixed; right:16px; bottom:16px; z-index:2147483647; display:grid; gap:8px; width:min(400px,calc(100vw - 32px)); } .toast { padding:11px 12px; display:grid; gap:9px; box-shadow:0 6px 22px rgba(0,0,0,.28); border-left:4px solid var(--vscode-button-background); }
.toast.warning { border-left-color:#d99a00; } .toast.error { border-left-color:#d13438; } .toast .top { display:flex; gap:8px; align-items:flex-start; } .toast p { flex:1; } .close { font:inherit; line-height:1; padding:3px 6px; border:0; border-radius:4px; background:none; color:inherit; cursor:pointer; } .close:hover { background:var(--vscode-toolbar-hoverBackground); }
.busy::before { content:""; display:inline-block; width:12px; height:12px; margin-right:8px; vertical-align:-1px; border:2px solid var(--vscode-descriptionForeground); border-top-color:transparent; border-radius:50%; animation:turn 1s linear infinite; } @keyframes turn { to { transform:rotate(1turn); } } @media (prefers-reduced-motion:reduce) { .busy::before { animation:none; } }`;

// Names of chats and folders are only ever set as text here, never as HTML.
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children.filter(c => c !== null && c !== undefined && c !== '')); return e; };
const shown = new Map(); // id -> what takes a question away or changes it
let root, toasts;

const answer = (id, event, value) => ipcRenderer.invoke('answer', { id, event, value });
const act = (text, onclick, more = '') => el('button', { type: 'button', className: `act ${more}`, textContent: text, onclick });

function dialog(id, title, parts, foot) {
  const box = el('dialog', { className: 'box', ariaLabel: title || 'QuotaBoo' }, title ? el('h2', { textContent: title }) : '', ...parts, el('footer', {}, ...foot));
  box.setAttribute('closedby', 'none'); // one Escape would close every question that no click has opened, so see below
  box.hide = () => answer(id, 'hide');
  root.append(box);
  box.showModal();
  return () => { box.close(); box.remove(); };
}

const KINDS = {
  message(id, q) {
    if (q.modal) {
      const close = dialog(id, q.text, q.detail ? [el('p', { className: 'detail', textContent: q.detail })] : [],
        [act(q.buttons.length ? 'Cancel' : 'OK', () => answer(id, 'hide')), ...q.buttons.map((b, i) => act(b, () => answer(id, 'accept', b), i ? '' : 'first'))]);
      return { close };
    }
    const box = el('div', { className: `toast ${q.level}`, role: q.level === 'info' ? 'status' : 'alert' },
      el('div', { className: 'top' }, el('p', { textContent: q.text }), el('button', { type: 'button', className: 'close', textContent: '✕', ariaLabel: 'Close', onclick: () => answer(id, 'hide') })),
      q.buttons.length ? el('footer', {}, ...q.buttons.map((b, i) => act(b, () => answer(id, 'accept', b), i ? '' : 'first'))) : '');
    toasts.append(box);
    // It goes by itself, but only after you could see it.
    let timer = 0;
    const count = () => { clearTimeout(timer); if (!q.buttons.length && document.visibilityState === 'visible') timer = setTimeout(() => answer(id, 'hide'), q.level === 'info' ? 8000 : 20000); };
    document.addEventListener('visibilitychange', count);
    count();
    return { close() { document.removeEventListener('visibilitychange', count); clearTimeout(timer); box.remove(); } };
  },
  progress(id, q) {
    const box = el('div', { className: 'toast', role: 'status' }, el('p', { className: 'busy', textContent: q.text }));
    toasts.append(box);
    return { close: () => box.remove() };
  },
  input(id, q) {
    const field = el('input', { type: q.password ? 'password' : 'text', value: q.value ?? '', placeholder: q.hint || '', spellcheck: false, autocomplete: 'off', ariaLabel: q.text || q.title || 'Answer' });
    const problem = el('p', { className: 'problem', ariaLive: 'polite' });
    const ok = async () => { const p = await answer(id, 'accept', field.value); if (p) problem.textContent = p; };
    let turn = 0;
    field.oninput = async () => { const mine = ++turn; const p = await answer(id, 'check', field.value); if (mine === turn) problem.textContent = p || ''; };
    field.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); ok(); } };
    const close = dialog(id, q.title, [q.text ? el('p', { textContent: q.text }) : '', field, problem], [act('Cancel', () => answer(id, 'hide')), act('OK', ok, 'first')]);
    field.select();
    return { close };
  },
  pick(id, q) {
    const rows = el('div', { className: 'rows' });
    const filter = el('input', { type: 'text', placeholder: q.hint || 'Type to filter', ariaLabel: 'Filter', spellcheck: false });
    const none = el('p', { className: 'detail', textContent: 'Nothing found.', hidden: true });
    const picked = new Set();
    const chosen = () => [...picked].sort((a, b) => a - b);
    const ok = act('OK', () => answer(id, 'accept', chosen()), 'first');
    const all = act('Select all', () => { const on = [...rows.querySelectorAll('label:not([hidden]) input')]; const to = on.some(b => !b.checked); for (const b of on) if (b.checked !== to) b.click(); }, 'side');
    const count = () => { ok.textContent = picked.size ? `OK (${picked.size})` : 'OK'; };
    const look = () => {
      const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
      for (const r of rows.children) r.hidden = r.className === 'line' ? words.length > 0 : !words.every(w => r.dataset.text.includes(w));
      none.hidden = [...rows.children].some(r => !r.hidden);
    };
    function fill(items) {
      picked.clear();
      rows.replaceChildren(...items.map(x => {
        if (x.line) return el('div', { className: 'line', textContent: x.label });
        const text = el('span', {}, x.label, x.description ? el('small', { textContent: `  ${x.description}` }) : '', x.detail ? el('small', { className: 'more', textContent: x.detail }) : '');
        let r;
        if (q.many) {
          const box = el('input', { type: 'checkbox', checked: x.picked, onchange: () => { if (box.checked) picked.add(x.i); else picked.delete(x.i); count(); } });
          if (x.picked) picked.add(x.i);
          r = el('label', { className: 'row' }, box, text);
        } else r = el('button', { type: 'button', className: 'row', onclick: () => answer(id, 'accept', [x.i]) }, text);
        r.dataset.text = `${x.label} ${x.description || ''} ${x.detail || ''}`.toLowerCase();
        return r;
      }));
      count();
      look();
    }
    fill(q.items);
    filter.oninput = look;
    const close = dialog(id, q.title, [q.items.length > 6 || q.keep ? filter : '', rows, none],
      [...(q.many ? [all] : []), ...(q.buttons || []).map(b => act(b, () => answer(id, 'button', chosen()))), act('Cancel', () => answer(id, 'hide')), ...(q.many ? [ok] : [])]);
    const targets = () => [...rows.querySelectorAll('.row:not([hidden])')].map(r => (r.tagName === 'LABEL' ? r.firstChild : r));
    const box = rows.closest('dialog');
    box.addEventListener('keydown', e => {
      const list = targets();
      const at = list.indexOf(root.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); (list[at + 1] || list[0])?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); (list[at - 1] || list[list.length - 1])?.focus(); }
      else if (e.key === 'Enter' && (root.activeElement === filter || root.activeElement?.type === 'checkbox')) { e.preventDefault(); if (q.many) ok.click(); else list[0]?.click(); }
    });
    (filter.isConnected ? filter : targets()[0])?.focus();
    return { close, update: now => fill(now.items) };
  },
};

if (asks) {
  ipcRenderer.on('ask', (e, { id, ...q }) => { if (!shown.has(id)) shown.set(id, KINDS[q.kind](id, q)); });
  ipcRenderer.on('update', (e, { id, ...q }) => shown.get(id)?.update?.(q));
  ipcRenderer.on('end', (e, id) => { shown.get(id)?.close(); shown.delete(id); });
  addEventListener('keydown', e => {
    const top = e.key === 'Escape' && !e.isComposing && root && [...root.querySelectorAll('dialog[open]')].pop();
    if (!top) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) top.hide();
  }, true);
}
addEventListener('DOMContentLoaded', () => {
  const dark = matchMedia('(prefers-color-scheme:dark)');
  const theme = () => { document.body.classList.toggle('vscode-dark', dark.matches); document.body.classList.toggle('vscode-light', !dark.matches); };
  dark.addEventListener('change', theme);
  theme();
  if (!asks) return;
  const holder = el('div', { id: 'quotaboo-dialogs' });
  root = holder.attachShadow({ mode: 'closed' });
  root.adoptedStyleSheets = [sheet(LOOK)];
  toasts = el('div', { className: 'toasts' });
  root.append(toasts);
  document.documentElement.append(holder);
  globalThis.dialogs = root; // for the start test, which looks from this world
  ipcRenderer.send('dialogs-ready');
});
