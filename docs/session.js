// Signed requests to Discreto.
//
// The Tinfoil SDK encrypts request bodies to the attested enclave, but headers go as
// they are. So the access token travels once, in the body of POST /api/session, and
// every later request carries an HMAC signature from that session's secret instead.
// The secret is a non-extractable key in this page's memory only.
//
// What is signed, one item per line: method, path and query, unix seconds, a random
// nonce, and the SHA-256 (hex) of the exact body bytes sent.
//
// The SDK leaves a request without a body unencrypted, so reads go as POST /api/get
// with the read's path in the body, and the reply is the read's own.

const enc = new TextEncoder();
// The broker's session length and how far a request's time may be from its clock.
export const SESSION_TTL_S = 12 * 3600;
export const SKEW_S = 120;

export function b64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64url(s) {
  const t = String(s).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(t + "===".slice((t.length + 3) % 4)), (c) => c.charCodeAt(0));
}

export async function sha256hex(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes || new Uint8Array(0)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function canonical(method, pathQuery, ts, nonce, bodyHex) {
  return [method.toUpperCase(), pathQuery, String(ts), nonce, bodyHex].join("\n");
}

// The session the broker returned, with its secret turned into a key this page can sign with but never read back.
// skew is how far the broker's clock is ahead of this device's, in seconds, read from
// the session's expiry (the broker's now plus SESSION_TTL_S).
export async function sessionFrom({ id, secret, expires }, now = Date.now()) {
  if (typeof id !== "string" || !id || typeof secret !== "string" || !secret) throw new Error("Discreto sent no session.");
  const key = await crypto.subtle.importKey("raw", unb64url(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const exp = Number(expires) || 0;
  return { id, key, expires: exp, skew: exp ? exp - SESSION_TTL_S - now / 1000 : 0 };
}

// Whether this device's clock is too far off for the broker to take its signatures.
// A little slack, since the skew read includes the time the reply took.
export function clockOff(session) {
  return Boolean(session) && Math.abs(session.skew || 0) > SKEW_S - 15;
}

// The request that carries a read inside an encrypted body.
export function readRequest(path) {
  return { path: "/api/get", method: "POST", body: { path } };
}

// What picking option n of a decision sends: its place, label and steps exactly as
// /api/plan showed them, so the broker can refuse a pick of something that changed.
export function pickBody(item, n) {
  const o = (item.options || [])[n] || {};
  return { option: n, label: o.label, approval_ids: Array.isArray(o.approval_ids) ? o.approval_ids : [] };
}

// The Authorization header for one request. url is the full address the request goes to.
export async function authHeader(session, method, url, body, now = Date.now()) {
  const u = new URL(url);
  const ts = Math.floor(now / 1000);
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const text = canonical(method, u.pathname + u.search, ts, nonce, await sha256hex(body));
  const sig = await crypto.subtle.sign("HMAC", session.key, enc.encode(text));
  return `Discreto id=${session.id},ts=${ts},nonce=${nonce},sig=${b64url(sig)}`;
}
