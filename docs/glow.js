// The glowing chat box's backdrop: a field of small dots behind the composer that drifts
// slowly, and brightens and swells with the voice (yours and the reply's) while you talk.
// Drawn on this device only. Idle, it draws about 15 frames a second; with a voice or a reply
// under way, every frame. Hidden pages draw nothing, and reduced motion gets one still frame.

const SPACING = 9;

export function glowField({ x, y, w, h, t, k }) {
  // How bright one dot is (0 to 1): strongest just above the box, fading up and to the sides,
  // with a slow wave across it. k (0 to 1) is how loud the voice is right now.
  const up = Math.max(0, (h - y) / h);           // 0 at the bottom, 1 at the top
  const side = (x - w / 2) / (w * (0.55 + 0.25 * k));
  const near = Math.exp(-side * side) * Math.pow(1 - up, 1.6 - 0.6 * k);
  const wave = 0.5 + 0.5 * Math.sin(x * 0.028 + t * 1.1) * Math.cos(y * 0.05 - t * 0.7);
  return Math.max(0, Math.min(1, near * (0.45 + 0.55 * wave) * (0.75 + 0.9 * k)));
}

export function createGlow(canvas, { getLevels = () => null, getHue = () => 262, isBusy = () => false,
  onLevel = () => {}, win = globalThis.window } = {}) {
  const ctx = canvas.getContext("2d");
  let raf = 0, timer = 0, alive = true, last = 0, k = 0, shown = -1;
  const reduce = win?.matchMedia?.("(prefers-reduced-motion: reduce)");
  const visible = () => win?.document?.visibilityState !== "hidden" && !canvas.closest?.("[hidden]");

  function size() {
    const dpr = Math.min(2, win?.devicePixelRatio || 1);
    const w = canvas.clientWidth || 300, h = canvas.clientHeight || 200;
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  function draw(now) {
    const { w, h } = size();
    const still = Boolean(reduce?.matches);
    const lv = getLevels() || {};
    const loud = Math.min(1, Math.max(lv.out || 0, (lv.mic || 0) * 0.9) * 1.6);
    const target = Math.max(loud, isBusy() ? 0.18 : 0);
    k += (target - k) * (target > k ? 0.35 : 0.08);
    if (Math.abs(k - shown) > 0.02) { shown = k; onLevel(k); }
    const t = still ? 0 : now / 1000;
    const hue = getHue();
    ctx.clearRect(0, 0, w, h);
    const g = ctx.createRadialGradient(w / 2, h, 0, w / 2, h, Math.max(w, h) * 0.75);
    g.addColorStop(0, `hsla(${hue}, 80%, 55%, ${0.22 + 0.3 * k})`);
    g.addColorStop(1, `hsla(${hue}, 80%, 55%, 0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    for (let x = SPACING / 2; x < w; x += SPACING) {
      ctx.fillStyle = `hsl(${Math.round(hue - 30 + 70 * (x / w))}, 85%, 68%)`;
      for (let y = SPACING / 2; y < h; y += SPACING) {
        const f = glowField({ x, y, w, h, t, k });
        if (f < 0.04) continue;
        ctx.globalAlpha = Math.min(1, f * 1.1);
        ctx.beginPath();
        ctx.arc(x, y, 0.35 + 1.9 * f, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    return still;
  }

  function frame(ts) {
    raf = 0;
    if (!alive || !visible()) return;
    const now = ts ?? performance.now();
    const still = draw(now);
    last = now;
    if (still) return;
    // Busy or loud: every frame. Idle: about 15 a second is plenty for a slow drift.
    if (k > 0.03 || isBusy()) raf = win.requestAnimationFrame(frame);
    else timer = win.setTimeout(() => { timer = 0; if (alive) raf = win.requestAnimationFrame(frame); }, 66);
  }
  function schedule() { if (!raf && !timer && alive) raf = win.requestAnimationFrame(frame); }

  const onVis = () => schedule();
  win?.document?.addEventListener("visibilitychange", onVis);
  win?.addEventListener?.("resize", onVis);
  reduce?.addEventListener?.("change", onVis);
  schedule();
  return {
    poke: schedule,
    destroy() {
      alive = false;
      if (raf) win.cancelAnimationFrame(raf);
      if (timer) win.clearTimeout(timer);
      win?.document?.removeEventListener("visibilitychange", onVis);
      win?.removeEventListener?.("resize", onVis);
      reduce?.removeEventListener?.("change", onVis);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
  };
}
