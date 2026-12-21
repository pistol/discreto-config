// Live cards: while Discreto talks, it can draw a small card on screen (Settings > Labs).
//
// The model never sends HTML or code. Discreto streams small JSON parts from a fixed catalog
// (src/discreto/agent/genui.py), one per line, the card first and each other part naming its
// parent. This file checks every part again and draws it with the page's own elements, text
// set as text, never as HTML. A part sent again with the same id replaces the old one, so a
// card can update in place. A tap only ever gives words back (onAction), which the voice sends
// as your next turn: a card can't do anything you couldn't say.

const ID = /^[A-Za-z0-9_-]{1,32}$/;
const SVG = "http://www.w3.org/2000/svg";
export const MAX_CARDS = 3;           // cards kept on screen; older ones go
export const MAX_PARTS = 60;          // parts kept across the cards

const S = (n) => ["str", n];
const L = (kind, n, most) => ["list", kind, n, most];
export const CATALOG = {
  card: { title: S(80), subtitle: S(120) },
  row: {},
  text: { text: S(280) },
  item: { title: S(80), detail: S(160), meta: S(40) },
  kv: { label: S(40), value: S(80) },
  stat: { label: S(40), value: S(24), note: S(60) },
  progress: { label: S(60), value: ["num"], max: ["num"] },
  chart: { kind: ["enum", "bar", "line"], labels: L("str", 16, 12), values: L("num", 0, 12), unit: S(12) },
  steps: { items: L("str", 80, 8), done: ["num"] },
  options: { choices: L("str", 40, 5) },
  field: { name: S(24), label: S(40), kind: ["enum", "text", "number", "date", "select"], choices: L("str", 40, 8), value: S(80) },
  button: { label: S(30), say: S(160) },
};
const REQUIRED = { card: ["title"], text: ["text"], item: ["title"], kv: ["label", "value"], stat: ["label", "value"],
  progress: ["value"], chart: ["labels", "values"], steps: ["items"], options: ["choices"], field: ["name", "label"],
  button: ["label"] };
const CONTAINERS = new Set(["card", "row"]);

function clean(kind, v) {
  if (kind[0] === "str") {
    if (typeof v === "number" && Number.isFinite(v)) v = String(v);
    if (typeof v !== "string") return undefined;
    v = v.replace(/\s+/g, " ").trim().slice(0, kind[1]);
    return v || undefined;
  }
  if (kind[0] === "num") {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
    return Number.isFinite(n) && Math.abs(n) < 1e12 ? n : undefined;
  }
  if (kind[0] === "enum") return kind.slice(1).includes(v) ? v : undefined;
  if (kind[0] === "list") {
    if (!Array.isArray(v)) return undefined;
    const out = v.slice(0, kind[3]).map((x) => clean(kind[1] === "str" ? ["str", kind[2]] : ["num"], x)).filter((x) => x !== undefined);
    return out.length ? out : undefined;
  }
  return undefined;
}

// One part as Discreto sent it, checked against the catalog; null to drop it.
export function check(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const keys = Object.keys(obj);
  if (keys.length === 1 && keys[0] === "remove") return typeof obj.remove === "string" && ID.test(obj.remove) ? { remove: obj.remove } : null;
  const props = CATALOG[obj.type];
  if (!props || !Object.hasOwn(CATALOG, obj.type) || typeof obj.id !== "string" || !ID.test(obj.id)) return null;
  const out = { id: obj.id, type: obj.type };
  if (obj.type !== "card") {
    if (typeof obj.parent !== "string" || !ID.test(obj.parent) || obj.parent === obj.id) return null;
    out.parent = obj.parent;
  }
  for (const [k, kind] of Object.entries(props)) {
    if (!Object.hasOwn(obj, k)) continue;
    const v = clean(kind, obj[k]);
    if (v !== undefined) out[k] = v;
  }
  if ((REQUIRED[obj.type] || []).some((k) => out[k] === undefined)) return null;
  if (out.type === "chart") {
    // A value that isn't a number counts as 0, so each value stays with its label.
    out.values = obj.values.slice(0, 12).map((v) => clean(["num"], v) ?? 0);
    const n = Math.min(out.labels.length, out.values.length);
    if (!n) return null;
    out.labels = out.labels.slice(0, n); out.values = out.values.slice(0, n);
    out.kind ||= "bar";
  }
  if (out.type === "field") {
    out.kind ||= out.choices ? "select" : "text";
    if (out.kind === "select" && !out.choices) out.kind = "text";
  }
  return out;
}

