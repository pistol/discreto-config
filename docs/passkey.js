// Touch ID / Face ID vault for Discreto's secrets on this device.
//
// A passkey (in iCloud Keychain) with the WebAuthn PRF extension gives the page a
// secret that only comes out after Touch ID or Face ID. That secret, run through
// HKDF, is an AES-GCM key that encrypts the access token, the storage key and the
// GitHub token. The passkey syncs through iCloud Keychain, so every one of your
// devices gets the same secret from it. Only the ciphertext is kept: in this
// browser's localStorage and, saved there by the save-vault workflow, as
// discreto-vault.json in the public config repo, which is how a new device finds it. The passkey's secret never leaves
// the device it is used on, and Discreto itself never sees it.

const VAULT_KEY = "discreto.vault";
// Set when this device took its vault from the config repo rather than making it here.
const ADOPTED = "discreto.vaultAdopted";
// A newer published copy waits here until it opens with the passkey, so a broken or
// older file in the config repo can't replace keys that work. Each seal counts up a
// number inside the ciphertext; this device keeps the one its copy has, and a copy
// that failed is remembered so it isn't tried again.
const NEXT = "discreto.vaultNext";
const COUNT = "discreto.vaultN";
const SKIP = "discreto.vaultSkip";
const HOST = /^[a-z0-9.-]{1,253}$/;
// A passkey works only on the site it was made on, so each vault names that site.
const here = () => (globalThis.location && globalThis.location.hostname) || "";
export const VAULT_FILE = "discreto-vault.json";
const enc = new TextEncoder();
const dec = new TextDecoder();

// In the Discreto iPhone app, tell the app when its web view can't do Face ID unlock,
// so it can offer Safari's own engine instead. Does nothing in a browser.
function tellShell(event) {
  try { globalThis.webkit?.messageHandlers?.discretoShell?.postMessage({ event }); } catch { /* not in the app */ }
}

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function hasVault() {
  return Boolean(localStorage.getItem(VAULT_KEY));
}

export function forgetVault() {
  for (const k of [VAULT_KEY, ADOPTED, NEXT, COUNT, SKIP]) localStorage.removeItem(k);
}

// Any page on a github.io account address shares this page's storage and passkeys,
// so nothing is saved there.
export function sharedSite() {
  return here().endsWith(".github.io");
}

// Only the four fields the vault needs, each plain base64 of a sane size, plus the
// site it was made on, so a file from the config repo can't put anything else into
// this page's storage.
function clean(v) {
  if (!v || v.v !== 1) return null;
  const out = { v: 1 };
  for (const k of ["cred", "salt", "iv", "ct"]) {
    if (typeof v[k] !== "string" || !v[k] || v[k].length > 16384 || !/^[A-Za-z0-9+/]+={0,2}$/.test(v[k])) return null;
    out[k] = v[k];
  }
  if (v.host !== undefined) {
    if (typeof v.host !== "string" || !HOST.test(v.host)) return null;
    out.host = v.host;
  }
  return out;
}

const same = (a, b) => Boolean(a && b) && ["cred", "salt", "iv", "ct"].every((k) => a[k] === b[k]);

// A published vault this site's passkey can open: one made here, or an older one
// without a site, which was made on the github.io address.
function opensHere(v) {
  return v.host ? v.host === here() : here().endsWith(".github.io");
}

function stored(k) {
  try { return clean(JSON.parse(localStorage.getItem(k) || "null")); } catch { return null; }
}
const localVault = () => stored(VAULT_KEY);

// The encrypted vault as a file to add to the config repo, or null if there is none.
export function vaultFile() {
  const v = localVault();
  return v ? JSON.stringify(v, null, 2) + "\n" : null;
}

// The copy published in the config repo, or null when there is none or it can't be read.
export async function publishedVault(configRepo) {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(configRepo || "")) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const res = await fetch(`https://raw.githubusercontent.com/${configRepo}/main/${VAULT_FILE}`,
      { cache: "no-store", signal: ctl.signal });
    return res.ok ? clean(await res.json()) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Keep the published copy, so Face ID or Touch ID with the synced passkey opens it.
// A device with nothing saved takes it. One whose vault also came from the config repo
// takes another copy for this site once that copy opens and is at least as new: until
// then the working copy stays. A vault made on this device stays. Returns true when it was taken or waits to be tried.
export function adoptVault(published) {
  const v = clean(published);
  if (!v || !opensHere(v)) return false;
  const mine = localVault();
  // Nothing here, or keys only another site can open: nothing that works is lost.
  if (!mine || !opensHere(mine)) {
    forgetVault();
    localStorage.setItem(VAULT_KEY, JSON.stringify(v));
    localStorage.setItem(ADOPTED, "1");
    return true;
  }
  if (same(mine, v)) { localStorage.removeItem(NEXT); return false; }
  if ((mine.host && !localStorage.getItem(ADOPTED)) || localStorage.getItem(SKIP) === v.ct) return false;
  localStorage.setItem(NEXT, JSON.stringify(v));
  return true;
}

