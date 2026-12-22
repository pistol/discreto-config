// Voice: hold to talk, a spoken answer streamed back, and interrupting it fast.
//
// The page records what you say, sends it to Discreto (signed and encrypted like every other
// request), and plays the reply as it arrives: Discreto streams the words and the audio as
// JSON lines (see src/discreto/agent/voice.py). Nothing is saved: the recording, the words and
// the reply stay in this page, and only the last few turns go back with the next question.
//
// Interrupting (barge in): press the talk button while it speaks, or just start talking when
// "Stop when I talk" is on. Either way the audio stops at once, the request is cancelled (which
// stops the reply in Discreto too) and the page starts listening to you.

export const SEND_RATE = 16000;          // what the recording is sent at
export const MAX_SECONDS = 55;           // a question's longest recording
export const HISTORY_TURNS = 6;
export const RELISTEN_MS = 350;          // conversation: wait this long after a reply ends, so its echo fades
export const IDLE_LISTEN_S = 15;         // conversation: stop listening after this long with nothing said          // question and answer pairs sent back as context
const FRAME = 2048;                      // samples per mic frame, ~43 ms at 48 kHz
const PREROLL_MS = 400;                  // kept from before speech is noticed, so no word is cut
const TAP_MS = 300;
const NAP_S = 45;                        // the mic closes after this long with nothing going on
const STALL_MS = 30000;                  // a reply that sends nothing for this long is given up                      // a press shorter than this is a tap: talk until you stop

// ---- Small pure helpers (tested in tests/web/voice.test.mjs) ----

export function downsample(input, fromRate, toRate = SEND_RATE) {
  if (fromRate === toRate) return Float32Array.from(input);
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio), b = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = a; j < b; j++) sum += input[j];
    out[i] = b > a ? sum / (b - a) : 0;
  }
  return out;
}

export function wavBytes(samples, rate = SEND_RATE) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

export function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function pcmFloats(b64) {
  const bin = atob(b64);
  const n = bin.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    if (s >= 0x8000) s -= 0x10000;
    out[i] = s / 0x8000;
  }
  return out;
}

export function rms(frame) {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / (frame.length || 1));
}

// Splits streamed text into JSON lines; a line cut across two reads waits for its end.
export function lineReader() {
  let rest = "";
  const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };
  return {
    push(text) {
      rest += text;
      const parts = rest.split("\n");
      rest = parts.pop();
      return parts.filter((l) => l.trim()).map(parse).filter(Boolean);
    },
    flush() { const l = rest.trim(); rest = ""; return l ? [parse(l)].filter(Boolean) : []; },
  };
}

// Notices speech in mic levels: "start" once loud enough for long enough, "end" after a pause.
// The floor follows the room's quiet level, so a noisy room needs a louder voice.
export class SpeechGate {
  constructor({ startMs = 250, endMs = 650, minLevel = 0.03, endLevel = 0.015, ratio = 4 } = {}) {
    Object.assign(this, { startMs, endMs, minLevel, endLevel, ratio });
    this.floor = 0.005;
    this.reset();
  }
  reset() { this.loudMs = 0; this.quietMs = 0; this.talking = false; }
  feed(level, ms) {
    if (!this.talking) {
      if (level > Math.max(this.minLevel, this.floor * this.ratio)) {
        this.loudMs += ms;
        if (this.loudMs >= this.startMs) { this.talking = true; this.quietMs = 0; return "start"; }
      } else {
        this.loudMs = Math.max(0, this.loudMs - ms);
        this.floor = this.floor * 0.95 + level * 0.05;
      }
      return null;
    }
    if (level < Math.max(this.endLevel, this.floor * 2)) {
      this.quietMs += ms;
      if (this.quietMs >= this.endMs) { this.talking = false; this.loudMs = 0; return "end"; }
    } else this.quietMs = 0;
    return null;
  }
}

// Keeps the last turns, trimmed, to send back as context.
export function historyAfter(history, heard, said) {
  const out = [...history];
  if (heard) out.push({ role: "user", content: heard });
  if (heard && said) out.push({ role: "assistant", content: said });
  return out.slice(-HISTORY_TURNS * 2);
}