// The cards on screen as data: parts by id, in the order they came. Pure, so it's tested
// without a page (tests/web/genui.test.mjs). apply() says which card changed, or null.
export function createModel() {
  const parts = new Map();   // id -> part
  const cards = [];          // card ids, oldest first
  const rootOf = (id, seen = new Set()) => {
    const p = parts.get(id);
    if (!p || seen.has(id)) return null;
    if (p.type === "card") return id;
    seen.add(id);
    return rootOf(p.parent, seen);
  };
  const drop = (id) => {
    for (const [cid, p] of [...parts]) if (p.parent === id) drop(cid);
    parts.delete(id);
  };
  return {
    parts, cards, rootOf,
    apply(raw) {
      const c = check(raw);
      if (!c) return null;
      if (c.remove) {
        const root = rootOf(c.remove);
        if (!root) return null;
        drop(c.remove);
        if (c.remove === root) cards.splice(cards.indexOf(root), 1);
        return { card: root, removed: c.remove === root };
      }
      if (c.type === "card") {
        const old = parts.get(c.id);
        if (old && old.type !== "card") return null;
        parts.set(c.id, c);
        if (!cards.includes(c.id)) cards.push(c.id);
        else { cards.splice(cards.indexOf(c.id), 1); cards.push(c.id); }   // updated: to the front
        while (cards.length > MAX_CARDS) drop(cards.shift());
        return { card: c.id };
      }
      const parent = parts.get(c.parent);
      if (!parent || !CONTAINERS.has(parent.type)) return null;   // no orphans, only boxes hold parts
      const root = rootOf(c.parent);
      const old = parts.get(c.id);
      if (old && (old.type === "card" || rootOf(c.id) !== root)) return null;
      if (!old && parts.size >= MAX_PARTS) return null;
      // A row can't hold a row.
      if (c.type === "row" && parent.type === "row") return null;
      parts.set(c.id, c);
      return { card: root };
    },
    childrenOf(id) { return [...parts.values()].filter((p) => p.parent === id); },
    clear() { parts.clear(); cards.length = 0; },
    // A short line on what is on screen, for the next turn's context.
    note() { return cards.map((id) => `[On screen: card "${parts.get(id).title}" (id ${id})]`).join(" "); },
  };
}

// The words a tap says: an option's words, or a button's words with the card's fields.
export function actionWords(model, part, values = {}) {
  if (part.type === "button") {
    const root = model.rootOf(part.id);
    const fields = [];
    const walk = (id) => {
      for (const p of model.childrenOf(id)) {
        if (p.type === "field") {
          const v = String(values[p.name] ?? p.value ?? "").trim();
          if (v) fields.push(`${p.label}: ${v}`);
        }
        if (CONTAINERS.has(p.type)) walk(p.id);
      }
    };
    if (root) walk(root);
    const said = part.say || part.label;
    return (fields.length ? `${said} (${fields.join("; ")})` : said).slice(0, 1000);
  }
  return "";
}

// ---- Drawing, with the page's own elements ----