// After Face ID couldn't open the keys saved here, drop them if they are for another
// site and this device only picked them up from the config repo (they come back if
// still published for this site). Keys for this site, a vault made here, or one that
// isn't the published copy always stay.
// Returns true when they were dropped.
export function dropStaleVault(published) {
  const mine = localVault();
  if (!mine) return false;
  // Keys for this site are never stale. Face ID failing on them means it was cancelled,
  // timed out or wasn't allowed yet, and the synced passkey can still open them later.
  if (opensHere(mine)) return false;
  if (!localStorage.getItem(ADOPTED) && !(!mine.host && same(mine, clean(published)))) return false;
  forgetVault();
  return true;
}

// Whether the published copy is exactly the one saved in this browser.
export function publishedIsCurrent(published) {
  return same(localVault(), clean(published));
}

export async function passkeysAvailable() {
  try {
    return Boolean(window.PublicKeyCredential) &&
      await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

async function aesKey(prfOutput, salt) {
  const base = await crypto.subtle.importKey("raw", prfOutput, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode("discreto vault v1") },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// The key that opens the owner's own data in Discreto, made from the same Face ID or Touch ID
// as the vault's. The storage key only opens the disk, and invited people hold a copy of it.
// The passkey's id and salt go with it: neither is secret, and they let another device that
// has the passkey make the same key.
async function ownKey(prf, credId, salt) {
  const base = await crypto.subtle.importKey("raw", prf, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode("discreto owner data v1") },
    base, 256);
  return { key: b64(bits), cred: b64(credId), salt: b64(salt) };
}

// On a device whose saved keys don't open the data: ask for a passkey that does. ways is
// Discreto's list of them ({ kind, cred, salt }).
export async function openWays(ways) {
  const known = (ways || []).filter((w) => w.kind === "passkey" && w.cred && w.salt);
  if (!known.length) throw new Error("no passkey opens this data");
  const b64url = (s) => s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const evalByCredential = Object.fromEntries(known.map((w) => [b64url(w.cred), { first: unb64(w.salt) }]));
  const got = await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: known.map((w) => ({ type: "public-key", id: unb64(w.cred) })),
      userVerification: "required",
      timeout: 60000,
      // eval is for a browser that doesn't know evalByCredential, where there is one passkey.
      extensions: { prf: { eval: { first: unb64(known[0].salt) }, evalByCredential } },
    },
  });
  const out = got && got.getClientExtensionResults().prf;
  const cred = got && b64(got.rawId);
  const way = known.find((w) => w.cred === cred);
  if (!way || !out || !out.results || !out.results.first) throw new Error("this browser can't open the data with that passkey");
  return ownKey(out.results.first, unb64(way.cred), unb64(way.salt));
}

// A recovery code, for the day the passkey is gone: everything needed to sign in, open the
// disk and open the data, as one line to keep in a password manager. Discreto never sees it,
// only a key made from its secret part.
const RECOVERY = "discreto-recovery-1.";
const b64u = (bytes) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => unb64(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));

async function recoveryKey(secret) {
  const base = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return b64(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0),
    info: enc.encode("discreto recovery v1") }, base, 256));
}

export async function makeRecovery({ token, storageKey }) {
  if (!token || !storageKey) throw new Error("sign in with your passkey first");
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const code = RECOVERY + b64u(enc.encode(JSON.stringify({ t: token, s: storageKey, r: b64u(secret) })));
  return { code, key: await recoveryKey(secret) };
}

// What a recovery code holds: { token, storageKey, key }, or null when text isn't one.
export async function readRecovery(text) {
  const t = String(text || "").replace(/\s+/g, "");
  if (!t.startsWith(RECOVERY)) return null;
  try {
    const got = JSON.parse(dec.decode(unb64u(t.slice(RECOVERY.length))));
    if (typeof got.t !== "string" || typeof got.s !== "string" || typeof got.r !== "string") return null;
    return { token: got.t, storageKey: got.s, key: await recoveryKey(unb64u(got.r)) };
  } catch { return null; }
}

async function prfFrom(credId, salt) {
  const got = await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: "public-key", id: credId }],
      userVerification: "required",
      timeout: 60000,
      extensions: { prf: { eval: { first: salt } } },
    },
  });
  const out = got && got.getClientExtensionResults().prf;
  if (!out || !out.results || !out.results.first) {
    tellShell("prf-unsupported");
    throw new Error("This browser can't unlock with Face ID or Touch ID (no PRF support). Safari 18 or a recent Chrome can.");
  }
  return out.results.first;
}

