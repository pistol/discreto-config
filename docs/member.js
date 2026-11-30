// Someone invited to share Discreto signs in with a passkey of their own.
//
// The passkey's PRF secret, with one fixed salt, is the same on every device the passkey
// syncs to, so the page derives everything from it and keeps nothing that matters:
//   - an access token (only its hash is kept in Discreto's registry);
//   - a data key, which decrypts their own data inside the enclave.
// Discreto never sees the passkey's secret, only the token and the data key, sent once
// to the verified enclave in an encrypted body.
//
// A third key from the same secret seals what their page needs to bring Discreto back
// after a restart (the volume's storage key), kept in this browser only. A new device
// gets it again the first time it signs in while Discreto is unlocked.

const enc = new TextEncoder();
const dec = new TextDecoder();
const MEMBER_KEY = "discreto.member";
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (buf) => b64(buf).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

let saltMem = null;
async function salt() {
  saltMem ||= new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode("discreto member prf v1")));
  return saltMem;
}

async function derive(prf, info, len = 32) {
  const base = await crypto.subtle.importKey("raw", prf, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: enc.encode(info) },
    base, len * 8);
  return new Uint8Array(bits);
}

async function keysFrom(prf, cred) {
  return {
    cred: b64(cred),
    token: b64url(await derive(prf, "discreto member token v1")),
    dataKey: b64(await derive(prf, "discreto member data v1")),
    prf,
  };
}

function prfResult(cred) {
  const out = cred && cred.getClientExtensionResults().prf;
  return out && out.results && out.results.first ? out.results.first : null;
}

const NO_PRF = "This browser can't unlock Discreto with a passkey (no PRF support). Safari 18 or a recent Chrome can.";

// One sign-in: Face ID or Touch ID on any of this site's passkeys, or just this one.
async function assertion(credId) {
  const got = await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      ...(credId ? { allowCredentials: [{ type: "public-key", id: credId }] } : {}),
      userVerification: "required",
      timeout: 60000,
      extensions: { prf: { eval: { first: await salt() } } },
    },
  });
  const prf = prfResult(got);
  if (!prf) throw new Error(NO_PRF);
  return keysFrom(prf, new Uint8Array(got.rawId));
}

// Make the passkey an invite is accepted with. name is how it shows in their passwords list.
export async function createMemberPasskey(name) {
  const label = (name || "").trim().slice(0, 60);
  const made = await navigator.credentials.create({
    publicKey: {
      rp: { name: "Discreto" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: label ? `${label} (Discreto)` : "Discreto",
              displayName: label || "Discreto" },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      timeout: 60000,
      extensions: { prf: { eval: { first: await salt() } } },
    },
  });
  const ext = made.getClientExtensionResults().prf || {};
  if (ext.enabled === false) throw new Error(NO_PRF);
  const cred = new Uint8Array(made.rawId);
  const prf = prfResult(made);
  return prf ? keysFrom(prf, cred) : assertion(cred);
}

function saved() {
  try { const m = JSON.parse(localStorage.getItem(MEMBER_KEY) || "null"); return m && typeof m.cred === "string" ? m : null; }
  catch { return null; }
}

// Whether this browser signed in with an invite's passkey before.
export function isMemberDevice() { return Boolean(saved()); }

export function forgetMember() { localStorage.removeItem(MEMBER_KEY); }

// Sign in: the passkey this device used before, or any of this site's passkeys on a new device.
export async function memberSignIn() {
  const m = saved();
  return assertion(m ? unb64(m.cred) : null);
}

async function sealKey(prf) {
  const raw = await derive(prf, "discreto member vault v1");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// Keep what restarts need ({ storageKey, wake }), sealed with the passkey, in this browser.
export async function sealMember(keys, secrets) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealKey(keys.prf), enc.encode(JSON.stringify(secrets || {})));
  localStorage.setItem(MEMBER_KEY, JSON.stringify({ v: 1, cred: keys.cred, iv: b64(iv), ct: b64(ct) }));
}

// The sealed secrets, or {} when nothing is kept here yet (or it's from another passkey).
export async function openMember(keys) {
  const m = saved();
  if (!m || !m.ct || m.cred !== keys.cred) return {};
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(m.iv) }, await sealKey(keys.prf), unb64(m.ct));
    const out = JSON.parse(dec.decode(pt));
    return out && typeof out === "object" && !Array.isArray(out) ? out : {};
  } catch { return {}; }
}

// Remember the passkey without secrets yet (a fresh invite before Discreto sends any).
export function markMember(keys) {
  if (!saved() || saved().cred !== keys.cred) localStorage.setItem(MEMBER_KEY, JSON.stringify({ v: 1, cred: keys.cred }));
}

// The invite code in an invite link (the page's address with #invite=CODE), or "".
export function inviteFromHash(hash) {
  const m = /(?:^#|&)invite=([A-Za-z0-9_-]{16,64})(?:&|$)/.exec(hash || "");
  return m ? m[1] : "";
}

// Start a stopped Discreto with the start key the owner saved: a Tinfoil admin key that may
// only deploy this one instance. Its container id comes from Discreto itself.
export async function wakeDiscreto(wake, api = "https://api.tinfoil.sh") {
  if (!wake || typeof wake.key !== "string" || !wake.key || !/^[A-Za-z0-9-]{8,64}$/.test(wake.container || "")) {
    throw new Error("no start key is kept on this device");
  }
  let res;
  try {
    res = await fetch(`${api}/api/containers/${wake.container}/deploy`, {
      method: "POST",
      headers: { Authorization: `Bearer ${wake.key}`, "Content-Type": "application/json" },
      body: "{}",
    });
  } catch (err) { throw new Error(`couldn't reach Tinfoil (${err.message})`); }
  if (res.status === 409) return "running";   // not stopped: already starting or up
  if (res.status === 401 || res.status === 403) throw new Error("Tinfoil didn't accept the start key");
  if (!res.ok) throw new Error(`Tinfoil said ${res.status}`);
  return "starting";
}

// The first-run flows on the Get started card. Each one sends a prompt to Discreto in chat.
export const ONBOARDING = [
  { id: "scan", title: "Scan your whole mailbox",
    blurb: "Who and what fills it: top senders, newsletters, receipts, old threads.",
    prompt: "Scan my whole mailbox. Tell me who and what fills it: my top senders, newsletters and promotions, receipts, notifications, and old threads I'll never open. Remember what you learn about me and what I care about." },
  { id: "filters", title: "Review your filters and labels",
    blurb: "Find broken, duplicate or missing rules, and suggest better ones.",
    prompt: "Review my Gmail filters and labels. Tell me which filters are broken, duplicated or never match, which labels are unused, and what rules are missing. Propose each change as an approval card." },
  { id: "inbox", title: "Check your inbox",
    blurb: "Cards for anything that needs you: bills, replies, deadlines.",
    prompt: "Check my inbox now and make cards for anything that needs me: bills, replies people are waiting on, deadlines and appointments." },
  { id: "cleanup", title: "Suggest the cleanup that helps most",
    blurb: "Approval cards for the biggest wins. Nothing changes until you approve.",
    prompt: "Propose the cleanup that would make the biggest difference to my inbox: archive or label bulk mail, list senders to unsubscribe from, and filters that keep it tidy from now on. Put each change on an approval card. Change nothing until I approve it." },
];

export const ONBOARDING_ALL = "Set up my inbox: scan my whole mailbox, review my Gmail filters and labels, check my inbox for anything that needs me, then propose the cleanup that would make the biggest difference. Put every change on an approval card and change nothing until I approve it. Finish with a short summary of what you found and what to approve first.";
