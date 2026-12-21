// Discreto's avatar: a small, soft creature drawn on a canvas in this page. It breathes and
// blinks when idle, leans in while you talk, looks up and juggles three dots while it thinks,
// and its mouth and body move with its own voice. Everything runs here: no images, no fonts,
// no network. The look is a handful of numbers (shape, color, face, one extra), kept on this
// device, and it can follow the chat's personality.
//
// Cheap on battery: drawing stops when the page is hidden or the avatar is off screen, an idle
// avatar draws about 20 times a second, and Calm (or the system's Reduce Motion) draws only
// when something changes.

export const AVATAR_KEY = "discreto.avatar";
export const SHAPES = [
  { id: "pebble", name: "Pebble" },
  { id: "drop", name: "Drop" },
  { id: "cloud", name: "Cloud" },
];
export const FACES = [
  { id: "warm", name: "Warm" },
  { id: "calm", name: "Calm" },
  { id: "curious", name: "Curious" },
  { id: "bright", name: "Bright" },
];
export const EXTRAS = [
  { id: "none", name: "None" },
  { id: "glasses", name: "Glasses" },
  { id: "headphones", name: "Headphones" },
  { id: "beanie", name: "Beanie" },
  { id: "sprout", name: "Sprout" },
];
export const HUES = [168, 200, 230, 262, 300, 340, 18, 40];
export const STATES = ["idle", "listening", "thinking", "speaking"];

// How each personality looks when the avatar follows the chat's personality.
export const STYLE_LOOKS = {
  chief: { hue: 168, face: "warm", extra: "none" },
  direct: { hue: 210, face: "calm", extra: "none" },
  candid: { hue: 28, face: "curious", extra: "none" },
  teacher: { hue: 230, face: "warm", extra: "glasses" },
  playful: { hue: 320, face: "bright", extra: "sprout" },
};

export const AVATAR_DEFAULT = Object.freeze({
  on: false,          // show the avatar at the top of the chat
  bubble: false,      // the voice panel's speech bubble moves with the voice
  shape: "pebble", hue: 168, face: "warm", extra: "none",
  follow: true,       // color, face and extra follow the chat's personality
  calm: false,        // still poses only, as with Reduce Motion
});

const ids = (list) => list.map((x) => x.id);
const pick = (v, list, d) => (ids(list).includes(v) ? v : d);

// A saved look, cleaned: anything odd falls back to the default, so a bad value can't break
// the page.
export function normalizeAvatar(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const hue = Number(r.hue);
  return {
    on: r.on === true,
    bubble: r.bubble === true,
    shape: pick(r.shape, SHAPES, AVATAR_DEFAULT.shape),
    hue: Number.isFinite(hue) ? ((Math.round(hue) % 360) + 360) % 360 : AVATAR_DEFAULT.hue,
    face: pick(r.face, FACES, AVATAR_DEFAULT.face),
    extra: pick(r.extra, EXTRAS, AVATAR_DEFAULT.extra),
    follow: r.follow !== false,
    calm: r.calm === true,
  };
}

export function loadAvatar(store = globalThis.localStorage) {
  try { return normalizeAvatar(JSON.parse(store?.getItem(AVATAR_KEY) || "null")); } catch { return normalizeAvatar(null); }
}

export function saveAvatar(look, store = globalThis.localStorage) {
  const clean = normalizeAvatar(look);
  try { store?.setItem(AVATAR_KEY, JSON.stringify(clean)); } catch { /* private mode */ }
  return clean;
}

// The look actually drawn: the person's picks, with the personality's color, face and extra
// when it follows the chat's personality.
export function effectiveLook(look, styleId) {
  const l = normalizeAvatar(look);
  const s = l.follow ? STYLE_LOOKS[styleId] : null;
  return s ? { ...l, ...s } : l;
}

// What each state does to the body, blended over about a quarter second when it changes.
export const POSES = {
  idle:      { breath: 0.035, breathHz: 0.25, lean: 0,    eyes: 1,    lookX: 0,     lookY: 0,    wobble: 0.012, dots: 0, mouth: 0 },
  listening: { breath: 0.02,  breathHz: 0.35, lean: 0.05, eyes: 1.18, lookX: 0,     lookY: 0.05, wobble: 0.02,  dots: 0, mouth: 0.05 },
  thinking:  { breath: 0.025, breathHz: 0.5,  lean: 0,    eyes: 0.85, lookX: -0.35, lookY: -0.5, wobble: 0.015, dots: 1, mouth: 0 },
  speaking:  { breath: 0.02,  breathHz: 0.3,  lean: 0.02, eyes: 1,    lookX: 0,     lookY: 0,    wobble: 0.02,  dots: 0, mouth: 0.15 },
};
const POSE_KEYS = Object.keys(POSES.idle);