function make(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

function chart(doc, p) {
  const w = 280, h = 96, pad = 4;
  const box = make(doc, "figure", "gu-chart");
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h + 16}`);
  svg.setAttribute("role", "img");
  const max = Math.max(...p.values.map((v) => Math.abs(v)), 1);
  const step = (w - pad * 2) / p.values.length;
  const label = p.labels.map((l, i) => `${l} ${p.values[i]}${p.unit ? ` ${p.unit}` : ""}`).join(", ");
  svg.setAttribute("aria-label", label);
  if (p.kind === "line") {
    const pts = p.values.map((v, i) => `${(pad + step * (i + 0.5)).toFixed(1)},${(h - (Math.max(v, 0) / max) * (h - 8)).toFixed(1)}`);
    const line = doc.createElementNS(SVG, "polyline");
    line.setAttribute("points", pts.join(" "));
    line.setAttribute("class", "gu-line");
    svg.append(line);
  } else {
    p.values.forEach((v, i) => {
      const bh = (Math.max(v, 0) / max) * (h - 8);
      const r = doc.createElementNS(SVG, "rect");
      r.setAttribute("x", (pad + step * i + step * 0.15).toFixed(1));
      r.setAttribute("y", (h - bh).toFixed(1));
      r.setAttribute("width", (step * 0.7).toFixed(1));
      r.setAttribute("height", Math.max(bh, 1).toFixed(1));
      r.setAttribute("rx", "3");
      r.setAttribute("class", "gu-bar");
      svg.append(r);
    });
  }
  p.labels.forEach((l, i) => {
    const t = doc.createElementNS(SVG, "text");
    t.setAttribute("x", (pad + step * (i + 0.5)).toFixed(1));
    t.setAttribute("y", String(h + 13));
    t.setAttribute("text-anchor", "middle");
    t.setAttribute("class", "gu-axis");
    t.textContent = l.slice(0, 6);
    svg.append(t);
  });
  box.append(svg);
  if (p.unit) box.append(make(doc, "figcaption", "gu-meta", p.unit));
  return box;
}

function field(doc, p, values, card) {
  const wrap = make(doc, "label", "gu-field");
  wrap.append(make(doc, "span", "gu-meta", p.label));
  let input;
  if (p.kind === "select") {
    input = make(doc, "select");
    for (const c of p.choices) { const o = make(doc, "option", null, c); o.value = c; input.append(o); }
  } else {
    input = make(doc, "input");
    input.type = p.kind === "number" ? "number" : p.kind === "date" ? "date" : "text";
    input.maxLength = 200;
  }
  const v = values.get(card)?.[p.name] ?? p.value;
  if (v !== undefined) input.value = v;
  input.addEventListener("input", () => {
    const got = values.get(card) || {};
    got[p.name] = input.value;
    values.set(card, got);
  });
  wrap.append(input);
  return wrap;
}

function part(doc, model, p, ctx) {
  switch (p.type) {
    case "row": {
      const row = make(doc, "div", "gu-row");
      for (const c of model.childrenOf(p.id)) row.append(part(doc, model, c, ctx));
      return row;
    }
    case "text": return make(doc, "p", "gu-text", p.text);
    case "item": {
      const li = make(doc, "div", "gu-item");
      const main = make(doc, "div");
      main.append(make(doc, "strong", null, p.title));
      if (p.detail) main.append(make(doc, "span", "gu-meta", p.detail));
      li.append(main);
      if (p.meta) li.append(make(doc, "span", "gu-badge", p.meta));
      return li;
    }
    case "kv": {
      const d = make(doc, "div", "gu-kv");
      d.append(make(doc, "span", "gu-meta", p.label), make(doc, "strong", null, p.value));
      return d;
    }
    case "stat": {
      const d = make(doc, "div", "gu-stat");
      d.append(make(doc, "span", "gu-meta", p.label), make(doc, "strong", "gu-big", p.value));
      if (p.note) d.append(make(doc, "span", "gu-meta", p.note));
      return d;
    }
    case "progress": {
      const d = make(doc, "div", "gu-progress");
      const max = p.max && p.max > 0 ? p.max : 100;
      const bar = make(doc, "progress");
      bar.max = max; bar.value = Math.min(Math.max(p.value, 0), max);
      d.append(make(doc, "span", "gu-meta", `${p.label ? `${p.label}: ` : ""}${p.value} of ${max}`), bar);
      return d;
    }
    case "chart": return chart(doc, p);
    case "steps": {
      const ol = make(doc, "ol", "gu-steps");
      p.items.forEach((s, i) => { const li = make(doc, "li", i < (p.done || 0) ? "done" : null, s); ol.append(li); });
      return ol;
    }
    case "options": {
      const d = make(doc, "div", "gu-options");
      d.setAttribute("role", "group");
      const picked = ctx.picked.get(p.id);
      for (const c of p.choices) {
        const b = make(doc, "button", `gu-choice${picked === c ? " on" : ""}`, c);
        b.type = "button";
        b.disabled = picked !== undefined;
        b.addEventListener("click", () => {
          ctx.picked.set(p.id, c);
          ctx.redraw();
          // Nothing sent (voice closed, the mic wouldn't open): the choices come back.
          const undo = () => { if (ctx.picked.get(p.id) === c) { ctx.picked.delete(p.id); ctx.redraw(); } };
          let sent;
          try { sent = ctx.onAction(c, p); } catch { undo(); return; }
          Promise.resolve(sent).then((ok) => { if (ok === false) undo(); }, undo);
        });
        d.append(b);
      }
      return d;
    }
    case "field": return field(doc, p, ctx.values, ctx.card);
    case "button": {
      const b = make(doc, "button", "gu-button", p.label);
      b.type = "button";
      b.addEventListener("click", () => ctx.onAction(actionWords(model, p, ctx.values.get(ctx.card)), p));
      return b;
    }
    default: return make(doc, "span");
  }
}

// Draws the cards into box and keeps them up to date. onAction(words, part) is told about a
// tap. Returns { apply(part), clear() }.
export function createCards(box, { onAction = () => {}, doc = globalThis.document } = {}) {
  const model = createModel();
  const shown = new Map();     // card id -> element
  const values = new Map();    // card id -> { field name: value }
  const picked = new Map();    // options id -> what was tapped

  function draw(id, front = false) {
    const p = model.parts.get(id);
    let node = shown.get(id);
    if (!p) { node?.remove(); shown.delete(id); values.delete(id); return; }
    if (!node) {
      node = make(doc, "article", "gu-card");
      node.setAttribute("aria-live", "polite");
      shown.set(id, node);
      front = true;
    }
    const ctx = { values, picked, card: id, onAction, redraw: () => draw(id) };
    const head = make(doc, "header");
    head.append(make(doc, "strong", "gu-title", p.title));
    if (p.subtitle) head.append(make(doc, "span", "gu-meta", p.subtitle));
    node.replaceChildren(head, ...model.childrenOf(id).map((c) => part(doc, model, c, ctx)));
    if (front) box.prepend(node);   // a new or re-sent card goes on top; parts fill in place
  }

  return {
    model,
    apply(raw) {
      const changed = model.apply(raw);
      if (!changed) return false;
      // Cards dropped for room, or removed.
      for (const id of [...shown.keys()]) if (!model.cards.includes(id)) draw(id);
      draw(changed.card, raw?.type === "card");
      box.hidden = !model.cards.length;
      return true;
    },
    clear() { model.clear(); for (const n of shown.values()) n.remove(); shown.clear(); values.clear(); picked.clear(); box.hidden = true; },
    note: () => model.note(),
  };
}