// How long a spoken question waits on the chat before the conversation moves on without it.
export const LONG_CHAT_MS = 15000;
const LATER = Symbol("later");

// ---- The voice session ----

// send(body, signal) -> Response. Callbacks: onState(state), onHeard(text), onSay(text),
// onDone(text, timing), onError(message). bargeIn() says whether talking interrupts.
// States: "off", "ready", "listening", "sending", "speaking".
// picks() gives the models to use ({ stt, chat, tts, voice }, any left out use Discreto's own);
// onFirstSound(ms) says how long after you stopped talking the reply started to play.
// conversation() says whether to listen again on its own after each reply (a pause sends).
// useChat() says whether spoken turns go into the chat: then hear(body, signal) turns the
// recording into words, askChat(text) runs them as a chat message and gives back the reply,
// and speak(body, signal) streams that reply as speech, like send does for a voice turn.
// onIdle() is told when a conversation stops listening because nothing was said.
// cards() says whether replies may draw live cards (Settings > Labs); onUi(part) gets each
// part as it streams in (web/genui.js draws it). say(words) runs a turn from words, not a
// recording: what a tap on a card says.
export function createVoice({ send, onState = () => {}, onHeard = () => {}, onSay = () => {},
  onDone = () => {}, onError = () => {}, bargeIn = () => true, picks = () => null,
  onFirstSound = () => {}, conversation = () => false, useChat = () => false,
  hear = null, askChat = null, speak = null, onIdle = () => {}, deviceVoice = () => null,
  cards = () => false, onUi = () => {}, onMuted = () => {}, onLater = () => {} } = {}) {
  let ctx = null, stream = null, src = null, proc = null, sink = null;
  // Two listening taps for the speech bubble: the mic, and the spoken reply on its way out.
  let micTap = null, outBus = null, outTap = null;
  let state = "off", history = [], log = [];   // history: sent back as context; log: the whole talk
  let rec = null;                 // { frames, started, tap, spoke } while recording
  const preroll = [];             // recent mic frames
  let turn = null;                // { abort, reader, said, heard, ended }
  let playing = new Set(), playAt = 0;
  const gate = new SpeechGate();
  const interruptGate = new SpeechGate({ startMs: 250 });
  let pressAt = 0, stopTimer = null, relistenTimer = null, listenTimer = null;
  // Napping: the mic is closed (and with it the phone's mic indicator) after a quiet spell in
  // "ready"; the next press opens it again.
  let napping = false, napTimer = null, waking = null, synthPoll = null;
  // Muted: the microphone is closed and nothing listens, but replies are still spoken (to
  // typed messages, and background answers). A press on the mic unmutes.
  let muted = false;

  const set = (s) => {
    if (state === s) return;
    state = s;
    clearTimeout(napTimer);
    if (s === "ready") napTimer = setTimeout(nap, NAP_S * 1000);
    onState(s);
  };

  function nap() {
    if (!ctx || state !== "ready" || rec || turn || napping) return;
    napping = true;
    try { src?.disconnect(); } catch { /* gone */ }
    stream?.getTracks().forEach((t) => t.stop());
    stream = src = null;
    ctx.suspend?.().catch(() => {});
  }

  // Open the mic again after a nap. Resolves once it listens.
  function wake() {
    if (muted) {
      // Replies still play: the audio wakes, the microphone stays closed.
      return ctx && ctx.state !== "running" ? ctx.resume().catch(() => {}) : Promise.resolve();
    }
    if (!napping) return Promise.resolve();
    if (waking) return waking;
    const mine = ctx;
    waking = (async () => {
      if (mine.state !== "running") await mine.resume().catch(() => {});
      const got = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      if (ctx !== mine) { got.getTracks().forEach((t) => t.stop()); throw Object.assign(new Error("Voice closed."), { closed: true }); }
      stream = got;
      src = ctx.createMediaStreamSource(stream);
      src.connect(proc);
      if (micTap) src.connect(micTap);
      napping = false;
      // Still "ready", so no state change starts the nap timer: start it here, in case nothing
      // listens after all.
      clearTimeout(napTimer);
      if (state === "ready") napTimer = setTimeout(nap, NAP_S * 1000);
    })().finally(() => { waking = null; });
    return waking;
  }

  async function open() {
    if (ctx) return;
    // Safari: play and record together, on the speaker, with the mic's echo cancelling on.
    if (navigator.audioSession) { try { navigator.audioSession.type = "play-and-record"; } catch { /* older */ } }
    const AC = window.AudioContext || window.webkitAudioContext;
    const mine = ctx = new AC();
    // iPhone voices: Safari speaks only after a first utterance from a tap. A silent, empty one
    // does it, and it has to happen now, before any wait (the microphone prompt) ends the tap.
    if (deviceVoice() && globalThis.speechSynthesis) {
      try { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; speechSynthesis.speak(u); } catch { /* none */ }
    }
    // Closed while the microphone prompt was up (a second tap on the mic): stop quietly.
    const gone = () => { const e = new Error("Voice closed."); e.closed = true; return e; };
    if (mine.state === "suspended") await mine.resume().catch(() => {});
    if (ctx !== mine) throw gone();
    let got;
    try {
      got = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (err) {
      if (ctx !== mine) throw gone();
      close();
      throw new Error(err?.name === "NotAllowedError"
        ? "Discreto needs the microphone. Allow it for this page, then try again."
        : "Couldn't open the microphone.");
    }
    if (ctx !== mine) { got.getTracks().forEach((t) => t.stop()); throw gone(); }
    stream = got;
    src = ctx.createMediaStreamSource(stream);
    proc = ctx.createScriptProcessor(FRAME, 1, 1);
    sink = ctx.createGain();
    sink.gain.value = 0;
    proc.onaudioprocess = (e) => { if (ctx === mine) onFrame(e.inputBuffer.getChannelData(0)); };
    src.connect(proc); proc.connect(sink); sink.connect(ctx.destination);
    try {
      micTap = ctx.createAnalyser(); micTap.fftSize = 1024; micTap.smoothingTimeConstant = 0;
      outTap = ctx.createAnalyser(); outTap.fftSize = 1024; outTap.smoothingTimeConstant = 0;
      outBus = ctx.createGain();
      src.connect(micTap); micTap.connect(sink);
      outBus.connect(outTap); outTap.connect(ctx.destination);
    } catch { micTap = outBus = outTap = null; }   // no analysers: the reply plays straight out
    // A phone call, Siri or another app takes the audio away: scheduled sound never ends then,
    // so a reply under way is ended instead of leaving the panel on "Speaking".
    mine.onstatechange = () => {
      if (ctx === mine && mine.state !== "running" && !napping && (state === "speaking" || state === "sending")) {
        interrupt();
        set("ready");
      } else if (ctx === mine && mine.state !== "running" && !napping && state === "listening") {
        rec = null;   // no frames arrive now, so its own limits would never end it
        set("ready");
      }
    };
    chime("start");
    set("ready");
  }

  // A short two-note sound: rising when a conversation starts, falling when it ends.
  function chime(kind, on = ctx) {
    if (!on?.createOscillator) return 0;
    try {
      const notes = kind === "end" ? [784, 523] : [523, 784];
      const t0 = on.currentTime + 0.02;
      notes.forEach((hz, i) => {
        const o = on.createOscillator(), g = on.createGain();
        const at = t0 + i * 0.11;
        o.type = "sine";
        o.frequency.value = hz;
        g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(0.18, at + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
        o.connect(g); g.connect(on.destination);
        o.start(at); o.stop(at + 0.18);
      });
      return 320;
    } catch { return 0; }
  }

  function close() {
    const was = ctx;
    if (proc) proc.onaudioprocess = null;
    clearTimeout(listenTimer);
    const ending = was && state !== "off" ? chime("end", was) : 0;
    cancelTurn();
    rec = null;
    clearTimeout(stopTimer);
    clearTimeout(relistenTimer);
    clearTimeout(napTimer);
    clearInterval(synthPoll);
    synthPoll = null;
    napping = false;
    waking = null;
    muted = false;
    try { src?.disconnect(); proc?.disconnect(); sink?.disconnect(); micTap?.disconnect(); outBus?.disconnect(); outTap?.disconnect(); } catch { /* already gone */ }
    stream?.getTracks().forEach((t) => t.stop());
    // Let the closing sound finish before the audio stops.
    if (was) setTimeout(() => was.close().catch(() => {}), ending);
    ctx = stream = src = proc = sink = null;
    micTap = outBus = outTap = null;
    preroll.length = 0;
    if (navigator.audioSession) { try { navigator.audioSession.type = "auto"; } catch { /* older */ } }
    set("off");
  }

  function onFrame(data) {
    if (!ctx || muted) return;
    const frame = Float32Array.from(data);
    const ms = (frame.length / ctx.sampleRate) * 1000;
    const level = rms(frame);
    preroll.push(frame);
    while (preroll.length * ms > PREROLL_MS) preroll.shift();
    if (rec) {
      rec.frames.push(frame);
      const said = gate.feed(level, ms);
      if (said === "start") rec.spoke = true;
      // Hands free (a tap, or an interruption by voice): a pause after speech ends the question.
      if (rec.handsFree && said === "end" && rec.spoke) finishRecording();
      else if (rec.auto && !rec.spoke && (performance.now() - rec.started) / 1000 > IDLE_LISTEN_S) {
        rec = null;
        set("ready");
        chime("end");
        onIdle();
      } else if ((performance.now() - rec.started) / 1000 > MAX_SECONDS) finishRecording(true);
      return;
    }
    if (state === "speaking" && bargeIn() && interruptGate.feed(level, ms) === "start") {
      interrupt();
      startRecording({ handsFree: true, spoke: true, withPreroll: true });
    }
  }

  function startRecording({ handsFree = false, spoke = false, withPreroll = false, auto = false } = {}) {
    clearTimeout(relistenTimer);
    if (muted) { rec = null; return; }
    gate.reset();
    if (spoke) gate.talking = true;
    const r = rec = { frames: withPreroll ? [...preroll] : [], started: performance.now(), handsFree, spoke, auto };
    set("listening");
    // The limits above run on mic frames. If the frames stop (the audio taken away), this
    // still ends the listening, so the mic isn't left on under a "Listening" panel.
    clearTimeout(listenTimer);
    listenTimer = setTimeout(() => { if (rec === r) { rec = null; set("ready"); } }, (MAX_SECONDS + 5) * 1000);
  }

  // timedOut: the recording hit its longest length rather than being sent.
  function finishRecording(timedOut = false) {
    const r = rec;
    rec = null;
    if (!r) return;
    const total = r.frames.reduce((n, f) => n + f.length, 0);
    const all = new Float32Array(total);
    let o = 0;
    for (const f of r.frames) { all.set(f, o); o += f.length; }
    // Hands free with no speech noticed by the time it ran out is room noise: a speech-to-text
    // model makes words up from that, so it isn't sent.
    if (total / ctx.sampleRate < 0.3 || (!r.spoke && (rms(all) < 0.004 || (timedOut && r.handsFree)))) {
      set("ready");
      // Hands free, nothing said: no message, and a conversation simply keeps listening.
      if (r.handsFree || r.auto) { if (conversation()) startRecording({ handsFree: true, auto: true }); }
      else onError("I didn't catch that.");
      return;
    }
    const stoppedAt = performance.now();
    const wav = wavBytes(downsample(all, ctx.sampleRate), SEND_RATE);
    runTurn(toBase64(wav), stoppedAt);
  }

  // The button: press interrupts whatever is going on and listens. A long press is hold to
  // talk; a quick tap listens until you pause.
  function press() {
    if (!ctx || state === "off") return;   // still opening (the microphone prompt is up)
    if (muted) { setMuted(false, true); return; }   // the mic button unmutes and listens
    if (napping) {
      // The mic was closed: open it and listen until a pause, as after a tap.
      wake().then(() => { if (ctx && !rec && !turn) startRecording({ handsFree: true }); })
        .catch((err) => { if (!err?.closed) onError(err?.message || "Couldn't open the microphone."); });
      return;
    }
    if (ctx.state !== "running") ctx.resume().catch(() => {});   // "interrupted" on iPhone too
    pressAt = performance.now();
    if (rec) { finishRecording(); pressAt = 0; return; }   // a second tap sends
    interrupt();
    startRecording();
  }

  function release() {
    if (!rec || !pressAt) return;
    const held = performance.now() - pressAt;
    pressAt = 0;
    if (held < TAP_MS) { rec.handsFree = true; return; }
    // Keep a moment after release, so the last word isn't cut.
    clearTimeout(stopTimer);
    const r = rec;
    stopTimer = setTimeout(() => { if (rec === r) finishRecording(); }, 150);
  }

  // Mute closes the microphone (the phone's mic light goes off) and stops any listening; replies
  // still play. Unmute opens it again and, in a conversation, listens.
  function setMuted(on, listenNow = false) {
    on = Boolean(on);
    if (muted === on) return;
    muted = on;
    if (on) {
      clearTimeout(relistenTimer);
      clearTimeout(listenTimer);
      if (rec) { rec = null; if (state === "listening") set("ready"); }
      if (ctx && !napping) {
        try { src?.disconnect(); } catch { /* gone */ }
        stream?.getTracks().forEach((t) => t.stop());
        stream = src = null;
        napping = true;
      }
    }
    onMuted(on);
    onState(state);   // the panel says muted or not
    if (!on && ctx && !turn && state === "ready" && (listenNow || conversation())) {
      wake().then(() => { if (ctx && !muted && state === "ready" && !rec && !turn) startRecording({ handsFree: true, auto: !listenNow }); })
        .catch((err) => { if (!err?.closed) onError(err?.message || "Couldn't open the microphone."); });
    }
  }

  // Stop speaking and cancel the reply in flight, now.
  function interrupt() {
    const t = turn;
    cancelTurn();
    // What it got to say before you cut in is what the next turn knows it said.
    const heardSaid = t ? spokenSoFar(t) : "";
    if (t?.heard) history = historyAfter(history, t.heard, heardSaid);
    if (t?.heard && !t.viaChat) addLog(t.heard, heardSaid);
  }

  // The parts of a reply whose sound had started when it was cut off: the rest was never heard,
  // so the next turn shouldn't take it as said. Each say is stamped with when its sound starts.
  function spokenSoFar(t) {
    const now = ctx ? ctx.currentTime : 0;
    return (t.says || []).filter((x) => x.at != null && x.at <= now + 0.05).map((x) => x.text).join(" ");
  }

  function addLog(heard, said) {
    if (heard) log.push({ role: "user", content: heard });
    if (heard && said) log.push({ role: "assistant", content: said });
  }

  function cancelTurn() {
    for (const s of playing) { try { s.onended = null; s.stop(); } catch { /* not started */ } }
    playing = new Set();
    playAt = 0;
    interruptGate.reset();
    if (turn) {
      turn.cancelled = true;
      turn.abort.abort();
      turn.reader?.cancel().catch(() => {});
      turn = null;
    }
  }

  function play(b64, rate) {
    const data = pcmFloats(b64);
    if (!data.length) return;
    if (turn && turn.firstSound == null) {
      const wait = Math.max(0, playAt - ctx.currentTime, 0.03) * 1000;
      turn.firstSound = Math.round(performance.now() - turn.stoppedAt + wait);
      onFirstSound(turn.firstSound);
    }
    const due = turn?.says?.find((x) => x.at == null);
    if (due) due.at = Math.max(playAt, ctx.currentTime + 0.03);   // when this say's first sound plays
    const buf = ctx.createBuffer(1, data.length, rate);
    buf.getChannelData(0).set(data);
    const node = ctx.createBufferSource();
    node.buffer = buf;
    node.connect(outBus || ctx.destination);
    playAt = Math.max(playAt, ctx.currentTime + 0.03);
    node.start(playAt);
    playAt += buf.duration;
    playing.add(node);
    node.onended = () => { playing.delete(node); maybeDone(); };
    set("speaking");
  }

  // Say words with a voice on this device (speechSynthesis), queued after what's playing.
  // Each utterance stands in the playing set like a sound, so barge in, Stop and the end of
  // the reply work the same as with Discreto's voices.
  function speakHere(text) {
    const dv = deviceVoice();
    const synth = globalThis.speechSynthesis;
    if (!dv || !synth || !text.trim()) return;
    // Only voices that run on this device. Some browsers (Chrome's "Google" voices) send the
    // words to a server to be spoken, and so may the browser's default voice, so always name
    // an on-device voice and say nothing aloud when there is none; the reply stays in the chat.
    const local = synth.getVoices().filter((x) => x.localService === true);
    const lang = (navigator.language || "en").slice(0, 2).toLowerCase();
    const v = local.find((x) => x.name === dv.name) || local.find((x) => x.lang?.toLowerCase().startsWith(lang));
    if (!v) return;
    const u = new SpeechSynthesisUtterance(text);
    u.voice = v; u.lang = v.lang;
    u.rate = Math.min(2, Math.max(0.5, Number(dv.rate) || 1));
    const t = turn;
    const node = { stop: () => synth.cancel(), onended: null, synth: true };
    const mark = t?.says?.find((x) => x.at == null && x.text === text);
    u.onstart = () => {
      if (mark && ctx) mark.at = ctx.currentTime;
      if (t && t === turn && t.firstSound == null) {
        t.firstSound = Math.round(performance.now() - t.stoppedAt);
        onFirstSound(t.firstSound);
      }
    };
    u.onend = u.onerror = () => { if (playing.delete(node)) maybeDone(); };
    node.u = u;   // held, or some browsers drop the utterance and never send its end
    playing.add(node);
    synth.speak(u);
    set("speaking");
    // Safari sometimes sends no end at all (after a cancel, say): once nothing is speaking or
    // queued, the device voice's part of the reply is over.
    if (!synthPoll) {
      synthPoll = setInterval(() => {
        const left = [...playing].filter((n) => n.synth);
        if (!left.length) { clearInterval(synthPoll); synthPoll = null; return; }
        if (!synth.speaking && !synth.pending) {
          left.forEach((n) => playing.delete(n));
          clearInterval(synthPoll); synthPoll = null;
          maybeDone();
        }
      }, 1000);
    }
  }

  function maybeDone() {
    if (turn?.ended && !playing.size) {
      const t = turn;
      turn = null;
      history = historyAfter(history, t.heard, t.uiNote ? `${t.text} ${t.uiNote}` : t.text);
      if (!t.viaChat) addLog(t.heard, t.text);
      set("ready");
      if (t.text) onDone(t.text, { ...(t.timing || {}), first_sound_ms: t.firstSound }, t.models);
      // A conversation goes on: listen again once the reply has finished, unless it failed.
      if (t.text && !t.error && conversation()) {
        clearTimeout(relistenTimer);
        relistenTimer = setTimeout(() => {
          if (ctx && state === "ready" && !rec && !turn && conversation()) startRecording({ handsFree: true, auto: true });
        }, RELISTEN_MS);
      }
    }
  }

  // Be the chat: the words go in as a chat message, and its reply is spoken.
  async function chatTurn(t, audio, models, words = null, reply0 = null) {
    if (reply0 != null) {
      // An answer that came by itself (a background job finished): spoken, nothing heard.
      t.announce = true;
      t.watch(true);
      const body = models ? { text: reply0, models } : { text: reply0 };
      if (cards()) body.ui = true;
      return { res: await speak(body, t.abort.signal) };
    }
    const h = words != null ? { heard: words, stt_ms: 0, models: null }
      : await hear(models ? { audio, models } : { audio }, t.abort.signal);
    if (t.cancelled) return null;
    t.heard = (h?.heard || "").trim();
    t.models = h?.models ? { ...h.models, chat: "this chat's model" } : null;
    if (!t.heard) return { quiet: true };
    onHeard(t.heard, t.models);
    const asked = performance.now();
    t.watch(false);
    // A reply that takes a while doesn't hold the conversation: after LONG_CHAT_MS it goes on
    // in the background (onLater reads it out when it comes) and this listens again.
    const asking = Promise.resolve(askChat(t.heard));
    let later = null;
    const reply = await Promise.race([asking, new Promise((r) => { later = setTimeout(() => r(LATER), LONG_CHAT_MS); })]);
    clearTimeout(later);
    if (t.cancelled) { if (reply === LATER) onLater(asking, t.heard); return null; }
    if (reply === LATER) { onLater(asking, t.heard); return { quiet: true, told: true, relisten: true }; }
    // No reply: the chat said why itself (busy, failed, cut off), so this says nothing more.
    if (!reply) return { quiet: true, told: true };
    t.watch(true);
    t.chatTiming = { stt_ms: h.stt_ms, chat_ms: Math.round(performance.now() - asked) };
    const body = models ? { text: reply, models } : { text: reply };
    if (cards()) body.ui = true;
    return { res: await speak(body, t.abort.signal) };
  }

  async function runTurn(audio, stoppedAt = performance.now(), words = null, reply0 = null) {
    const t = { abort: new AbortController(), reader: null, said: [], heard: "", ended: false, text: "", timing: null,
      stoppedAt, firstSound: null, models: null };
    turn = t;
    set("sending");
    // A reply that goes quiet (a stuck model or voice) is given up after STALL_MS, so the panel
    // doesn't sit on "Thinking" for minutes. Each piece that arrives starts the wait again; a
    // chat reply being written doesn't count, since that's the chat's own work.
    let stall = null;
    t.watch = (on) => {
      clearTimeout(stall);
      if (!on) return;
      stall = setTimeout(() => {
        if (t.cancelled || t !== turn) return;
        t.error = "Voice stopped answering, so I gave up on that one.";
        t.stalled = true;
        t.abort.abort();
        t.reader?.cancel().catch(() => {});
      }, STALL_MS);
    };
    let res;
    const chat = useChat() && hear && askChat && speak;
    t.viaChat = Boolean(chat);
    t.watch(true);
    try {
      const models = picks();
      if (chat) {
        const out = await chatTurn(t, audio, models, words, reply0);
        if (!out) return;
        if (out.quiet) {
          turn = null; set("ready");
          if (out.relisten && conversation()) { startRecording({ handsFree: true, auto: true }); return; }
          if (out.told) return;
          if (conversation()) startRecording({ handsFree: true, auto: true });
          else onError("I didn't catch that.");
          return;
        }
        res = out.res;
      } else {
        const body = words != null ? { text: words, history } : { audio, history };
        if (models) body.models = models;
        if (cards()) body.ui = true;
        res = await send(body, t.abort.signal);
      }
    } catch (err) {
      t.watch(false);
      if (t.cancelled) return;
      turn = null; set("ready"); onError(t.stalled ? t.error : err?.message || "Voice didn't work just now. Tap the mic to try again."); return;
    }
    if (t.cancelled) { res.body?.cancel().catch(() => {}); return; }
    if (!res.ok) {
      turn = null; set("ready");
      onError(res.status === 409 ? "Discreto is paused. Turn it back on with the pause button, then try again." : res.status === 413 || res.status === 422
        ? "That was too long. Keep a question under a minute." : "Voice didn't work just now. Tap the mic to try again.");
      return;
    }
    const lines = lineReader();
    const handle = (ev) => {
      if (t.cancelled) return;
      if ("heard" in ev) { t.heard = ev.heard; t.models = ev.models || null; onHeard(ev.heard, t.models); }
      else if ("say" in ev) {
        t.said.push(ev.say);
        (t.says ||= []).push({ text: ev.say, at: null });
        onSay(ev.say);
        if (deviceVoice()) speakHere(ev.say);
      }
      else if ("pcm" in ev) play(ev.pcm, ev.rate || 24000);
      else if ("ui" in ev) { if (cards()) onUi(ev.ui); }
      else if ("error" in ev) { t.error = ev.error; }
      else if (ev.done) {
        t.text = ev.text || t.said.join(" ");
        t.uiNote = typeof ev.ui_note === "string" ? ev.ui_note.slice(0, 400) : "";
        t.timing = t.chatTiming ? { ...t.chatTiming, first_audio_ms: ev.timing?.first_audio_ms } : ev.timing || null;
      }
    };
    try {
      if (res.body?.getReader) {
        t.reader = res.body.getReader();
        const dec = new TextDecoder();
        for (;;) {
          const { done, value } = await t.reader.read();
          if (done || t.cancelled) break;
          t.watch(true);
          lines.push(dec.decode(value, { stream: true })).forEach(handle);
        }
      } else {
        lines.push(await res.text()).forEach(handle);
      }
      lines.flush().forEach(handle);
    } catch (err) {
      if (!t.cancelled) t.error = t.error || "The connection dropped.";
    }
    t.watch(false);
    if (t.cancelled) return;
    t.ended = true;
    if (t.error) onError(t.error);
    const quiet = !t.heard && !t.error && !t.announce;
    if (quiet && !conversation()) onError("I didn't catch that.");
    maybeDone();
    if (quiet && conversation() && ctx && state === "ready" && !rec && !turn) startRecording({ handsFree: true, auto: true });
  }

  return {
    // Stop: ends a reply, or a listening that isn't wanted (nothing is sent then).
    open, close, press, release, interrupt: () => { interrupt(); rec = null; clearTimeout(relistenTimer); set(ctx ? "ready" : "off"); },
    get state() { return state; },
    // For the speech bubble: the mic and reply analysers, and whether a device voice speaks.
    get taps() { return ctx && micTap ? { mic: micTap, out: outTap, rate: ctx.sampleRate } : null; },
    get deviceSpeaking() { for (const n of playing) if (n.synth) return true; return false; },
    get history() { return history; },
    // Start listening as if the reply had just ended (conversation mode switched on).
    listen() {
      const go = () => { if (ctx && state === "ready" && !rec && !turn) startRecording({ handsFree: true, auto: true }); };
      if (napping) wake().then(go).catch(() => {}); else go();
    },
    // Words from a tap on a live card, sent as your next turn: it cuts in like pressing does.
    say(words) {
      const w = String(words || "").trim().slice(0, 1000);
      if (!ctx || !w) return false;   // false: nothing was sent, so the card can be tapped again
      interrupt();
      rec = null;
      if (napping) {
        return wake().then(() => { if (!ctx || turn) return false; runTurn(null, performance.now(), w); return true; })
          .catch(() => false);
      }
      runTurn(null, performance.now(), w);
      return true;
    },
    get log() { return log; },
    get muted() { return muted; },
    setMuted(on) { setMuted(on); },
    // Speak an answer that arrived by itself (a background job), when nothing else is going
    // on: not while you're talking or a reply plays. False: not now, try again later.
    announce(text) {
      const w = String(text || "").trim();
      if (!ctx || !w || turn || rec?.spoke || state === "speaking" || state === "sending" || !(useChat() && speak)) return false;
      if (rec) { rec = null; set("ready"); }
      clearTimeout(relistenTimer);
      const go = () => { if (ctx && !turn && !rec?.spoke) runTurn(null, performance.now(), null, w); };
      if (napping || ctx.state !== "running") wake().then(go).catch(() => {}); else go();
      return true;
    },
    clearHistory() { history = []; log = []; },
  };
}

// One line on how fast a turn was, for trying models against each other.
export function timingLine(timing, models) {
  const sec = (ms) => `${(ms / 1000).toFixed(2)} s`;
  const parts = [];
  if (timing?.first_sound_ms != null) parts.push(`First sound ${sec(timing.first_sound_ms)} after you stopped`);
  const inside = [];
  if (timing?.stt_ms != null) inside.push(`heard ${sec(timing.stt_ms)}`);
  if (timing?.chat_ms != null) inside.push(`chat reply ${sec(timing.chat_ms)}`);
  if (timing?.first_clause_ms != null) inside.push(`first words ${sec(timing.first_clause_ms)}`);
  if (timing?.first_audio_ms != null) inside.push(`first audio ${sec(timing.first_audio_ms)}`);
  if (inside.length) parts.push(`in Discreto: ${inside.join(", ")}`);
  const used = models ? [models.stt, models.chat, models.tts && (models.tts === "device" ? "voice on this device" : `${models.tts} ${models.voice || ""}`.trim())].filter(Boolean) : [];
  return parts.join("; ") + (parts.length ? "." : "") + (used.length ? ` ${used.join(" · ")}` : "");
}

// The spoken conversation as text for the chat box: what you said and what it answered.
export function transcript(history, label = "Discreto") {
  const lines = [];
  for (const m of history || []) {
    const text = (m.content || "").trim();
    if (!text) continue;
    lines.push(m.role === "user" ? `Me: ${text}` : `${label}: ${text}`);
  }
  return lines.length ? `From a voice conversation:\n${lines.join("\n")}` : "";
}
