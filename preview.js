'use strict';
const crypto = require('crypto');

// Shows chat notes to change before they are sent. `edited` becomes the text to send, or null when nothing may be sent.
// The note travels in a webview message. Never interpolate transcript or project text into HTML.
function preview(vscode, text, destination) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const panel = vscode.window.createWebviewPanel('quotaboo.preview', 'Review handoff', vscode.ViewColumn.Active,
    { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: true });
  const web = panel.webview;
  const edited = new Promise(resolve => {
    panel.onDidDispose(() => resolve(null));
    web.onDidReceiveMessage(m => {
      if (m === 'ready') web.postMessage({ text, destination });
      else if (m === 'cancel') panel.dispose();
      else if (typeof m?.send === 'string' && m.send.trim() && m.send.length <= 500000) {
        resolve(m.send);
        panel.dispose();
      }
    });
  });
  web.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
body{display:flex;flex-direction:column;height:95vh;gap:12px;max-width:940px;margin:auto;padding:12px 20px}
p,h2{margin:0}textarea{flex:1;resize:none;padding:14px;background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-widget-border);font:var(--vscode-editor-font-size)/1.55 var(--vscode-editor-font-family)}
footer{display:flex;align-items:center;gap:12px;flex-wrap:wrap}output{margin-right:auto}button{font:inherit;border:0;border-radius:4px;padding:7px 13px;color:var(--vscode-button-foreground);background:var(--vscode-button-background)}button:disabled{opacity:.5}
#cancel{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
</style></head><body>
<h2>Review handoff</h2><p id="where"></p><p>Remove private details and any instructions you don’t want to carry over.</p><p id="log" hidden>The other AI can also open the full log named in these notes, where nothing is removed. Delete the “Full log” line to prevent that.</p>
<textarea aria-label="Handoff notes" spellcheck="false" maxlength="500000"></textarea>
<footer><output aria-live="polite"></output><button id="cancel">Cancel</button><button id="send" disabled>Continue</button></footer>
<script nonce="${nonce}">
const api=acquireVsCodeApi(), field=document.querySelector('textarea'), send=document.querySelector('#send');
// Moving the tab loads this page again, so the changes are kept in its state.
field.oninput=()=>{const long=field.value.length>500000;api.setState(field.value);document.querySelector('output').textContent=long?'Too long. Use at most 500,000 characters.':'About '+Math.ceil(field.value.length/4).toLocaleString()+' tokens';send.disabled=long||!field.value.trim()};
addEventListener('message',({data})=>{field.value=api.getState()??data.text;document.querySelector('#where').textContent='These notes will go to '+data.destination+'.';document.querySelector('#log').hidden=!/^- Full log: /m.test(field.value);field.oninput();field.focus()});
document.querySelector('#cancel').onclick=()=>api.postMessage('cancel');
send.onclick=()=>{send.disabled=true;api.postMessage({send:field.value})};
api.postMessage('ready');
</script></body></html>`;
  return { edited, close: () => panel.dispose() };
}
module.exports = { preview };
