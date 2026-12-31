'use strict';
// An iPhone only reads aloud after it did so once in a tap. And its speech recognition goes deaf after a session was cut off, or
// when two follow each other with nothing said in between (WebKit bug 321436). So the tap that opens this says a silent word,
// sessions end by themselves, and a few words come before the next one.
const onApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
let loosened = !onApple, spokenAt = 0, listenedAt = 0; // when something was last said, and when the last session began
function loosenVoice() {
  if (loosened || !window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
  loosened = true;
  try { speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(' '), { volume: 0 })); } catch { /* it stays silent */ }
}
document.addEventListener('click', e => { if (e.isTrusted && e.target.closest?.('.voice-shortcut, dialog.voice')) loosenVoice(); }, true);

// Keep talking is hidden for now, because an answer often takes minutes. With it on, what you said goes out by itself a few
// seconds after you finished, and it listens again after each answer.
const keepTalking = false;

// Uses the same controls and chat reader as the terminal. Each turn starts with a tap on Send.
// back: what you were waiting for when the phone was locked or lost the connection.
function openVoice({ id, at, program, draft, save, send, back }) {
  dismiss();
  const provider = programProvider(program);
  const linked = () => {
    const matches = data?.sessions.filter(s => s.id && s.terminal === id) || [];
    return matches.length === 1 && matches[0].tool.split('-')[0] === provider ? matches[0] : null;
  };
  const session = linked();
  const target = session && { tool: session.tool, id: session.id };
  const ai = tool(session?.tool || provider);
  const locale = navigator.language || 'en-US';
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const synth = window.speechSynthesis;
  const canSpeak = !!(synth && window.SpeechSynthesisUtterance);
  const canRecord = isSecureContext && data.whisper && navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode;
  const engines = [];
  if (canRecord) engines.push(['computer', 'On the computer']);
  if (isSecureContext && Recognition) engines.push(['browser', 'In the browser']);
  const engine = named(el('select', '', ...engines.map(([value, name]) => Object.assign(el('option', '', name), { value }))), 'Speech recognition');
  const choice = el('label', '', label('Speech to text', ''), engine);
  choice.hidden = engines.length < 2;
  const hasMic = engines.length > 0;
  const heading = div('detail-title', el('h2', 'cut', ai + ' · ' + (nameOf(at) || data.host)), el('small', 'cut', session?.name || 'Shared terminal'));
  const close = iconButton('close', 'Close voice chat', dismiss);
  const figure = div('voice-figure');
  const waveform = div('waveform', ...Array.from({ length: 9 }, () => el('i')));
  waveform.setAttribute('aria-hidden', 'true');
  const status = el('h2');
  status.setAttribute('role', 'status');
  const hint = text('');
  const talk = div('voice-talk'); // the messages of this chat, the newest at the end
  let browsing = false; // you scrolled through them yourself
  talk.addEventListener('touchmove', () => { browsing = true; }, { passive: true });
  talk.addEventListener('wheel', () => { browsing = true; }, { passive: true });
  new ResizeObserver(() => { if (!browsing) toNewest(); }).observe(talk); // the buttons below take more or less room
  const replay = button(null, readLast, 'link');
  const edit = named(Object.assign(el('textarea'), { rows: 2, maxLength: 5000, placeholder: 'Your message', value: draft }), 'Voice message');
  const mic = button(null, toggleMic, 'second');
  const submit = button(null, submitDraft, 'primary');
  const notice = small('');
  const option = (name, about, checked) => {
    const input = Object.assign(el('input'), { type: 'checkbox', checked });
    input.setAttribute('role', 'switch');
    return { input, label: el('label', '', label(name, about), input) };
  };
  let kept = {};
  try { kept = JSON.parse(localStorage.getItem('quotaboo-voice')) || {}; } catch { /* the usual choices */ }
  const speak = option('Read answers aloud', 'As soon as they are ready', canSpeak && kept.speak !== false);
  const again = option('Keep talking', 'Sends what you say, then listens again', keepTalking && kept.again === true);
  for (const { input } of [speak, again]) input.onchange = () => {
    hold();
    try { localStorage.setItem('quotaboo-voice', JSON.stringify({ speak: speak.input.checked, again: again.input.checked })); } catch { /* until it closes */ }
  };
  const settings = div('voice-settings', choice, canSpeak && session && speak.label, keepTalking && hasMic && session && again.label);
  const stage = div('voice-stage', div('voice-now', figure, waveform, status, hint), talk, replay);
  const dock = div('voice-dock', settings, edit, div('voice-buttons', mic, submit), notice);
  const dialog = el('dialog', 'voice', el('header', 'detail-head', badge(provider), heading, close), stage, dock);
  dialog.setAttribute('aria-label', 'Voice chat');
  document.body.append(dialog);
  sheet = dialog;
  let phase, currentMood, recognition, wrapUp, leftOver, capture, utterance, timer, lock, asked, counting = false, lastReply = '', sent = '', generation = 0;
  let turns = [], total, drawn, recalled; // the turns before the one that sent and lastReply are about, and how many the chat has
  const active = () => sheet === dialog && !document.hidden && pane?.id === id && place === at;
  const valid = () => active() && data?.control && (!target || (linked()?.id === target.id && linked().tool === target.tool));
  const writable = () => target && !linked()?.waiting;
  const message = () => edit.value.trim().replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
  function stop() {
    generation++;
    counting = false;
    clearTimeout(timer);
    const old = recognition;
    recognition = null;
    try { old?.abort(); } catch { /* already ended */ }
    capture?.cancel();
    capture = null;
    if (utterance) { utterance = null; spokenAt = Date.now(); synth.cancel(); }
  }
  // The screen stays on while you talk, wait or listen, because a locked phone would close this.
  function awake(on) {
    if (on) lock ||= navigator.wakeLock?.request('screen').catch(() => { lock = null; });
    else if (lock) { lock.then(l => l?.release()).catch(() => {}); lock = null; }
  }
  dialog.unheard = () => (['waiting', 'speaking'].includes(phase) && asked ? { ...asked, target, sent } : null);
  dialog.ended = () => {
    stop();
    try { leftOver?.abort(); } catch { /* already ended */ }
    awake(false);
    if (valid()) save(edit.value);
    window.removeEventListener('pagehide', dismiss);
  };
  dialog.checkVoice = () => {
    if (!valid()) { save(''); dismiss(); toast('The chat changed. Open voice again in the right terminal.'); }
    else if (phase === 'ready') buttons();
    else if (phase === 'waiting' && !writable()) {
      stop();
      asked = null;
      show('ready', 'Answer the question in the terminal first.');
      announce(ai + ' has a question.');
    }
  };
  dialog.oncancel = e => { e.preventDefault(); dismiss(); };
  window.addEventListener('pagehide', dismiss);
  dialog.showModal();

  function buttons() {
    submit.disabled = phase !== 'ready' || !message() || message().length > 5000;
    const label = writable() ? 'Send' : 'Use draft';
    if (submit.textContent !== label) submit.replaceChildren(icon(writable() ? 'send' : 'check', 19), label);
  }
  function privacy() {
    const own = { computer: 'Your computer turns your words into text.', local: 'Your phone turns your words into text.' }[engine.value];
    notice.textContent = hasMic && !own ? 'Your browser may use an online service for speech.' :
      [own, canSpeak && session && 'The voice that reads aloud may come from an online service.'].filter(Boolean).join(' ');
    notice.hidden = !notice.textContent;
  }
  const headline = () => (message() ? 'Check your message' : hasMic ? 'Ready to talk' : 'Write or dictate');
  function show(next, note) {
    phase = dialog.dataset.phase = next;
    awake(next !== 'ready');
    const ready = next === 'ready', recording = next === 'listening', playing = next === 'speaking';
    const mood = ready || recording || playing ? 'happy' : 'working';
    if (mood !== currentMood) {
      figure.replaceChildren(ghost(mood, 53)); // as in the logo: here he isn't about your limits
      currentMood = mood;
    }
    const fallback = message().length > 5000 ? 'Shorten your message to 5,000 characters.' :
      !isSecureContext ? 'The microphone works once the certificate is installed.' :
      !hasMic ? 'Use the microphone on your keyboard, or type.' :
      !session ? 'Answers can’t be read aloud in this terminal.' :
      !writable() ? 'Answer the question in the terminal first.' :
      message() ? 'Change anything you like, then tap Send.' : 'Tap Talk and say what you want to do.';
    status.textContent = { ready: headline(),
      starting: 'Opening the microphone…', listening: 'Listening…', transcribing: 'Writing it down…', sending: 'Sending…',
      waiting: asked?.read ? 'Working in the background…' : ai + ' is working…', reading: 'Opening the chat…', speaking: ai + ' is speaking' }[next];
    hint.textContent = note || (ready ? fallback : recording ? 'Tap Finish when you’re done.' :
      playing ? '' : next !== 'waiting' ? '' : asked?.read ? ai + ' answers again when that’s done.' : 'You can close this. The work goes on.');
    hint.hidden = !hint.textContent;
    drawTalk();
    replay.hidden = !(ready && session && canSpeak);
    replay.replaceChildren(icon('speaker', 18), lastReply ? 'Read again' : 'Read the last answer');
    edit.hidden = !ready && !recording;
    edit.readOnly = !ready;
    settings.hidden = !ready || (settings.children.length === 1 && choice.hidden);
    notice.hidden = !ready || !notice.textContent;
    mic.hidden = ready && !hasMic || next === 'sending';
    const [sign, does] = ready ? ['mic', message() ? 'Say more' : 'Talk'] : recording ? ['check', 'Finish'] : playing ? ['stop', 'Stop'] : ['close', next === 'waiting' ? 'Stop waiting' : 'Cancel'];
    mic.className = recording || (ready && !message()) ? 'primary' : 'second'; // what you do next is the blue one
    submit.className = ready && !message() ? 'second' : 'primary';
    mic.replaceChildren(icon(sign, 21), does);
    submit.hidden = !ready && !playing && next !== 'waiting';
    if (playing || next === 'waiting') {
      submit.hidden = !hasMic;
      submit.disabled = false;
      submit.replaceChildren(icon('mic', 20), 'Talk');
    } else buttons();
  }
  function drawTalk() {
    const all = [...turns, sent && { ask: sent, reply: lastReply }].filter(Boolean);
    const key = JSON.stringify(all);
    if (key === drawn) return;
    drawn = key;
    browsing = false;
    talk.replaceChildren(...all.flatMap(t => [t.ask && el('p', 'voice-question', t.ask), t.reply && div('voice-answer written', ...written(t.reply))]).filter(Boolean));
    toNewest();
  }
  // A long answer is read from its beginning.
  function toNewest() { talk.scrollTop = sent ? [...talk.querySelectorAll('.voice-question')].at(-1).offsetTop - 16 : talk.scrollHeight; }
  // The turn that was the last one until now. count: how many the chat has with it.
  function keep(turn, count) {
    if (!turn) return;
    if (turns.length && (count != null && total != null ? count === total : turns.at(-1).ask === turn.ask)) turns.pop();
    turns.push(turn);
    total = count;
  }
  async function recall() {
    try {
      const before = (await api('chat', target, at)).turns;
      if (!active()) return;
      if (sent && sameTurn(before.at(-1), sent)) before.pop();
      turns = before;
      drawTalk();
    } catch { /* talking works without them */ }
  }
  edit.onfocus = () => hold();
  edit.oninput = () => {
    buttons();
    // Only the words here, so that the field keeps its keyboard.
    status.textContent = headline();
    hint.hidden = true;
    mic.className = message() ? 'second' : 'primary';
    submit.className = message() ? 'primary' : 'second';
    mic.replaceChildren(icon('mic', 21), message() ? 'Say more' : 'Talk');
  };
  engine.onchange = privacy;
  privacy();
  if (target) recalled = Promise.resolve().then(recall);
  if (back && target && back.target.id === target.id && back.target.tool === target.tool) {
    ({ sent } = back);
    asked = back;
    lastReply = back.read || '';
    show('waiting');
    follow(++generation, back.before, back.read);
  } else show('ready');
  // Do not download a language pack. Prefer one already installed and never
  // silently retry with an online recognizer after a local failure.
  if (isSecureContext && Recognition?.available && 'processLocally' in Recognition.prototype) {
    Recognition.available({ langs: [locale], processLocally: true }).then(result => {
      if (result !== 'available' || !active() || phase !== 'ready') return;
      engine.add(Object.assign(el('option', '', 'On this phone'), { value: 'local' }));
      choice.hidden = false;
      if (!canRecord) engine.value = 'local';
      settings.hidden = false;
      privacy();
    }).catch(() => {});
  }

  function toggleMic() {
    if (counting) return hold();
    if (phase === 'ready') return listen();
    if (phase === 'listening') {
      show('transcribing');
      if (capture) capture.finish();
      else wrapUp();
      return;
    }
    stop();
    if (phase === 'speaking') return done(false);
    asked = null;
    show('ready');
  }
  // What you said goes out by itself, unless you touch it.
  function countdown(left = 3) {
    if (phase !== 'ready' || !counting || !valid() || !writable() || !message()) return hold();
    if (!left) return submitDraft();
    awake(true);
    status.textContent = `Sending in ${left}…`;
    hint.textContent = 'Tap the message to change it first.';
    hint.hidden = false;
    mic.replaceChildren(icon('close', 21), 'Not yet');
    timer = setTimeout(countdown, 1000, left - 1);
  }
  function hold() {
    if (!counting) return;
    counting = false;
    clearTimeout(timer);
    show('ready');
  }
  function listen() {
    if (!valid() || !hasMic) return;
    stop();
    asked = null;
    const turn = generation;
    const prefix = edit.value.trimEnd();
    const instead = 'If it doesn’t hear you, use the microphone on your keyboard.', unheard = 'Nothing was heard. Try again. ' + instead;
    const current = () => turn === generation && valid();
    const preview = value => {
      edit.value = [prefix, value.trim()].filter(Boolean).join(' ');
      edit.scrollTop = edit.scrollHeight;
    };
    const finish = (value, error) => {
      if (!current()) return;
      stop();
      preview(value);
      show('ready', error || (!value.trim() ? unheard :
        message().length > 5000 ? 'Shorten your message to 5,000 characters.' : undefined));
      if (error || !value.trim() || message().length > 5000 || !again.input.checked || !writable()) return;
      counting = true;
      countdown();
    };
    const started = () => {
      if (!current()) return;
      show('listening');
      clearTimeout(timer);
      timer = setTimeout(() => { if (current() && phase === 'listening') toggleMic(); }, 45000);
      setTimeout(() => { if (current() && phase === 'listening' && edit.value.trimEnd() === prefix) hint.textContent = 'Nothing heard yet. ' + instead; }, 8000);
    };
    const failed = problem => {
      if (!current()) return;
      if (problem.status === 401 || problem.status === 423) return failure(problem);
      const reason = problem.error || problem.name;
      const note = ['not-allowed', 'service-not-allowed', 'NotAllowedError'].includes(reason) ?
        'Allow the microphone and speech recognition for QuotaBoo in your phone’s settings, or use the microphone on your keyboard.' :
        reason === 'network' ? 'Speech can’t be recognized now. Use the microphone on your keyboard.' :
        ['no-speech', 'aborted'].includes(reason) ? unheard :
        reason === 'language-not-supported' ? 'Your language isn’t available here. Use the microphone on your keyboard.' :
        problem.status ? problem.message : 'The microphone didn’t work. Use the one on your keyboard.';
      finish('', note);
    };
    edit.blur();
    show('starting');
    timer = setTimeout(() => finish('', 'The microphone didn’t open. Check that QuotaBoo may use it, and try again.'), 20000);
    try {
      if (engine.value === 'computer') {
        capture = recordVoice(at, started, () => show('transcribing'), finish, failed);
        return;
      }
      const rec = new Recognition();
      rec.lang = locale;
      rec.continuous = false;
      rec.interimResults = true;
      if (engine.value === 'local') rec.processLocally = true;
      let transcript = '', interim = '';
      rec.onstart = started;
      const ours = () => current() && recognition === rec;
      let closed = false; // the microphone
      rec.onaudioend = () => { closed = true; };
      rec.onspeechend = () => {
        if (ours() && phase === 'listening') { show('transcribing'); wrapUp(); }
      };
      let changed = 0;
      wrapUp = () => {
        clearTimeout(timer);
        const since = Date.now();
        if (!onApple) { // it still has to turn the last words into text
          timer = setTimeout(() => {
            timer = setTimeout(() => { stop(); show('ready', 'That took too long. Check the words, or try again.'); }, 9000);
            try { rec.stop(); } catch { stop(); show('ready', 'The microphone stopped. Check the words.'); }
          }, 600);
          return;
        }
        // The words come while you speak, so they are complete once no more come. What is said later doesn't count.
        (function look() {
          if (!current()) return;
          const words = transcript || interim, now = Date.now();
          if (now - Math.max(since, changed) < (words ? 700 : 2000) && now - since < 2000) { timer = setTimeout(look, 100); return; }
          recognition = null;
          letGo(rec, Math.max(0, since + 2000 - now));
          finish(words);
        })();
      };
      rec.onresult = e => {
        const parts = Array.from(e.results), complete = onApple && parts.length && parts.every(result => result.isFinal);
        if (!ours()) { if (complete) letGo(rec, 0); return; }
        changed = Date.now();
        transcript = parts.filter(result => result.isFinal).map(result => result[0].transcript).join(' ');
        interim = parts.map(result => result[0].transcript).join(' ');
        if (complete) { recognition = null; letGo(rec, 0); return finish(transcript); }
        preview(interim);
      };
      rec.onerror = e => { // it is over by itself
        if (!ours()) return;
        recognition = null;
        if (e.error === 'aborted' && interim) finish(transcript || interim, 'Only a part was heard. Check the words.');
        else failed(e);
      };
      rec.onend = () => {
        if (onApple && !closed) release();
        if (leftOver === rec) leftOver = null;
        if (!ours()) return;
        recognition = null;
        finish(transcript || interim, !transcript && interim ? 'Only a part was heard. Check the words.' : undefined);
      };
      whenSilent(() => {
        if (!current()) return;
        recognition = rec;
        listenedAt = Date.now();
        try { rec.start(); } catch (e) { failed(e); }
      }, current);
    } catch (e) { failed(e); }
  }
  // Safari leaves the microphone on when a session ends by itself, so it is closed as soon as the words are complete. Closing it
  // earlier can make an iPhone deaf for a minute, so after Finish it gets a moment to complete them.
  function letGo(rec, wait) {
    leftOver = rec;
    const shut = () => {
      if (leftOver !== rec) return;
      try { rec.stop(); } catch { /* already ended */ }
      setTimeout(() => { if (leftOver === rec) leftOver = null; }, 1000);
    };
    if (wait) setTimeout(shut, wait);
    else shut();
  }
  // It ended before it could be told to. Then only another session turns the microphone off.
  function release() {
    const next = new Recognition();
    next.lang = locale;
    next.onstart = () => next.abort();
    try { next.start(); } catch { /* the page is closing */ }
  }
  // Goes on when nothing is being said. On an iPhone a few words come first if nothing was said since the last session.
  function whenSilent(go, current) {
    if (leftOver) { setTimeout(() => { if (current()) whenSilent(go, current); }, 100); return; }
    if (!onApple || !canSpeak) return go();
    const rest = () => setTimeout(go, 400);
    if (listenedAt && spokenAt < listenedAt) {
      const line = utterance = new SpeechSynthesisUtterance('I’m listening.');
      let over = false;
      const then = () => {
        if (over || !current()) return;
        over = true;
        utterance = null;
        spokenAt = Date.now();
        rest();
      };
      line.lang = 'en-US';
      line.onend = line.onerror = then;
      setTimeout(then, 4000);
      synth.speak(line);
    } else if (synth.speaking) { // the silent word
      const until = Date.now() + 1500;
      (function wait() { if (synth.speaking && Date.now() < until) setTimeout(wait, 100); else rest(); })();
    } else if (Date.now() - spokenAt < 400) rest();
    else go();
  }

  const latest = async () => { await recalled; return api('chat', { ...target, voice: true }, at); }; // the computer reads one at a time
  // Letters and numbers only: a picture you added comes in front of it, and a program can change quotes and spaces.
  const bare = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const sameTurn = (turn, text) => bare(turn?.ask).includes(bare(text.slice(0, 2500)));
  function problem(e) {
    if (e.status === 401 || e.status === 423) return failure(e);
    show('ready', e.status ? e.message : 'This chat can’t be read now. Look at the terminal.');
  }
  async function submitDraft() {
    if (phase === 'speaking' || phase === 'waiting') return listen();
    if (phase !== 'ready' || !valid() || !message() || message().length > 5000) return;
    counting = false;
    clearTimeout(timer);
    if (!writable()) return dismiss();
    const turn = ++generation, value = message();
    show('sending');
    try {
      const before = await latest();
      if (turn !== generation || !valid()) return;
      if (!writable()) return show('ready');
      const ok = await send(value, target);
      if (turn !== generation || !valid()) return;
      if (!ok) return show('ready', 'Look at the terminal before you send it again.');
      edit.value = '';
      keep(before.turns.at(-1), before.count);
      sent = value;
      lastReply = '';
      asked = null;
      show('waiting');
      follow(turn, before);
    } catch (e) { if (turn === generation && active()) problem(e); }
  }
  // Read only the last chat turn. The counter also distinguishes two identical
  // questions. Older computers send the usual 20 turns without a counter.
  // read: the answer you have already got, while its background tasks go on.
  function follow(turn, before, read) {
    const start = Date.now(), first = data;
    let candidate, since, reading, newer, heard = start, moved = start;
    asked = { before, read };
    async function poll() {
      if (turn !== generation || !valid()) return;
      try {
        const now = await latest();
        if (turn !== generation || !valid()) return;
        heard = Date.now();
        const last = now.turns.at(-1);
        const fresh = now.count != null && before.count != null ? now.count > before.count :
          JSON.stringify(now.turns) !== JSON.stringify(before.turns);
        if (fresh && last && !sameTurn(last, sent)) return show('ready', 'The chat went on. Look at the terminal.');
        if (fresh && now.failed !== undefined) return halted(now.failed);
        // Whether it works comes with the next reading of the computer, and by that one's clock.
        const known = Date.parse(data.generatedAt) > Date.parse(first.generatedAt);
        const works = fresh && now.complete === false || known && linked()?.busy && !(fresh && now.complete);
        if (works || now.background) moved = heard;
        if (read && last?.reply === read) {
          candidate = null;
          if (!works && !now.background) { asked = null; return show('ready'); }
        } else if (fresh && last?.reply && !works) {
          if (last.reply !== candidate) { candidate = last.reply; since = heard; reading = data.generatedAt; newer = 0; }
          if (data.generatedAt !== reading) { reading = data.generatedAt; newer++; }
          // Without word that it is complete, it can be a line in between. Then a later reading has to say that nothing works.
          // The first one that comes can still be from before that line.
          if (now.complete || newer > 1 || heard - since > 90000) {
            lastReply = last.reply;
            asked.more = now.background;
            if (speak.input.checked) play();
            else done();
            return;
          }
        } else candidate = null;
        // It can work for an hour. Without any sign of that, something is wrong.
        if (heard - moved > (fresh ? 900000 : 180000) || heard - start > 3600000) return show('ready', 'This takes longer. Look at the terminal.');
      } catch (e) {
        if (turn !== generation || !active()) return;
        // The network can be away for a moment.
        if ([401, 403, 404, 410, 423].includes(e.status) || Date.now() - heard > 60000) return problem(e);
      }
      const waited = Date.now() - start;
      timer = setTimeout(poll, waited < 15000 ? 1600 : waited < 180000 ? 4000 : 8000);
    }
    timer = setTimeout(poll, 900);
  }
  async function readLast() {
    if (!valid() || phase !== 'ready') return;
    const turn = ++generation;
    show('reading');
    try {
      const now = await latest();
      if (turn !== generation || !valid()) return;
      const last = now.turns.at(-1);
      if (now.failed) return halted(now.failed);
      if (!last?.reply) return lastReply ? play() : show('ready', 'There is no answer yet.');
      asked = now.background && now.count != null ? { before: { count: now.count - 1 }, more: now.background } : null;
      keep(last, now.count);
      turns.pop(); // it is the current one again
      if (total != null) total--;
      sent = last.ask;
      lastReply = last.reply;
      play();
    } catch (e) { if (turn === generation && active()) problem(e); }
  }
  // An error or a stop in place of the answer.
  function halted(error) {
    stop();
    asked = null;
    show('ready', error || 'It was stopped before it had finished.');
    status.textContent = ai + (error ? ' stopped with an error' : ' was stopped');
    if (error) announce(ai + ' stopped because of an error.');
  }
  // What you should know when you aren't looking at the phone.
  function announce(words) {
    if (!canSpeak || !speak.input.checked) return;
    const line = utterance = Object.assign(new SpeechSynthesisUtterance(words), { lang: 'en-US' });
    line.onend = line.onerror = () => { if (utterance === line) { utterance = null; spokenAt = Date.now(); } };
    synth.speak(line);
  }
  function done(goOn = true) {
    if (asked?.more) { // more comes when its background tasks have ended
      asked.read = lastReply;
      show('waiting');
      return follow(++generation, asked.before, lastReply);
    }
    show('ready');
    if (goOn && again.input.checked && hasMic && writable()) listen();
  }
  function play() {
    stop();
    const turn = generation;
    const phrases = spokenParts(lastReply);
    let tries = 0;
    show('speaking');
    const failed = () => {
      stop();
      show('ready', 'Reading aloud stopped. Tap Read again.');
    };
    function next() {
      if (turn !== generation || !valid()) return;
      clearTimeout(timer);
      if (!phrases.length) { utterance = null; return done(); }
      say(phrases.shift());
    }
    function say(words) {
      if (turn !== generation || !valid()) return;
      try {
        const line = utterance = new SpeechSynthesisUtterance(words);
        const ours = () => line === utterance && turn === generation && valid();
        const voices = synth.getVoices().filter(v => v.localService);
        const voice = voices.find(v => v.lang === locale) || voices.find(v => v.lang.split(/[-_]/)[0] === locale.split('-')[0]);
        if (voice) line.voice = voice;
        line.lang = voice?.lang || locale;
        line.onend = () => { if (ours()) { spokenAt = Date.now(); next(); } };
        line.onerror = () => { if (ours()) failed(); };
        // It can be stuck, so it is asked twice. And a browser can want a tap first.
        timer = setTimeout(() => {
          if (!ours()) return;
          if (tries++) return failed();
          utterance = null;
          synth.cancel();
          timer = setTimeout(say, 300, words);
        }, 5000);
        line.onstart = () => {
          if (!ours()) return;
          clearTimeout(timer);
          timer = setTimeout(() => { if (ours()) failed(); }, 45000);
        };
        synth.speak(line);
      } catch { failed(); }
    }
    if (synth.speaking || synth.pending) synth.cancel(); // the silent word
    next();
  }
}

