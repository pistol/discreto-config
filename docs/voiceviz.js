// The voice panel's speech bubble: a rounded bubble around what you said and what Discreto
// says, whose edges move with the voice in real time. It listens to two taps in this page's
// own audio: your microphone and Discreto's spoken reply. From each it reads loudness, three
// frequency bands, brightness (the spectral centroid) and pitch, smooths them, and maps them:
// loudness swells the bubble, low/mid/high bands ripple its edges at three sizes, brightness
// shifts the color, and pitch sets how fast the ripples run. The tail points at whoever is
// talking. Nothing leaves the page.

const LOW = [80, 300], MID = [300, 2000], HIGH = [2000, 6000];

// Loudness 0 to 1 from a time-domain frame: -60 dB is 0, -10 dB is 1.
export function loudness(time) {
  let s = 0;
  for (let i = 0; i < time.length; i++) s += time[i] * time[i];
  const rms = Math.sqrt(s / (time.length || 1));
  const db = 20 * Math.log10(rms + 1e-8);
  return Math.max(0, Math.min(1, (db + 60) / 50));
}

// Band energies and brightness from a frequency frame in dB (getFloatFrequencyData).
// binHz is sampleRate / fftSize. Bands come back 0 to 1 on the same -60..-10 dB scale.
export function spectrum(freqDb, binHz) {
  const band = ([a, b]) => {
    const i0 = Math.max(1, Math.floor(a / binHz)), i1 = Math.min(freqDb.length - 1, Math.ceil(b / binHz));
    let e = 0, n = 0;
    for (let i = i0; i <= i1; i++) { e += 10 ** (freqDb[i] / 10); n++; }
    const db = 10 * Math.log10(e / (n || 1) + 1e-12);
    return Math.max(0, Math.min(1, (db + 90) / 60));
  };
  let num = 0, den = 0;
  const i0 = Math.floor(80 / binHz), i1 = Math.min(freqDb.length - 1, Math.ceil(8000 / binHz));
  for (let i = Math.max(1, i0); i <= i1; i++) {
    const m = 10 ** (freqDb[i] / 20);
    num += i * binHz * m; den += m;
  }
  const c = den > 0 ? num / den : 300;
  const centroid = Math.max(0, Math.min(1, Math.log(Math.max(c, 300) / 300) / Math.log(8000 / 300)));
  return { low: band(LOW), mid: band(MID), high: band(HIGH), centroid };
}

// Voice pitch by autocorrelation, 70 to 400 Hz. Returns { hz, clarity } or null when the frame
// is too quiet or has no clear pitch.
export function pitch(time, rate) {
  const n = time.length;
  let r0 = 0;
  for (let i = 0; i < n; i++) r0 += time[i] * time[i];
  if (Math.sqrt(r0 / (n || 1)) < 0.01) return null;
  const minLag = Math.floor(rate / 400), maxLag = Math.min(n - 2, Math.ceil(rate / 70));
  const corr = new Float32Array(maxLag + 2);
  let top = 0;
  for (let lag = minLag - 1; lag <= maxLag + 1 && lag < n; lag++) {
    let r = 0;
    for (let i = 0; i + lag < n; i++) r += time[i] * time[i + lag];
    corr[lag] = r * (n / (n - lag));   // unbiased: longer lags overlap fewer samples
    if (lag >= minLag && lag <= maxLag) top = Math.max(top, corr[lag]);
  }
  // The first peak near the highest one: picking the highest alone often lands an octave low.
  let best = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (corr[lag] >= 0.9 * top && corr[lag] >= corr[lag - 1] && corr[lag] >= corr[lag + 1]) { best = lag; break; }
  }
  const bestR = best > 0 ? corr[best] : 0;
  if (best < 0 || bestR / r0 < 0.5) return null;
  // Parabolic interpolation around the peak.
  const a = corr[best - 1], b = bestR, c = corr[best + 1];
  const d = a - 2 * b + c;
  const shift = d ? (0.5 * (a - c)) / d : 0;
  return { hz: rate / (best + shift), clarity: Math.min(1, bestR / r0) };
}

// One step of an attack/release follower: rises fast, falls slower.
export function follow(y, x, dtMs, attackMs = 25, releaseMs = 150) {
  const tau = x > y ? attackMs : releaseMs;
  return y + (x - y) * (1 - Math.exp(-Math.max(0, dtMs) / tau));
}

const ZERO = { level: 0, low: 0, mid: 0, high: 0, centroid: 0.3 };

