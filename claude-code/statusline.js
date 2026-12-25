#!/usr/bin/env node
'use strict';
// The line under the prompt in Claude Code, and in Grok and Antigravity with their name as argument: that tool's limits, today's
// budget, how long this chat has become, and the limits of the other tools.
const fs = require('fs');
const os = require('os');
const path = require('path');
const DATA = process.env.QUOTABOO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'quotaboo');

const TOOL = ['grok', 'antigravity'].includes(process.argv[2]) ? process.argv[2] : 'claude';
const NAMES = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity' };

const paint = (code, s) => `\x1b[${code}m${s}\x1b[0m`;
const short = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));

function line(d, latest) {
  const settings = (latest && latest.settings) || {};
  const { warnAt = 80, urgentAt = 95, longChatAt = 200 } = settings;
  const level = (p, s) => (p >= urgentAt ? paint('31;1', s) : p >= warnAt ? paint(33, s) : s);
  const parts = [];
  const own = latest && latest.tools[TOOL];
  const saved = short => { const l = own && own.limits.find(x => x.short === short); return l && !(l.resetsAt < Date.now()) ? l.percent : null; };
  const live = d.rate_limits || {};
  const read = (key, s) => (live[key] && typeof live[key].used_percentage === 'number' ? live[key].used_percentage : saved(s));
  const show = (name, limits) => {
    const read = limits.filter(([, p]) => p !== null && p !== undefined);
    if (read.length) parts.push(`${name} ${read.map(([s, p]) => level(p, `${s} ${Math.round(p)}%`)).join(' · ')}`);
  };
  const known = id => { const t = latest && latest.tools[id]; return t && !t.dormant ? t.limits.filter(l => l.short && !(l.resetsAt < Date.now())).map(l => [l.short, l.percent]) : []; };
  if (TOOL === 'grok') show('Grok', known('grok'));
  else if (TOOL === 'antigravity') {
    const q = d.quota || {};
    const live = [['5h', 'gemini-5h'], ['wk', 'gemini-weekly']].filter(([, k]) => q[k] && typeof q[k].remaining_fraction === 'number').map(([s, k]) => [s, 100 - q[k].remaining_fraction * 100]);
    show('Antigravity', live.length ? live : known('antigravity'));
  } else show('Claude', [['5h', read('five_hour', '5h')], ['wk', read('seven_day', 'wk')]]);
  const week = own && own.limits.find(l => l.budget && !(l.resetsAt < Date.now()));
  if (week) parts.push(`today ${week.budget.over ? paint(33, `${week.budget.used}/${week.budget.budget}%`) : `${week.budget.used}/${week.budget.budget}%`}`);
  const c = d.context_window || {};
  const u = c.current_usage;
  const size = TOOL === 'grok' ? c.context_tokens || 0 : u ? (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) : 0;
  if (size) parts.push(size >= longChatAt * 1e3 ? paint(33, `chat ${short(size)}, /compact to shorten`) : `chat ${short(size)}`);
  for (const [id, name] of Object.entries(NAMES)) if (id !== TOOL && settings[`show${name}`] !== false) show(name, known(id));
  return parts.join(paint(90, '  |  '));
}

let input = '';
process.stdin.on('data', c => { input += c; }).on('end', () => {
  let d = {};
  let latest = null;
  try { d = JSON.parse(input); } catch { /* show what is known */ }
  try { latest = JSON.parse(fs.readFileSync(path.join(DATA, 'latest-3.json'), 'utf8')); } catch { /* not collected yet */ }
  try { process.stdout.write(`${line(d, latest) || 'QuotaBoo'}\n`); } catch { process.stdout.write('QuotaBoo\n'); }
});