export function blendPose(a, b, k) {
  const t = Math.max(0, Math.min(1, k));
  const out = {};
  for (const key of POSE_KEYS) out[key] = a[key] + (b[key] - a[key]) * t;
  return out;
}

// The outline's radius at angle th (0 is to the right, angles go clockwise on screen), before
// breathing and voice. 1 is a circle.
export function shapeRadius(shape, th) {
  if (shape === "drop") {
    // Pointed a little at the top (th = -PI/2), fuller at the bottom.
    const up = Math.max(0, -Math.sin(th));
    return 1 + 0.16 * up ** 3 - 0.05 * Math.max(0, Math.sin(th));
  }
  // Cloud: puffs all round, flatter underneath.
  if (shape === "cloud") return 0.97 + 0.1 * Math.abs(Math.cos(3 * th + 0.5)) - 0.06 * Math.max(0, Math.sin(th)) ** 2;
  // Pebble: a touch wider than tall, flatter at the bottom.
  return 1 + 0.05 * Math.cos(2 * th) - 0.03 * Math.max(0, Math.sin(th)) ** 2;
}

// Smooth value noise on a circle, so the outline drifts without a pattern.
function drift(th, t, seed) {
  return Math.sin(3 * th + t * 0.9 + seed) * 0.5 + Math.sin(5 * th - t * 1.3 + seed * 2) * 0.3 + Math.sin(2 * th + t * 0.5) * 0.2;
}

// The outline as points around the centre (cx, cy), radius r. levels: { out, mic, low, high }
// (0 to 1, already smoothed). Pure, so it can be tested.
export function outline({ shape = "pebble", cx = 0, cy = 0, r = 1, t = 0, pose = POSES.idle, levels = {}, n = 28, still = false }) {
  const pts = [];
  const breathe = still ? 0 : Math.sin(t * Math.PI * 2 * pose.breathHz) * pose.breath;
  const out = levels.out || 0, mic = levels.mic || 0;
  // Speaking: squash and stretch with the voice. Listening: a ripple from the bottom edge.
  const sx = 1 + pose.lean + (still ? 0 : 0.06 * out) + breathe * 0.5;
  const sy = 1 + pose.lean - (still ? 0 : 0.04 * out) + breathe;
  for (let i = 0; i < n; i++) {
    const th = (i / n) * Math.PI * 2;
    let k = shapeRadius(shape, th);
    if (!still) {
      k += drift(th, t, 1.7) * (pose.wobble + 0.03 * (levels.high || 0));
      const below = Math.max(0, Math.sin(th));
      k += below * mic * 0.08 * Math.sin(th * 6 - t * 9);
    }
    pts.push([cx + Math.cos(th) * r * k * sx, cy + Math.sin(th) * r * k * sy]);
  }
  return pts;
}

// When to blink next: every 3 to 6 seconds, sometimes twice.
export function nextBlink(now, rand = Math.random) {
  return now + 3000 + rand() * 3000;
}

// The eyelid at time now (ms) for a blink that started at `at`: 1 open, 0 shut. A blink lasts
// 140 ms.
export function lid(now, at) {
  const d = now - at;
  if (d < 0 || d > 140) return 1;
  return Math.abs(d - 70) / 70;
}

function smoothPath(ctx, pts) {
  const n = pts.length;
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  let m = mid(pts[n - 1], pts[0]);
  ctx.beginPath();
  ctx.moveTo(m[0], m[1]);
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    m = mid(p, q);
    ctx.quadraticCurveTo(p[0], p[1], m[0], m[1]);
  }
  ctx.closePath();
}

const hsl = (h, s, l, a = 1) => `hsla(${h}, ${s}%, ${l}%, ${a})`;