// Make a passkey and save secrets under it. Asks for Face ID or Touch ID (twice if the
// browser can't return the PRF secret while creating the passkey). Returns what
// openVault does, so no further prompt is needed to save more.
export async function createVault(secrets) {
  if (sharedSite()) throw new Error("Keys aren't saved on a shared github.io address.");
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const made = await navigator.credentials.create({
    publicKey: {
      rp: { name: "Discreto" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "Discreto", displayName: "Discreto" },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", userVerification: "required" },
      timeout: 60000,
      extensions: { prf: { eval: { first: salt } } },
    },
  });
  const ext = made.getClientExtensionResults().prf || {};
  if (ext.enabled === false) {
    tellShell("prf-unsupported");
    throw new Error("This passkey can't unlock with Face ID or Touch ID (no PRF support). Safari 18 or a recent Chrome can.");
  }
  const credId = new Uint8Array(made.rawId);
  const prf = ext.results && ext.results.first ? ext.results.first : await prfFrom(credId, salt);
  forgetVault();
  await seal(credId, salt, prf, secrets);
  return { ...opened(credId, salt, prf, secrets), own: await ownKey(prf, credId, salt) };
}

const count = () => Number(localStorage.getItem(COUNT)) || 0;

// The secrets go in with a count that only grows, inside the ciphertext, so an older
// copy can't pass for a newer one.
async function seal(credId, salt, prf, secrets) {
  const n = Math.max(Date.now(), count() + 1);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(prf, salt);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify({ ...secrets, _n: n })));
  const v = { v: 1, cred: b64(credId), salt: b64(salt), iv: b64(iv), ct: b64(ct) };
  if (HOST.test(here())) v.host = here();
  localStorage.setItem(VAULT_KEY, JSON.stringify(v));
  localStorage.setItem(COUNT, String(n));
}

async function unseal(v, prf) {
  const key = await aesKey(prf, unb64(v.salt));
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(v.iv) }, key, unb64(v.ct));
  const all = JSON.parse(dec.decode(pt));
  if (!all || typeof all !== "object" || Array.isArray(all)) throw new Error("The saved keys are damaged.");
  const { _n, ...secrets } = all;
  return { secrets, n: Number.isSafeInteger(_n) ? _n : 0 };
}

// Each update builds on the last one, so saving the storage key later in the same
// page can't drop a GitHub token saved a moment earlier.
// Nothing is re-encrypted when nothing changed, so the copy in the config repo
// stays current across ordinary sign-ins.
function opened(credId, salt, prf, secrets) {
  const update = async (more) => {
    if (Object.keys(more).every((k) => secrets[k] === more[k])) return;
    secrets = { ...secrets, ...more };
    await seal(credId, salt, prf, secrets);
  };
  return { secrets, update };
}

// A waiting newer copy, if it opens and is at least as new as this device's. Shares
// the prompt with the current copy when both use the same passkey and salt.
async function tryNext(v) {
  const next = stored(NEXT);
  localStorage.removeItem(NEXT);
  if (!next || !opensHere(next)) return { prf: null };
  const shared = next.cred === v.cred && next.salt === v.salt;
  let prf = null;
  try {
    prf = await prfFrom(unb64(next.cred), unb64(next.salt));
    const got = await unseal(next, prf);
    if (got.n < count()) throw new Error("older");
    localStorage.setItem(VAULT_KEY, JSON.stringify(next));
    localStorage.setItem(ADOPTED, "1");
    localStorage.setItem(COUNT, String(got.n));
    return { v: next, prf, got };
  } catch (err) {
    // It didn't open, or is older: remember it, and open the working copy. A prompt
    // for its own passkey that failed may mean that passkey isn't on this device.
    if (prf || (!shared && err && err.name === "NotAllowedError")) {
      localStorage.setItem(SKIP, next.ct);
      return { prf: shared ? prf : null };
    }
    // Cancelled, or this browser can't do it now: try it again next time.
    localStorage.setItem(NEXT, JSON.stringify(next));
    throw err;
  }
}

// Face ID or Touch ID, then the saved secrets: { token, storageKey, githubToken }, and own, the
// key that opens the owner's data.
export async function openVault() {
  let v = localVault();
  if (!v) throw new Error("No keys are saved on this device.");
  const tried = await tryNext(v);
  let got = tried.got;
  if (got) v = tried.v;
  const prf = tried.prf || await prfFrom(unb64(v.cred), unb64(v.salt));
  if (!got) {
    got = await unseal(v, prf);
    if (got.n > count()) localStorage.setItem(COUNT, String(got.n));
  }
  // It opened, so its passkey works on this site: say so, for other devices.
  if (!v.host && HOST.test(here())) localStorage.setItem(VAULT_KEY, JSON.stringify({ ...v, host: here() }));
  const cred = unb64(v.cred), salt = unb64(v.salt);
  return { ...opened(cred, salt, prf, got.secrets), own: await ownKey(prf, cred, salt) };
}