// Reads the taps each frame and keeps smoothed values for the mic and the reply.
// taps() -> { mic, out, rate } (AnalyserNodes) or null. synth() says a voice on this device
// is speaking, which no tap can hear: then a made-up syllable rhythm stands in.
export function createMeter({ taps = () => null, synth = () => false } = {}) {
  const sm = { mic: { ...ZERO }, out: { ...ZERO }, hz: 0, hzRate: 0 };
  let last = 0, td = null, fd = null;
  const read = (an, rate) => {
    if (!an) return ZERO;
    if (!td || td.length !== an.fftSize) td = new Float32Array(an.fftSize);
    if (!fd || fd.length !== an.frequencyBinCount) fd = new Float32Array(an.frequencyBinCount);
    an.getFloatTimeDomainData(td);
    an.getFloatFrequencyData(fd);
    const lv = loudness(td);
    if (lv < 0.05) return ZERO;
    return { level: lv, ...spectrum(fd, rate / an.fftSize), time: td };
  };
  let odd = false;
  return {
    update(now) {
      const dt = last ? Math.min(100, now - last) : 16;
      last = now;
      const tp = taps();
      const rate = tp?.rate || 48000;
      const raw = { mic: read(tp?.mic, rate), out: read(tp?.out, rate) };
      if (synth() && raw.out.level === 0) {
        const t = now / 1000;
        const syl = Math.max(0, Math.sin(t * 2 * Math.PI * 3.1) * 0.6 + Math.sin(t * 2 * Math.PI * 1.3) * 0.4);
        raw.out = { level: 0.35 + 0.4 * syl, low: 0.5 * syl, mid: 0.4 + 0.4 * syl, high: 0.2 * syl, centroid: 0.45 };
      }
      for (const k of ["mic", "out"]) {
        const s = sm[k], x = raw[k];
        s.level = follow(s.level, x.level, dt, 25, 150);
        for (const b of ["low", "mid", "high"]) s[b] = follow(s[b], x[b], dt, 30, 180);
        s.centroid = follow(s.centroid, x.centroid, dt, 120, 120);
      }
      // Pitch every other frame, from whoever is louder.
      odd = !odd;
      const who = raw.out.level >= raw.mic.level ? raw.out : raw.mic;
      if (odd && who.time) {
        // Every other sample is plenty for a voice's pitch, and four times cheaper.
        const half = new Float32Array(who.time.length >> 1);
        for (let i = 0; i < half.length; i++) half[i] = who.time[2 * i];
        const p = pitch(half, rate / 2);
        if (p && p.clarity > 0.8) {
          sm.hz = sm.hz ? follow(sm.hz, p.hz, dt * 2, 120, 120) : p.hz;
          sm.hzRate = follow(sm.hzRate, p.hz, dt * 2, 4000, 4000) || p.hz;   // the slow middle
        }
      }
      return this.levels;
    },
    get levels() {
      const pd = sm.hzRate ? Math.max(-1, Math.min(1, Math.log2(sm.hz / sm.hzRate) * 3)) : 0;
      return { mic: sm.mic.level, out: sm.out.level, low: Math.max(sm.out.low, sm.mic.low), mid: sm.out.mid,
        high: Math.max(sm.out.high, sm.mic.high), centroid: sm.out.level >= sm.mic.level ? sm.out.centroid : sm.mic.centroid,
        pitch: pd, micBands: sm.mic, outBands: sm.out };
    },
  };
}

// Where the tail sits along the bottom edge (0 left, 1 right) for a speaker.
export function tailFor(state) {
  return state === "listening" ? 0.82 : 0.18;
}

// The bubble's outline points: a rounded rectangle (w x h, corner radius cr) whose top and
// bottom edges ripple with the bands. Pure, so it can be tested.
export function bubbleEdge({ w, h, cr = 18, t = 0, bands = {}, swell = 0, speed = 1, step = 6 }) {
  const amp = (x) => {
    const u = x / w;
    const env = Math.sin(Math.PI * u);   // still at the corners
    return env * (
      (bands.low || 0) * 5 * Math.sin(u * Math.PI * 2 + t * 2.2 * speed) +
      (bands.mid || 0) * 3 * Math.sin(u * Math.PI * 5 - t * 4.1 * speed) +
      (bands.high || 0) * 1.6 * Math.sin(u * Math.PI * 11 + t * 7.3 * speed));
  };
  const g = swell * 4;
  const top = [], bottom = [];
  for (let x = cr; x <= w - cr + 0.01; x += step) {
    top.push([x, -g - amp(x)]);
    bottom.push([x, h + g + amp(w - x) * 0.8]);   // a mirrored ripple, so the edges differ
  }
  return { top, bottom, grow: g };
}

const hsl = (h, s, l, a = 1) => `hsla(${h}, ${s}%, ${l}%, ${a})`;

