'use strict';
// Which AI to use now, and whether what is left is likely enough for the next hours. Every AI given to planWork() is either
// planned with, waiting for a reset (`resting`), or left out with a reason (`unknown`). None goes missing without a word.
const STEP = 5; // minutes
const WORTH_IT = 15; // minutes; with less than this left, changing to an AI costs more than it brings
const DAY = 24 * 60; // minutes; nobody plans further ahead than this

// Plays the time through in small steps, with one AI at a time. It stays with an AI for as long as that lasts, and then
// takes the one with the earliest reset, so that less is lost there. Blocks without an id are waits for a reset.
function playThrough(choices, minutes, now, better = () => 0) {
  const list = choices.map(c => ({ ...c, windows: c.windows.map(w => ({ ...w })) }));
  const blocks = [];
  for (let from = 0; from < minutes; from += STEP) {
    const time = now + from * 60e3;
    // A limit that has reset is full again, and starts to run when it is next used.
    for (const c of list) for (const w of c.windows) if (w.at <= time) Object.assign(w, { left: w.full, at: Infinity });
    const last = blocks.at(-1);
    const lasts = (c, least) => c.windows.every(w => w.left >= least - 1e-6);
    const pick = list.find(c => last && c.id === last.id && lasts(c, STEP))
      || list.filter(c => lasts(c, WORTH_IT)).sort((a, b) => firstReset(a) - firstReset(b) || better(a, b))[0];
    for (const w of pick ? pick.windows : []) {
      if (w.at === Infinity && w.minutes) w.at = time + w.minutes * 60e3;
      w.left -= STEP;
    }
    const id = pick ? pick.id : null;
    if (last && last.id === id) last.minutes += STEP; else blocks.push({ id, minutes: STEP, at: time });
  }
  if (blocks.at(-1)?.id === null) blocks.pop();
  return blocks;
}
const firstReset = c => Math.min(...c.windows.map(w => w.at));

// tools: [id, tool] pairs. used: when each AI was last used, id -> time.
function planWork(tools, settings, task, hours, used = {}, now = Date.now()) {
  const load = { quick: 0.5, normal: 1, heavy: 2 }[task] || 1;
  const choices = [];
  const resting = [];
  const unknown = [];
  const calendar = [];
  // Of an AI with several accounts, only the one you used last. Accounts keep things apart; they aren't a way around a limit.
  const aside = [];
  const inUse = (id, t) => !tools.some(([k, o], i) => t.ai && o.ai === t.ai && k !== id && ((used[k] || 0) - (used[id] || 0) || tools.findIndex(([x]) => x === id) - i) > 0);
  for (const [id, t] of tools) {
    const ended = l => Boolean(l.expired || (l.resetsAt && l.resetsAt <= now));
    for (const l of t.limits) if (l.resetsAt && !l.idle && !ended(l)) calendar.push({ id, at: l.resetsAt, name: l.name || l.label, left: Math.max(0, 100 - l.percent) });
    const skip = why => unknown.push({ id, name: t.name, why });
    if (!inUse(id, t)) { aside.push({ id, name: t.name }); continue; }
    if (t.service?.down) { skip('service is down'); continue; }
    // A reading counts for an hour. An older one still holds if the AI wasn't used since and no limit has reset: Grok, for
    // example, only reports its limit when it is used. A reply and its reading can be a moment apart. After a failed check
    // something may be wrong, so then an old reading doesn't hold.
    const main = t.limits.filter(l => l.short);
    const read = Date.parse(t.limitsAt);
    const holds = now - read < 3600e3 || (!t.limitsError && (used[id] || 0) <= read + 60e3 && !main.some(ended));
    if (!main.length || !holds) { skip('no current reading'); continue; }
    const reserve = settings['reserve' + (t.own || t.name)] || 0;
    const windows = main.map(l => {
      const room = ended(l) ? 100 : Math.max(0, 100 - (l.exact ?? l.percent));
      const pace = (l.perPercent ?? (room && l.lasts ? l.lasts.hours / room : 0)) * 60 / load; // minutes of work in 1%
      return { room, pace, left: Math.max(0, room - reserve) * pace, full: (100 - reserve) * pace, minutes: l.minutes, at: l.idle || ended(l) ? Infinity : l.resetsAt || Infinity };
    });
    // One limit without a known pace could be the first to run out, so then there is no estimate.
    const known = windows.every(w => w.pace);
    const empty = windows.filter(w => w.room <= reserve || (w.pace && w.left < WORTH_IT));
    if (empty.length) resting.push({ id, name: t.name, at: Math.max(...empty.map(w => w.at)), why: empty.some(w => !w.room) ? 'used up' : empty.some(w => w.room <= reserve) ? `at your ${reserve}% reserve` : `under ${WORTH_IT} min left`, known });
    else if (!known) skip('no estimate yet');
    if (known) choices.push({ id, free: Boolean(t.free), reserve, windows });
  }
  // Without a break, resets on the way included. A short job can use a free plan or time that is about to be lost.
  for (const c of choices) { const [first] = playThrough([c], DAY, now); c.minutes = first && first.at === now && first.id ? first.minutes : 0; }
  const longest = (a, b) => b.minutes - a.minutes || firstReset(a) - firstReset(b);
  const better = task === 'quick' ? (a, b) => Number(b.free) - Number(a.free) || firstReset(a) - firstReset(b) || longest(a, b) : longest;
  const best = choices.filter(c => c.minutes).sort(better)[0];
  const blocks = playThrough(choices, hours * 60, now, better);
  return { best, blocks, covered: blocks.reduce((sum, b) => sum + (b.id ? b.minutes : 0), 0), resting, unknown, aside, calendar: calendar.sort((a, b) => a.at - b.at) };
}
if (typeof module !== 'undefined') module.exports = { planWork };
