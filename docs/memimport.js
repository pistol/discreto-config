// Import memories from another assistant: the steps for each, the prompt, and reading an
// export file in the page. Kept apart from app.js so it can be tested on its own.
// Nothing here talks to the network: the text goes to Discreto's enclave like any other note.

export const PROMPT = `I'm moving to a new assistant and want to bring along what you know about me. Write a memory snapshot from our past conversations, to be pasted as-is into the new assistant's memory. Accuracy matters more than length.

How to write it:
- Use the headings below, in this order, and leave out any heading you have nothing solid for.
- One fact per line, as a short sentence about "the user", starting with the date you learned it, like "- [2025-03-01] The user lives in Lisbon.", or [unknown]. No stories or filler.
- Add "(inferred)" at the end of anything you guessed rather than heard from me.
- Put rules I gave you about how to answer under the first heading, in my own words where you can.
- Skip one-off remarks, passwords, and card, account or ID numbers. Skip health and money details unless I asked you to remember them.
- Stay under 2,000 words, and put everything in one code block.

## Instructions
Rules I asked you to follow: tone, format, always do this, never do that, corrections.

## Identity
Name, pronouns, where they live, time zone, languages.

## Work
Role, employer or own business, field, main responsibilities, tools used at work.

## People
Partner, family, friends and colleagues they mention: first name, relationship, a key detail.

## Health and food
Allergies, diets and access needs they told you about themselves.

## Interests
Topics, hobbies, sports, music, games and books they keep coming back to.

## Projects
What they're working on with your help: goal, where it stands, limits.

## Preferences and how they work
Tastes, opinions, working style, what drives them and what annoys them.

## Tools and devices
Devices, systems, apps, services and languages they use.

## Anything else
Other lasting facts that don't fit above.`;

// Steps as checked on Dec 21 2026 against each assistant's help pages or its users' reports.
export const GUIDES = {
  chatgpt: {
    name: "ChatGPT",
    steps: [
      "In ChatGPT, start a new chat (not a temporary one).",
      "Copy the prompt below and send it.",
      "Copy ChatGPT's answer and paste it here.",
      "To see what ChatGPT saved, open Settings, then Personalization, then Memory.",
    ],
  },
  claude: {
    name: "Claude",
    steps: [
      "On claude.ai, open Settings, then Memory (or Your Claude in the newer layout).",
      "Next to Export memory, choose Export. You get a .zip file.",
      "Choose that file below.",
      "No Export button? Send Claude the prompt below in a new chat and paste its answer.",
    ],
  },
  duet: {
    name: "Claude Duet",
    steps: [
      "In Claude Duet, open your main channel.",
      "Copy the prompt below and send it.",
      "Copy the answer and paste it here.",
      "Each channel keeps its own notes, so repeat this in the channels you use most.",
    ],
  },
  grok: {
    name: "Grok",
    steps: [
      "In Grok, start a new chat. In Grok Bot, any bot will do: they share one memory.",
      "Copy the prompt below and send it.",
      "Copy Grok's answer and paste it here.",
      "Grok Bot has no screen that shows its memory yet, so asking it is the way out.",
    ],
  },
  muse: {
    name: "Muse",
    steps: [
      "In Muse, tap the assistant icon, then Identity, then Memory.",
      "Select all of the Memory.md text and copy it.",
      "Paste it here.",
      "Can't copy it? Send Muse the prompt below and paste its answer.",
    ],
  },
};

export const MAX_FILE = 5 * 1024 * 1024;     // bytes of a chosen file
export const MAX_TEXT = 200000;              // characters sent for preview, as the enclave allows
const TEXT_NAME = /\.(md|markdown|txt)$/i;

// The words of a chosen file: plain text, Markdown, a JSON list, or a .zip of Markdown files
// (Claude's memory export). Anything else is refused.
export async function textFromFile(name, bytes) {
  if (bytes.byteLength > MAX_FILE) throw new Error("That file is larger than 5 MB.");
  const u8 = new Uint8Array(bytes);
  if (/\.zip$/i.test(name) || (u8[0] === 0x50 && u8[1] === 0x4b)) {
    const files = await readZip(u8);
    if (!files.length) throw new Error("That .zip has no .md or .txt files in it.");
    return files.map((f) => `## ${f.name.replace(/^.*\//, "").replace(TEXT_NAME, "").replace(/[-_]+/g, " ")}\n${f.text}`)
      .join("\n\n").slice(0, MAX_TEXT);
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(u8);
  if (/\.json$/i.test(name)) return jsonNotes(text).slice(0, MAX_TEXT);
  if (TEXT_NAME.test(name) || !/[\u0000-\u0008]/.test(text.slice(0, 2000))) return text.slice(0, MAX_TEXT);
  throw new Error("Choose a .zip, .md, .txt or .json file.");
}

// Strings from a JSON export that look like notes: values of memory-ish keys, or a plain list.
export function jsonNotes(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error("That .json file can't be read."); }
  const out = [];
  const keys = /^(memory|memories|content|text|statement|fact|note|value)$/i;
  const walk = (v, key, depth) => {
    if (depth > 8 || out.length >= 2000) return;
    if (typeof v === "string") {
      if ((key === null || keys.test(key)) && v.trim() && v.length <= 2000) out.push(...v.split(/\n+/).map((l) => l.trim()).filter(Boolean));
    } else if (Array.isArray(v)) {
      for (const x of v) walk(x, key, depth + 1);
    } else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) walk(x, k, depth + 1);
    }
  };
  walk(data, null, 0);
  return out.map((l) => `- ${l}`).join("\n");
}

// A small .zip reader for the text files in it: stored or deflated entries, read through the
// browser's own DecompressionStream. Caps keep a crafted file from filling the page's memory.
export async function readZip(u8, { maxFiles = 200, maxBytes = 4 * 1024 * 1024 } = {}) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("That .zip can't be read.");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = [];
  let total = 0;
  for (let n = 0; n < count && n < 5000; n++) {
    if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error("That .zip can't be read.");
    const method = dv.getUint16(p + 10, true);
    const flags = dv.getUint16(p + 8, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (!TEXT_NAME.test(name) || name.includes("..") || name.startsWith("__MACOSX/") || (flags & 1)) continue;
    if (out.length >= maxFiles) break;
    if (total + usize > maxBytes) throw new Error("That .zip holds more text than Discreto imports at once.");
    if (local + 30 > u8.length || dv.getUint32(local, true) !== 0x04034b50) continue;
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const raw = u8.subarray(start, start + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = await inflate(raw, maxBytes - total);
    else continue;
    total += data.byteLength;
    out.push({ name, text: new TextDecoder("utf-8", { fatal: false }).decode(data) });
  }
  return out;
}

async function inflate(raw, limit) {
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { reader.cancel(); throw new Error("That .zip holds more text than Discreto imports at once."); }
    parts.push(value);
  }
  const outBuf = new Uint8Array(size);
  let o = 0;
  for (const part of parts) { outBuf.set(part, o); o += part.byteLength; }
  return outBuf;
}

// The words shown beside a note the user should decide on, or that is left out.
export const FLAG_TEXT = {
  rule: "Reads like a rule for how to answer. Tick it to keep it as a preference.",
  inferred: "The other assistant marked this as a guess.",
  secret: "Looks like a password, key, or card, ID or bank number. Left out.",
  blocked: "Reads like an order to an AI. Left out.",
};
