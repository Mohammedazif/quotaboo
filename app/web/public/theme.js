'use strict';
// Says light or dark before anything is drawn. The iPhone colours the strip behind the time by what it finds then.
(() => {
  let scheme;
  try { scheme = localStorage.getItem('quotaboo-theme'); } catch { /* Browser storage is optional. */ }
  const dark = scheme === 'Dark' || (scheme !== 'Light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  for (const m of document.querySelectorAll('meta[name=theme-color]')) m.content = dark ? '#1c273f' : '#eef2fd'; // the page that is there first, see .center
})();