// Draws the bubble for a box cssW x cssH, with pad spare above and below for the swell and
// the tail. Pure drawing on a 2D context.
export function drawBubble(ctx, cssW, cssH, pad, { now, state, hue, loud, bands, speed, tail, still }) {
  const st = state;
  const w = cssW - 4, h = cssH - 4;
  ctx.save();
  ctx.translate(2, pad + 2);
  const { top, bottom } = bubbleEdge({ w, h, t: now / 1000, bands, swell: still ? 0 : loud, speed });
  const cr = 18;
  ctx.beginPath();
  ctx.moveTo(0, cr);
  ctx.quadraticCurveTo(0, top[0][1], cr, top[0][1]);
  for (const p of top) ctx.lineTo(p[0], p[1]);
  const tr = top[top.length - 1], br = bottom[bottom.length - 1];
  ctx.quadraticCurveTo(w, tr[1], w, cr);
  ctx.lineTo(w, h - cr);
  ctx.quadraticCurveTo(w, br[1], w - cr, br[1]);
  // The bottom edge back to the left, with the tail where the speaker is.
  const tx = Math.max(cr + 12, Math.min(w - cr - 12, tail * w));
  const tip = tx + (tail - 0.5) * 16;
  let tailDone = false;
  for (let i = bottom.length - 1; i >= 0; i--) {
    const [x, y] = bottom[i];
    if (Math.abs(x - tx) < 9) {
      if (!tailDone) { ctx.lineTo(tx + 9, y); ctx.lineTo(tip, y + 12); ctx.lineTo(tx - 9, y); tailDone = true; }
      continue;
    }
    ctx.lineTo(x, y);
  }
  const bl = bottom[0];
  ctx.quadraticCurveTo(0, bl[1], 0, h - cr);
  ctx.closePath();

  const fill = ctx.createLinearGradient(0, 0, w, h);
  fill.addColorStop(0, hsl(hue, 70, 60, 0.14 + 0.12 * loud));
  fill.addColorStop(1, hsl(hue + 30, 70, 55, 0.08 + 0.1 * loud));
  ctx.fillStyle = fill;
  ctx.fill();
  // A glow: one wide faint stroke and one thin bright one.
  ctx.lineJoin = "round";
  ctx.lineWidth = 6;
  ctx.strokeStyle = hsl(hue, 80, 65, 0.06 + 0.22 * loud);
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = hsl(hue, 70, 62, 0.35 + 0.5 * loud);
  ctx.stroke();

  // Thinking: a light runs along the edge.
  if (st === "sending" && !still) {
    const u = ((now / 1200) % 1);
    const x = u * w;
    const g = ctx.createRadialGradient(x, 0, 0, x, 0, 60);
    g.addColorStop(0, hsl(hue, 90, 78, 0.95));
    g.addColorStop(1, hsl(hue, 90, 78, 0));
    ctx.lineWidth = 3;
    ctx.strokeStyle = g;
    ctx.stroke();   // only along the edge
  }
  ctx.restore();
}

// The live bubble. getState() is the voice state ("off", "ready", "listening", "sending",
// "speaking"); getHue() the avatar's hue; meter is a createMeter().
export function createBubble(canvas, { meter, getState = () => "ready", getHue = () => 168, userHue = 257, win = globalThis.window } = {}) {
  const ctx = canvas.getContext("2d");
  let raf = 0, alive = true, tail = 0.18, mix = 0;
  const reduce = win?.matchMedia?.("(prefers-reduced-motion: reduce)");
  const box = canvas.parentElement;

  function frame(ts) {
    raf = 0;
    if (!alive || win.document.visibilityState === "hidden" || canvas.closest("[hidden]")) return;
    const now = ts ?? performance.now();
    const st = getState();
    const lv = meter.update(now);
    const still = Boolean(reduce?.matches);
    const cssW = box.clientWidth, cssH = box.clientHeight;
    const pad = 22;
    const dpr = Math.min(2, win.devicePixelRatio || 1);
    const W = Math.round((cssW) * dpr), H = Math.round((cssH + pad * 2) * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH + pad * 2);

    // Who speaks: blend the color toward the user's while listening.
    const userTalks = st === "listening" || lv.mic > lv.out + 0.05;
    mix += ((userTalks ? 1 : 0) - mix) * 0.12;
    tail += (tailFor(userTalks ? "listening" : "speaking") - tail) * 0.12;
    const baseHue = getHue();
    const hueA = baseHue + (lv.centroid - 0.35) * 50;
    const hue = hueA + (((userHue - hueA + 540) % 360) - 180) * mix;
    const loud = Math.max(lv.out, lv.mic);
    const bands = still ? {} : (userTalks ? lv.micBands : lv.outBands);
    const speed = 1 + Math.max(-0.5, lv.pitch) * 0.8;

    drawBubble(ctx, cssW, cssH, pad, { now, state: st, hue, loud, bands, speed, tail, still });

    const busy = st === "listening" || st === "speaking" || st === "sending" || loud > 0.02 || Math.abs(mix - Math.round(mix)) > 0.01;
    if (busy || !still) schedule(busy ? 0 : 1);
  }
  // Quiet: a few frames a second is enough; busy: every frame.
  let slow = 0;
  function schedule(lazy) {
    if (raf || !alive) return;
    if (lazy) { clearTimeout(slow); slow = setTimeout(() => { if (!raf) raf = win.requestAnimationFrame(frame); }, 250); return; }
    raf = win.requestAnimationFrame(frame);
  }
  const wake = () => schedule(0);
  win.document.addEventListener("visibilitychange", wake);
  schedule(0);
  return {
    wake,
    destroy() {
      alive = false;
      clearTimeout(slow);
      if (raf) win.cancelAnimationFrame(raf);
      win.document.removeEventListener("visibilitychange", wake);
    },
  };
}
