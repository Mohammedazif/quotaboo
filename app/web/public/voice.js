'use strict';
// Uses the same controls and chat reader as the terminal. No recognition event
// sends keystrokes. Each turn starts with a tap on Send in this dialog.
function openVoice({ id, at, program, draft, save, send }) {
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
  const answer = div('voice-answer');
  const request = el('p', 'voice-question');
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
  const speak = option('Read answers aloud', 'As soon as they are ready', canSpeak);
  const again = option('Keep talking', 'Listens again after each answer', false);
  const settings = div('voice-settings', choice, canSpeak && session && speak.label, hasMic && session && again.label);
  const stage = div('voice-stage', figure, waveform, status, hint, request, answer, replay);
  const dock = div('voice-dock', settings, edit, div('voice-buttons', mic, submit), notice);
  const dialog = el('dialog', 'voice', el('header', 'detail-head', badge(provider), heading, close), stage, dock);
  dialog.setAttribute('aria-label', 'Voice chat');
  document.body.append(dialog);
  sheet = dialog;
  let phase, currentMood, recognition, capture, utterance, timer, lastReply = '', sent = '', generation = 0;
  const active = () => sheet === dialog && !document.hidden && pane?.id === id && place === at;
  const valid = () => active() && data?.control && (!target || (linked()?.id === target.id && linked().tool === target.tool));
  const writable = () => target && !linked()?.waiting;
  const message = () => edit.value.trim().replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
  function stop() {
    generation++;
    clearTimeout(timer);
    const old = recognition;
    recognition = null;
    try { old?.abort(); } catch { /* already ended */ }
    capture?.cancel();
    capture = null;
    if (utterance) { utterance = null; synth.cancel(); }
  }
  dialog.ended = () => {
    stop();
    if (valid()) save(edit.value);
    window.removeEventListener('pagehide', dismiss);
  };
  dialog.checkVoice = () => {
    if (!valid()) { save(''); dismiss(); toast('The chat changed. Open voice again in the right terminal.'); }
    else if (phase === 'ready') buttons();
    else if (phase === 'waiting' && !writable()) {
      stop();
      show('ready', 'Answer the question in the terminal first.');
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
      waiting: ai + ' is working…', reading: 'Opening the chat…', speaking: ai + ' is speaking' }[next];
    hint.textContent = note || (ready ? fallback : recording ? 'Tap Finish when you’re done.' :
      playing ? '' : next === 'waiting' ? 'You can close this. The work goes on.' : '');
    hint.hidden = !hint.textContent;
    request.hidden = !sent;
    request.textContent = sent;
    answer.hidden = !lastReply;
    answer.textContent = lastReply;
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
    submit.hidden = !ready && !playing;
    if (playing) {
      submit.hidden = !hasMic;
      submit.disabled = false;
      submit.replaceChildren(icon('mic', 20), 'Talk');
    } else buttons();
    if (next !== 'ready' || !lastReply) stage.scrollTop = 0;
  }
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
  show('ready');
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
    if (phase === 'ready') return listen();
    if (phase === 'listening') {
      show('transcribing');
      if (capture) capture.finish();
      else {
        clearTimeout(timer);
        timer = setTimeout(() => { stop(); show('ready', 'That took too long. Check the words, or try again.'); }, 12000);
        try { recognition.stop(); } catch { stop(); show('ready', 'The microphone stopped. Check the words.'); }
      }
      return;
    }
    stop();
    show('ready');
  }
  function listen() {
    if (!valid() || !hasMic) return;
    stop();
    const turn = generation;
    const prefix = edit.value.trimEnd();
    const current = () => turn === generation && valid();
    const preview = value => {
      edit.value = [prefix, value.trim()].filter(Boolean).join(' ');
      edit.scrollTop = edit.scrollHeight;
    };
    const finish = (value, error) => {
      if (!current()) return;
      stop();
      preview(value);
      show('ready', error || (!value.trim() ? 'Nothing was heard. Try again.' :
        message().length > 5000 ? 'Shorten your message to 5,000 characters.' : undefined));
    };
    const started = () => {
      if (!current()) return;
      show('listening');
      clearTimeout(timer);
      timer = setTimeout(() => { if (current() && phase === 'listening') toggleMic(); }, 45000);
    };
    const failed = problem => {
      if (!current()) return;
      if (problem.status === 401 || problem.status === 423) return failure(problem);
      const reason = problem.error || problem.name;
      const note = ['not-allowed', 'service-not-allowed', 'NotAllowedError'].includes(reason) ?
        'Allow the microphone and speech recognition for QuotaBoo in your phone’s settings, or use the microphone on your keyboard.' :
        reason === 'network' ? 'Speech can’t be recognized now. Use the microphone on your keyboard.' :
        reason === 'no-speech' ? 'Nothing was heard. Try again.' :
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
      const rec = recognition = new Recognition();
      rec.lang = locale;
      rec.continuous = false;
      rec.interimResults = true;
      if (engine.value === 'local') rec.processLocally = true;
      let transcript = '', interim = '';
      rec.onstart = started;
      rec.onspeechend = () => {
        if (current() && phase === 'listening') toggleMic();
      };
      rec.onresult = e => {
        if (!current()) return;
        const parts = Array.from(e.results);
        transcript = parts.filter(result => result.isFinal).map(result => result[0].transcript).join(' ');
        interim = parts.map(result => result[0].transcript).join(' ');
        preview(interim);
      };
      rec.onerror = failed;
      rec.onend = () => {
        if (!current()) return;
        recognition = null;
        finish(transcript || interim, !transcript && interim ? 'Only a part was heard. Check the words.' : undefined);
      };
      rec.start();
    } catch (e) { failed(e); }
  }

  const latest = () => api('chat', { ...target, voice: true }, at);
  const sameTurn = (turn, text) => turn?.ask?.replace(/\s+/g, ' ').trim() === text.replace(/\s+/g, ' ').trim();
  function problem(e) {
    if (e.status === 401 || e.status === 423) return failure(e);
    show('ready', e.status ? e.message : 'This chat can’t be read now. Look at the terminal.');
  }
  async function submitDraft() {
    if (phase === 'speaking') return listen();
    if (phase !== 'ready' || !valid() || !message() || message().length > 5000) return;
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
      sent = value;
      lastReply = '';
      show('waiting');
      follow(turn, before);
    } catch (e) { if (turn === generation && active()) problem(e); }
  }
  // Read only the last chat turn. The counter also distinguishes two identical
  // questions. Older computers send the usual 20 turns without a counter.
  function follow(turn, before) {
    const start = Date.now();
    let candidate;
    async function poll() {
      if (turn !== generation || !valid()) return;
      if (Date.now() - start > 180000) return show('ready', 'This takes longer. Look at the terminal.');
      try {
        const now = await latest();
        if (turn !== generation || !valid()) return;
        const last = now.turns.at(-1);
        const fresh = now.count != null && before.count != null ? now.count > before.count :
          JSON.stringify(now.turns) !== JSON.stringify(before.turns);
        if (fresh && last && !sameTurn(last, sent)) return show('ready', 'The chat went on. Look at the terminal.');
        const busy = !now.complete && linked()?.busy && Date.parse(data.generatedAt) >= start;
        if (fresh && last?.reply && !busy && now.complete !== false) {
          if (last.reply === candidate || now.complete) {
            lastReply = last.reply;
            if (speak.input.checked) play(true);
            else done(true);
            return;
          }
          candidate = last.reply;
        } else candidate = null;
      } catch (e) {
        if (turn !== generation || !active()) return;
        if (e.status !== 409) return problem(e);
      }
      timer = setTimeout(poll, Date.now() - start < 15000 ? 1600 : 4000);
    }
    timer = setTimeout(poll, 900);
  }
  async function readLast() {
    if (!valid() || phase !== 'ready') return;
    if (lastReply) return play(false);
    const turn = ++generation;
    show('reading');
    try {
      const now = await latest();
      if (turn !== generation || !valid()) return;
      const last = now.turns.at(-1);
      if (!last?.reply) return show('ready', 'There is no answer yet.');
      sent = last.ask;
      lastReply = last.reply;
      play(false);
    } catch (e) { if (turn === generation && active()) problem(e); }
  }
  function done(resume) {
    show('ready');
    if (resume && again.input.checked && hasMic && writable()) listen();
  }
  function play(resume) {
    stop();
    const turn = generation;
    const phrases = spokenParts(lastReply);
    show('speaking');
    const failed = () => {
      if (turn !== generation || !valid()) return;
      stop();
      show('ready', 'Reading aloud stopped. Tap Read again.');
    };
    function next() {
      if (turn !== generation || !valid()) return;
      clearTimeout(timer);
      if (!phrases.length) { utterance = null; return done(resume); }
      try {
        const line = utterance = new SpeechSynthesisUtterance(phrases.shift());
        const voices = synth.getVoices().filter(v => v.localService);
        const voice = voices.find(v => v.lang === locale) || voices.find(v => v.lang.split(/[-_]/)[0] === locale.split('-')[0]);
        if (voice) line.voice = voice;
        line.lang = voice?.lang || locale;
        line.onend = next;
        line.onerror = failed;
        // A mobile browser can require a tap to play audio after a long wait.
        timer = setTimeout(failed, 6500);
        line.onstart = () => {
          if (line !== utterance) return;
          clearTimeout(timer);
          timer = setTimeout(failed, 45000);
        };
        synth.speak(line);
      } catch { failed(); }
    }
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
    const resume = context.resume();
    const worklet = context.audioWorklet.addModule('/recorder.js');
    const media = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }).then(value => {
      stream = value;
      if (ended) release();
    });
    await Promise.all([resume, worklet, media]);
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
