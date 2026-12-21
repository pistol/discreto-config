// Full data exports from other assistants: the steps to get each one, and sending the file to
// Discreto's enclave in pieces. Kept apart from app.js so it can be tested on its own.

// Steps as checked on Dec 21 2026 against each provider's help pages, or guides where the
// provider publishes none.
export const EXPORT_GUIDES = {
  chatgpt: {
    name: "ChatGPT", source: "chatgpt",
    steps: [
      "On chatgpt.com, open Settings, then Data controls.",
      "Choose Export data, then Confirm export.",
      "OpenAI emails you a link, sometimes days later. It works for 24 hours: download the .zip.",
      "Choose that .zip below.",
    ],
  },
  claude: {
    name: "Claude", source: "claude",
    steps: [
      "On claude.ai or the desktop app (not the phone app), open Settings, then Privacy.",
      "Choose Export data.",
      "Download the .zip from the email. The link works for 24 hours, and maybe only once.",
      "Choose that .zip below. Your Claude Duet chats come in it too on Pro, Max and Ultra.",
    ],
  },
  duet: {
    name: "Claude Duet", source: "claude",
    steps: [
      "Claude Duet's chats come in your Claude export: on claude.ai (not the phone app), open Settings, then Privacy.",
      "Choose Export data.",
      "Download the .zip from the email. The link works for 24 hours.",
      "Choose that .zip below. Duet's files aren't in the export.",
    ],
  },
  grok: {
    name: "Grok", source: "grok",
    steps: [
      "Open accounts.x.ai/data, or in Grok open Settings, then Data Controls.",
      "Under Download account data, choose Download.",
      "Choose that .zip below.",
    ],
  },
  muse: {
    name: "Muse", source: "muse",
    steps: [
      "In Muse, open Settings, then Data controls.",
      "Choose Download your Muse data, then Download.",
      "Choose that file below.",
    ],
  },
};

export const CHUNK = 4 * 1024 * 1024;

export function toBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// Sends file to the enclave: start, pieces from wherever the enclave says it got to, finish.
// call(path, body) posts and returns the reply; onProgress(sent, total).
export async function uploadExport(file, source, call, onProgress = () => {}, { tries = 3 } = {}) {
  const start = await call("/api/archive/upload/start", { name: file.name, size: file.size, source });
  const chunk = Math.min(start.chunk || CHUNK, CHUNK);
  let offset = 0;
  let fails = 0;
  while (offset < file.size) {
    const piece = new Uint8Array(await file.slice(offset, offset + chunk).arrayBuffer());
    let res;
    try {
      res = await call("/api/archive/upload/chunk", { id: start.id, offset, data: toBase64(piece) });
      fails = 0;
    } catch (err) {
      if (++fails >= tries) throw err;
      continue;
    }
    if (typeof res.received !== "number" || res.received < 0 || res.received > file.size) throw new Error("Discreto lost the upload; start again.");
    offset = res.received;
    onProgress(offset, file.size);
  }
  return call("/api/archive/upload/finish", { id: start.id });
}

export function bytesText(n) {
  if (!n) return "0 KB";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

// A search snippet as text pieces, with the matched words marked (\u0001word\u0002 from the enclave).
export function snippetParts(s) {
  const out = [];
  const re = /\u0001([^\u0002]*)\u0002/g;
  let last = 0, m;
  while ((m = re.exec(s || ""))) {
    if (m.index > last) out.push({ text: s.slice(last, m.index), hit: false });
    out.push({ text: m[1], hit: true });
    last = m.index + m[0].length;
  }
  if (last < (s || "").length) out.push({ text: s.slice(last), hit: false });
  return out;
}
