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
export const HISTORY_TURNS = 6;          // question and answer pairs sent back as context
const FRAME = 2048;                      // samples per mic frame, ~43 ms at 48 kHz
const PREROLL_MS = 400;                  // kept from before speech is noticed, so no word is cut
const TAP_MS = 300;                      // a press shorter than this is a tap: talk until you stop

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
  constructor({ startMs = 250, endMs = 800, minLevel = 0.03, endLevel = 0.015, ratio = 4 } = {}) {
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

// ---- The voice session ----

// send(body, signal) -> Response. Callbacks: onState(state), onHeard(text), onSay(text),
// onDone(text, timing), onError(message). bargeIn() says whether talking interrupts.
// States: "off", "ready", "listening", "sending", "speaking".
export function createVoice({ send, onState = () => {}, onHeard = () => {}, onSay = () => {},
  onDone = () => {}, onError = () => {}, bargeIn = () => true } = {}) {
  let ctx = null, stream = null, src = null, proc = null, sink = null;
  let state = "off", history = [];
  let rec = null;                 // { frames, started, tap, spoke } while recording
  const preroll = [];             // recent mic frames
  let turn = null;                // { abort, reader, said, heard, ended }
  let playing = new Set(), playAt = 0;
  const gate = new SpeechGate();
  const interruptGate = new SpeechGate({ startMs: 250 });
  let pressAt = 0, stopTimer = null;

  const set = (s) => { if (state !== s) { state = s; onState(s); } };

  async function open() {
    if (ctx) return;
    // Safari: play and record together, on the speaker, with the mic's echo cancelling on.
    if (navigator.audioSession) { try { navigator.audioSession.type = "play-and-record"; } catch { /* older */ } }
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (err) {
      close();
      throw new Error(err?.name === "NotAllowedError"
        ? "Discreto needs the microphone. Allow it for this page, then try again."
        : "Couldn't open the microphone.");
    }
    src = ctx.createMediaStreamSource(stream);
    proc = ctx.createScriptProcessor(FRAME, 1, 1);
    sink = ctx.createGain();
    sink.gain.value = 0;
    proc.onaudioprocess = (e) => onFrame(e.inputBuffer.getChannelData(0));
    src.connect(proc); proc.connect(sink); sink.connect(ctx.destination);
    set("ready");
  }

  function close() {
    cancelTurn();
    rec = null;
    clearTimeout(stopTimer);
    try { src?.disconnect(); proc?.disconnect(); sink?.disconnect(); } catch { /* already gone */ }
    stream?.getTracks().forEach((t) => t.stop());
    ctx?.close().catch(() => {});
    ctx = stream = src = proc = sink = null;
    preroll.length = 0;
    if (navigator.audioSession) { try { navigator.audioSession.type = "auto"; } catch { /* older */ } }
    set("off");
  }

  function onFrame(data) {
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
      else if ((performance.now() - rec.started) / 1000 > MAX_SECONDS) finishRecording();
      return;
    }
    if (state === "speaking" && bargeIn() && interruptGate.feed(level, ms) === "start") {
      interrupt();
      startRecording({ handsFree: true, spoke: true, withPreroll: true });
    }
  }

  function startRecording({ handsFree = false, spoke = false, withPreroll = false } = {}) {
    gate.reset();
    if (spoke) gate.talking = true;
    rec = { frames: withPreroll ? [...preroll] : [], started: performance.now(), handsFree, spoke };
    set("listening");
  }

  function finishRecording() {
    const r = rec;
    rec = null;
    if (!r) return;
    const total = r.frames.reduce((n, f) => n + f.length, 0);
    const all = new Float32Array(total);
    let o = 0;
    for (const f of r.frames) { all.set(f, o); o += f.length; }
    if (total / ctx.sampleRate < 0.3 || (!r.spoke && rms(all) < 0.004)) {
      set("ready");
      onError("I didn't catch that. Hold the button while you talk.");
      return;
    }
    const wav = wavBytes(downsample(all, ctx.sampleRate), SEND_RATE);
    runTurn(toBase64(wav));
  }

  // The button: press interrupts whatever is going on and listens. A long press is hold to
  // talk; a quick tap listens until you pause.
  function press() {
    if (!ctx) return;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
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

  // Stop speaking and cancel the reply in flight, now.
  function interrupt() {
    const t = turn;
    cancelTurn();
    // What it got to say before you cut in is what the next turn knows it said.
    if (t?.heard) history = historyAfter(history, t.heard, t.said.join(" "));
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
    const buf = ctx.createBuffer(1, data.length, rate);
    buf.getChannelData(0).set(data);
    const node = ctx.createBufferSource();
    node.buffer = buf;
    node.connect(ctx.destination);
    playAt = Math.max(playAt, ctx.currentTime + 0.03);
    node.start(playAt);
    playAt += buf.duration;
    playing.add(node);
    node.onended = () => { playing.delete(node); maybeDone(); };
    set("speaking");
  }

  function maybeDone() {
    if (turn?.ended && !playing.size) {
      const t = turn;
      turn = null;
      history = historyAfter(history, t.heard, t.text);
      set("ready");
      if (t.text) onDone(t.text, t.timing);
    }
  }

  async function runTurn(audio) {
    const t = { abort: new AbortController(), reader: null, said: [], heard: "", ended: false, text: "", timing: null };
    turn = t;
    set("sending");
    let res;
    try {
      res = await send({ audio, history }, t.abort.signal);
    } catch (err) {
      if (t.cancelled) return;
      turn = null; set("ready"); onError(err?.message || "Voice failed."); return;
    }
    if (t.cancelled) { res.body?.cancel().catch(() => {}); return; }
    if (!res.ok) {
      turn = null; set("ready");
      onError(res.status === 409 ? "Discreto is paused." : res.status === 413 || res.status === 422
        ? "That was too long. Keep a question under a minute." : `Voice failed (${res.status}).`);
      return;
    }
    const lines = lineReader();
    const handle = (ev) => {
      if (t.cancelled) return;
      if ("heard" in ev) { t.heard = ev.heard; onHeard(ev.heard); }
      else if ("say" in ev) { t.said.push(ev.say); onSay(ev.say); }
      else if ("pcm" in ev) play(ev.pcm, ev.rate || 24000);
      else if ("error" in ev) { t.error = ev.error; }
      else if (ev.done) { t.text = ev.text || t.said.join(" "); t.timing = ev.timing || null; }
    };
    try {
      if (res.body?.getReader) {
        t.reader = res.body.getReader();
        const dec = new TextDecoder();
        for (;;) {
          const { done, value } = await t.reader.read();
          if (done || t.cancelled) break;
          lines.push(dec.decode(value, { stream: true })).forEach(handle);
        }
      } else {
        lines.push(await res.text()).forEach(handle);
      }
      lines.flush().forEach(handle);
    } catch (err) {
      if (!t.cancelled) t.error = t.error || "The connection dropped.";
    }
    if (t.cancelled) return;
    t.ended = true;
    if (t.error) onError(t.error);
    if (!t.heard && !t.error) onError("I didn't catch that.");
    maybeDone();
  }

  return {
    open, close, press, release, interrupt: () => { interrupt(); set(ctx ? "ready" : "off"); },
    get state() { return state; },
    get history() { return history; },
    clearHistory() { history = []; },
  };
}