// Draws one frame. size is the canvas's CSS size; the context is already scaled.
export function drawAvatar(ctx, size, { look, t, now, pose, levels = {}, blinkAt = -1e9, still = false }) {
  const cx = size / 2, cy = size * 0.54, r = size * 0.33;
  const h = look.hue;
  ctx.clearRect(0, 0, size, size);

  // A soft halo that brightens with either voice.
  const lvl = Math.max(levels.out || 0, (levels.mic || 0) * 0.8);
  const halo = ctx.createRadialGradient(cx, cy, r * 0.6, cx, cy, r * 1.45);
  halo.addColorStop(0, hsl(h, 70, 60, 0.18 + 0.35 * lvl));
  halo.addColorStop(1, hsl(h, 70, 60, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);

  const pts = outline({ shape: look.shape, cx, cy, r, t, pose, levels, still });
  // Body: lit from the top left, a fuzzy rim from two faint outlines.
  const body = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.45, r * 0.1, cx, cy, r * 1.15);
  body.addColorStop(0, hsl(h, 55, 86));
  body.addColorStop(0.55, hsl(h, 50, 68));
  body.addColorStop(1, hsl(h, 45, 48));
  smoothPath(ctx, pts);
  ctx.fillStyle = body;
  ctx.fill();
  ctx.lineWidth = Math.max(1, size * 0.025);
  ctx.strokeStyle = hsl(h, 60, 90, 0.35);
  ctx.stroke();
  ctx.lineWidth = Math.max(1, size * 0.012);
  ctx.strokeStyle = hsl(h, 40, 30, 0.35);
  ctx.stroke();

  if (look.extra === "sprout") drawSprout(ctx, pts, size, h);
  if (look.extra === "beanie") drawBeanie(ctx, cx, cy, r, h);

  // Face.
  const ink = hsl(h, 35, 16);
  const ex = r * 0.34, ey = cy - r * 0.08 + pose.lookY * r * 0.12;
  const lx = pose.lookX * r * 0.1;
  const open = Math.max(0.08, pose.eyes * lid(now, blinkAt) * (look.face === "calm" ? 0.55 : 1));
  const er = r * (look.face === "bright" ? 0.11 : 0.095);
  ctx.fillStyle = ink;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(cx + side * ex + lx, ey, er * 0.85, er * open, 0, 0, Math.PI * 2);
    ctx.fill();
    if (open > 0.5) {   // a catch-light
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.beginPath();
      ctx.arc(cx + side * ex + lx - er * 0.3, ey - er * 0.35 * open, er * 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = ink;
    }
  }
  if (look.face === "curious") {
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(1, size * 0.02);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx + ex - er, ey - er * 2.1);
    ctx.lineTo(cx + ex + er, ey - er * 2.6);
    ctx.stroke();
  }
  if (look.face === "warm" || look.face === "bright") {
    ctx.fillStyle = hsl(350, 80, 70, 0.45);
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(cx + side * r * 0.55, cy + r * 0.18, r * 0.12, r * 0.07, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  drawMouth(ctx, look.face, cx, cy + r * 0.25, r, pose.mouth + 0.5 * (levels.mid ?? levels.out ?? 0), ink, size);

  if (look.extra === "glasses") drawGlasses(ctx, cx, ey, ex, er, size, h);
  if (look.extra === "headphones") drawHeadphones(ctx, cx, cy, r, size, h);

  // Thinking: three dots circle above the head.
  if (pose.dots > 0.02) {
    for (let i = 0; i < 3; i++) {
      const a = (still ? 0 : t * 2.2) + (i * Math.PI * 2) / 3;
      const x = cx + Math.cos(a) * r * 0.55, y = cy - r * 1.1 + Math.sin(a) * r * 0.12;
      ctx.fillStyle = hsl(h, 65, 78, pose.dots * (0.7 + 0.3 * Math.sin(a)));
      ctx.beginPath();
      ctx.arc(x, y, r * 0.09, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawMouth(ctx, face, x, y, r, opening, ink, size) {
  const o = Math.max(0, Math.min(1, opening));
  const w = r * (face === "bright" ? 0.3 : 0.22);
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = Math.max(1, size * 0.02);
  ctx.lineCap = "round";
  if (o > 0.12) {
    // Talking: an open mouth whose height follows the voice.
    ctx.beginPath();
    ctx.ellipse(x, y, w * 0.6, r * 0.04 + r * 0.16 * o, 0, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  if (face === "calm") { ctx.moveTo(x - w * 0.7, y); ctx.lineTo(x + w * 0.7, y); }
  else if (face === "curious") ctx.arc(x, y, r * 0.06, 0, Math.PI * 2);
  else ctx.arc(x, y - w * 0.55, w, Math.PI * 0.2, Math.PI * 0.8);
  ctx.stroke();
}

function drawGlasses(ctx, cx, ey, ex, er, size, h) {
  ctx.strokeStyle = hsl(h, 30, 20, 0.9);
  ctx.lineWidth = Math.max(1, size * 0.018);
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.arc(cx + side * ex, ey, er * 2, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(cx - ex + er * 2, ey);
  ctx.lineTo(cx + ex - er * 2, ey);
  ctx.stroke();
}

function drawHeadphones(ctx, cx, cy, r, size, h) {
  ctx.strokeStyle = hsl(h + 180, 25, 25, 0.95);
  ctx.lineWidth = Math.max(1.5, size * 0.04);
  ctx.beginPath();
  ctx.arc(cx, cy, r * 1.08, Math.PI * 1.08, Math.PI * 1.92);
  ctx.stroke();
  ctx.fillStyle = hsl(h + 180, 30, 30);
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(cx + side * r * 1.02, cy - r * 0.05, r * 0.14, r * 0.24, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawBeanie(ctx, cx, cy, r, h) {
  ctx.fillStyle = hsl(h + 150, 45, 45);
  ctx.beginPath();
  ctx.ellipse(cx, cy - r * 0.72, r * 0.72, r * 0.42, 0, Math.PI, 0);
  ctx.fill();
  ctx.fillRect(cx - r * 0.76, cy - r * 0.76, r * 1.52, r * 0.16);
  ctx.beginPath();
  ctx.arc(cx, cy - r * 1.16, r * 0.12, 0, Math.PI * 2);
  ctx.fill();
}

function drawSprout(ctx, pts, size, h) {
  let top = pts[0];
  for (const p of pts) if (p[1] < top[1]) top = p;
  const [x, y] = top;
  ctx.strokeStyle = hsl(120, 40, 35);
  ctx.lineWidth = Math.max(1, size * 0.02);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x, y + size * 0.01);
  ctx.quadraticCurveTo(x + size * 0.02, y - size * 0.06, x, y - size * 0.1);
  ctx.stroke();
  ctx.fillStyle = hsl(110, 50, 55);
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(x + side * size * 0.04, y - size * 0.1, size * 0.045, size * 0.022, side * -0.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

// A live avatar on a canvas. getLevels() gives the smoothed voice levels ({ out, mic, low,
// mid, high }, 0 to 1) or nothing. Returns { setState, setLook, redraw, destroy }.
export function createAvatar(canvas, { look, getLevels = () => null, win = globalThis.window } = {}) {
  const ctx = canvas.getContext("2d");
  let cur = look;
  let state = "idle", from = POSES.idle, to = POSES.idle, changedAt = 0;
  let blinkAt = -1e9, nextAt = 0, raf = 0, lastDraw = 0, seen = true, alive = true;
  const reduce = win?.matchMedia?.("(prefers-reduced-motion: reduce)");
  const still = () => Boolean(cur?.calm || reduce?.matches);
  const visible = () => seen && win?.document?.visibilityState !== "hidden" && !canvas.closest?.("[hidden]");

  function size() {
    const css = canvas.clientWidth || 48;
    const dpr = Math.min(2, win?.devicePixelRatio || 1);
    const px = Math.round(css * dpr);
    if (canvas.width !== px) { canvas.width = px; canvas.height = px; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return css;
  }

  function frame(ts) {
    raf = 0;
    if (alive && !canvas.isConnected) { api.destroy(); return; }   // its page section was redrawn
    if (!alive || !visible()) return;
    const now = ts ?? performance.now();
    const lv = getLevels() || {};
    const loud = Math.max(lv.out || 0, lv.mic || 0) > 0.02;
    // Idle and quiet: about 20 frames a second is plenty for breathing.
    const quiet = state === "idle" && !loud && now - changedAt > 400;
    if (quiet && now - lastDraw < 48) { schedule(); return; }
    lastDraw = now;
    if (!still() && now > nextAt) { blinkAt = now; nextAt = nextBlink(now); }
    const k = (now - changedAt) / 260;
    const pose = blendPose(from, to, k * k * (3 - 2 * k));
    drawAvatar(ctx, size(), { look: cur, t: now / 1000, now, pose, levels: still() ? {} : lv, blinkAt, still: still() });
    if (!still() || k < 1) schedule();
  }
  function schedule() { if (!raf && alive && visible()) raf = win.requestAnimationFrame(frame); }

  const onVis = () => schedule();
  win?.document?.addEventListener("visibilitychange", onVis);
  const io = win?.IntersectionObserver ? new win.IntersectionObserver((es) => { seen = es.some((e) => e.isIntersecting); schedule(); }) : null;
  io?.observe(canvas);
  reduce?.addEventListener?.("change", onVis);

  schedule();
  const api = {
    get state() { return state; },
    setState(s) {
      const next = POSES[s] ? s : "idle";
      if (next === state) return;
      const now = performance.now();
      const k = Math.min(1, (now - changedAt) / 260);
      from = blendPose(from, to, k);
      to = POSES[next];
      state = next;
      changedAt = now;
      schedule();
    },
    setLook(l) { cur = l; changedAt = performance.now(); schedule(); },
    redraw() { changedAt = performance.now(); schedule(); },
    destroy() {
      alive = false;
      if (raf) win.cancelAnimationFrame(raf);
      io?.disconnect();
      win?.document?.removeEventListener("visibilitychange", onVis);
      reduce?.removeEventListener?.("change", onVis);
    },
  };
  return api;
}