// Short utterances avoid clipping long replies on mobile. Keep code and tables
// on screen instead of spelling out punctuation and URLs.
function spokenParts(reply) {
  const plain = reply.replace(/```[^]*?(?:```|$)/g, ' Code shown on screen. ')
    .replace(/^(?:[ \t]*\|.*(?:\n|$))+/gm, ' Table shown on screen. ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/https?:\/\/\S+/g, 'link')
    .replace(/^[#>\s*+-]+/gm, '').replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
  const parts = [];
  for (let start = 0; start < plain.length;) {
    const chunk = plain.slice(start, start + 155);
    const sentence = Math.max(chunk.lastIndexOf('. '), chunk.lastIndexOf('? '), chunk.lastIndexOf('! ')) + 1;
    const end = start + 155 >= plain.length ? chunk.length : sentence || Math.max(0, chunk.lastIndexOf(' ')) || chunk.length;
    parts.push(chunk.slice(0, end).trim());
    start += end;
    if (plain[start] === ' ') start++;
  }
  return parts;
}

// Used only when the selected computer has local speech recognition enabled.
function recordVoice(at, started, transcribing, finish, failed) {
  const context = new AudioContext();
  const controller = new AbortController();
  const blocks = [];
  let stream, node, ended = false, voiced = 0, quiet = 0;
  function release() {
    ended = true;
    stream?.getTracks().forEach(track => track.stop());
    if (node) { node.port.onmessage = null; node.disconnect(); }
    if (context.state !== 'closed') context.close().catch(() => {});
  }
  async function complete() {
    if (ended) return;
    release();
    if (!blocks.length || !voiced) return finish('');
    transcribing();
    try {
      const r = await toComputer('transcribe', {
        headers: { 'Content-Type': 'application/octet-stream', ...toPlace(at, 'transcribe') },
        body: new Blob(blocks), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]),
      });
      const value = await r.json();
      if (!r.ok) throw Object.assign(Error(value.error), { status: r.status });
      finish(value.text);
    } catch (e) { failed(e); }
  }
  async function start() {
    context.resume().catch(() => {}); // in the tap
    const worklet = context.audioWorklet.addModule('/recorder.js');
    const media = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }).then(value => {
      stream = value;
      if (ended) release();
    });
    await Promise.all([worklet, media]);
    if (ended) return;
    await context.resume(); // without a tap, an iPhone allows it once the microphone is on
    if (ended) return;
    node = new AudioWorkletNode(context, 'voice-recorder');
    node.onprocessorerror = failed;
    node.port.onmessage = ({ data }) => {
      if (ended) return;
      blocks.push(data);
      const samples = new Int16Array(data);
      let power = 0;
      for (const n of samples) power += n * n;
      if (power > samples.length * 280 ** 2) { voiced++; quiet = 0; }
      else quiet++;
      if ((voiced >= 2 && quiet >= 15) || blocks.length === 450 || (!voiced && quiet >= 100)) complete();
    };
    context.createMediaStreamSource(stream).connect(node).connect(context.destination);
    started();
  }
  start().catch(e => { if (!ended) failed(e); });
  return { finish: complete, cancel() { controller.abort(); release(); } };
}
