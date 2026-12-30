// Discreto web app.
// The enclave is verified with Tinfoil's SecureClient before the access token
// is ever sent. All API traffic then goes through client.fetch, which is bound
// to the attested enclave. The token goes once, in an encrypted body, for a
// session; every request after that is signed with the session's secret.
// Every string from the server is rendered with textContent, never as HTML,
// because card text comes from email. Chat replies go through renderMarkdown,
// which builds DOM nodes the same way.
import { SecureClient } from "./enclave-check.js?v=1"; // bundled tinfoil@2.1.0 behind 1.4.0's interface, see vendor/README
import { ENCLAVE_URL, CONFIG_REPO, START_REPO, START_WORKFLOW } from "./config.js?v=4";
import { renderMarkdown } from "./markdown.js?v=4";
import { generationCheck } from "./rollback.js?v=1";
import { EXPORT_GUIDES, uploadExport, bytesText, snippetParts } from "./archive.js?v=1";
import { PROMPT as MEMIMP_PROMPT, GUIDES as MEMIMP_GUIDES, FLAG_TEXT as MEMIMP_FLAGS, textFromFile, MAX_TEXT as MEMIMP_MAX } from "./memimport.js?v=2";
import { renderConnectors, signInBack } from "./connectors.js?v=3";
import { hasVault, createVault, openVault, forgetVault, dropStaleVault, passkeysAvailable, vaultFile, publishedVault, adoptVault, publishedIsCurrent, sharedSite, openWays, makeRecovery, readRecovery } from "./passkey.js?v=9";
import { inApp, tellApp, badgeOf } from "./shell.js?v=1";
import { statsFor, OPUS, STATS_READ } from "./model-stats.js?v=1";
import { sessionFrom, authHeader, clockOff, readRequest, pickBody } from "./session.js?v=2";
import { tinfoilReachable, tinfoilSays, mayLook, whyNotHere, createGate, startRun, activeStart, probe, checkHealth, UP_NOT_HERE, NO_TINFOIL, NO_DISCRETO } from "./reach.js?v=4";
import { createVoice, timingLine, transcript } from "./voice.js?v=14";
import { createCards } from "./genui.js?v=2";
import { createAvatar, loadAvatar, saveAvatar, effectiveLook, SHAPES, FACES, EXTRAS, HUES } from "./avatar.js?v=1";
import { createMeter, createBubble } from "./voiceviz.js?v=1";
import { createGlow } from "./glow.js?v=1";
import { createFeedView } from "./feed.js?v=5";
import { createMemberPasskey, memberSignIn, isMemberDevice, sealMember, openMember, markMember, forgetMember, inviteFromHash, wakeDiscreto, ONBOARDING, ONBOARDING_ALL } from "./member.js?v=2";

// The release this page belongs to. Kept in step with __version__ by tests/test_webapp_api.py.
const PAGE_VERSION = "0.0.154";

const $ = (id) => document.getElementById(id);
// The avatar and the speech bubble (avatar.js, voiceviz.js). Settings stay on this device.
let avatarLook = loadAvatar();
let avatarView = null, bubbleView = null, avatarPreview = null, meterAt = 0;
// Read a module-level value that may not be set up yet while the page starts.
const early = (get, d) => { try { return get(); } catch { return d; } };
const voiceMeter = createMeter({ taps: () => early(() => voice?.taps, null), synth: () => early(() => voice?.deviceSpeaking, false) });
// Never inside another site's frame, where a page on top could steer a tap.
const FRAMED = window.top !== window.self;
if (FRAMED) {
  document.body.hidden = true;
  try { window.top.location.href = location.href; } catch {}
}
const TOKEN_KEY = "discreto_token";
let client = null;
const STORAGE_KEY = "discreto.storageKey";
// Secrets opened with Touch ID stay in memory for this page only.
let storageKeyMem = null;
// The owner's own data key, made from their passkey ({ key, cred, salt }), in this page's memory
// only: a restart needs it again, and nothing on this device keeps it.
let ownKeyMem = null;
let githubMem = null;
let vaultUpdate = null;
// iPhones and iPads unlock with Face ID; Macs and the rest say Touch ID.
const BIO = (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) ? "Face ID" : "Touch ID";
const GITHUB_KEY = "discreto.githubToken";
// Other pages on a github.io address share this page's storage, so no key is kept there.
const SHARED = sharedSite();
if (SHARED) { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(STORAGE_KEY); }
// A typed GitHub token is kept for this tab only, or locked in the vault, never in plain
// storage that outlives the tab. Older pages kept it in localStorage: move it.
try {
  const old = localStorage.getItem(GITHUB_KEY);
  localStorage.removeItem(GITHUB_KEY);
  if (old && !SHARED) sessionStorage.setItem(GITHUB_KEY, old);
} catch {}
const ghSaved = () => sessionStorage.getItem(GITHUB_KEY);
// The access token stays in this page's memory, so a reload (the iPhone app's lock)
// asks for Face ID or the token again. Only "Remember on this device" keeps it.
// Older pages kept it for the tab: drop that.
try { sessionStorage.removeItem(TOKEN_KEY); } catch {}
let token = localStorage.getItem(TOKEN_KEY);
const enc = new TextEncoder();
// Sharing: an invite link (#invite=CODE) and the way back from Google (#gmail=connected).
// Read once, then taken out of the address so the code doesn't stay in history.
// Kept for this tab until it's used, since the page can reload before the invite is (Discreto
// was stopped and starts, or a new version loads), and the address no longer has it then.
const INVITE_KEY = "discreto.invite";
const INVITE = (() => {
  const fromLink = inviteFromHash(location.hash);
  try {
    // Not on a device already signed in with a token (the owner opening a link they made).
    if (fromLink && !localStorage.getItem(TOKEN_KEY)) sessionStorage.setItem(INVITE_KEY, fromLink);
    return fromLink || sessionStorage.getItem(INVITE_KEY) || "";
  } catch { return fromLink; }
})();
const inviteDone = () => { try { sessionStorage.removeItem(INVITE_KEY); } catch { /* private mode */ } };
const GMAIL_BACK = /(?:^#|&)gmail=connected(?:&|$)/.test(location.hash);
const MAIL_BACK = /(?:^#|&)mail=connected(?:&|$)/.test(location.hash);   // back from Microsoft sign-in
// Back from a connector's sign-in page. Kept for this tab until it's claimed, since you may have to
// unlock Discreto first; the one-time value works only for you, and for 15 minutes.
const CONNECTOR_KEY = "discreto.connector";
let connectorBack = signInBack(location.hash);
const CONNECTOR_HASH = Boolean(connectorBack);
try {
  if (connectorBack?.done) sessionStorage.setItem(CONNECTOR_KEY, connectorBack.done);
  else if (!connectorBack && sessionStorage.getItem(CONNECTOR_KEY)) connectorBack = { done: sessionStorage.getItem(CONNECTOR_KEY) };
} catch { /* private mode */ }
if (inviteFromHash(location.hash) || GMAIL_BACK || MAIL_BACK || CONNECTOR_HASH) history.replaceState(null, "", location.pathname + location.search);
// Someone invited signs in with a passkey of their own: its token and data key, in memory.
let memberKeys = null;
let me = null; // /api/me: who is signed in, and whether their Gmail is connected
let feedView = null; // the Feed tab (feed.js), made below

// A failed Face ID or Touch ID prompt in plain words; the browser's own text for a cancel is long.
const bioWhy = (err) => (err && err.name === "NotAllowedError" ? "it was cancelled or timed out" : (err && err.message) || String(err));

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (cls) node.className = cls;
  return node;
}

function button(label, onClick, cls) {
  const b = el("button", label, cls);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

function when(ts) {
  return new Date(ts * 1000).toLocaleString();
}

// A dropped connection (a phone switching apps, no signal) looks the same as a restart from
// here, so the words say only what the page knows. Discreto's own 503 says when it's updating.
const RESTARTING = "Can't reach Discreto right now. This page reconnects by itself.";
const UNREACHABLE_BANNER = "Can't reach Discreto right now. This page reconnects by itself when it's back.";
const UPDATING_BANNER = "Discreto is updating. This page reconnects by itself when it's back.";
const STOPPING_BANNER = "Discreto is stopping because it wasn't used. You can start it again in a moment.";
// The request was cut off (no signal, a restart): it may still have reached Discreto.
function cutOff() {
  const err = new Error(RESTARTING);
  err.cutOff = true;
  return err;
}

// The session: its id and a key made from its secret, in this page's memory only.
let session = null;
let sessionOpening = null;

async function openSession() {
  requireVerified();
  await mayCall();
  const res = await client.fetch(`${ENCLAVE_URL}/api/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: enc.encode(JSON.stringify({ token })),
  });
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.json()).detail || ""; } catch {}
    const err = new Error(detail ? plainDetail(detail) : "Couldn't sign in. Try again in a minute.");
    err.status = res.status;
    throw err;
  }
  session = lastSkewSession = await sessionFrom(await res.json());
  return session;
}

// The session ran out: maybe a restart this page never noticed (a tab in the background). Then
// storage is locked and the reads come back empty, so look, open it and read again.
let reopening = false;
async function reopenSoon() {
  if (reopening || $("app").hidden) return;
  reopening = true;
  try {
    const st = await api("/api/storage?own=1", { quiet: true });
    if (st.state !== "locked" && st.data !== "locked") return;
    await checkStorage(st);
    if (!storageOpen) return;
    if (!$("tab-settings").hidden) loadSettings();
    else reloadActive();
  } catch { /* the next call says what's wrong */ } finally { reopening = false; }
}

const SIGNED_OUT = "Signed out.";

function ensureSession() {
  if (session) return Promise.resolve(session);
  // Signed out: ask for nothing, so a tab left open sends no sign-in that counts as use.
  if (!token) {
    const err = new Error(SIGNED_OUT);
    err.signedOut = true;
    return Promise.reject(err);
  }
  return (sessionOpening ||= openSession().finally(() => { sessionOpening = null; }));
}

// Nothing asks for Discreto's address while it's stopped (see createGate in reach.js): a router
// can remember the missing name and keep this network out long after the next start.
const gate = createGate(ENCLAVE_URL);
async function mayCall() { if (!(await gate.open())) throw cutOff(); }

// The body is turned into bytes once, so the signature covers exactly what is sent.
async function signedFetch(s, path, method, bytes, signal) {
  const url = `${ENCLAVE_URL}${path}`;
  await mayCall();
  const headers = { Authorization: await authHeader(s, method, url, bytes) };
  if (bytes) headers["Content-Type"] = "application/json";
  return client.fetch(url, { method, headers, body: bytes || undefined, ...(signal ? { signal } : {}) });
}

async function detailOf(res) {
  if (res.status !== 401) return "";
  try { return (await res.json()).detail || ""; } catch { return ""; }
}

const CLOCK_OFF = "Your device clock is off by more than 2 minutes. Fix it in Settings, then try again.";
let lastSkewSession = null; // the last session's clock reading, kept after it ends

function endSession() {
  const s = session;
  session = null;
  if (s && client) signedFetch(s, "/api/session/end", "POST", enc.encode("{}")).catch(() => {});
}

// A broker answer as a person reads it: its own words with a capital first letter, or a plain
// line when it gave none.
function plainDetail(detail) {
  const d = String(detail || "").trim();
  if (!d) return "Something went wrong. Try again in a minute.";
  return d.charAt(0).toUpperCase() + d.slice(1);
}

async function apiCall(path, { method = "GET", body, quiet = false, signal } = {}) {
  const counts = !/^\/api\/(summary|telemetry)/.test(path);   // the rest is use to Discreto (idle.py)
  // Reads go inside an encrypted POST; the reply is the read's own status and body.
  if (method === "GET") ({ path, method, body } = readRequest(path));
  // Always send a body: the Tinfoil SDK encrypts only requests that have one, and leaves
  // the reply to a body-less request unencrypted too.
  const bytes = enc.encode(JSON.stringify(body ?? {}));
  let res, detail;
  try {
    const used = await ensureSession();
    res = await signedFetch(used, path, method, bytes, signal);
    detail = await detailOf(res);
    // After a restart, or when the session ran out: sign in again, once. Calls made side by
    // side all see the old session run out; only the first one drops it, so they share one
    // new sign-in instead of each opening (and throwing away) another.
    if (detail === "session expired") {
      if (session === used) session = null;
      const fresh = await ensureSession();
      // An invited person's data opens with their own key, per session: open it again first,
      // or every call after a restart is turned away as locked.
      if (memberKeys && path !== "/api/me/unlock") {
        await signedFetch(fresh, "/api/me/unlock", "POST", enc.encode(JSON.stringify({ key: memberKeys.dataKey })), signal)
          .catch(() => {});
      }
      res = await signedFetch(fresh, path, method, bytes, signal);
      detail = await detailOf(res);
      if (!memberKeys) reopenSoon();
    }
  } catch (err) {
    if (err.signedOut) throw err;
    // Called off by the caller (voice cut in, or closed): no outage, nothing to follow.
    if (err?.name === "AbortError" || signal?.aborted) throw err;
    if (err.status === 401 || err.status === 403) {
      signOut();
      throw new Error("Your token was not accepted.");
    }
    if (err.status === 404) throw new Error("Discreto's server is older than this page. Start it again to update it.");
    if (err.status && ![502, 503, 504].includes(err.status)) throw err;
    if (!err.status) gate.doubt();
    if (!quiet) watchRestart();
    throw cutOff();
  }
  if (res.status === 401) {
    // The broker turns away a signature whose time is off; that's the clock, not the token.
    if (detail === "clock skew" || (detail === "bad session signature" && clockOff(session || lastSkewSession))) throw new Error(CLOCK_OFF);
    // Run out again straight after a new sign-in: Discreto restarted in between. That's a
    // cut-off call to follow, not a token to forget (signing out drops the saved keys too).
    if (detail === "session expired") {
      session = null;
      if (!quiet) watchRestart();
      throw cutOff();
    }
    signOut();
    throw new Error("Your token was not accepted.");
  }
  if ([502, 503, 504].includes(res.status)) {
    // Discreto's own refusal (stopping, pausing for an update) has a detail: the request
    // never ran, so it isn't a cut-off one to follow.
    let said = null;
    try { said = (await res.clone().json()).detail; } catch {}
    // Turned away while an update drains: Discreto is still up, so say what it waits for.
    const waiting = typeof said === "string" && /pausing for an update/i.test(said) && updateWaitWords(await health());
    if (waiting) showUpdateWait(waiting);
    else if (!quiet) { const words = await outageBanner(said); if (words) watchRestart(words); }
    if (typeof said === "string" && said) {
      const err = new Error(plainDetail(said));
      err.status = res.status;
      throw err;
    }
    throw cutOff();
  }
  if (!res.ok) {
    // A detail is a line, or { message, chat_id } when a chat turn failed after saving.
    let info = null;
    try { info = (await res.json()).detail; } catch {}
    detail = (info && typeof info === "object" ? info.message : info) || "";
    // The code stays on err.status for the page; people get words, not "(500)".
    const err = new Error(plainDetail(detail));
    err.status = res.status;
    if (info && typeof info === "object" && typeof info.chat_id === "string") err.chatId = info.chat_id;
    throw err;
  }
  if (counts) gate.used();
  return res.json();
}

// Speed and error telemetry. It goes only to Discreto itself, in its enclave, and shows
// in the Log under Speed. Paths only: no query strings, no message text, nothing of the mail.
const tele = { calls: [], errors: [], load: null, timer: null };

async function api(path, opts = {}) {
  const t0 = performance.now();
  let status = 200;
  try {
    return await apiCall(path, opts);
  } catch (err) {
    status = err.status || 0;
    throw err;
  } finally {
    teleCall(path, t0, status);
  }
}

// Calls an idle open tab makes by itself (badge polls) aren't timed, so a tab left open sends
// no report and never keeps Discreto awake.
const TELE_SKIP = ["/api/summary", "/api/telemetry"];

function teleCall(path, t0, status) {
  if (tele.calls.length >= 300 || TELE_SKIP.includes(path.split("?")[0])) return;
  tele.calls.push([path.split("?")[0], Math.round(performance.now() - t0), status]);
  teleSoon();
}

function teleError(message, where) {
  if (tele.errors.length >= 20) return;
  tele.errors.push({ message: String(message || "").slice(0, 300), where: String(where || "").slice(0, 120) });
  teleSoon();
}

function teleSoon() {
  if (!tele.timer) tele.timer = setTimeout(teleFlush, 60000);
}

function teleFlush() {
  clearTimeout(tele.timer);
  tele.timer = null;
  if (!session || (!tele.calls.length && !tele.errors.length && !tele.load)) return;
  // A server before v0.0.71 has no telemetry route and counts even a refused call as use.
  const ok = teleServerOk();
  // Version not known yet (signing in again after a restart): keep the queue for the next flush.
  if (ok === null) { teleSoon(); return; }
  if (!ok) { tele.calls.length = 0; tele.errors.length = 0; tele.load = null; return; }
  const body = { calls: tele.calls.splice(0), errors: tele.errors.splice(0) };
  if (tele.load) { body.load = tele.load; tele.load = null; }
  apiCall("/api/telemetry", { method: "POST", body, quiet: true }).catch(() => {}); // a flush cut off by a lock is no restart
}

function teleServerOk() {
  const v = String(runInfo?.version || "").split(".").map(Number);
  if (v.length !== 3 || v.some(isNaN)) return null;    // not known yet: wait, don't guess
  return v[0] > 0 || v[1] > 0 || v[2] >= 71;
}

function teleLoad(firstData) {
  const nav = performance.getEntriesByType?.("navigation")?.[0];
  if (!nav) return;
  tele.load = { ttfb: nav.responseStart, dom: nav.domContentLoadedEventEnd, load: nav.loadEventEnd || performance.now(),
    first_data: firstData, transfer_kb: (nav.transferSize || 0) / 1024 };
  teleSoon();
}

window.addEventListener("error", (e) => teleError(e.message, `${(e.filename || "").split("/").pop()}:${e.lineno || 0}`));
window.addEventListener("unhandledrejection", (e) => teleError(e.reason?.message || e.reason, "promise"));
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") teleFlush(); });

// While Discreto restarts (an update, or a crash), show one banner and reconnect when it's back.
// Still down after two minutes means it stopped (an idle stop): offer Start instead.
let restartWatch = null;
// Discreto answers its health check but isn't taking requests yet (pausing for an update,
// frozen, waking from a freeze, saving before an idle stop): not back, and not stopped either.
const notBackYet = (h) => Boolean(h && (h.storage === "frozen" || ["thawing", "draining", "waiting_for_scan"].includes(h.freeze) || h.stopping));
// Which banner a 502, 503 or 504 calls for. A reason in Discreto's own words while Discreto
// still answers its health check means that one request failed (a model call, Tinfoil's spend
// limit), not Discreto: no banner then, only the reason.
async function outageBanner(said) {
  if (typeof said === "string" && /update/i.test(said)) return UPDATING_BANNER;
  if (typeof said === "string" && /stopping after being idle/i.test(said)) return STOPPING_BANNER;
  if (typeof said === "string" && said) {
    const h = await health();
    if (h && !notBackYet(h)) return null;
  }
  return UNREACHABLE_BANNER;
}
function watchRestart(words = UNREACHABLE_BANNER) {
  // "Updating" stays for the whole wait: the old process going away mid-update cuts requests
  // off too, which isn't news.
  const b = $("restart-banner");
  if (!(restartWatch && b.textContent === UPDATING_BANNER && words === UNREACHABLE_BANNER)) b.textContent = words;
  if (restartWatch) return;
  $("restart-banner").hidden = false;
  $("update-banner").hidden = true;
  // Down for two minutes while online, by two checks at least that far apart, means it
  // stopped. Offline (the shuttle, a locked phone) never counts: the clock restarts.
  let t0 = Date.now();
  let sawStopping = false;   // seen saving before an idle stop: once it's gone, it stopped
  restartWatch = setInterval(async () => {
    // Offline or in the background: no checks, and the two-minute clock starts again.
    if (!navigator.onLine || document.hidden) { t0 = Date.now(); return; }
    const h = await health();
    if (!restartWatch) return;
    // Answering but busy pausing or saving: still waiting, and it hasn't stopped.
    if (notBackYet(h)) { sawStopping ||= Boolean(h.stopping); t0 = Date.now(); return; }
    const up = Boolean(h);
    if (!up && !sawStopping && Date.now() - t0 < 120000) return;
    clearInterval(restartWatch);
    restartWatch = null;
    $("restart-banner").hidden = true;
    if (!up) { showStoppedPage(); return; }
    // Back while signing in: finish signing in.
    if ($("app").hidden) { if (token && $("stopped").hidden) start(); return; }
    loadHeader();
    // Unlock first, as when signing in: before that, the tab would load from an empty database.
    if ((await checkStorage()) === false) return;
    reloadActive();
    refreshUpdateWait();
  }, 5000);
}

// Verification

let verifyDoc = null, verifyError = "", runInfo = null;
// True only while the enclave's attestation passed in this page. Nothing is sent to the
// enclave, and no sign-in screen shows, unless it is.
let verifiedOk = false;
const NOT_VERIFIED = "The enclave isn't verified, so nothing was sent to it.";
function requireVerified() { if (!verifiedOk || !client) throw new Error(NOT_VERIFIED); }

function showBlocked() {
  for (const id of ["login", "invite", "app", "stopped"]) $(id).hidden = true;
  $("topbar").hidden = false;
  placeRail();
  $("blocked").hidden = false;
}

const BLOCKED_MSG = "The enclave did not pass verification, so nothing was sent to it.";
const UPDATING_MSG = "Discreto is restarting on a new release. This page checks it again by itself, and nothing is sent until it passes.";
// While a release rolls out, the signed release is published a minute or so before the
// enclave restarts on it, so the old code fails the check against the new release.
// That, or the enclave not answering mid-restart, is worth waiting out. The check is
// never loosened: the page waits for the new code to pass, and never accepts the old one.
const ROLLOUT_WAIT_MS = 5 * 60 * 1000, ROLLOUT_RETRY_MS = 10 * 1000;
function isRolloutGap(msg) {
  return /code measurement mismatch|failed to fetch|load failed|networkerror|network error/i.test(msg);
}

async function verifyOnce() {
  if (!(await gate.open())) return { ok: false, msg: "Failed to fetch: Discreto isn't up", detail: "Tinfoil says Discreto isn't up yet." };
  try {
    client = new SecureClient({ enclaveURL: ENCLAVE_URL, configRepo: CONFIG_REPO });
    await client.ready();
    const doc = await client.getVerificationDocument();
    if (!doc || !doc.securityVerified) throw new Error("securityVerified is false");
    verifyDoc = doc;
    return { ok: true };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    let detail = msg;
    try { verifyDoc = client ? await client.getVerificationDocument() : null; } catch { verifyDoc = null; }
    if (verifyDoc) detail += "\n" + JSON.stringify(verifyDoc, null, 2);
    client = null;
    if (/failed to fetch|load failed|network ?error/i.test(msg)) gate.doubt();
    return { ok: false, msg, detail };
  }
}

async function verify() {
  session = null;
  verifiedOk = false;
  paintVerify("pending");
  const t0 = Date.now();
  for (;;) {
    const r = await verifyOnce();
    if (r.ok) {
      verifyError = "";
      verifiedOk = true;
      $("blocked").hidden = true;
      $("blocked-msg").textContent = BLOCKED_MSG;
      paintVerify("ok");
      paintWatermark();
      return true;
    }
    verifyError = r.msg;
    $("blocked-detail").textContent = r.detail;
    if (isRolloutGap(r.msg) && Date.now() - t0 < ROLLOUT_WAIT_MS) {
      $("blocked-msg").textContent = UPDATING_MSG;
      $("blocked-retry").hidden = true;
      paintVerify("pending");
      showBlocked();
      await sleep(ROLLOUT_RETRY_MS);
      continue;
    }
    $("blocked-msg").textContent = BLOCKED_MSG;
    $("blocked-retry").hidden = false;
    paintVerify("bad");
    showBlocked();
    return false;
  }
}

// Session

function signOut() {
  endSession();
  clearInterval(badgeTimer);
  badgeTimer = null;
  token = null;
  ownKeyMem = null;
  ownWaits = null;
  ownIsRecovery = recoveryProven = false;
  closeRecovery();
  memberKeys = null;
  me = null;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(STORAGE_KEY);
  sessionStorage.removeItem(GITHUB_KEY);
  storageOpen = false;
  if (feedView && feedView.reset) feedView.reset();
  clearInterval(restartWatch);
  restartWatch = null;
  $("restart-banner").hidden = true;
  $("update-banner").hidden = true;
  $("app").hidden = true;
  $("topbar").hidden = false;
  placeRail();
  $("idle-note").hidden = false;
  // On an invited person's device the way back in is their passkey, not the owner's token box.
  if (verifiedOk && isMemberDevice()) showMemberLogin(false);
  else if (verifiedOk) $("login").hidden = false;
  syncApp();
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const typed = $("token").value.trim();
  if (!typed) return;   // a second Enter after the box was cleared
  const rec = await readRecovery(typed);
  if (!rec && typed.replace(/\s+/g, "").startsWith("discreto-recovery-")) {
    alertLine("That recovery code isn't complete. Copy all of it.");
    return;
  }
  if (rec) {
    recoveryProven = false;
    vaultUpdate = null;
    storageKeyMem = rec.storageKey;
    ownKeyMem = { key: rec.key, cred: "", salt: "" };
    ownIsRecovery = true;
  }
  token = rec ? rec.token : typed;
  if (!rec && $("remember").checked) localStorage.setItem(TOKEN_KEY, token);
  $("token").value = "";
  inviteDone();   // the owner signing in: an invite link opened in this tab isn't theirs to use
  await start({ again: true });
});

let started = false;
let badgeTimer = null;
let signinStorage = null; // the storage state read while signing in
function clearAlerts() {
  $("login").querySelectorAll(":scope > p[role=alert]").forEach((q) => q.remove());
}

// One sign-in at a time: a restart watch, a second Enter on the sign-in form and a passkey
// tap can all ask at once, and each would end the other's session and unlock again.
// A call with new keys (again) waits for the one running, then runs if still signed out.
let starting = null;
function start({ again = false } = {}) {
  if (!starting) {
    starting = doStart().finally(() => { starting = null; });
    return starting;
  }
  // The running one may fail or sign out: the new keys still get their turn.
  const next = () => ($("app").hidden && token ? start() : undefined);
  return again ? starting.then(next, next) : starting;
}
async function doStart() {
  clearAlerts();
  endSession();
  storageOpen = false;
  if (!verifiedOk) { showBlocked(); return; }
  try {
    // An invited person's own data opens with the key their passkey gives; this also
    // opens the session.
    if (memberKeys) await api("/api/me/unlock", { method: "POST", body: { key: memberKeys.dataKey } });
    // Opens the session first, then checks it works, with the storage state the next step
    // needs anyway (a cheap read, unlike building the cards).
    signinStorage = await api("/api/storage?own=1");
    markStart("signin");
    if (!tele.loaded) { tele.loaded = true; teleLoad(performance.now()); }
  } catch (err) {
    // The sign-in box may be hidden (a saved token): show it, without asking for Face ID again.
    if ($("login").hidden && $("stopped").hidden) showLogin(false);
    // The banner already says Discreto can't be reached or is updating: say it once.
    if (!(err.cutOff || [502, 503, 504].includes(err.status))) alertLine(err.message);
    return;
  }
  $("login").hidden = true;
  $("app").hidden = false;
  // In the app the shield and pause live in the rail, so the page starts at the top.
  $("topbar").hidden = true;
  placeRail();
  $("idle-note").hidden = true;
  // The model list comes from the agent, not your data: ask for it now, show it later.
  const models = api("/api/models").catch(() => null);
  // Unlock first: until then the enclave answers from an empty in-memory
  // database, so a tab loaded earlier shows nothing.
  await checkStorage(signinStorage);
  signinStorage = null;
  markStart("unlock");
  // Who you are only decides the People and Settings pages: the other tabs needn't wait for it.
  const meLoaded = loadMe();
  const tab = tabFromHash();
  if (tab === "people" || tab === "settings") await meLoaded;
  showTab(tab);
  await meLoaded;
  markStart("load");
  syncApp();
  if (memberKeys) keepMemberKeys();
  else { offerPasskey(); offerGithub(); saveVault(); }
  loadHeader();
  loadModels(models);
  loadStyles();
  // Started again after a sign-out, which stopped the badge timer.
  badgeTimer ||= setInterval(() => { if (document.visibilityState === "visible") refreshBadges(); }, 60000);
  refreshUpdateWait();   // an update waiting on running work says so now, not 20 s later
  if (started) return;
  started = true;
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refreshBadges(); });
}

function since(ts) {
  const d = new Date(ts * 1000);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function duration(s) {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m` : `${s}s`;
}

// Discreto was updated while this page stayed open (or the browser kept an older copy): load
// the new page once. If the reload still brings the old one (GitHub Pages can serve it for up
// to 10 minutes), say so instead of reloading again.
const PAGE_RELOAD_KEY = "discreto.pageReloadFor";
function newer(a, b) {
  const p = (x) => String(x || "").replace(/^v/, "").split(".").map(Number);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
function checkPageVersion(server) {
  if (!server || !newer(server, PAGE_VERSION)) { sessionStorage.removeItem(PAGE_RELOAD_KEY); return; }
  if (sessionStorage.getItem(PAGE_RELOAD_KEY) !== server) {
    sessionStorage.setItem(PAGE_RELOAD_KEY, server);
    location.reload();
    return;
  }
  showToast(`Discreto is on v${server} but this page is v${PAGE_VERSION}. Reload in a minute to get the new page.`);
}

async function loadHeader() {
  const parts = [];
  const info = {};
  // Both asked at once; the old details stay until the new ones are in.
  const [v, i] = await Promise.all([api("/api/version").catch(() => null), api("/api/idle").catch(() => null)]);
  if (v) {
    info.version = v.version;
    info.started = v.started;
    checkPageVersion(v.version);
    parts.push(`Discreto v${v.version}`, `running since ${since(v.started)}`);
  }
  if (i?.enabled) { info.idleMinutes = i.minutes; parts.push(`stops after ${i.minutes} minutes without use`); }
  runInfo = info;
  $("idle-note").textContent = parts.join(" · ");
  refreshBadges();
}

// Tab badges: how many approvals and cards wait, and whether Memory or Log has
// something new since you last opened it. /api/summary doesn't count as use,
// so an open tab never keeps Discreto running.
const SEEN = "discreto.seen";
let lastSummary = null;
function seen() { try { return JSON.parse(localStorage.getItem(SEEN)) || {}; } catch { return {}; } }
function markSeen(tab) {
  if (!lastSummary) return;
  const s = seen();
  if (tab === "memory") s.memory = lastSummary.last_fact;
  // The run log starts again at each start: the count seen belongs to that start.
  if (tab === "log") { s.log = lastSummary.last_log; s.failures = lastSummary.failures; s.started = lastSummary.started; }
  localStorage.setItem(SEEN, JSON.stringify(s));
  paintBadges();
}
function setCount(id, n, title) {
  const b = $(id);
  b.hidden = !n;
  if (b.classList.contains("dot")) b.textContent = "";
  else b.textContent = n > 99 ? "99+" : String(n || "");
  b.classList.toggle("word", typeof n === "string" && !/^\d+$/.test(n));
  b.title = title || "";
}
function paintBadges() {
  const s = lastSummary;
  if (!s) return;
  const was = seen();
  setCount("count-approvals", s.approvals, `${s.approvals} waiting for you`);
  setCount("count-chat", s.decisions || 0, `${s.decisions} decisions wait on you`);
  setCount("count-cards", s.cards, `${s.cards} open`);
  setCount("count-memory", s.last_fact > (was.memory || 0) ? 1 : 0, "Something new was saved");
  const sameStart = !was.started || was.started === s.started;
  const fails = Math.max(0, s.failures - (sameStart ? was.failures || 0 : 0));
  const logBadge = $("count-log");
  logBadge.classList.toggle("info", !fails);
  setCount("count-log", fails || (s.last_log > (was.log || 0) ? "new" : 0), fails ? `${fails} failed since you last looked` : "New activity");
  const waiting = (s.approvals || 0) + (s.decisions || 0);
  document.title = waiting ? `(${waiting}) Discreto` : "Discreto";
  syncApp();
}
async function refreshBadges() {
  if ($("app").hidden) return;   // signed out, or on the Start page
  try { lastSummary = await api("/api/summary"); } catch { return; }
  if (typeof lastSummary.paused === "boolean") paintPause(lastSummary.paused);
  const active = document.querySelector("nav button.active");
  if (active && (active.dataset.tab === "memory" || active.dataset.tab === "log")) markSeen(active.dataset.tab);
  else paintBadges();
}

// An update waiting on running work: one line saying what it waits for, read from /healthz
// (which carries nothing private). Sign-in and reading keep working until it pauses.
function updateWaitWords(h) {
  if (!h) return "";
  if (h.freeze === "waiting_for_scan") return "An update is waiting for a mail scan to finish. Discreto works as usual until then.";
  if (h.freeze !== "draining") return "";
  const w = h.freeze_waits_for || {};
  const parts = [];
  if (w.turns > 0) parts.push(plural(w.turns, "running chat"));
  if (w.steps > 0) parts.push(plural(w.steps, "task step"));
  if (w.scans > 0) parts.push(plural(w.scans, "mail scan"));
  if (!parts.length) return "Discreto is pausing for an update.";
  const n = (w.turns || 0) + (w.steps || 0) + (w.scans || 0);
  return `Discreto updates once ${parts.join(" and ")} ${n === 1 ? "finishes" : "finish"}. You can sign in and read; new messages wait until then.`;
}
async function refreshUpdateWait() {
  // Only in the app: the sign-in and stopped pages have their own checks.
  if (document.visibilityState === "hidden" || !navigator.onLine || $("app").hidden) return;
  showUpdateWait(updateWaitWords(await health()));
}
function showUpdateWait(words) {
  const b = $("update-banner");
  b.textContent = words;
  b.hidden = !words || !$("restart-banner").hidden;
}
setInterval(refreshUpdateWait, 20000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refreshUpdateWait(); });

// Start a stopped instance. Tinfoil has no wake-on-request, so the web app asks
// GitHub to run the deploy workflow, then waits for the enclave to answer.
// Only /healthz is called before verification, and it carries nothing.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Every check gives up after a few seconds: a request that hangs while Discreto boots (seen on
// iPhone) would otherwise stall the start loop's counter and keep it waiting after it's up.
// The last failed health check, so the Start page can say how it failed.
let lastHealthFail = null;
const HEALTHZ = `${ENCLAVE_URL}/healthz`;
// Asks Discreto's own address, so only once something else says it's up.
async function lookHere(timeoutMs = 6000) {
  const got = await checkHealth(HEALTHZ, { timeoutMs });
  lastHealthFail = got.ok ? null : got;
  if (got.ok) gate.sure({ seen: true }); else gate.doubt();
  return got.ok;
}
// unknown: whether to look anyway when Tinfoil's check can't say.
async function isUp(timeoutMs = 6000, { unknown = true } = {}) {
  lastHealthFail = null;
  if (!(await gate.open({ unknown, timeoutMs: Math.min(timeoutMs, 5000) }))) return false;
  return lookHere(timeoutMs);
}

// Discreto is up and this browser's own check of it failed: say so, not "stopped", and carry on
// by itself once it's found.
async function noteNotHere() {
  if (!lastHealthFail || savedStartAt() || !(await gate.open({ unknown: false }))) return;
  const why = (await probe(HEALTHZ)) ? UP_NOT_HERE(lastHealthFail || { why: "blocked" }, 6000) : NO_DISCRETO;
  if ($("stopped").hidden || $("start-btn").disabled || $("member-start").disabled) return;
  $("stopped-msg").textContent = why;
  watchReachable();
}

// Stopped: nothing to check yet, so the shield waits, and says why.
function paintStopped() {
  verifiedOk = false;
  paintVerify("pending");
  const b = $("verify-btn");
  b.title = "Discreto is stopped. It's checked again when it starts";
  b.setAttribute("aria-label", b.title);
  placeRail();
}

// A Start under way, kept across a reload: the page waits for it rather than calling Discreto
// stopped while it boots, and a tap doesn't ask GitHub for a second start.
const START_AT_KEY = "discreto.startAt";
const START_WAIT_MS = 6 * 60 * 1000;
function savedStartAt() {
  const t = Number(localStorage.getItem(START_AT_KEY) || 0);
  return t && Date.now() - t < START_WAIT_MS ? t : 0;
}
let startingTick = null;
function waitForStart() {
  const t0 = savedStartAt();
  if (!t0) return false;
  clearInterval(startingTick);
  let n = 0, upAt = 0, looking = false;
  const paint = () => { $("stopped-msg").textContent = `Discreto is starting (${Math.round((Date.now() - t0) / 1000)}s so far). This page signs you in when it's up.`; };
  paint();
  startingTick = setInterval(async () => {
    if ($("stopped").hidden) { clearInterval(startingTick); return; }
    if (!savedStartAt()) {
      clearInterval(startingTick);
      $("stopped-msg").textContent = "Discreto didn't come up after 6 minutes. Tap Start to try again.";
      return;
    }
    paint();
    if (++n % 3 || looking || !navigator.onLine || document.hidden) return;
    looking = true;
    try {
      if (!upAt && mayLook({ says: await tinfoilSays(ENCLAVE_URL), t0 })) upAt = Date.now();
      if (!upAt) return;
      const up = await lookHere();
      const why = up ? null : await whyNotHere(HEALTHZ, { fail: lastHealthFail, upAt });
      if ($("stopped").hidden || $("start-btn").disabled || !(up || why)) return;
      clearInterval(startingTick);
      localStorage.removeItem(START_AT_KEY);
      if (up) { location.reload(); return; }
      $("stopped-msg").textContent = why;
      watchReachable();
    } finally { looking = false; }
  }, 1000);
  return true;
}

function showStopped() {
  paintStopped();
  $("gh-token").hidden = Boolean(ghSaved() || githubMem) || hasVault();
  if (hasVault()) $("start-btn").textContent = "Start with passkey";
  $("start-btn").classList.toggle("pk", hasVault());
  for (const c of ["primary", "big"]) $("start-btn").classList.toggle(c, hasVault());
  $("stopped").hidden = false;
  noteNetwork();
  if (!$("start-btn").disabled) waitForStart();
}

// Discreto stopped while this page was open: the same Start page as on a fresh visit.
let stoppedPoll = null;
const STOPPED_WORDS = "Discreto stopped. Starting it takes about 2 minutes.";
function showStoppedPage() {
  // Nothing of the signed-in app keeps running behind the Start page: no badge refreshes (each
  // one would fail and put a "Can't reach" banner over it) and no restart watch.
  clearInterval(badgeTimer);
  badgeTimer = null;
  clearInterval(restartWatch);
  restartWatch = null;
  $("restart-banner").hidden = true;
  $("update-banner").hidden = true;
  endSession();
  $("app").hidden = true;
  $("login").hidden = true;
  $("topbar").hidden = false;
  $("idle-note").hidden = true;
  $("start-btn").disabled = false;
  $("stopped-msg").textContent = STOPPED_WORDS;
  showStopped();
  syncApp();
  // It may only have looked stopped (no signal): come back by itself once it answers.
  clearInterval(stoppedPoll);
  stoppedPoll = setInterval(recheckStopped, 15000);
}
async function recheckStopped() {
  // Not while Start runs: that flow signs in by itself once Discreto is up.
  if ($("stopped").hidden || !navigator.onLine || document.hidden || $("start-btn").disabled) return;
  if (!(await isUp(6000, { unknown: false }))) { noteNotHere(); return; }
  if ($("stopped").hidden || $("start-btn").disabled) return;
  clearInterval(stoppedPoll);
  stoppedPoll = null;
  location.reload();
}
window.addEventListener("online", recheckStopped);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") recheckStopped(); });

$("start-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = $("stopped-msg");
  const btn = $("start-btn");
  if (btn.disabled) return; // a second tap while the first one runs
  startMarks = { tap: Date.now() };
  let gh = ghSaved() || githubMem || $("gh-token").value.trim();
  // One Touch ID here opens every key: the GitHub token to start Discreto, then the
  // access token and storage key to sign in and unlock once it's up.
  if (hasVault() && !startSecrets && !gh) {
    try {
      const v = await openKeys();
      vaultUpdate = v.update;
      startSecrets = v.secrets;
      githubMem = gh = gh || v.secrets.githubToken || "";
    } catch (err) {
      // A token typed here still starts Discreto; only an empty box stops at the error.
      $("gh-token").hidden = false;
      msg.textContent = `${BIO} didn't open the saved keys: ${bioWhy(err)}. Enter the GitHub token instead.`;
      return;
    }
    if (!gh) { $("gh-token").hidden = false; msg.textContent = `No GitHub token is saved with ${BIO} yet. Enter one once.`; return; }
  }
  if (!gh) { msg.textContent = "Enter a GitHub token first."; return; }
  btn.disabled = true;
  markStart("keys");
  // Already running (it only looked stopped): carry on, with no new start. After Face ID,
  // so the check never uses up the tap Face ID needs. Already starting (an earlier tap, a
  // timed start, an update): wait on that run instead of asking GitHub for another one.
  // Both questions at once, so a stopped Discreto doesn't cost a wait before GitHub is asked.
  const [up, running] = await Promise.all([isUp(2000, { unknown: false }), activeStart(START_REPO, START_WORKFLOW, gh)]);
  // A start this device asked for a few minutes ago counts too: GitHub's run ends well before
  // Discreto answers, and a second start would only begin the wait again.
  const busy = running || savedStartAt();
  clearInterval(startingTick);
  if (up) {
    localStorage.removeItem(START_AT_KEY);
    if (startSecrets) await resumeAfterStart(startSecrets);
    else location.reload();
    return;
  }
  startTapAt = startMarks.tap;
  if (busy) {
    msg.textContent = `Discreto is already starting (${Math.max(0, Math.round((Date.now() - busy) / 1000))}s so far). Waiting for it...`;
  } else {
  msg.textContent = "Asking GitHub to start Discreto...";
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${START_REPO}/actions/workflows/${START_WORKFLOW}/dispatches`, {
      method: "POST",
      headers: { Authorization: `Bearer ${gh}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main", inputs: { action: "deploy" } }),
    });
  } catch (err) {
    msg.textContent = `Couldn't reach GitHub: ${err.message}`;
    btn.disabled = false;
    return;
  }
  if (!res.ok) {
    if ([401, 403, 404].includes(res.status)) {
      sessionStorage.removeItem(GITHUB_KEY);
      githubMem = null;
      $("gh-token").hidden = false;
    }
    msg.textContent = res.status === 404
      ? `GitHub can't see ${START_REPO} with this token (404). ${START_REPO} is private, so the token's Repository access must include it, with Actions set to Read and write.`
      : res.status === 401
        ? "GitHub didn't accept this token (401). It may be mistyped, expired or revoked."
        : `GitHub didn't start it (${res.status}). Check that the token has Actions read and write on ${START_REPO}.`;
    btn.disabled = false;
    return;
  }
  }
  let warn = "";
  if (hasVault()) {
    githubMem = gh;
    // A token typed before Touch ID opened the vault used to stay in memory only.
    // Open it now so the token is saved and the next Start needs no typing.
    msg.textContent = `Started. ${BIO} saves the GitHub token on this device...`;
    try {
      // This one prompt also opens the keys for signing in once Discreto is up.
      if (!vaultUpdate) {
        const v = await openKeys();
        vaultUpdate = v.update;
        startSecrets = startSecrets || v.secrets;
      }
      await vaultUpdate({ githubToken: gh });
    } catch (err) {
      warn = ` The GitHub token wasn't saved with ${BIO}: ${bioWhy(err)}.`;
    }
  } else {
    sessionStorage.setItem(GITHUB_KEY, gh);
  }
  $("gh-token").value = "";
  $("gh-token").hidden = true;
  markStart("github");
  const t0 = busy || Date.now();
  localStorage.setItem(START_AT_KEY, String(t0));
  // Discreto's own address is asked for only once Tinfoil sees it up, or GitHub's Start run ended
  // a while ago (mayLook). A network that can't reach Tinfoil at all (a VPN) shows at once, and one
  // that can't find Discreto once it's up shows within about 15 s, instead of counting on.
  let startedAt = 0, runDone = false, upAt = 0;
  for (let n = 0; Date.now() - t0 < 360000; n++) {
    // Tinfoil never has it up in under about 44 s (measured Dec 2026), so look every 3 s
    // until then and every second after, to notice it as soon as it answers.
    await sleep(Date.now() - t0 < 42000 ? 3000 : 1000);
    msg.textContent = `Starting Discreto... ${Math.round((Date.now() - t0) / 1000)}s.${warn}`;
    const says = upAt ? "up" : await tinfoilSays(ENCLAVE_URL);
    if (!upAt && mayLook({ says, t0, startedAt })) upAt = Date.now();
    if (upAt) {
      if (await lookHere()) {
        localStorage.removeItem(START_AT_KEY);
        markStart("boot");
        // Without saved keys there's nothing to carry over, so reload as before.
        if (!startSecrets) { location.reload(); return; }
        await resumeAfterStart(startSecrets);
        return;
      }
      const why = await whyNotHere(HEALTHZ, { fail: lastHealthFail, upAt });
      if (why) {
        localStorage.removeItem(START_AT_KEY);
        msg.textContent = why;
        btn.disabled = false;
        watchReachable();
        return;
      }
      continue;
    }
    if (!runDone && (n % 2 === 1 && Date.now() - t0 < 45000 || n % 6 === 5)) {
      const run = await startRun(START_REPO, START_WORKFLOW, gh, t0);
      if (run && !run.ok) {
        localStorage.removeItem(START_AT_KEY);
        msg.textContent = `GitHub's start of Discreto failed. Check the latest workflow run in ${START_REPO} on GitHub.`;
        btn.disabled = false;
        return;
      }
      if (run) { runDone = true; if (run.real) startedAt = Date.now(); }
    }
    if (says === "unknown" && n % 3 === 2 && !(await tinfoilReachable())) {
      msg.textContent = NO_TINFOIL;
      btn.disabled = false;
      watchReachable({ unknown: false });
      return;
    }
  }
  localStorage.removeItem(START_AT_KEY);
  msg.textContent = `Discreto isn't up after 6 minutes. Check the workflow runs in ${START_REPO} on GitHub.`;
  btn.disabled = false;
  watchReachable({ unknown: false });
});

// After a network message: carry on by itself once Discreto answers here (VPN turned off),
// with the keys already opened, so no second passkey.
function watchReachable({ unknown = true } = {}) {
  clearInterval(stoppedPoll);
  stoppedPoll = setInterval(async () => {
    if ($("start-btn").disabled || document.hidden) return;
    if (!(await isUp(6000, { unknown }))) {
      const m = $("stopped-msg");
      const said = m.textContent;
      // Still failing: keep the reason current (it may change from blocked to a timeout).
      if (lastHealthFail && /check of it failed/.test(said)) m.textContent = UP_NOT_HERE(lastHealthFail, 6000);
      // It stopped meanwhile: "running" isn't true any more.
      else if (!lastHealthFail && gate.saidDown() && /^Discreto is running/.test(said)) m.textContent = STOPPED_WORDS;
      return;
    }
    clearInterval(stoppedPoll);
    stoppedPoll = null;
    if (startSecrets) await resumeAfterStart(startSecrets);
    else location.reload();
  }, 5000);
}

// The Start page says at once when this network can't reach Tinfoil at all.
async function noteNetwork() {
  if (!(await tinfoilReachable()) && !$("stopped").hidden) $("stopped-msg").textContent = NO_TINFOIL;
}

let startSecrets = null;
let startTapAt = 0;   // when this page's Start was tapped, to count how long starts take
// When each step of a Start from this page ended (ms since epoch), from the tap on:
// keys (Face ID), github (the start asked for), boot (Discreto answers), check (verified),
// signin, unlock (storage open) and load (the app shown).
let startMarks = null;
const START_STEPS = ["keys", "github", "boot", "check", "signin", "unlock", "load"];
function markStart(step) { if (startMarks && !startMarks[step]) startMarks[step] = Date.now(); }

// How long each step took: from the step before it that was marked.
function startPhases(marks) {
  const out = {};
  let prev = marks.tap;
  for (const s of START_STEPS) {
    if (!marks[s]) continue;
    out[s] = Math.max(0, marks[s] - prev);
    prev = marks[s];
  }
  return out;
}

// Once signed in after a Start from this page: one more start in Settings, with how long it
// took and how long each step took.
function noteStartTime() {
  if (!startTapAt || !token) return;
  const ms = Date.now() - startTapAt;
  startTapAt = 0;
  const phases = startMarks ? startPhases(startMarks) : undefined;
  startMarks = null;
  api("/api/usage/start", { method: "POST", body: { ms, phases }, quiet: true }).catch(() => {});
}

// After a Touch ID start: verify the new enclave, then sign in and unlock storage
// with the keys already opened, so no second Touch ID is needed.
async function resumeAfterStart(secrets) {
  $("stopped").hidden = true;
  if (!(await verify())) return;
  markStart("check");
  if (secrets.token) token = secrets.token;
  storageKeyMem = secrets.storageKey || storageKeyMem;
  if (token) { await start({ again: true }); noteStartTime(); return; }
  showLogin();
}

// Encrypted storage: the key stays with the user and goes only to the verified enclave.


// Storage rollback check. Tinfoil's volumes can be swapped for an older copy by whoever runs the
// host; the key is yours, so they can bring back an older copy but can't forge a newer one.
// Discreto counts unlocks on the volume (generation); this device keeps the highest count it
// has seen and says so if Discreto ever reports a lower one.
const GEN_KEY = "discreto.volumeGeneration";
function checkGeneration(gen) {
  let seen = 0;
  try { seen = Number(localStorage.getItem(GEN_KEY)) || 0; } catch {}
  const r = generationCheck(gen, seen);
  if (r.rolledBack) {
    const b = $("rollback-banner");
    b.textContent = `Discreto's storage looks older than the copy this device saw before (unlock ${gen}, after ${seen} here). ` +
      "Someone with access to Tinfoil's servers may have brought back an older copy. Recent chats, memory or approvals may be missing; don't approve anything until you've checked.";
    b.hidden = false;
    return;
  }
  if (r.keep !== seen) { try { localStorage.setItem(GEN_KEY, String(r.keep)); } catch {} }
}

let lastKeyChecked = true;
async function unlockStorage(key, initialize) {
  const msg = $("storage-msg");
  msg.hidden = false;
  msg.textContent = initialize ? "Setting up storage..." : "Unlocking...";
  try {
    const res = await api("/api/storage/unlock", { method: "POST",
      body: { key, initialize, own_key_next: Boolean(ownKeyMem) && !ownIsRecovery } });
    if (res) checkGeneration(res.generation);
    // Only a key the volume itself accepted gets saved as the working key.
    lastKeyChecked = !(res && res.verified === false);
    if (!lastKeyChecked) showToast("Storage was already open, so this key wasn't checked or saved.");
    else {
      storageKeyMem = key;
      if (vaultUpdate) vaultUpdate({ storageKey: key }).catch(() => {});
    }
    // The disk is open. The owner's data on it opens with their own key.
    if (await openOwn(res)) ownOpened();
    else showOwn(res);
    return true;
  } catch (err) {
    // The volume's own report (mount details) goes to the Log, not the page.
    const raw = err.message || "";
    const words = /volume said rejected/i.test(raw) ? "that key isn't right."
      : /volume said failed/i.test(raw) ? "the key didn't open the storage."
        : raw.replace(/\s*\(mount:[^)]*\)/, "");
    msg.textContent = `Couldn't unlock: ${words}`;
    // "failed" is what the volume says for a wrong key and for a disk torn by a restart alike.
    // Making a new key would leave the old data behind, so say how to tell the two apart.
    if (!initialize && /volume said failed/.test(err.message || "")) {
      msg.textContent += " If this is the right key, a restart may have damaged the disk: don't make a new key. On your Mac, scripts/recovery/recover.sh checks the key and repairs the disk.";
    }
    return false;
  }
}

// The owner's own data: the storage key opens the disk, which invited people can do too, and
// then the key from the owner's passkey opens the data. Discreto moves the data under that key
// the first time it gets one.
let ownWaits = null;        // what /api/storage said while the data waits for the passkey
let ownIsRecovery = false;  // signed in with a recovery code: it opens the data, and never seals it
let recoveryProven = false; // and that code did open it
let ownGone = false;        // the data's own copy is missing from the disk
// This device has seen the data under its own key, so a disk without that copy is said, not
// taken for one that never had it.
const SEALED_SEEN = "discreto.ownKey";
async function openOwn(st) {
  if (!st || !st.data) return true;   // someone invited, or a Discreto that keeps nothing
  const open = st.data === "unlocked";
  if (st.own_key) localStorage.setItem(SEALED_SEEN, "1");
  if (open && !(ownIsRecovery && !recoveryProven) && (st.own_key || !ownKeyMem || ownIsRecovery)) return true;
  if (open && !st.own_key && ownIsRecovery) return true;
  if (!ownKeyMem || (ownIsRecovery && !st.own_key && !st.missing)) return false;
  try {
    const r = await api("/api/me/unlock", { method: "POST",
      body: { ...ownKeyMem, sealed_before: Boolean(localStorage.getItem(SEALED_SEEN)) } });
    if (r.own_key) localStorage.setItem(SEALED_SEEN, "1");
    if (r.moved) {
      showToast("Your data now has its own key, made from your passkey.");
      localStorage.removeItem(RECOVERY_LATER);   // a code from before a new key opens nothing: offer one
    }
    if (r.own_key === false) showToast(`Your data doesn't have its own key yet: ${r.why}. Discreto tries again when you next sign in.`);
    if (ownIsRecovery && !recoveryProven) {
      // The code works, so the passkey it stands in for is gone, and the keys saved with it.
      recoveryProven = true;
      forgetVault();
      localStorage.setItem(SKIP_PUBLISHED, "1");
      localStorage.removeItem("discreto.passkeyDeclined");
    }
    return true;
  } catch (err) {
    ownGone = err.status === 410;
    if (open && ownIsRecovery && err.status === 400) {
      ownKeyMem = null;
      showToast("This recovery code no longer opens your data. It's open now because you signed in elsewhere since the last restart.");
      return true;
    }
    if (open && err.status !== 409) { console.warn(`Your data didn't get its own key: ${err.message}`); return true; }
    if (err.status === 400) return false;   // not one of its passkeys: showOwn asks for one that is
    ownSaid = err.message;
    return false;
  }
}

let ownSaid = "";
function ownOpened() {
  ownWaits = null;
  ownGone = false;
  $("storage-over").hidden = true;
  $("storage").hidden = true;
  storageOpen = true;
  syncApp();
  // Counts and switches read before this came from the empty locked database: read them again.
  refreshBadges();
  syncFeedRail();
  showConnectorsTab();
  offerRecovery();
}

function showOwn(st, why = ownSaid) {
  ownSaid = "";
  ownWaits = st;
  storageOpen = false;
  syncApp();
  $("storage").hidden = false;
  $("storage-bio").hidden = false;
  $("storage-manual").hidden = true;
  $("storage-other").hidden = true;
  $("storage-msg").hidden = false;
  $("storage-msg").textContent = why ? `Your data didn't open: ${why}` : "Your data opens with your passkey.";
  // Only the owner decides to go on without a copy that is gone.
  $("storage-over").hidden = !(ownGone && ownKeyMem);
}

armTwoTaps($("storage-over"), "Tap again to go on with the older copy", async () => {
  try { await startOver(); ownOpened(); reloadActive(); }
  catch (err) { showOwn(ownWaits, err.message); }
});

async function startOver() {
  const r = await api("/api/me/unlock", { method: "POST", body: { ...ownKeyMem, sealed_before: true, start_over: true } });
  if (r.own_key) localStorage.removeItem(RECOVERY_LATER);
  else {
    localStorage.removeItem(SEALED_SEEN);
    showToast(`Your data doesn't have its own key yet: ${r.why}.`);
  }
}

// The button while only the data waits: one prompt, for any passkey that opens it. A passkey of
// this device that didn't is let in too, so the next time needs no second one.
async function ownUnlock() {
  if (bioUnlocking) return;
  bioUnlocking = true;
  let st = ownWaits;
  try {
    if ((st.ways || []).some((w) => w.kind === "passkey")) {
      const mine = ownIsRecovery ? null : ownKeyMem;
      const other = await openWays(st.ways);
      const add = mine && mine.cred !== other.cred ? { add: mine } : {};
      await api("/api/me/unlock", { method: "POST", body: { ...other, ...add } });
      ownKeyMem ||= other;
    } else {
      vaultUpdate = (await openKeys()).update;
      if (!(await openOwn(st))) throw new Error(ownSaid || "that passkey doesn't open it");
    }
    ownOpened();
    reloadActive();
  } catch (err) { showOwn(st, bioWhy(err)); }
  finally { bioUnlocking = false; }
}

// Going back to a version from before v0.0.154, from the console (docs/BUILD-YOUR-OWN.md): it opens
// only the plain database, so Discreto writes that one first, with everything up to now.
window.discretoWayBack = async () => {
  const v = await openKeys();
  return api("/api/storage/way-back", { method: "POST", body: { key: v.own.key } });
};

// A passkey made just now on this device: let it open the data as well.
async function letIn(own) {
  const st = await api("/api/storage?own=1", { quiet: true });
  if (st.data && st.own_key) {
    const has = ownKeyMem || await openWays(st.ways);
    const r = await api("/api/me/unlock", { method: "POST", body: { key: has.key, add: own } });
    if (r.add_failed) throw new Error(r.add_failed);
  }
  ownKeyMem = own;
  ownIsRecovery = false;
  if (st.data && !st.own_key) await openOwn(st);
}

function reloadActive() {
  const active = document.querySelector("nav button.active");
  if (active) showTab(active.dataset.tab);
}

// Whether storage is unlocked; the iPhone app gets tabs and badges only after that.
let storageOpen = false;
async function checkStorage(known = null) {
  let state, st0 = null;
  try {
    let st = known;
    // Just after a restart one read can fail: one more try, then wait for Discreto to answer,
    // rather than leaving the app open over storage that is locked with no way to unlock.
    if (!st) {
      try { st = await api("/api/storage?own=1", { quiet: true }); }
      catch { await new Promise((r) => setTimeout(r, 2000)); st = await api("/api/storage?own=1", { quiet: true }); }
    }
    state = st.state;
    st0 = st;
    checkGeneration(st.generation);
  } catch (err) {
    // Only an outage waits for Discreto again: any other failure would re-arm the watch for good.
    const down = err?.cutOff || err?.status === 0 || [502, 503, 504].includes(err?.status);
    if (down && !$("app").hidden && token) watchRestart();
    return false;
  }
  if (state !== "locked") {
    if (await openOwn(st0)) {
      if (st0.data === "locked") { ownOpened(); return; }
      ownWaits = null;
      storageOpen = true;
      $("storage").hidden = true;
      syncFeedRail();
      syncApp();
      offerRecovery();
      return;
    }
    // The disk is open and the data isn't. Without a passkey here and with no key of its own
    // yet, the storage key still opens it, as before.
    if (hasVault() || st0.own_key) { showOwn(st0); return; }
  }
  storageOpen = false;
  syncApp();
  const saved = storageKeyMem || localStorage.getItem(STORAGE_KEY);
  if (saved) {
    if (await unlockStorage(saved, false)) return;
    storageKeyMem = null;
    $("storage-msg").textContent = "The saved storage key didn't unlock the volume. Enter the key once; it replaces the saved one.";
  }
  $("storage-show").hidden = !hasVault() && !localStorage.getItem(STORAGE_KEY);
  showStorage(hasVault(), saved ? $("storage-msg").textContent : "");
}

// One button when keys are saved here; the key form only after it fails or on request.
function showStorage(bio, why) {
  $("storage").hidden = false;
  $("storage-bio").hidden = !bio;
  $("storage-manual").hidden = bio;
  $("storage-other").hidden = false;
  if (bio) {
    $("storage-msg").textContent = why || "";
    $("storage-msg").hidden = !why;
    if (!why) bioUnlock(true);
  } else {
    $("storage-msg").hidden = false;
    if (!why) $("storage-msg").textContent = "Discreto's saved data is locked. Enter your storage key to unlock it.";
  }
}

function showStorageManual(why) {
  $("storage-manual").hidden = false;
  $("storage-other").hidden = true;
  $("storage-msg").textContent = why || "Enter your storage key to unlock Discreto's saved data.";
  $("storage-msg").hidden = false;
}

let bioUnlocking = false;
async function bioUnlock(auto) {
  if (bioUnlocking) return;
  bioUnlocking = true;
  let v;
  try { v = await openKeys(); }
  catch (err) {
    if (!auto) showStorageManual(`${BIO} didn't open the saved keys: ${bioWhy(err)}`);
    return;
  } finally { bioUnlocking = false; }
  vaultUpdate = v.update;
  githubMem = githubMem || v.secrets.githubToken || null;
  if (!v.secrets.storageKey) { showStorageManual(`No storage key is saved with ${BIO} yet. Enter it once.`); return; }
  if (await unlockStorage(v.secrets.storageKey, false)) reloadActive();
  else showStorageManual($("storage-msg").textContent);
}

$("storage-passkey").addEventListener("click", () => (ownWaits ? ownUnlock() : bioUnlock(false)));
$("storage-other").addEventListener("click", () => showStorageManual());

// Show the storage key saved with Touch ID, so it can be checked or backed up.
let revealTimer = null;
function hideKey() {
  $("storage-shown").textContent = "";
  $("storage-shown-info").textContent = "";
  $("storage-reveal").hidden = true;
  clearTimeout(revealTimer);
}
$("storage-show").addEventListener("click", async () => {
  try {
    // A plain copy from "Remember on this device" (before Touch ID) counts too.
    let key = localStorage.getItem(STORAGE_KEY), where = "remembered on this device";
    if (hasVault()) {
      const v = await openKeys();
      vaultUpdate = v.update;
      if (v.secrets.storageKey) { key = v.secrets.storageKey; where = `saved with ${BIO}`; }
    }
    if (!key) { $("storage-msg").textContent = "No storage key is saved on this device."; return; }
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
    const fp = Array.from(digest.slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");
    let bytes = "not valid base64";
    try { bytes = `${atob(key).length} bytes`; } catch {}
    $("storage-shown").textContent = key;
    $("storage-shown-info").textContent = `Key ${where}: ${key.length} characters, ${bytes}, fingerprint ${fp}. Hidden again in 60 seconds. Tap it to select it. A copied key can sync to your other Apple devices through the clipboard.`;
    $("storage-reveal").hidden = false;
    clearTimeout(revealTimer);
    revealTimer = setTimeout(hideKey, 60000);
  } catch (err) {
    $("storage-msg").textContent = `${BIO} didn't open the saved keys: ${bioWhy(err)}`;
  }
});
$("storage-hide").addEventListener("click", hideKey);

let unlocking = false;
$("storage-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const key = $("storage-key").value.trim();
  if (!key || unlocking) return;   // a second Enter while the first unlock runs
  unlocking = true;
  let ok;
  try { ok = await unlockStorage(key, false); } finally { unlocking = false; }
  if (ok) {
    if (lastKeyChecked && $("storage-remember").checked && !hasVault()) localStorage.setItem(STORAGE_KEY, key);
    // With a Touch ID vault, a key that works replaces the saved one.
    if (lastKeyChecked && hasVault() && !vaultUpdate) {
      try { vaultUpdate = (await openKeys()).update; await vaultUpdate({ storageKey: key }); }
      catch (err) { showToast(`Unlocked, but the key wasn't saved with ${BIO}: ${bioWhy(err)}`); }
    }
    $("storage-key").value = "";
    reloadActive();
  }
});

$("storage-new").addEventListener("click", () => {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  $("storage-newkey").textContent = btoa(String.fromCharCode(...raw));
  $("storage-create").hidden = false;
});

$("storage-saved").addEventListener("change", (e) => { $("storage-init").disabled = !e.target.checked; });

$("storage-init").addEventListener("click", oneAtATime(async () => {
  const key = $("storage-newkey").textContent;
  if (await unlockStorage(key, true)) {
    if (lastKeyChecked && $("storage-remember").checked && !hasVault()) localStorage.setItem(STORAGE_KEY, key);
    $("storage-newkey").textContent = "";
    $("storage-create").hidden = true;
    reloadActive();
  }
}));

// Face ID on the keys saved here. When this device can't open them because it only
// picked them up from the config repo (old keys for another address), they are
// dropped, so the page stops asking for Face ID and offers to set it up here.
async function openKeys() {
  try {
    const v = await openVault();
    ownKeyMem = v.own;
    ownIsRecovery = false;
    return v;
  }
  catch (err) {
    if (err && err.name === "NotAllowedError" && dropStaleVault(await publishedVault(CONFIG_REPO))) {
      vaultUpdate = null;
      startSecrets = null;
      $("login-passkey-box").hidden = true;
      $("login-forget").hidden = true;
      $("login-manual").hidden = false;
      $("storage-bio").hidden = true;
      $("storage-manual").hidden = false;
      $("storage-msg").textContent = `The ${BIO} keys on this device were old ones for another address, so they're removed. Enter your storage key to unlock.`;
      $("storage-msg").hidden = false;
      $("start-btn").textContent = "Start Discreto";
      for (const c of ["pk", "primary", "big"]) $("start-btn").classList.remove(c);
      $("gh-token").hidden = false;
      const why = `The keys on this device were old ones for another address, so they're removed. Sign in once here, then set up ${BIO} and it carries to your other devices.`;
      const p = $("login-manual").querySelector("p");
      if (p) p.textContent = why;
      throw new Error(why.charAt(0).toLowerCase() + why.slice(1));
    }
    throw err;
  }
}

// Touch ID / Face ID sign-in

// With keys saved here, the page is one button and asks for Face ID or Touch ID straight
// away; the token form and Forget appear only when that fails or on "Other ways to sign in".
function showLogin(auto = true) {
  if (!verifiedOk) { showBlocked(); return; }
  $("login").hidden = false;
  const bio = hasVault();
  $("login-passkey-box").hidden = !bio;
  $("login-manual").hidden = bio;
  $("login-other").hidden = false;
  $("login-forget").hidden = !bio;
  $("login-passkey-msg").hidden = true;
  if (bio && auto) bioSignIn(true);
}

function showLoginManual(why) {
  $("login-manual").hidden = false;
  $("login-other").hidden = true;
  if (why) { $("login-passkey-msg").textContent = why; $("login-passkey-msg").hidden = false; }
}

let bioBusy = false;
async function bioSignIn(auto) {
  if (bioBusy) return;
  // The keys are already open (a sign-in cut off by a restart or the network): no second
  // Face ID, just sign in again.
  if (token && !auto) { await start(); return; }
  bioBusy = true;
  try {
    const v = await openKeys();
    vaultUpdate = v.update;
    token = v.secrets.token;
    storageKeyMem = v.secrets.storageKey || null;
    githubMem = v.secrets.githubToken || null;
  } catch (err) {
    // Asked on load, a browser may want a tap first: then just the button stays.
    if (!auto) showLoginManual(`${BIO} didn't open the saved keys: ${bioWhy(err)}`);
    return;
  } finally { bioBusy = false; }
  if (!token) { showLoginManual(`No access token is saved with ${BIO} yet. Enter it once.`); return; }
  await start({ again: true });
}

$("login-passkey").addEventListener("click", () => bioSignIn(false));
$("login-other").addEventListener("click", () => showLoginManual());

// Sharing: someone invited signs in with a passkey of their own (see member.js)

const SHARED_NOTE = "Ask the person who shared Discreto with you to open it, then try again. This page comes back by itself once it's up.";

async function health() {
  if (!(await gate.open())) return null;
  try {
    // Gives up after a few seconds, like isUp: a check that hangs (seen on iPhone) mustn't pile up.
    const signal = AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined;
    const r = await fetch(`${ENCLAVE_URL}/healthz`, { cache: "no-store", signal });
    const h = r.ok ? await r.json() : null;
    // Stopping, or pausing for an update: its address may be gone by the next check.
    if (h && !notBackYet(h)) gate.sure(); else gate.doubt();
    return h;
  } catch { gate.doubt(); return null; }
}

// Stopped, on an invited person's device: there's nothing for them to start it with.
function showMemberStopped() {
  paintStopped();
  $("start-form").hidden = true;
  $("stopped-msg").textContent = isMemberDevice()
    ? "Discreto is stopped to save cost. Starting it takes about 2 minutes."
    : `Discreto is stopped right now. ${SHARED_NOTE}`;
  $("member-start").hidden = !isMemberDevice();
  $("stopped").hidden = false;
  noteNetwork();
  clearInterval(stoppedPoll);
  stoppedPoll = setInterval(async () => {
    if (document.hidden) return;
    if (await isUp(6000, { unknown: false })) location.reload(); else noteNotHere();
  }, 20000);
}

// An encrypted call before any sign-in, for the invite and an unlock after a restart.
async function enclavePost(path, body) {
  requireVerified();
  let res;
  try {
    await mayCall();
    res = await client.fetch(`${ENCLAVE_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: enc.encode(JSON.stringify(body)),
    });
  } catch {
    // No answer at all (offline, or Discreto restarting): say so, rather than leaving the
    // caller's "Joining..." or "Unlocking..." up for good.
    return { ok: false, status: 0, detail: "Discreto didn't answer. Check your connection and try again" };
  }
  let detail = "";
  if (!res.ok) { try { detail = (await res.json()).detail || ""; } catch {} }
  return { ok: res.ok, status: res.status, detail };
}

function showInvite() {
  if (!verifiedOk) { showBlocked(); return; }
  $("login").hidden = true;
  $("invite").hidden = false;
  if (isMemberDevice()) {
    $("invite-name").hidden = true;
    $("invite-go").textContent = "Join with my passkey";
  }
  if (!window.PublicKeyCredential) {
    $("invite-msg").textContent = "This browser can't make passkeys. Open the link in Safari on your iPhone or Mac, or in a recent Chrome.";
    $("invite-go").disabled = true;
  }
}

$("invite-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = $("invite-msg");
  const go = $("invite-go");
  if (go.disabled) return;
  go.disabled = true;
  // A passkey made here already (the link opened again) is used, not a second one.
  const reuse = isMemberDevice();
  msg.textContent = reuse ? `Follow the ${BIO} prompt to use your passkey...` : `Follow the ${BIO} prompt to make your passkey...`;
  let keys;
  try { keys = reuse ? await memberSignIn() : await createMemberPasskey($("invite-name").value); }
  catch (err) { msg.textContent = `${reuse ? "Your passkey didn't open" : "No passkey was made"}: ${bioWhy(err)}`; go.disabled = false; return; }
  msg.textContent = "Joining...";
  const h = await health();
  if (h && (h.storage === "locked" || h.storage === "frozen")) {
    msg.textContent = "Discreto's data is locked right now, so the invite can't be used yet. Ask the person who shared it with you to open Discreto, then open this link again. Your passkey is ready.";
    markMember(keys);
    go.disabled = false;
    return;
  }
  // Noted on this device first: if the answer is lost, the next try uses this passkey again
  // instead of making a second one the invite doesn't know.
  markMember(keys);
  const r = await enclavePost("/api/invites/accept", { code: INVITE, token: keys.token, key: keys.dataKey });
  // Joined already with this passkey: just sign in.
  const joined = !r.ok && /already belongs/.test(r.detail);
  if (!r.ok && !joined && r.status === 404 && reuse) {
    // A used invite opened again on the device that joined with it: sign in instead.
    inviteDone();
    $("invite").hidden = true;
    go.disabled = false;
    showMemberLogin(false);
    memberFlow(false, keys);
    return;
  }
  if (r.status === 404) inviteDone();
  // A passkey made just now joined nothing: this device isn't a member's, so it doesn't open on
  // the member sign-in next time. (No answer at all keeps the mark: it may have joined.)
  if (!r.ok && !joined && !reuse && r.status >= 400 && r.status < 500) forgetMember();   // a 5xx may have joined
  if (!r.ok && !joined) {
    msg.textContent = r.status === 404
      ? "This invite has expired, was already used, or was cancelled. Ask for a new link."
      : `Couldn't join: ${r.detail || "something went wrong. Try again in a minute"}`;
    go.disabled = false;
    return;
  }
  inviteDone();
  memberKeys = keys;
  token = keys.token;
  $("invite").hidden = true;
  await start({ again: true });
});

function showMemberLogin(auto) {
  if (!verifiedOk) { showBlocked(); return; }
  $("login").hidden = false;
  $("login-passkey-box").hidden = true;
  $("login-manual").hidden = true;
  $("member-login").hidden = false;
  $("member-msg").hidden = true;
  if (auto) memberFlow(true);
}

function memberSays(text) { $("member-msg").textContent = text; $("member-msg").hidden = false; }

let memberBusy = false;
async function memberFlow(auto, given = null) {
  if (memberBusy) return;
  memberBusy = true;
  let keys = given;
  try { keys ||= await memberSignIn(); }
  catch (err) {
    // Asked on load, a browser may want a tap first: then just the button stays.
    if (!auto) memberSays(`Your passkey didn't open: ${bioWhy(err)}`);
    return;
  } finally { memberBusy = false; }
  // After a restart the volume is locked: this device may keep the key that opens it.
  const h = await health();
  if (h && h.storage === "locked") {
    const kept = await openMember(keys);
    if (!kept.storageKey) { memberSays(`Discreto restarted and its data is locked. ${SHARED_NOTE}`); return; }
    memberSays("Unlocking Discreto...");
    const r = await enclavePost("/api/storage/unlock-key", { key: kept.storageKey });
    if (!r.ok) { memberSays(`Couldn't unlock Discreto: ${r.detail || "something went wrong"}. ${SHARED_NOTE}`); return; }
  } else if (h && h.storage === "frozen") {
    memberSays("Discreto is updating. Try again in a minute."); return;
  }
  markMember(keys);
  memberKeys = keys;
  token = keys.token;
  $("member-login").hidden = true;
  await start({ again: true });
}

$("member-passkey").addEventListener("click", () => memberFlow(false));

// Start, from an invited person's device: their passkey opens the start key kept here,
// then the same keys sign in and unlock once Discreto is up.
$("member-start").addEventListener("click", async () => {
  const b = $("member-start");
  const msg = $("stopped-msg");
  if (b.disabled) return;
  b.disabled = true;
  let keys;
  try { keys = await memberSignIn(); }
  catch (err) { msg.textContent = `Your passkey didn't open: ${bioWhy(err)}`; b.disabled = false; return; }
  const kept = await openMember(keys);
  try {
    if (!(await isUp(2000, { unknown: false }))) await wakeDiscreto(kept.wake);
  } catch (err) {
    msg.textContent = `Couldn't start Discreto: ${err.message}. ${SHARED_NOTE}`;
    b.disabled = false;
    return;
  }
  clearInterval(stoppedPoll);
  const t0 = Date.now();
  let upAt = 0;
  for (let n = 0; Date.now() - t0 < 360000; n++) {
    msg.textContent = `Starting Discreto... ${Math.round((Date.now() - t0) / 1000)}s.`;
    await sleep(3000);
    const says = upAt ? "up" : await tinfoilSays(ENCLAVE_URL);
    if (!upAt && mayLook({ says, t0 })) upAt = Date.now();
    if (upAt && (await lookHere())) {
      $("stopped").hidden = true;
      if (!(await verify())) return;
      showMemberLogin(false);
      await memberFlow(false, keys);
      return;
    }
    const why = upAt ? await whyNotHere(HEALTHZ, { fail: lastHealthFail, upAt })
      : says === "unknown" && n % 3 === 2 && !(await tinfoilReachable()) ? NO_TINFOIL : null;
    if (why) { msg.textContent = why; b.disabled = false; watchReachable({ unknown: Boolean(upAt) }); return; }
  }
  msg.textContent = `Discreto isn't up after 6 minutes. ${SHARED_NOTE}`;
  b.disabled = false;
  watchReachable({ unknown: false });
});
$("login-member").addEventListener("click", () => showMemberLogin(false));
$("member-owner").addEventListener("click", () => { $("member-login").hidden = true; showLogin(false); });

// What restarts need, sealed with their passkey on this device: fetched again on each
// sign-in, so a changed key reaches them.
async function keepMemberKeys() {
  try {
    const v = await api("/api/me/vault", { quiet: true });
    const kept = await openMember(memberKeys);
    if (kept.storageKey !== v.storageKey || JSON.stringify(kept.wake) !== JSON.stringify(v.wake)) {
      await sealMember(memberKeys, { storageKey: v.storageKey || kept.storageKey, wake: v.wake });
    }
  } catch (err) { console.warn(`The keys for after a restart weren't kept: ${err.message}`); }
}

let gmailToasted = false;
async function loadMe() {
  try { me = await api("/api/me", { quiet: true }); } catch { me = null; }
  const member = Boolean(me && me.role === "member");
  // What only the owner runs: pausing agents, setting up storage, sharing, old-volume imports.
  $("pause").hidden = member;
  $("import-box").hidden = member;
  $("people-tab").hidden = !canManagePeople();
  syncFeedRail();
  showConnectorsTab();
  if ((GMAIL_BACK || MAIL_BACK) && !gmailToasted && me && me.gmail.connected) {
    gmailToasted = true;
    showToast(`${mailName()} connected: ${me.gmail.email}.`);
  }
  if (me) finishConnector();
  paintGetStarted();
}

// Claim a sign-in just finished on a connector's page. Locked storage keeps it for the next try.
async function finishConnector() {
  const back = connectorBack;
  if (!back) return;
  connectorBack = null;
  if (back.failed) { showToast(back.failed); return; }
  const drop = () => { try { sessionStorage.removeItem(CONNECTOR_KEY); } catch { /* private mode */ } };
  try {
    const out = await api("/api/connectors/signin/finish", { method: "POST", body: { done: back.done } });
    drop();
    showToast(`Signed in to ${out.signed_in}.`);
    showTab("connectors");
  } catch (err) {
    if (err.status === 423 || err.cutOff) { connectorBack = back; return; }
    drop();
    showToast(err.message);
  }
}

// Get started: connect Gmail, then the first-run flows

const ONBOARD_DONE = "discreto.onboard";
function flowsDone() { try { return JSON.parse(localStorage.getItem(ONBOARD_DONE)) || []; } catch { return []; } }

function paintGetStarted() {
  const box = $("getstarted");
  const member = Boolean(me && me.role === "member");
  const needsGmail = member && !me.gmail.connected;
  const show = Boolean(me) && (needsGmail || me.first_run === true);
  box.hidden = !show;
  $("suggestions").hidden = show;
  if (!show) return;
  const flowOpen = needsGmail && !$("gs-mailbox").hidden;
  $("gs-gmail").hidden = !needsGmail || flowOpen;
  $("gs-flows").hidden = needsGmail;
  const name = (me.label || "").split(" ")[0];
  if (needsGmail) {
    $("gs-title").textContent = name ? `Welcome, ${name}` : "Welcome";
    $("gs-text").textContent = me.gmail.can_connect
      ? "Connect your email to get started. It takes a minute."
      : "Connect your email to get started. Gmail sign-in isn't set up here yet, but iCloud, Yahoo and Fastmail work.";
    $("gs-connect").disabled = !me.gmail.can_connect;
    return;
  }
  $("gs-title").textContent = "Let's set up your inbox";
  $("gs-text").textContent = "Pick one, or do it all. Discreto suggests; nothing in your mail changes until you approve it.";
  const done = flowsDone();
  const list = $("gs-list");
  list.replaceChildren();
  for (const f of ONBOARDING) {
    const li = el("li", "", done.includes(f.id) ? "done" : "");
    const b = button("", () => runFlow(f.id, f.prompt), "gs-flow");
    b.append(el("strong", f.title), el("span", f.blurb, "meta"));
    li.append(b);
    list.append(li);
  }
}

function finishOnboarding() {
  api("/api/me/onboarded", { method: "POST", quiet: true }).catch(() => {});
  if (me) me.first_run = false;
  paintGetStarted();
}

function runFlow(id, prompt) {
  const done = [...new Set([...flowsDone(), id])];
  try { localStorage.setItem(ONBOARD_DONE, JSON.stringify(done)); } catch {}
  if (ONBOARDING.every((f) => done.includes(f.id))) finishOnboarding();
  sendChat(prompt);
}

$("gs-all").addEventListener("click", () => { finishOnboarding(); sendChat(ONBOARDING_ALL); });
$("gs-later").addEventListener("click", finishOnboarding);

$("gs-connect").addEventListener("click", async () => {
  const b = $("gs-connect");
  b.disabled = true;
  try {
    const { url } = await api("/api/google/begin", { method: "POST", body: { origin: location.origin } });
    // Only ever Google's own sign-in page.
    if (!/^https:\/\/accounts\.google\.com\//.test(url)) throw new Error("Discreto sent an unexpected sign-in address");
    location.href = url;
  } catch (err) {
    showToast(`Couldn't start Google sign-in: ${err.message}`);
    b.disabled = false;
  }
});

// Another email: iCloud, Yahoo or Fastmail with an app password, Outlook with Microsoft sign-in.
// The password goes to Discreto once, which checks it with the mail server and keeps it encrypted
// in your own data; the page never stores it.

function mailName() {
  return me?.mailbox?.kind === "imap" ? (me.mailbox.name || "Your mail") : "Gmail";
}

let mailProviders = null;
async function providerList() {
  if (!mailProviders) mailProviders = (await api("/api/mailbox")).providers || [];
  return mailProviders;
}

function mailboxFlow(box, onClose, extra = false) {
  box.hidden = false;
  box.replaceChildren();
  const close = () => { box.replaceChildren(); onClose?.(); };
  const cancel = button("Cancel", close, "link");
  if (me && me.mailbox && !me.mailbox.can_add) {
    box.append(el("p", "Unlock storage first, so the password is saved encrypted.", "meta"), cancel);
    return;
  }
  const form = el("form");
  form.className = "mailbox-flow";
  const email = el("input");
  Object.assign(email, { type: "email", placeholder: "you@icloud.com", autocomplete: "email", required: true });
  email.setAttribute("aria-label", "Email address");
  const go = el("button", "Continue", "primary");
  go.type = "submit";
  const row = el("div", null, "row");
  row.append(go, cancel);
  form.append(el("p", extra ? "Which other address should Discreto read too?" : "Which address should Discreto read?", "meta"), email, row);
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    go.disabled = true;
    try {
      const got = await api("/api/mailbox/detect", { method: "POST", body: { email: email.value } });
      showProvider(box, email.value.trim(), got, close, extra);
    } catch (err) { showToast(err.message); go.disabled = false; }
  });
  box.append(form);
  email.focus();
}

async function showProvider(box, address, got, close, extra = false) {
  box.replaceChildren();
  const cancel = button("Cancel", close, "link");
  const list = await providerList().catch(() => []);
  if (got.provider === "gmail" && extra) {
    box.append(el("p", "A second Gmail account can't be added yet. iCloud, Yahoo and Fastmail can.", "meta"), cancel);
    return;
  }
  if (got.provider === "gmail") {
    box.append(el("p", "That's a Gmail address, so it connects with Sign in with Google.", "meta"));
    const row = el("div", null, "row");
    if (me?.gmail?.can_connect) row.append(button("Connect Gmail", () => $("gs-connect").click(), "primary"));
    else box.append(el("p", "Gmail sign-in isn't set up on this Discreto yet.", "meta"));
    row.append(cancel);
    box.append(row);
    return;
  }
  if (got.unsupported) {
    box.append(el("p", got.why, "meta"), cancel);
    return;
  }
  const p = list.find((x) => x.id === got.provider);
  if (!p) {
    // A custom domain: Discreto doesn't look it up (that would tell someone the address), so ask.
    box.append(el("p", `Who runs the mail for ${address}?`, "meta"));
    const row = el("div", null, "row");
    for (const x of list.filter((y) => !y.unsupported)) {
      row.append(button(x.name, () => showProvider(box, address, { provider: x.id }, close, extra)));
    }
    box.append(row, el("p", "Other providers can't be reached from Discreto's sealed server yet.", "meta"), cancel);
    return;
  }
  box.append(el("strong", p.name));
  if (p.note) box.append(el("p", p.note, "meta"));
  if (p.auth === "microsoft" && extra) {
    box.append(el("p", "Outlook can't be added as a second mailbox yet.", "meta"), cancel);
    return;
  }
  if (p.auth === "microsoft") {
    const row = el("div", null, "row");
    if (!me?.mailbox?.microsoft) {
      box.append(el("p", me?.role === "member"
        ? "Outlook sign-in isn't set up on this Discreto yet. The person who shared it can turn it on in Settings."
        : "Outlook sign-in needs your Microsoft app first: set it in Settings, under What's set up.", "meta"));
      row.append(cancel);
      box.append(row);
      return;
    }
    const b = button("Sign in with Microsoft", async () => {
      b.disabled = true;
      try {
        const { url } = await api("/api/microsoft/begin", { method: "POST", body: { email: address, origin: location.origin } });
        // Only ever Microsoft's own sign-in page.
        if (!/^https:\/\/login\.microsoftonline\.com\//.test(url)) throw new Error("Discreto sent an unexpected sign-in address");
        location.href = url;
      } catch (err) { showToast(`Couldn't start Microsoft sign-in: ${err.message}`); b.disabled = false; }
    }, "primary");
    row.append(b, cancel);
    box.append(row);
    return;
  }
  const steps = el("ol");
  for (const s of p.steps || []) steps.append(el("li", s));
  const form = el("form");
  form.className = "mailbox-flow";
  const pw = el("input");
  Object.assign(pw, { type: "password", placeholder: "App password", autocomplete: "off", required: true });
  pw.setAttribute("aria-label", `${p.name} app password`);
  const go = el("button", "Connect", "primary");
  go.type = "submit";
  const row = el("div", null, "row");
  row.append(go, cancel);
  form.append(steps, pw, row, el("p", "Discreto signs in once to check it, then keeps it encrypted in your own data.", "meta"));
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    go.disabled = true;
    go.textContent = "Checking...";
    try {
      const out = await api("/api/mailbox/connect", { method: "POST", body: { email: address, provider: p.id, password: pw.value, extra } });
      pw.value = "";
      showToast(`${p.name} connected: ${out.added || out.email}.`);
      close();
      await loadMe();
      if (!$("tab-settings")?.hidden) loadSettings();
    } catch (err) {
      showToast(err.message);
      go.disabled = false;
      go.textContent = "Connect";
    }
  });
  box.append(form);
  pw.focus();
}

$("gs-other").addEventListener("click", () => {
  $("gs-gmail").hidden = true;
  mailboxFlow($("gs-mailbox"), () => { $("gs-mailbox").hidden = true; paintGetStarted(); });
});

// The owner's Microsoft app, which everyone here signs in to Outlook through.
function microsoftRow(isSet) {
  const box = el("div", null, "mailbox-flow");
  box.hidden = true;
  const open = button(isSet ? "Change" : "Set it", () => {
    open.hidden = true;
    box.hidden = false;
    box.replaceChildren();
    const redirect = `${String(ENCLAVE_URL).replace(/\/$/, "")}/microsoft/callback`;
    const steps = el("ol");
    for (const t of ["In the Microsoft Entra admin center, open App registrations and choose New registration.",
      "Pick accounts in any organizational directory and personal Microsoft accounts.",
      `Add a Web redirect URI: ${redirect}`,
      "Under API permissions add IMAP.AccessAsUser.All (Office 365 Exchange Online), offline_access, openid and email.",
      "Under Certificates & secrets make a client secret, then paste the IDs here."]) steps.append(el("li", t));
    const id = el("input");
    Object.assign(id, { type: "text", placeholder: "Application (client) ID", autocomplete: "off" });
    const sec = el("input");
    Object.assign(sec, { type: "password", placeholder: "Client secret value", autocomplete: "off" });
    const save = button("Save", async () => {
      save.disabled = true;
      try {
        await api("/api/settings/microsoft", { method: "PUT", body: { client_id: id.value, client_secret: sec.value } });
        showToast("Outlook sign-in is set up.");
        await loadMe();
        loadSettings();
      } catch (err) { showToast(err.message); save.disabled = false; }
    }, "primary");
    const row = el("div", null, "row");
    row.append(save, button("Cancel", () => { box.hidden = true; open.hidden = false; }, "link"));
    box.append(steps, id, sec, row);
  }, "link");
  const cell = el("div");
  cell.append(open, box);
  return checkRow(isSet, "Microsoft sign-in for Outlook", isSet ? "Set up" : "Not set up", cell);
}

// People (the owner): who can use Discreto, their roles, and the invites out

function inviteLink(code) { return `${location.origin}${location.pathname}#invite=${code}`; }
function canManagePeople() { return Boolean(me && me.role !== "member" && me.can_invite); }

const ICON_LINK = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>';
const ICON_SHARE = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 8l5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>';

function iconButton(svg, label, onClick) {
  const b = button("", onClick, "icon-btn");
  b.innerHTML = svg; // fixed markup from this file, never anything from the server
  b.title = label;
  b.setAttribute("aria-label", label);
  return b;
}

function stat(n, label, tone) {
  const d = el("div", null, `stat${tone ? ` ${tone}` : ""}`);
  d.append(el("strong", n), el("span", label, "meta"));
  return d;
}

function personRow(name, chips, detail, actions) {
  const li = el("li", null, "person");
  const who = el("div", null, "person-who");
  const top = el("div", null, "person-name");
  top.append(el("strong", name));
  for (const [text, tone] of chips) top.append(el("span", text, `chip${tone ? ` ${tone}` : ""}`));
  who.append(top);
  if (detail) who.append(el("span", detail, "meta"));
  const act = el("div", null, "person-actions");
  act.append(...actions);
  li.append(who, act);
  return li;
}

// An invited person's use over the last 30 days, as counts only (members.Registry.usage):
// one line in their row, and a panel under it with the days and the models.
function memberUsageLine(u) {
  const t = u.totals || {};
  const turns = (u.by_run && u.by_run.chat && u.by_run.chat.turns) || 0;
  const checks = (u.by_run && u.by_run.triage && u.by_run.triage.turns) || 0;
  const parts = [u.last_seen ? `Active ${since(u.last_seen)}` : "Not active yet"];
  parts.push(`${fmtNum(u.active_days || 0)} ${u.active_days === 1 ? "day" : "days"} active`);
  parts.push(`${fmtNum(turns)} ${turns === 1 ? "reply" : "replies"}`);
  if (checks) parts.push(`${fmtNum(checks)} inbox ${checks === 1 ? "check" : "checks"}`);
  const tokens = (t.tokens_in || 0) + (t.tokens_out || 0);
  if (tokens) parts.push(`${fmtTokens(tokens)} tokens`);
  if (t.cost_usd) parts.push(`$${t.cost_usd.toFixed(2)}`);
  if (t.errors) parts.push(`${fmtNum(t.errors)} failed`);
  return `${parts.join(" · ")} (30 days)`;
}

function memberUsageDetails(u) {
  const box = el("li", null, "person-usage");
  const t = u.totals || {};
  const chat = (u.by_run && u.by_run.chat) || {};
  const row = el("div", null, "stat-row");
  row.append(stat(fmtNum(u.active_days || 0), "days active"),
    stat(fmtNum(chat.turns || 0), "replies"),
    stat(chat.turns ? `${Math.round((chat.wall_ms || 0) / chat.turns / 1000)}s` : "·", "per reply"),
    stat(fmtNum(t.errors || 0), "failed", t.errors ? "warn" : ""));
  if (t.cost_usd) row.append(stat(`$${t.cost_usd.toFixed(2)}`, "model cost"));
  box.append(row);
  const days = u.days || [];
  if (days.some((d) => d.turns)) {
    box.append(el("strong", "Replies and inbox checks per day", "sub"),
      bars(days, (d) => d.turns, (d) => fmtDay(d.day),
        (d) => `${fmtDay(d.day)}: ${fmtNum(d.turns)} runs${d.errors ? `, ${d.errors} failed` : ""}${d.cost_usd ? `, $${d.cost_usd.toFixed(2)}` : ""}`));
  }
  const models = Object.entries(u.by_model || {}).sort((a, b) => (b[1].tokens_in + b[1].tokens_out) - (a[1].tokens_in + a[1].tokens_out));
  if (models.length) {
    const tbl = el("table", null, "usage settings-table");
    const hr = el("tr");
    hr.append(el("th", "Model"), el("th", "Calls"), el("th", "In"), el("th", "Out"));
    tbl.append(hr);
    for (const [name, m] of models) {
      const r = el("tr");
      r.append(el("td", name), el("td", fmtNum(m.calls)), el("td", fmtTokens(m.tokens_in)), el("td", fmtTokens(m.tokens_out)));
      tbl.append(r);
    }
    box.append(tbl);
  }
  box.append(el("p", "Counts only. What they ask and their mail open only with their passkey.", "meta"));
  return box;
}

async function copyInvite(code, name) {
  showToast((await copyText(inviteLink(code))) ? `Invite link for ${name} copied.` : "Couldn't copy here.");
}

function shareInvite(code) {
  navigator.share({ title: "Discreto", text: "Here's your invite to Discreto, my private Gmail assistant.", url: inviteLink(code) }).catch(() => {});
}

let justInvited = null;
async function loadPeople() {
  if (!canManagePeople()) return;
  const got = await api("/api/invites", { quiet: true });
  const now = Date.now() / 1000;
  const members = got.members.filter((x) => !x.removed);
  const owners = got.owners || [];
  const open = got.invites.filter((i) => i.state === "open" && i.expires > now);
  const expired = got.invites.filter((i) => i.state === "expired" || (i.state === "open" && i.expires <= now));
  const sum = $("people-summary");
  sum.replaceChildren(
    stat(owners.length + members.length, owners.length + members.length === 1 ? "person" : "people"),
    stat(owners.length, owners.length === 1 ? "admin" : "admins"),
    stat(members.length, "joined", members.length ? "ok" : ""),
    stat(open.length, "invites pending", open.length ? "warn" : ""));
  const notes = [];
  if (!got.google) notes.push("Invited people connect Gmail through your Google client, which isn't set up here yet.");
  if (!got.storage_key_known) notes.push("Unlock storage from this page once, so invited people can open Discreto after a restart.");
  if (got.limits) notes.push(`Up to ${got.limits.members} people and ${got.limits.invites} open invites.`);
  $("people-msg").textContent = notes.join(" ");
  paintWake(got.wake);
  $("count-people").hidden = !open.length;
  $("count-people").textContent = open.length || "";

  const list = $("people-list");
  list.replaceChildren();
  for (const o of owners) {
    list.append(personRow(o.you ? `${o.user} (you)` : o.user, [["Admin", "c-info"]],
      o.gmail ? `Mail: ${o.gmail}` : "Mail not connected", []));
  }
  for (const m of members) {
    const rm = button("Remove", () => {}, "link");
    armTwoTaps(rm, "Tap again to remove", async () => {
      if (rm.disabled) return;
      rm.disabled = true;
      try { await api(`/api/members/${m.uid}`, { method: "DELETE" }); showToast(`${m.label || "They"} can't sign in any more.`); }
      catch (err) { if (err.status !== 404) showToast(err.message); }   // 404: already removed
      reloadPeople();
    });
    const chips = [["Joined", "c-ok"]];
    if (m.open) chips.push(["Signed in now", ""]);
    const actions = [rm];
    let details = null;
    if (m.usage) {
      const more = button("Usage", () => {
        details.hidden = !details.hidden;
        more.setAttribute("aria-expanded", String(!details.hidden));
      }, "link");
      more.setAttribute("aria-expanded", "false");
      actions.unshift(more);
    }
    const row = personRow(m.label || "Someone", chips,
      `Joined ${since(m.created)} · ${m.gmail ? `Mail: ${m.gmail}` : "Mail not connected yet"}`, actions);
    if (m.usage) {
      row.querySelector(".person-who").append(el("span", memberUsageLine(m.usage), "meta"));
      details = memberUsageDetails(m.usage);
      details.hidden = true;
      list.append(row, details);
    } else list.append(row);
  }
  for (const i of open) {
    const name = i.label || "Invite";
    const actions = [];
    if (i.code) {
      actions.push(iconButton(ICON_LINK, `Copy ${name}'s invite link`, () => copyInvite(i.code, name)));
      if (navigator.share) actions.push(iconButton(ICON_SHARE, `Share ${name}'s invite link`, () => shareInvite(i.code)));
    } else {
      // Made before links were kept: a new link takes its place.
      actions.push(button("New link", oneAtATime(async () => {
        try {
          await api(`/api/invites/${i.id}`, { method: "DELETE" });
          const made = await api("/api/invites", { method: "POST", body: { label: i.label || "" } });
          justInvited = made.id;
          await copyInvite(made.code, name);
        } catch (err) { showToast(err.message); }
        reloadPeople();
      }), "link"));
    }
    actions.push(button("Cancel", oneAtATime(async () => {
      try { await api(`/api/invites/${i.id}`, { method: "DELETE" }); showToast(`Invite for ${name} cancelled.`); }
      catch (err) { if (err.status !== 404) showToast(err.message); }   // 404: already cancelled
      reloadPeople();
    }), "link"));
    const row = personRow(name, [["Pending", "c-warn"]],
      `Invited ${since(i.created)} · link works until ${since(i.expires)}${i.code ? "" : " · tap New link to get a link to send"}`, actions);
    if (i.id === justInvited) row.classList.add("fresh");
    list.append(row);
  }
  for (const i of expired.slice(0, 5)) {
    list.append(personRow(i.label || "Invite", [["Expired", ""]], `Ran out ${since(i.expires)}`,
      [button("Invite again", () => { $("people-name").value = i.label || ""; $("people-name").focus(); }, "link")]));
  }
}

$("people-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const label = $("people-name").value.trim();
  const b = e.submitter || $("people-form").querySelector("button");
  b.disabled = true;
  try {
    const got = await api("/api/invites", { method: "POST", body: { label } });
    $("people-name").value = "";
    justInvited = got.id;
    // Copied first, while the tap still counts (iPhone), then the list: a list that fails to
    // load doesn't make a made invite look unmade.
    await copyInvite(got.code, label || "them");
  } catch (err) { showToast(`No invite made: ${err.message}`); b.disabled = false; return; }
  b.disabled = false;
  reloadPeople();
});

// The start key: once saved it shows as saved, and the box comes back only to replace it.
function paintWake(saved, editing = false) {
  $("wake-saved").hidden = !saved || editing;
  $("wake-form").hidden = saved && !editing;
  $("wake-msg").textContent = saved
    ? "Saved. Invited people can start Discreto when it's stopped. Their copy is locked with their passkey."
    : "A Tinfoil admin key that can only deploy this instance lets invited people start Discreto when it's stopped.";
}

async function saveWake(key) {
  const got = await api("/api/settings/wake", { method: "PUT", body: { key } });
  $("wake-key").value = "";
  paintWake(got.wake);
  showToast(got.wake ? "Start key saved." : "Start key removed. Invited people can't start Discreto any more.");
}

$("wake-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const key = $("wake-key").value.trim();
  if (!key) { showToast("Paste the start key first."); return; }
  const b = e.submitter || $("wake-form").querySelector("button");
  b.disabled = true;
  try { await saveWake(key); }
  catch (err) { showToast(`Start key not saved: ${err.message}`); }
  finally { b.disabled = false; }
});
$("wake-replace").addEventListener("click", () => { paintWake(true, true); $("wake-key").focus(); });
armTwoTaps($("wake-remove"), "Tap again to remove", async () => {
  try { await saveWake(""); } catch (err) { showToast(err.message); }
});

// Settings (everyone): what is set up, how much they used and what Discreto did

function fmtBytes(n) {
  if (n === null || n === undefined) return "unknown";
  const u = ["bytes", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${i ? n.toFixed(n >= 10 ? 0 : 1) : n} ${u[i]}`;
}
const fmtNum = (n) => (n === null || n === undefined ? "?" : Number(n).toLocaleString());
const fmtDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString([], { month: "short", day: "numeric" });

function section(title, ...children) {
  const sec = el("section", null, "panel");
  sec.append(el("h3", title), ...children);
  return sec;
}

function checkRow(ok, label, detail, action) {
  const li = el("li", null, `check ${ok ? "ok" : "todo"}`);
  li.append(el("span", ok ? "✓" : "○", "check-mark"));
  const t = el("div");
  t.append(el("strong", label));
  if (detail) t.append(el("span", detail, "meta"));
  li.append(t);
  if (action) li.append(action);
  return li;
}

// Bars for a series: each bar's height is its share of the largest, and its title the value.
function bars(points, valueOf, labelOf, tip) {
  const max = Math.max(1, ...points.map(valueOf));
  const box = el("div", null, "bars");
  for (const p of points) {
    const v = valueOf(p);
    const bar = el("span", null, "bar");
    bar.style.setProperty("--h", `${Math.max(v ? 4 : 0, Math.round((100 * v) / max))}%`);
    bar.title = tip(p);
    box.append(bar);
  }
  const axis = el("div", null, "bars-axis meta");
  if (points.length) axis.append(el("span", labelOf(points[0])), el("span", labelOf(points[points.length - 1])));
  const wrap = el("div", null, "bars-wrap");
  wrap.append(box, axis);
  return wrap;
}

function hbars(rows) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const box = el("div", null, "hbars");
  for (const r of rows) {
    const row = el("div", null, "hbar");
    const fill = el("span", null, "hbar-fill");
    fill.style.setProperty("--w", `${Math.round((100 * r.value) / max)}%`);
    const track = el("span", null, "hbar-track");
    track.append(fill);
    row.append(el("span", r.label), track, el("span", fmtNum(r.value), "meta"));
    box.append(row);
  }
  return box;
}

function factsList(rows) {
  const dl = el("dl", null, "facts");
  for (const [k, v] of rows) {
    if (v === null || v === undefined || v === "") continue;
    dl.append(el("dt", k), el("dd", v));
  }
  return dl;
}

const TYPE_NAMES = { primary: "Primary", social: "Social", promotions: "Promotions", updates: "Updates", forums: "Forums" };
let mailboxPoll = null;

function ageOf(oldest) {
  if (!oldest) return "";
  const days = (Date.now() - new Date(`${oldest}T00:00:00Z`).getTime()) / 86400000;
  const years = days / 365.25;
  return years >= 1 ? `${years.toFixed(years >= 10 ? 0 : 1)} years` : `${Math.max(1, Math.round(days / 30.4))} months`;
}

function mailboxSection(box, refresh = false) {
  clearTimeout(mailboxPoll);
  api(`/api/me/mailbox${refresh ? "?refresh=1" : ""}`, { quiet: true }).then((m) => {
    box.replaceChildren(el("h3", "Your mailbox"));
    if (m.status === "not connected") { box.append(el("p", "Connect your email to see your mailbox here.", "meta")); return; }
    if (m.status === "measuring") {
      box.append(el("p", "Counting your mail. This takes up to a minute the first time.", "meta"));
      if (!$("tab-settings").hidden) mailboxPoll = setTimeout(() => mailboxSection(box), 5000);
      return;
    }
    if (m.status === "error") { box.append(el("p", `Couldn't count your mail: ${m.error}`, "meta")); return; }
    const head = el("div", null, "stat-row");
    head.append(stat(fmtNum(m.total_messages), "emails in all"));
    if (m.oldest) head.append(stat(ageOf(m.oldest), "since the oldest email"));
    if (m.inbox) head.append(stat(fmtNum(m.inbox.messages), `in the inbox, ${fmtNum(m.inbox.unread)} unread`));
    if (m.labels !== undefined) head.append(stat(fmtNum(m.labels), "labels"));
    box.append(head);
    const got = (m.received || []).filter((r) => r.messages !== null && r.messages !== undefined);
    if (got.length) {
      const total = got.reduce((a, r) => a + r.messages, 0);
      box.append(el("strong", `Received, last ${got.length} months: ${fmtNum(total)}, about ${fmtNum(Math.round(total / got.length))} a month`, "sub"),
        bars(got, (r) => r.messages,
          (r) => new Date(`${r.month}-15T12:00:00Z`).toLocaleDateString([], { month: "short", year: "2-digit" }),
          (r) => `${r.month}: ${fmtNum(r.messages)}`));
    }
    const types = Object.entries(m.types || {}).filter(([, v]) => typeof v === "number");
    if (types.length) {
      box.append(el("strong", "Kinds of mail, last 12 months", "sub"),
        hbars(types.map(([k, v]) => ({ label: TYPE_NAMES[k] || k, value: v })).sort((a, b) => b.value - a.value)));
    }
    const st = m.storage;
    box.append(factsList([
      ["Oldest email", m.oldest ? new Date(`${m.oldest}T12:00:00Z`).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" }) : ""],
      ["Sent", fmtNum(m.sent)],
      ["Spam", m.spam === null || m.spam === undefined ? "" : fmtNum(m.spam)],
      ["Trash", m.trash === null || m.trash === undefined ? "" : fmtNum(m.trash)],
      ["Google storage", st ? `${fmtBytes(st.used_mb * 1048576)} of ${fmtBytes(st.limit_mb * 1048576)}${st.used_percent !== null ? ` (${st.used_percent}%)` : ""}, shared with Drive and Photos` : ""],
    ]));
    const foot = el("p", `Counted ${m.age_s ? `${duration(m.age_s)} ago` : "just now"}, read only. `, "meta");
    foot.append(button("Count again", () => { box.replaceChildren(el("h3", "Your mailbox"), el("p", "Counting...", "meta")); mailboxSection(box, true); }, "link"));
    box.append(foot);
  }).catch((err) => { box.replaceChildren(el("h3", "Your mailbox"), el("p", err.message, "meta")); });
}

// Feed and dashboards (feed.js): posts and pages written in the enclave from Tinfoil's private
// web search, refreshed on a schedule only while storage is unlocked. Owners only; off until
// turned on here. The rail button shows while it's on.
feedView = createFeedView({
  api,
  showToast,
  discuss: (text) => {
    startChat();
    const t = $("chat-input");
    t.value = text;
    t.dispatchEvent(new Event("input"));
    t.focus();
  },
});
$("tab-feed").append(feedView.root);

// Called from the storage check, the unlock and who-you-are, which often land together on
// boot: one read of /api/feed serves all of them.
let feedRailJob = null;
function syncFeedRail() {
  if (feedRailJob) return feedRailJob;
  feedRailJob = (async () => {
    const owner = !(me && me.role === "member");
    if (!owner || !storageOpen) { $("feed-tab").hidden = true; return; }
    try {
      const f = await api("/api/feed", { quiet: true });
      $("feed-tab").hidden = !(f && f.enabled);
    } catch { $("feed-tab").hidden = true; }
  })().finally(() => { feedRailJob = null; });
  return feedRailJob;
}

async function feedSettings() {
  const box = el("label", null, "row");
  const on = el("input");
  on.type = "checkbox";
  on.id = "feed-on";
  let f = null;
  try { f = await api("/api/feed", { quiet: true }); } catch { f = null; }
  on.checked = Boolean(f && f.enabled);
  on.disabled = !f || f.storage !== "unlocked";
  box.append(on, document.createTextNode(" Feed and dashboards"));
  on.addEventListener("change", async () => {
    on.disabled = true;
    try {
      const got = await api("/api/feed/settings", { method: "PUT", body: { enabled: on.checked } });
      on.checked = Boolean(got.enabled);
      $("feed-tab").hidden = !got.enabled;
      showToast(got.enabled ? "Feed and dashboards are on. Open Feed to set what it covers." : "Feed and dashboards are off.");
    } catch (err) { on.checked = !on.checked; showToast(err.message); }
    finally { on.disabled = false; }
  });
  const why = f && f.storage !== "unlocked" ? "Unlock storage to change this." :
    "A feed written from your interests, and dashboards that keep themselves current. Discreto searches with Tinfoil's private web search and writes in the enclave; it refreshes only while storage is unlocked and never keeps Discreto awake to do it.";
  return section("Feed and dashboards", box, el("p", why, "meta"));
}

// Connectors (Dec 21): its own page, shown in the menu once turned on in Settings.
let connectorsOn = false;
async function showConnectorsTab() {
  try { connectorsOn = Boolean((await api("/api/connectors/show", { quiet: true })).show); } catch { connectorsOn = false; }
  $("connectors-tab").hidden = !connectorsOn;
}

function connectorsSetting() {
  const label = el("label", null, "conn-toggle");
  const cb = el("input");
  cb.type = "checkbox";
  cb.checked = connectorsOn;
  label.append(cb, " Show Connectors in the menu");
  cb.addEventListener("change", async () => {
    cb.disabled = true;   // one save at a time, so the box can't end up out of step
    try {
      connectorsOn = Boolean((await api("/api/connectors/show", { method: "PUT", body: { show: cb.checked } })).show);
      $("connectors-tab").hidden = !connectorsOn;
      showToast(connectorsOn ? "Connectors is in the menu." : "Connectors is hidden.");
    } catch (err) { cb.checked = connectorsOn; showToast(err.message); }
    finally { cb.disabled = false; cb.checked = connectorsOn; }
  });
  const open = button("Open Connectors", () => showTab("connectors"), "link");
  return section("Connectors", el("p", "Search and add sources like calendars, files, phone calls and texts. Each one says what would leave the enclave. New, so it's off until you turn it on.", "meta"), label, open);
}

async function loadConnectors() {
  const view = await api("/api/connectors");
  renderConnectors($("connectors-body"), view, {
    el, button, api, showToast, armTwoTaps, showTab, enclaveUrl: ENCLAVE_URL,
    reload: () => loadConnectors().catch((err) => showError("connectors", err)),
    origin: location.origin, go: (url) => { location.href = url; },
  });
}

let settingsSeq = 0; // two opens at once (a double tap on the gear) draw the page once
async function loadSettings() {
  const body = $("settings-body");
  const seq = ++settingsSeq;
  const s = await api("/api/me/settings", { quiet: true });
  if (!styleList.length) await loadStyles();
  if (seq !== settingsSeq) return;
  body.replaceChildren();
  const owner = s.role !== "member";

  // About, first, so the version is easy to find (phones show no corner label)
  body.append(section("About", factsList([
    ["Version", `Discreto ${releaseName()}`],
    ["Deployed", deployedAt ? new Date(deployedAt).toLocaleString() : ""],
    ["Server", runInfo && runInfo.version ? `v${runInfo.version}${runInfo.started ? `, since ${since(runInfo.started)}` : ""}` : ""],
  ])));

  // Account
  const acct = el("div", null, "person-name");
  acct.append(el("strong", s.label || s.user), el("span", owner ? "Admin" : "Invited", `chip ${owner ? "c-info" : ""}`));
  const acctFacts = [["Signs in with", owner ? "Access token, kept with your passkey" : "Your passkey"]];
  if (!owner && s.joined) acctFacts.push(["Joined", since(s.joined)]);
  body.append(section("Account", acct, factsList(acctFacts)));

  // Personality: how Discreto talks in new chats. A chat can still pick another.
  const styleBox = el("div", null, "style-pick");
  styleBox.setAttribute("role", "radiogroup");
  styleBox.setAttribute("aria-label", "Default personality");
  const paintStyles = () => {
    styleBox.replaceChildren();
    for (const st of styleList) {
      const b = el("button", null, `style-opt${st.id === styleDefault ? " on" : ""}`);
      b.type = "button";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(st.id === styleDefault));
      b.append(el("strong", st.name), el("span", st.detail || "", "meta"));
      b.addEventListener("click", async () => {
        if (st.id === styleDefault || styleBox.dataset.busy) return;
        styleBox.dataset.busy = "1";   // one change at a time, so the page shows what was saved
        try {
          const got = await api("/api/me/style", { method: "PUT", body: { style: st.id } });
          styleDefault = got.style || st.id;
          if (!stylePicked && !$("messages").querySelector(".msg")) styleId = styleDefault;
          paintStyles();
          showChatHead();
          showToast(`New chats start as ${st.name}.`);
        } catch (err) { showToast(err.message); }
        finally { delete styleBox.dataset.busy; }
      });
      styleBox.append(b);
    }
  };
  if (styleList.length) {
    paintStyles();
    body.append(section("Personality", el("p", "How Discreto talks in new chats. You can switch in any chat from the person button.", "meta"), styleBox));
  }

  // Labs: things still being tried, off until turned on here, on this device only.
  const cardsBox = el("label", null, "voice-opt");
  const cardsOn = el("input");
  cardsOn.type = "checkbox";
  cardsOn.checked = voiceCardsOn();
  cardsOn.addEventListener("change", () => {
    localStorage.setItem(VOICE_CARDS_KEY, cardsOn.checked ? "1" : "0");
    if (!cardsOn.checked) voiceCardView?.clear();
    showToast(cardsOn.checked ? "Live cards on. Talk to Discreto to try them." : "Live cards off.");
  });
  cardsBox.append(cardsOn, " Live cards in voice");
  body.append(section("Labs", cardsBox, el("p", "While you talk, Discreto can show a small card: choices to tap, a few numbers, steps or a quick chart. "
    + "It's drawn by this page from a fixed set of parts, never code from the model, and a tap only says words for you. Made by the same private models as the voice.", "meta")));
  const glowBox = el("label", null, "voice-opt");
  const glowOn = el("input");
  glowOn.type = "checkbox";
  glowOn.checked = glowWanted();
  glowOn.addEventListener("change", () => {
    localStorage.setItem(GLOW_KEY, glowOn.checked ? "1" : "0");
    paintGlow();
  });
  glowBox.append(glowOn, " Glowing chat box");
  body.append(section("Chat box", glowBox, el("p", "A softly glowing chat box over a moving field of dots, in your avatar's color. While you talk it brightens with your voice and Discreto's. "
    + "Drawn on this device; nothing is sent anywhere.", "meta")));
  body.append(section("Avatar", el("p", "Drawn on this device and kept in this browser. Nothing is sent anywhere.", "meta"), avatarSettings()));
  if (owner) {
    const feedBox = await feedSettings();
    if (seq !== settingsSeq) return;
    body.append(feedBox);
  }
  if (!owner && s.owner_sees) {
    body.lastChild.append(el("p", `Whoever invited you sees usage counts: ${s.owner_sees.join(", ")}. `
      + "Never what you ask, what Discreto answers, or your mail.", "meta"));
  }

  // What is set up
  const setup = s.setup || {};
  const checks = el("ul", null, "checks");
  const gm = setup.gmail || {};
  const mb = setup.mailbox || {};
  const mailBox = el("div", null, "mailbox-flow");
  mailBox.hidden = true;
  const mailActs = el("div", null, "row mail-acts");
  if (!gm.connected && !owner && me?.gmail?.can_connect) mailActs.append(button("Connect Gmail", () => $("gs-connect").click(), "primary"));
  // The owner's Gmail sign-in moves off Tinfoil's secret store onto the encrypted volume.
  if (owner && me?.gmail?.can_move) {
    mailActs.append(el("p", "Your Gmail sign-in is kept in Tinfoil's secret store, which Tinfoil's systems can read. Sign in with Google once to keep it only on your encrypted storage.", "meta"));
    mailActs.append(button("Sign in with Google", () => $("gs-connect").click(), "primary"));
  }
  // The owner's Google sign-in, done again: a fresh grant replaces the one on the volume.
  if (owner && gm.connected && me?.gmail?.on_volume && me?.gmail?.can_connect) {
    mailActs.append(button("Sign in with Google again", () => $("gs-connect").click(), "link"));
  }
  mailActs.append(button(gm.connected ? "Use another email" : "Connect email", () => {
    mailActs.hidden = true;
    mailboxFlow(mailBox, () => { mailBox.hidden = true; mailActs.hidden = false; });
  }, gm.connected ? "link" : "primary"));
  if (mb.saved) {
    const off = button("Disconnect", () => {}, "link");
    armTwoTaps(off, "Tap again to disconnect", async () => {
      try { await api("/api/mailbox", { method: "DELETE" }); showToast(`${mb.name || "Mail"} disconnected.`); }
      catch (err) { showToast(err.message); }
      await loadMe();
      loadSettings();
    });
    mailActs.append(off);
  }
  // More mailboxes beside the first one (iCloud, Yahoo, Fastmail), each with its own Remove.
  const extras = setup.accounts || [];
  if (gm.connected && extras.length < (setup.accounts_max ?? 5)) {
    mailActs.append(button("Add another account", () => {
      mailActs.hidden = true;
      mailboxFlow(mailBox, () => { mailBox.hidden = true; mailActs.hidden = false; }, true);
    }, "link"));
  }
  const mailCell = el("div");
  mailCell.append(mailActs, mailBox);
  checks.append(checkRow(gm.connected, mb.name || "Mail", gm.connected
    ? `${gm.email || "Connected"} · ${gm.changes ? "can sort and tidy, with your approval" : "read only"} · via ${gm.via}` : "Not connected", mailCell));
  for (const x of extras) {
    const off = button("Remove", () => {}, "link");
    armTwoTaps(off, "Tap again to remove", async () => {
      try { await api(`/api/mailbox/extra/${encodeURIComponent(x.tag)}`, { method: "DELETE" }); showToast(`${x.email} removed.`); }
      catch (err) { showToast(err.message); }
      await loadMe();
      loadSettings();
    });
    checks.append(checkRow(true, x.name || "Mail", `${x.email} · can sort and tidy, with your approval · via app password`, off));
  }
  const storageOk = setup.storage === "unlocked";
  checks.append(checkRow(storageOk, "Encrypted storage",
    storageOk ? "Unlocked" : setup.storage === "locked" ? "Locked: unlock it to use Discreto" : setup.storage || "Unknown"));
  checks.append(checkRow(true, "Passkey", owner
    ? (s.own_key?.on ? "Opens your keys and your data" : "Opens your keys on this device") : "Your data is encrypted with it"));
  if (owner && s.own_key?.why) {
    checks.append(checkRow(false, "Your data's own key", `Not in place yet: ${s.own_key.why}`,
      ownKeyMem?.cred && button("Try now", async () => { try { await startOver(); } catch (err) { showToast(err.message); } loadSettings(); }, "link")));
  }
  if (owner && s.own_key?.on) {
    checks.append(checkRow(s.own_key.recovery, "Recovery code", s.own_key.recovery ? "Opens your data if your passkey is ever gone" : "Not made: without your passkey, nothing opens your data",
      button(s.own_key.recovery ? "Replace" : "Make one", () => showRecovery(!s.own_key.recovery), "link")));
  }
  if (owner) {
    const toPeople = () => showTab("people");
    checks.append(checkRow(setup.start_key, "Start key for invited people", setup.start_key ? "Saved" : "Not set",
      button(setup.start_key ? "People" : "Set it", toPeople, "link")));
    checks.append(checkRow(setup.google_client, "Google sign-in for invited people", setup.google_client ? "Set up" : "Not set up"));
    if ("microsoft_client" in setup) checks.append(microsoftRow(setup.microsoft_client));
  }
  body.append(section("What's set up", checks));
  body.append(connectorsSetting());
  if (owner) {
    const p = el("p", null, "meta");
    p.append("Invites, who has joined and the start key are on ", button("People", () => showTab("people"), "link"), ".");
    body.lastChild.append(p);
  }

  // Mailbox
  const mbox = el("section", null, "panel");
  mbox.append(el("h3", "Your mailbox"), el("p", "Counting...", "meta"));
  body.append(mbox);
  mailboxSection(mbox);

  // Mail actions
  const acts = s.actions || [];
  const actBox = el("div");
  if (!acts.length) actBox.append(el("p", "Nothing yet. What you approve shows here.", "meta"));
  else {
    const t = el("table", null, "usage settings-table");
    const hr = el("tr");
    hr.append(el("th", "What"), el("th", "Times"), el("th", "Emails"));
    t.append(hr);
    for (const a of acts) {
      const r = el("tr");
      r.append(el("td", a.name), el("td", fmtNum(a.steps)), el("td", a.messages ? fmtNum(a.messages) : "·"));
      t.append(r);
    }
    actBox.append(t);
  }
  body.append(section("What Discreto did in your mail", el("p", "Steps you approved that finished, not counting ones you undid.", "meta"), actBox));

  // Model usage
  const u = s.usage || { days: [], by_model: {}, totals: {} };
  const tot = u.totals || {};
  const useBox = el("div");
  const row = el("div", null, "stat-row");
  row.append(stat(fmtNum(tot.calls || 0), "model calls"),
    stat(fmtTokens((tot.tokens_in || 0) + (tot.tokens_out || 0)), "tokens"),
    stat(fmtNum(tot.scanned || 0), "emails triaged"));
  if (tot.cost_usd) row.append(stat(`$${tot.cost_usd.toFixed(2)}`, "model cost"));
  useBox.append(row);
  const act = activityStats(u.counts || {});
  if (act.length) {
    const arow = el("div", null, "stat-row");
    arow.append(...act.map(([n, label]) => stat(n, label)));
    useBox.append(el("strong", "Activity, last 30 days", "sub"), arow);
  }
  if ((u.days || []).some((d) => d.calls)) {
    useBox.append(el("strong", "Tokens per day, last 30 days", "sub"),
      bars(u.days, (d) => d.tokens, (d) => fmtDay(d.day), (d) => `${fmtDay(d.day)}: ${fmtNum(d.calls)} calls, ${fmtTokens(d.tokens)} tokens`));
  }
  const models = Object.entries(u.by_model || {}).sort((a, b) => (b[1].tokens_in + b[1].tokens_out) - (a[1].tokens_in + a[1].tokens_out));
  if (models.length) {
    const t = el("table", null, "usage settings-table");
    const hr = el("tr");
    hr.append(el("th", "Model"), el("th", "Calls"), el("th", "In"), el("th", "Out"));
    t.append(hr);
    for (const [name, m] of models) {
      const r = el("tr");
      r.append(el("td", name), el("td", fmtNum(m.calls)), el("td", fmtTokens(m.tokens_in)), el("td", fmtTokens(m.tokens_out)));
      t.append(r);
    }
    useBox.append(t);
  }
  const last = u.last_start;
  if (last?.ms) {
    const names = { keys: "Face ID", github: "GitHub", boot: "Tinfoil starting it", check: "checking it",
      signin: "signing in", unlock: "unlocking storage", load: "loading" };
    const parts = START_STEPS.filter((k) => last.phases?.[k] != null)
      .map((k) => `${names[k]} ${(last.phases[k] / 1000).toFixed(1)}s`);
    useBox.append(el("p", `Last start took ${Math.round(last.ms / 1000)}s${parts.length ? `: ${parts.join(", ")}` : ""}.`, "meta"));
  }
  useBox.append(el("p", u.since ? `Counted since ${fmtDay(u.since)}. Only totals are kept, never what was said.` : "Counting starts with this version. Only totals are kept, never what was said.", "meta"));
  body.append(section("Model use", useBox));

  // Storage
  const storeFacts = [["Your data on Discreto", fmtBytes(s.data_bytes)]];
  if (s.volume) storeFacts.push(["Encrypted volume", `${fmtBytes(s.volume.used_bytes)} used of ${fmtBytes(s.volume.total_bytes)}`]);
  const storeBox = section("Storage", factsList(storeFacts));
  const old = owner && s.own_key?.old_copy;
  if (old) {
    const msg = el("p", old.changed
      ? `The old copy (${fmtBytes(old.bytes)}) changed after the move, so an older version of Discreto wrote to it. It may hold something that isn't here. The storage key opens it.`
      : `The copy from before your data had its own key is still here (${fmtBytes(old.bytes)}). The storage key opens it. Delete it once everything looks right.`, "meta");
    const del = button("Delete the old copy", () => {});
    armTwoTaps(del, "Tap again to delete it", async () => {
      del.disabled = true;
      try {
        // The passkey once more: Discreto opens the data from disk with it before the old copy goes.
        const st = await api("/api/storage?own=1");
        const { key } = ownIsRecovery ? ownKeyMem : await openWays(st.ways);
        msg.textContent = "Deleting. This can take a minute.";
        await api("/api/storage/old-copy/delete", { method: "POST", body: { key, changed_ok: Boolean(old.changed) } });
        showToast("The old copy is deleted.");
      }
      catch (err) { showToast(`The old copy is still here: ${bioWhy(err)}`); }
      loadSettings();
    });
    storeBox.append(msg, del);
  }
  body.append(storeBox);

}

// Settings' activity counts (account.count): kept on the volume, so restarts don't reset them.
function activityStats(c) {
  const sum = (o) => Object.values(o || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  const runs = c.runs || {};
  const out = [];
  const replies = (runs.chat || 0) + (runs.incognito || 0);
  if (replies) out.push([fmtNum(replies), replies === 1 ? "reply" : "replies"]);
  if (c.chats) out.push([fmtNum(c.chats), c.chats === 1 ? "new chat" : "new chats"]);
  if (c.voice) out.push([fmtNum(c.voice), c.voice === 1 ? "voice turn" : "voice turns"]);
  if (runs.triage) out.push([fmtNum(runs.triage), runs.triage === 1 ? "inbox check" : "inbox checks"]);
  const cards = sum(c.cards);
  if (cards) out.push([fmtNum(cards), cards === 1 ? "card action" : "card actions"]);
  if (c.starts) out.push([fmtNum(c.starts), c.starts === 1 ? `start, ${c.start_avg_s}s` : `starts, ${c.start_avg_s}s average`]);
  const errs = sum(c.errors);
  if (errs) out.push([fmtNum(errs), errs === 1 ? "failed run" : "failed runs"]);
  return out;
}

$("settings-btn").addEventListener("click", () => showTab("settings"));

// A faint line with the attested release and when it was published.
let deployedAt = null;
function releaseName() {
  const tag = verifyDoc && verifyDoc.releaseTag;
  return tag ? (tag.startsWith("v") ? tag : `v${tag}`) : `v${PAGE_VERSION}`;
}

async function paintWatermark() {
  const tag = verifyDoc && verifyDoc.releaseTag;
  const repo = (verifyDoc && verifyDoc.configRepo) || CONFIG_REPO;
  const draw = () => {
    $("watermark").textContent = `Discreto ${releaseName()}${deployedAt ? ` · deployed ${new Date(deployedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}`;
  };
  draw();
  if (!tag || !/^[\w.-]+$/.test(tag) || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return;
  const cacheKey = `discreto.deployed.${tag}`;
  try { deployedAt = localStorage.getItem(cacheKey); } catch {}
  if (!deployedAt) {
    try {
      const res = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, { headers: { Accept: "application/vnd.github+json" } });
      if (res.ok) {
        const r = await res.json();
        if (typeof r.published_at === "string" && !Number.isNaN(Date.parse(r.published_at))) {
          deployedAt = r.published_at;
          try {
            // One per release would pile up: keep only this release's.
            for (let i = localStorage.length - 1; i >= 0; i--) {
              const k = localStorage.key(i);
              if (k && k.startsWith("discreto.deployed.") && k !== cacheKey) localStorage.removeItem(k);
            }
            localStorage.setItem(cacheKey, deployedAt);
          } catch {}
        }
      }
    } catch {}
  }
  draw();
}

const SKIP_PUBLISHED = "discreto.skipPublished";
armTwoTaps($("login-forget"), "Tap again to forget the keys", () => {
  forgetVault();
  localStorage.setItem(SKIP_PUBLISHED, "1");
  $("login-passkey-box").hidden = true;
  $("login-forget").hidden = true;
  $("login-manual").hidden = false;
});

async function offerPasskey() {
  const box = $("passkey-offer");
  if (SHARED || hasVault() || localStorage.getItem("discreto.passkeyDeclined") || !(await passkeysAvailable())) return;
  $("passkey-offer-text").textContent = `Sign in with a passkey next time? Your keys get locked with it, and ${BIO} opens it.`;
  $("passkey-save").textContent = "Save with passkey";
  // The one setup should also reach other devices, which takes the GitHub token.
  $("passkey-gh").placeholder = `GitHub token, so your other devices get ${BIO} too`;
  $("passkey-gh").hidden = Boolean(githubMem || ghSaved());
  box.hidden = false;
}

// Whether GitHub accepts this token for saving the keys for other devices; an error line or "".
async function checkGithubToken(gh) {
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${START_REPO}/actions/workflows/save-vault.yml`,
      { headers: { Authorization: `Bearer ${gh}`, Accept: "application/vnd.github+json" } });
  } catch (err) { return `Couldn't reach GitHub: ${err.message}`; }
  if (res.ok) return "";
  return res.status === 401
    ? "GitHub didn't accept this token (401). It may be mistyped, expired or revoked."
    : `GitHub can't see ${START_REPO} with this token (${res.status}). It needs Actions read and write on ${START_REPO}.`;
}

$("passkey-save").addEventListener("click", async () => {
  const msg = $("passkey-msg");
  const typed = $("passkey-gh").hidden ? "" : $("passkey-gh").value.trim();
  if (typed) {
    msg.textContent = "Checking the GitHub token...";
    const bad = await checkGithubToken(typed);
    if (bad) { msg.textContent = bad; return; }
    githubMem = typed;
  }
  msg.textContent = `Follow the ${BIO} prompt...`;
  let v;
  try {
    v = await createVault({
      token,
      storageKey: storageKeyMem || localStorage.getItem(STORAGE_KEY),
      githubToken: githubMem || ghSaved(),
    });
  } catch (err) {
    msg.textContent = `Not saved: ${bioWhy(err)}`;
    return;
  }
  // Already open: saving more later needs no second prompt.
  vaultUpdate = v.update;
  githubMem = githubMem || v.secrets.githubToken || null;
  localStorage.removeItem(SKIP_PUBLISHED);
  // Plain copies go away; from now on the keys come out only with Face ID or Touch ID.
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(STORAGE_KEY);
  sessionStorage.removeItem(GITHUB_KEY);
  $("passkey-offer").hidden = true;
  $("passkey-gh").value = "";
  try {
    await letIn(v.own);
    showToast("Saved. Next time, sign in with your passkey.");
  } catch (err) { showToast(`Saved, but this passkey can't open your data yet: ${bioWhy(err)}`); }
  saveVault();
  offerGithub();
});

// Other devices: the vault is only ciphertext that the synced passkey opens, so it is
// saved in the public config repo, where a new device's first visit picks it up. The
// save-vault workflow in START_REPO writes it, run with the GitHub token from the vault,
// whenever the copy there isn't the one in this browser. Nothing for you to do.
const VAULT_WORKFLOW = "save-vault.yml";
const VAULT_SAVED = "discreto.vaultSaveAsked";
let bootVault; // the published keys read at boot, so saving right after doesn't fetch them again
async function saveVault() {
  const file = vaultFile();
  const gh = githubMem || ghSaved();
  if (!file || !gh) return;
  const ct = JSON.parse(file).ct;
  // The public copy can lag a few minutes behind a save, so ask once per version
  // every 10 minutes at most, until it shows up.
  let asked = {};
  try { asked = JSON.parse(localStorage.getItem(VAULT_SAVED)) || {}; } catch {}
  if (asked.ct === ct && Date.now() - asked.at < 600000) return;
  const published = bootVault !== undefined ? bootVault : await publishedVault(CONFIG_REPO);
  bootVault = undefined;
  if (publishedIsCurrent(published)) return;
  try {
    const res = await fetch(`https://api.github.com/repos/${START_REPO}/actions/workflows/${VAULT_WORKFLOW}/dispatches`, {
      method: "POST",
      headers: { Authorization: `Bearer ${gh}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main", inputs: { vault: JSON.stringify(JSON.parse(file)) } }),
    });
    if (res.ok) localStorage.setItem(VAULT_SAVED, JSON.stringify({ ct, at: Date.now() }));
    else console.warn(`Saving the encrypted keys for other devices failed (${res.status}).`);
  } catch (err) {
    console.warn(`Saving the encrypted keys for other devices failed: ${err.message}`);
  }
}

// Other devices get the keys only once this one saves them to the config repo, which
// takes the GitHub token. While Discreto is running nothing else asks for it, so a
// passkey set up then has none: ask for it once.
const GITHUB_DECLINED = "discreto.githubDeclined";
function offerGithub() {
  // Only where Face ID opened the keys in this session: keys this device can't open
  // (old ones from another address) can't take a token, and asking would only fail.
  if (!vaultUpdate || githubMem || ghSaved() || localStorage.getItem(GITHUB_DECLINED)) return;
  $("github-offer-text").textContent = `Add your GitHub token, so other devices can unlock with ${BIO} and this page can start Discreto. It's locked with ${BIO} too.`;
  $("github-offer").hidden = false;
}

$("github-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = $("github-msg");
  const gh = $("github-token-add").value.trim();
  if (!gh) { msg.textContent = "Paste the token first."; return; }
  msg.textContent = "Checking the token with GitHub...";
  const bad = await checkGithubToken(gh);
  if (bad) { msg.textContent = bad; return; }
  try {
    if (!vaultUpdate) vaultUpdate = (await openKeys()).update;
    await vaultUpdate({ githubToken: gh });
  } catch (err) { msg.textContent = `Not saved: ${bioWhy(err)}`; return; }
  githubMem = gh;
  $("github-token-add").value = "";
  $("github-offer").hidden = true;
  localStorage.removeItem(VAULT_SAVED);
  showToast(`Saved. Your other devices can unlock with ${BIO} in a few minutes.`);
  saveVault();
});

$("github-later").addEventListener("click", () => {
  localStorage.setItem(GITHUB_DECLINED, "1");
  $("github-offer").hidden = true;
});

// The recovery code: shown once, to keep in a password manager. It counts only after "I saved it",
// so a code that was never saved can't replace one that was.
const RECOVERY_LATER = "discreto.recoveryLater";
async function offerRecovery() {
  if (memberKeys || ownIsRecovery || !ownKeyMem || Number(localStorage.getItem(RECOVERY_LATER)) > Date.now()) return;
  let st;
  try { st = await api("/api/storage?own=1", { quiet: true }); } catch { return; }
  if (st.own_key && !(st.ways || []).some((w) => w.kind === "recovery")) showRecovery(true, true);
}

let recoveryNext = null;
function showRecovery(offer = false, auto = false) {
  recoveryNext = null;
  $("recovery-text").textContent = offer
    ? "Save a recovery code somewhere other than your passkey, like a printed copy. If your passkey is ever gone, it's the only way back to your data."
    : "A new code replaces the one before. If someone else may have seen the old one, change your access token as well: the code holds it.";
  $("recovery-code").hidden = $("recovery-done").hidden = $("recovery-copy").hidden = true;
  $("recovery-make").hidden = false;
  $("recovery-msg").textContent = "";
  $("recovery-offer").hidden = false;
  if (!auto) $("recovery-offer").scrollIntoView({ block: "center" });
}

$("recovery-make").addEventListener("click", oneAtATime(async () => {
  try {
    if (!storageKeyMem || !ownKeyMem) {
      const v = await openKeys();
      vaultUpdate = v.update;
      storageKeyMem ||= v.secrets.storageKey || null;
    }
    recoveryNext = await makeRecovery({ token, storageKey: storageKeyMem });
  } catch (err) { $("recovery-msg").textContent = `No code was made: ${bioWhy(err)}`; return; }
  $("recovery-code").textContent = recoveryNext.code;
  $("recovery-make").hidden = true;
  $("recovery-code").hidden = $("recovery-done").hidden = $("recovery-copy").hidden = false;
  $("recovery-msg").textContent = "It works once you tap I saved it. Anyone with this code can open your Discreto. To use it, paste it where the access token goes.";
}));
$("recovery-copy").addEventListener("click", async () => {
  if (recoveryNext && await copyText(recoveryNext.code)) showToast("Copied.");
});
$("recovery-done").addEventListener("click", oneAtATime(async () => {
  if (!recoveryNext) return;
  try { await api("/api/me/recovery", { method: "POST", body: { key: ownKeyMem.key, code: recoveryNext.key } }); }
  catch (err) { $("recovery-msg").textContent = `Discreto didn't confirm the code: ${err.message}. Keep this one and any older one, and try again.`; return; }
  closeRecovery();
  showToast("Your recovery code works now.");
  if (!$("tab-settings").hidden) loadSettings();
}));
$("recovery-later").addEventListener("click", () => {
  localStorage.setItem(RECOVERY_LATER, String(Date.now() + 3 * 86400000));
  closeRecovery();
});
function closeRecovery() {
  recoveryNext = null;
  $("recovery-code").textContent = "";
  $("recovery-offer").hidden = true;
}

$("passkey-later").addEventListener("click", () => {
  localStorage.setItem("discreto.passkeyDeclined", "1");
  $("passkey-offer").hidden = true;
});

// Toasts go in one live region, so a screen reader reads them out.
function showToast(text) {
  // The same words already showing: keep that one up longer instead of stacking a copy.
  const same = [...$("toasts").children].find((n) => n.textContent === text);
  const p = same || el("p", text, "meta toast");
  if (!same) $("toasts").append(p);
  clearTimeout(p._t);
  p._t = setTimeout(() => p.remove(), 6000);
}

// Two taps for a step that changes things: the first arms the button for five seconds,
// and a second tap within 0.8 s is the same double tap, so it doesn't confirm.
// A button's action that can't run twice at once: the button is off while it runs.
function oneAtATime(fn) {
  return async (e) => {
    const b = e?.currentTarget;
    if (b?.disabled) return;
    if (b) b.disabled = true;
    try { await fn(e); } finally { if (b) b.disabled = false; }
  };
}
const reloadPeople = () => loadPeople().catch((err) => showError("people", err));

function armTwoTaps(b, armedText, run) {
  let at = 0, timer = null, label = "";
  b.addEventListener("click", (e) => {
    if (!at) {
      at = Date.now();
      label = b.textContent;
      b.textContent = typeof armedText === "function" ? armedText() : armedText;
      timer = setTimeout(() => { at = 0; b.textContent = label; }, 5000);
      return;
    }
    if (Date.now() - at < 800) return;
    clearTimeout(timer);
    at = 0;
    b.textContent = label;
    run(e);
  });
  return b;
}

function alertLine(text) {
  // The same line twice (two tries that failed alike) shows once.
  if ([...$("login").querySelectorAll(":scope > p[role=alert]")].some((q) => q.textContent === text)) return;
  const p = el("p", text, "meta");
  p.setAttribute("role", "alert");
  $("login").prepend(p);
  // It stays until the next try (a sign-in error that vanished after 6 s was easy to miss),
  // and never more than two lines.
  [...$("login").querySelectorAll(":scope > p[role=alert]")].slice(2).forEach((q) => q.remove());
}

// Tabs

const loaders = { cards: loadCards, approvals: () => loadApprovalsWhenIdle(), memory: loadMemory, log: loadLog,
  people: loadPeople, settings: loadSettings, archive: loadArchive, feed: () => feedView.load(),
  connectors: loadConnectors };

// The tabs the iPhone app's own tab bar shows. People and Settings open from the rail, the
// gear and the Settings page, so the app's bar stays as it is.
const TABS = ["chat", "cards", "approvals", "memory", "log"];
const PAGES = [...TABS, "archive", "feed", "connectors", "people", "settings"];
const tabFromHash = () => { const h = location.hash.slice(1); return PAGES.includes(h) ? h : "chat"; };

// The open tab lives in the address (#approvals), so a reload or a shared link opens the same tab.
function showTab(name) {
  if (name === "people" && !canManagePeople()) name = "settings";
  if (name === "feed" && me && me.role === "member") name = "chat";   // the Feed is the owner's
  if (name !== "feed" && feedView) feedView.stop();
  // Every tab shares the page's scroll: a newly opened tab starts at its top (Chat at its end).
  const changed = $(`tab-${name}`).hidden;
  if (location.hash.slice(1) !== name) history.replaceState(null, "", name === "chat" ? location.pathname + location.search : `#${name}`);
  document.querySelectorAll("nav button[data-tab]").forEach((b) => {
    const on = b.dataset.tab === name;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
  $("settings-btn").classList.toggle("active", name === "settings");
  document.querySelectorAll(".tab").forEach((t) => { t.hidden = t.id !== `tab-${name}`; });
  if (changed) { if (name === "chat") scrollToEnd(); else window.scrollTo(0, 0); }
  clearError(name);
  if (loaders[name]) loaders[name]().then(() => markSeen(name)).catch((err) => showError(name, err));
  rainKick();
  syncApp();
}

// In the iPhone app, its own tab bar stands in for the rail's tab buttons.
function syncApp() {
  if (!inApp) return;
  // Until signed in with storage unlocked, the app shows no tab bar and no badges.
  if ($("app").hidden || !storageOpen) { tellApp({ event: "state", signedIn: false }); return; }
  const counts = {};
  for (const t of TABS) counts[t] = badgeOf($(`count-${t}`));
  tellApp({ event: "state", signedIn: true, tab: tabFromHash(), counts, tabs: TABS });
}

function clearError(name) {
  const old = $(`tab-${name}`).querySelector(":scope > .tab-error");
  if (old) old.remove();
}

function showError(name, err) {
  clearError(name);
  // Can't reach Discreto, or it's updating or stopping: the banner at the top already says so.
  if ((err.cutOff || [502, 503, 504].includes(err.status)) && !($("restart-banner").hidden && $("update-banner").hidden)) return;
  $(`tab-${name}`).prepend(el("p", err.message, "tab-error"));
  // The line sits at the tab's top, often off screen: say it where it's seen too.
  if (!$(`tab-${name}`).hidden && window.scrollY > 80) showToast(err.message);
}

// The newest message sits above the chat box and the tab bar at the page's very end.
function scrollToEnd() {
  // While typing, go past the end so the newest line stays above the keyboard. Otherwise
  // stop at the real end: Safari's view inside the iPhone app hides its bars, and asking for
  // the very bottom leaves the page scrolled past its end by their height, with a gap under
  // the chat box.
  const typing = document.documentElement.classList.contains("typing");
  window.scrollTo({ top: typing ? document.documentElement.scrollHeight : pageEnd() });
}

document.querySelectorAll("nav button[data-tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
window.addEventListener("hashchange", () => { if (!$("app").hidden) showTab(tabFromHash()); });

// Chat

// Conversations are saved by Discreto on its encrypted volume, never in this
// browser. The tab only remembers which one is open. A conversation opened from
// a decision carries that decision with it, so Discreto answers about it.
const CHAT_KEY = "discreto.chat";
let chatId = null;     // the open conversation, once its first message is sent
let chatAbout = null;  // a decision a new conversation will be about: { id, text }
let chatTitle = "";
let chatList = [];
// A turn sent but not yet answered, { turn, prompt }: after a reload (the iPhone app reloads
// on unlock) or a cut-off request, the page follows it rather than losing the reply.
let pendingTurn = null;
// An incognito chat is saved nowhere: not by Discreto and not in this browser. Its turns live in
// this variable only, go back to Discreto as history with each question, and are gone once the
// page leaves the chat or reloads. Discreto can only read in it: no memory, no plan, no Gmail step.
let incognito = false;
let incogTurns = [];   // [{ role, content }]
// A persona steers one chat from its first message (Financial advisor, Tax expert). It is picked
// before the first message and kept with the conversation; an incognito chat keeps it here only.
let personaId = "general";
// A personality sets how Discreto talks and approaches things (Chief of staff, Straight to it,
// Devil's advocate...). New chats start with the person's default from Settings; a chat can pick
// another at any point, and the broker keeps that pick with the conversation.
let styleList = [];          // [{ id, name, detail }] from /api/me/style
let styleDefault = "chief";  // the person's pick in Settings
let styleId = "chief";       // this chat's
let stylePicked = false;     // picked in this chat, so a late default doesn't replace it
const styleName = (id) => styleList.find((s) => s.id === id)?.name || "";
const knownStyle = (id) => styleList.some((s) => s.id === id);
// The browser's time zone, so Discreto knows today's date where the person is. Sent only when
// it looks like a zone name, so an odd value can't make the broker refuse the message.
const TZ_OK = /^[A-Za-z0-9_+\-/]{1,64}$/;
function userTz() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === "string" && TZ_OK.test(tz) ? tz : null;
  } catch { return null; }
}
async function loadStyles() {
  try {
    const got = await api("/api/me/style", { quiet: true });
    if (Array.isArray(got?.styles)) styleList = got.styles;
    if (typeof got?.style === "string") styleDefault = got.style;
  } catch { return; }
  if (!chatId && !stylePicked) styleId = styleDefault;
  showChatHead();
}
try {
  const kept = JSON.parse(sessionStorage.getItem(CHAT_KEY)) || {};
  chatId = typeof kept.chatId === "string" ? kept.chatId : null;
  const t = kept.turn;
  if (t && typeof t.turn === "string" && typeof t.prompt === "string") {
    pendingTurn = { turn: t.turn, prompt: t.prompt };
    // A model picked for a new chat whose first reply hasn't come yet: kept across a reload.
    const p = t.pick;
    if (p && typeof p === "object" && ["model", "effort"].every((k) => p[k] == null || typeof p[k] === "string")) {
      pendingTurn.pick = { model: p.model ?? null, effort: p.effort ?? null };
    }
  }
} catch {}
const saveChat = () => {
  try { sessionStorage.setItem(CHAT_KEY, JSON.stringify(incognito ? {} : { chatId, turn: pendingTurn })); } catch {}
};
saveChat(); // drops the messages older versions kept here

// The chips under the chat box: the first-run flows first, then everyday questions.
const SUGGESTIONS = [
  ...ONBOARDING.map((f) => ({ label: f.title.replace(/ your /, " my "), prompt: f.prompt })),
  { label: "What's waiting for my approval?" },
  { label: "What needs me this week?" },
];

const SVG_NS = "http://www.w3.org/2000/svg";
function icon(paths) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "ico");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}
const ICON_SHUFFLE = ["M16 3h5v5", "M4 20L21 3", "M21 16v5h-5", "M15 15l6 6", "M4 4l5 5"];
const ICON_CHECK = ["M4 4h16v16H4z", "M8 12l3 3 5-6"];
const ICON_CHEV_DOWN = ["M6 9l6 6 6-6"];
const ICON_CHEV_RIGHT = ["M9 6l6 6-6 6"];

function greet() {
  const h = new Date().getHours();
  $("greeting").textContent = h < 5 ? "Good evening!" : h < 12 ? "Good morning!" : h < 18 ? "Good afternoon!" : "Good evening!";
}

// Model picker, after Tinfoil Chat's: Auto with an intelligence slider, the
// main models, an effort setting, and the rest under Other models. Context
// size and price come from Discreto's model list.
// Every new chat starts on Discreto's default model (Kimi K3.1 Pro). A model or effort
// picked in a chat lasts for that chat only: it is remembered per chat in this browser,
// so reopening the chat brings it back, and a new chat goes back to the default.
const MODEL_CHATS_KEY = "discreto.model.chats";
try { localStorage.removeItem("discreto.model"); } catch {} // the old pick that stuck across chats
let offer = null;   // { default, auto_levels, models }
const chatPicks = () => { try { return JSON.parse(localStorage.getItem(MODEL_CHATS_KEY)) || {}; } catch { return {}; } };
function pickFor(id) { const p = id ? chatPicks()[id] : null; return p && typeof p === "object" ? p : {}; }
function rememberPick(id) {
  if (!id) return;
  try {
    const all = chatPicks();
    delete all[id];
    if (pick.model || pick.effort) all[id] = pick;
    const ids = Object.keys(all);
    for (const old of ids.slice(0, Math.max(0, ids.length - 200))) delete all[old];
    localStorage.setItem(MODEL_CHATS_KEY, JSON.stringify(all));
  } catch {}
}
function usePick(next) { pick = next; if (offer) { renderTrigger(); renderModelMenu(); } }
let pick = !chatId && pendingTurn?.pick ? pendingTurn.pick : pickFor(chatId);
let showOther = false;
let showEffort = false;
const openGroups = new Set(); // provider sections (e.g. Phala) the user expanded

function fmtContext(n) { return n >= 1e6 ? `${n / 1e6}M` : `${Math.round(n / 1000)}K`; }
function fmtPrice(n) { return `$${n.toFixed(2)}`; }
function fmtCost(n) { return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`; }
function fmtTokens(n) { return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K` : `${n}`; }
const modelById = (id) => (offer?.models || []).find((m) => m.id === id);
const EFFORT_WORDS = { none: "Off", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };

function currentPick() {
  if (!offer) return { model: null, effort: null };
  const ids = offer.models.map((m) => m.id);
  let model = pick.model === "auto" && offer.auto_levels.length ? "auto" : ids.includes(pick.model) ? pick.model : offer.default;
  let effort = pick.effort ?? null;
  if (model === "auto") {
    const lv = offer.auto_levels.map((l) => l.id);
    if (!lv.includes(effort)) effort = lv.includes("high") ? "high" : lv[0];
  } else if (!(modelById(model)?.effort || []).includes(effort)) effort = null;
  return { model, effort };
}

function setPick(next) {
  pick = { ...currentPick(), ...next };
  rememberPick(chatId);
  renderTrigger();
  renderModelMenu();
}

function renderTrigger() {
  const { model, effort } = currentPick();
  let label = "Model";
  if (model === "auto") label = `Auto · ${offer.auto_levels.find((l) => l.id === effort)?.label || ""}`;
  else if (model) label = (modelById(model)?.short || modelById(model)?.label || model) + (effort ? ` · ${EFFORT_WORDS[effort] || effort}` : "");
  // The button shows the short name on one line, so a long name never makes the row taller.
  $("model-trigger-label").textContent = label;
  $("model-trigger").title = model === "auto" ? label : (modelById(model)?.label || label);
  renderContext();
}

function modelIcon(m) {
  const span = el("span", (m.label || m.id).replace(/[^A-Za-z0-9]/g, "").slice(0, 1).toUpperCase(), "m-icon");
  span.dataset.hue = String([...m.id].reduce((a, c) => a + c.charCodeAt(0), 0) % 6);
  return span;
}

function menuRow(content, { selected, onPick, cls = "" } = {}) {
  const b = el("button", null, `m-row${selected ? " selected" : ""}${cls ? " " + cls : ""}`);
  b.type = "button";
  // A row that is one of a set of choices reads as checked or not; an action is a plain item.
  if (selected === undefined) b.setAttribute("role", "menuitem");
  else {
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-checked", String(Boolean(selected)));
  }
  b.append(...content);
  if (selected) b.append(icon(ICON_CHECK));
  b.addEventListener("click", (e) => { e.stopPropagation(); onPick(); });
  return b;
}

// Intelligence as a share of the latest Opus, with a small bar, and speed: measured on this
// Discreto when there is enough to go on, otherwise the typical speed elsewhere.
// The name line: context size and intelligence (a short bar for the share of Opus, then
// the percent), so the row's first line carries what you compare models by.
function headStats(m) {
  const st = statsFor(m.id);
  const out = el("span", null, "m-chips");
  if (m.context) out.append(el("span", fmtContext(m.context), "m-chip"));
  const iq = el("span", null, "m-chip m-iq");
  if (st?.pct != null) {
    const bar = el("span", null, "m-bar");
    const fill = el("span", null, "m-fill");
    fill.style.width = `${Math.max(3, Math.min(100, st.pct))}%`;
    bar.append(fill);
    iq.append(bar, el("span", `${st.pct}%`));
    iq.title = `${st.pct}% of ${OPUS.name} on the Artificial Analysis Intelligence Index`;
  } else iq.append(el("span", "unrated"));
  out.append(iq);
  return out;
}
const fmtPriceShort = (n) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`);
// The second line: price in and out, speed, and a weak-at-agents warning where it applies.
function metaLine(m) {
  const st = statsFor(m.id);
  const here = measuredSpeed(m.id);
  const parts = [`${fmtPriceShort(m.price_in)} / ${fmtPriceShort(m.price_out)} per 1M`];
  if (here != null) parts.push(`${here} tok/s measured`);
  else if (st?.tps) parts.push(`~${st.tps} tok/s typical`);
  if (st?.weak) parts.push("weak at agent work");
  return parts.join(" · ");
}

function modelRow(m, selected) {
  const text = el("span", null, "m-text");
  const head = el("span", null, "m-head");
  head.append(el("span", m.label, "m-label"), headStats(m));
  text.append(head, el("span", metaLine(m), "m-meta"));
  if (selected && m.description) text.append(el("span", m.description, "m-desc"));
  if (m.experimental) text.append(el("span", "Experimental", "m-badge"));
  // Runs outside Tinfoil: say where, and what protects the mail.
  if (m.provider && m.provider !== "tinfoil") {
    const where = m.group || (m.provider === "venice" ? "Venice" : m.provider === "aci" ? "Phala" : m.provider);
    text.append(el("span", `${where}${m.privacy ? ` · ${m.privacy}` : ""}`, "m-badge"));
  }
  if (m.caveat) text.append(el("span", m.caveat, "m-badge m-warn"));
  return menuRow([modelIcon(m), text], { selected, onPick: () => { setPick({ model: m.id, effort: null }); closeModelMenu(); } });
}

function renderModelMenu() {
  const menu = $("model-menu");
  if (!offer) { menu.replaceChildren(el("p", "Loading models...", "m-note")); return; }
  const { model, effort } = currentPick();
  const parts = [];
  if (offer.auto_levels.length) {
    const auto = el("span", null, "m-text");
    auto.append(el("span", "Auto", "m-label"));
    parts.push(menuRow([icon(ICON_SHUFFLE), auto], { selected: model === "auto", onPick: () => setPick({ model: "auto", effort: null }) }));
    if (model === "auto") {
      const lv = offer.auto_levels;
      const i = Math.max(0, lv.findIndex((l) => l.id === effort));
      const box = el("div", null, "m-intel");
      const head = el("div", null, "m-intel-head");
      head.append(el("span", "Intelligence"), el("span", lv[i].label, "m-muted"));
      const track = el("div", null, "stepper");
      track.setAttribute("role", "slider");
      track.setAttribute("aria-label", "Auto intelligence");
      track.setAttribute("aria-valuemin", "0");
      track.setAttribute("aria-valuemax", String(lv.length - 1));
      track.setAttribute("aria-valuenow", String(i));
      track.setAttribute("aria-valuetext", lv[i].label);
      track.tabIndex = 0;
      track.style.setProperty("--fill", `${((i + 0.5) / lv.length) * 100}%`);
      lv.forEach((l, n) => {
        const stop = el("button", null, `stop${n === i ? " on" : ""}${n < i ? " under" : ""}`);
        stop.type = "button";
        stop.title = l.label;
        stop.addEventListener("click", (e) => { e.stopPropagation(); setPick({ model: "auto", effort: l.id }); });
        track.append(stop);
      });
      track.addEventListener("keydown", (e) => {
        const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const n = Math.min(lv.length - 1, Math.max(0, i + d));
        setPick({ model: "auto", effort: lv[n].id });
        $("model-menu").querySelector(".stepper")?.focus();
      });
      box.append(head, track, el("p", "Higher intelligence picks a more capable model and thinks longer. Tinfoil picks the model for each step, and the reply says which one ran.", "m-note"));
      parts.push(box);
    }
    parts.push(el("div", null, "m-div"));
  }
  // The picked model always shows at the top. Grouped models (one provider's) sit under
  // their own heading, and the rest of the unpicked "other" ones under Other models.
  // Venice's models get their own heading, as Phala's do, even from a server whose model
  // list doesn't name the group yet.
  const groupOf = (m) => m.group || (m.provider === "venice" ? "Venice" : null);
  const top = offer.models.filter((m) => m.id === model || (!m.other && !groupOf(m)));
  const other = offer.models.filter((m) => m.other && !groupOf(m) && m.id !== model);
  const groups = new Map();
  for (const m of offer.models) {
    if (!groupOf(m) || m.id === model) continue;
    if (!groups.has(groupOf(m))) groups.set(groupOf(m), []);
    groups.get(groupOf(m)).push(m);
  }
  for (const m of top) parts.push(modelRow(m, m.id === model));
  const statsNote = el("p", `Each model shows its context size and intelligence: the Artificial Analysis Intelligence Index as a share of ${OPUS.name} at max effort (${OPUS.score}), read ${STATS_READ}. Below that: price per 1M tokens in / out, and speed in output tokens per second. Measured is from your own replies and runs on this Discreto. Typical is what Artificial Analysis measured at other providers, since none benchmark Tinfoil.`, "m-note");
  const cur = model !== "auto" ? modelById(model) : null;
  if (cur && cur.effort.length) {
    parts.push(el("div", null, "m-div"));
    const row = el("button", null, "m-row m-effort");
    row.type = "button";
    row.setAttribute("aria-expanded", String(showEffort));
    const side = el("span", null, "m-side");
    side.append(el("span", effort ? (EFFORT_WORDS[effort] || effort) : "Default", "m-muted"), icon(showEffort ? ICON_CHEV_DOWN : ICON_CHEV_RIGHT));
    row.append(el("span", "Thinking effort", "m-label grow"), side);
    row.addEventListener("click", (e) => { e.stopPropagation(); showEffort = !showEffort; renderModelMenu(); });
    parts.push(row);
    if (showEffort) {
      const list = el("div", null, "m-effort-list");
      list.append(menuRow([el("span", "Default", "m-label"), el("span", "the model's own", "m-muted")], { selected: !effort, onPick: () => setPick({ effort: null }) }));
      for (const e of cur.effort) list.append(menuRow([el("span", EFFORT_WORDS[e] || e, "m-label")], { selected: effort === e, onPick: () => setPick({ effort: e }) }));
      list.append(el("p", "Higher effort means more thorough answers, but takes longer and costs more.", "m-note"));
      parts.push(list);
    }
  }
  for (const [name, list] of groups) {
    parts.push(el("div", null, "m-div"));
    const open = openGroups.has(name);
    const row = el("button", null, "m-row");
    row.type = "button";
    row.setAttribute("aria-expanded", String(open));
    row.append(el("span", `${name} models`, "m-label grow"), icon(open ? ["M6 15l6-6 6 6"] : ICON_CHEV_DOWN));
    row.addEventListener("click", (e) => { e.stopPropagation(); open ? openGroups.delete(name) : openGroups.add(name); renderModelMenu(); });
    parts.push(row);
    if (open) for (const m of list) parts.push(modelRow(m, false));
  }
  if (other.length) {
    parts.push(el("div", null, "m-div"));
    const row = el("button", null, "m-row");
    row.type = "button";
    row.setAttribute("aria-expanded", String(showOther));
    row.append(el("span", "Other models", "m-label grow"), icon(showOther ? ["M6 15l6-6 6 6"] : ICON_CHEV_DOWN));
    row.addEventListener("click", (e) => { e.stopPropagation(); showOther = !showOther; renderModelMenu(); });
    parts.push(row);
    if (showOther) for (const m of other) parts.push(modelRow(m, false));
  }
  parts.push(el("div", null, "m-div"), statsNote);
  menu.replaceChildren(...parts);
  placeModelMenu();
}

function openModelMenu() {
  // The list failed to load (Discreto was still starting): try again now.
  if (!offer) loadModels().then(() => { if (!$("model-menu").hidden) renderModelMenu(); });
  renderModelMenu();
  const menu = $("model-menu");
  menu.hidden = false;
  $("model-trigger").setAttribute("aria-expanded", "true");
  placeModelMenu();
  focusMenu(menu);
}

// Menus take focus when they open, move with the arrow keys and give it back on Escape.
function focusMenu(menu) {
  (menu.querySelector(".m-row.selected") || menu.querySelector(".m-row"))?.focus();
}
function menuKeys(menu, trigger, close) {
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.stopPropagation(); close(); trigger.focus(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...menu.querySelectorAll(".m-row")];
    if (!rows.length) return;
    e.preventDefault();
    const i = rows.indexOf(document.activeElement);
    rows[(i + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length].focus();
  });
}
// Open toward whichever side of the trigger has more room, like Tinfoil Chat's menu.
function placeModelMenu() {
  const menu = $("model-menu");
  if (menu.hidden) return;
  const r = $("model-trigger").getBoundingClientRect();
  const vh = window.visualViewport?.height ?? window.innerHeight;
  const above = r.top - 20, below = vh - r.bottom - 20;
  const up = below < Math.min(menu.scrollHeight, 480) && above > below;
  menu.classList.toggle("up", up);
  menu.style.maxHeight = `${Math.max(160, Math.min(up ? above : below, vh * 0.7))}px`;
  // On a phone the menu spans the screen, 12px from each side, so its lines wrap less.
  const vw = document.documentElement.clientWidth;
  if (vw <= 560) {
    const pick = menu.parentElement.getBoundingClientRect();
    menu.style.width = `${vw - 24}px`;
    menu.style.right = `${pick.right - (vw - 12)}px`;
  } else {
    // A tablet or a narrow desktop window: keep the wider menu fully on screen.
    menu.style.width = ""; menu.style.right = "";
    const box = menu.getBoundingClientRect();
    const shift = box.left < 12 ? 12 - box.left : box.right > vw - 12 ? (vw - 12) - box.right : 0;
    if (shift) menu.style.right = `${parseFloat(getComputedStyle(menu).right) - shift}px`;
  }
}
window.addEventListener("resize", placeModelMenu);
// A menu closing with focus inside it would drop focus to the top of the page: put it back
// on the button that opened the menu.
function keepFocus(menu, trigger) {
  if (!menu.hidden && menu.contains(document.activeElement)) trigger.focus({ preventScroll: true });
}

function closeModelMenu() {
  keepFocus($("model-menu"), $("model-trigger"));
  $("model-menu").hidden = true;
  showEffort = false;
  $("model-trigger").setAttribute("aria-expanded", "false");
}
$("model-trigger").addEventListener("click", (e) => {
  e.stopPropagation();
  $("model-menu").hidden ? openModelMenu() : closeModelMenu();
});
$("model-menu").addEventListener("click", (e) => e.stopPropagation());
menuKeys($("model-menu"), $("model-trigger"), closeModelMenu);
document.addEventListener("click", () => { if (!$("model-menu").hidden) closeModelMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("model-menu").hidden) closeModelMenu(); });

async function loadModels(asked = null) {
  try {
    offer = asked ? await asked : await api("/api/models");
    if (!offer) throw new Error("no models");
  } catch {
    offer = null;
    $("model-trigger-label").textContent = "Default model";
    return;
  }
  renderTrigger();
  showChatHead(); // the persona picker and the persona's name need the list
}

// Output tokens per second over a reply's model calls. Call time includes reading the
// prompt, so this runs a little under the model's pure writing speed.
const tokPerSec = (out, ms) => (out > 0 && ms > 0 ? Math.round(out / (ms / 1000)) : null);

// What one reply used: the model or models that ran, tokens, list-price cost and time.
function usageLine(u) {
  if (!u) return "";
  const parts = [];
  if (u.models?.length) parts.push(u.models.join(", "));
  if (u.tokens_in != null) parts.push(`${fmtTokens(u.tokens_in)} in / ${fmtTokens(u.tokens_out || 0)} out`);
  if (u.cost != null) parts.push(fmtCost(u.cost));
  if (u.ms) parts.push(`${(u.ms / 1000).toFixed(1)}s`);
  const tps = tokPerSec(u.tokens_out, u.ms);
  if (tps) parts.push(`${tps} tok/s`);
  return parts.join(" · ");
}

// Copies text, with a fallback for browsers that refuse the clipboard API.
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const t = el("textarea");
    t.value = text;
    t.setAttribute("readonly", "");
    t.style.position = "fixed";
    t.style.opacity = "0";
    document.body.append(t);
    t.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    t.remove();
    return ok;
  }
}

function msgAction(label, paths, onClick) {
  const b = button("", onClick, "icon-btn msg-act");
  b.title = label;
  b.setAttribute("aria-label", label);
  b.append(icon(paths));
  return b;
}

const COPY_ICON = ["M9 9h10v10H9z", "M5 15V5h10"];
const RETRY_ICON = ["M4 12a8 8 0 1 0 2.4-5.7", "M4 4v5h5"];

// The whole conversation as text, for the clipboard.
function chatAsText() {
  const parts = [];
  if (chatTitle) parts.push(chatTitle, "");
  for (const m of $("messages").querySelectorAll(".msg")) {
    if (m.copyText === undefined) continue;
    parts.push(`${m.classList.contains("user") ? "You" : "Discreto"}:`, m.copyText, "");
  }
  return parts.join("\n").trim();
}

async function copyChat() {
  const text = chatAsText();
  if (!text) { showToast("Nothing to copy yet."); return; }
  showToast((await copyText(text)) ? "Copied the conversation." : "Couldn't copy here.");
}

// A spoken reply ends with a "Details" part (read in the chat, not aloud): it's folded under a
// toggle, so the short answer and its card come first.
function foldDetails(md) {
  const kids = [...md.children];
  const at = kids.findIndex((n) => /^details:?$/i.test((n.textContent || "").trim()) && n.children.length <= 1);
  if (at < 1) return md;
  const box = el("details", null, "reply-details");
  box.append(el("summary", "Details"), ...kids.slice(at + 1));
  kids[at].replaceWith(box);
  return md;
}

function addMessage(who, text, { ts = Date.now() / 1000, cls = "", approvals = 0, usage = null, thinking = "", trace = null, prompt = "", scroll = true, files = null, promptFiles = null, later = null, bg = "" } = {}) {
  const div = el("div", null, `msg ${who}${cls ? " " + cls : ""}${bg ? " bg-done" : ""}`);
  div.copyText = text;
  // An answer that finished in the background: says which job, since it lands later on.
  if (who === "assistant" && bg) div.append(el("div", `From the background: ${bg}`, "bg-note"));
  const thoughtFor = usage?.ms ? `Thought for ${Math.max(1, Math.round(usage.ms / 1000))}s` : "Thought process";
  if (who === "assistant" && trace?.length) {
    div.append(stepsBlock(trace, { ms: usage?.wall_ms || usage?.ms || 0 }).node);
  } else if (who === "assistant" && later?.steps) {
    // An older reply: its steps come from the server when the block is first opened.
    div.append(stepsBlock([], { ms: usage?.wall_ms || usage?.ms || 0, count: later.steps, load: later.load }).node);
  } else if (who === "assistant" && (thinking || later?.thinking)) {
    const d = el("details", null, "thought");
    const body = el("div", thinking || "Loading...", "thought-body");
    d.append(el("summary", thoughtFor), body);
    if (!thinking) {
      let asked = false;
      d.addEventListener("toggle", async () => {
        if (!d.open || asked) return;
        asked = true;
        try { body.textContent = (await later.load()).thinking || "Nothing was kept."; } catch (err) {
          body.textContent = `Couldn't load it: ${err.message}`;
          asked = false;
        }
      });
    }
    div.append(d);
  }
  if (who !== "assistant" && files?.length) div.append(fileChips(files));
  if (who === "assistant" || text) {
    const body = who === "assistant" ? foldDetails(renderMarkdown(text)) : el("span", text, "bubble");
    div.mdNode = body;
    div.append(body);
  }
  // A model with a caveat says so under every reply it wrote, not just in the menu.
  for (const c of usage?.caveats || []) div.append(el("div", c, "caveat"));
  if (approvals) div.append(button(`Open Approvals (${approvals} waiting)`, () => showTab("approvals"), "link"));
  const foot = el("div", null, "when");
  const acts = el("span", null, "msg-acts");
  const copy = msgAction("Copy", COPY_ICON, async () => {
    const ok = await copyText(text);
    copy.title = ok ? "Copied" : "Couldn't copy";
    copy.classList.toggle("copied", ok);
    setTimeout(() => { copy.title = "Copy"; copy.classList.remove("copied"); }, 1500);
  });
  acts.append(copy);
  // Retry asks the same question again, in this conversation, with the model picked now.
  // It runs the agent again, so it shows on a failed reply and on the latest reply only,
  // never on a note such as "You chose ...".
  const failed = cls.includes("error");
  if (who === "assistant" && prompt && !cls.includes("note")) {
    if (!failed) $("messages").querySelectorAll(".msg-act.retry:not(.keep)").forEach((b) => b.remove());
    const retry = msgAction("Retry", RETRY_ICON, () => {
      if (turnBusy) { showToast("Wait for the reply in progress."); return; }
      sendChat(prompt, promptFiles || []);
    });
    retry.classList.add("retry");
    if (failed) retry.classList.add("keep");
    acts.append(retry);
  }
  foot.append(acts, el("span", since(ts)));
  const line = usageLine(usage);
  if (line) foot.append(el("span", ` · ${line}`, "usage"));
  div.append(foot);
  $("messages").append(div);
  // A reply shows from its start, under the floating buttons; anything else, the page's end.
  if (scroll) { if (who === "assistant") div.scrollIntoView({ block: "start" }); else scrollToEnd(); }
  syncEmpty();
}

// Steps: what the model thought and which tools it used, live while a turn runs and
// folded away under each reply afterwards.

// Each tool as [done, to do, doing now].
const STEP_TOOLS = {
  "mail.search": ["Searched your mail", "Search your mail", "Searching your mail"],
  "mail.read": ["Read an email", "Read an email", "Reading an email"],
  "mail.stats": ["Counted your mail", "Count your mail", "Counting your mail"],
  "mail.scan": ["Read all your mail", "Read all your mail", "Reading all your mail"],
  "gmail.count": ["Counted messages in Gmail", "Count messages in Gmail", "Counting messages in Gmail"],
  "gmail.archive": ["Archived in Gmail", "Archive in Gmail", "Archiving in Gmail"],
  "gmail.label": ["Labeled in Gmail", "Label in Gmail", "Labeling in Gmail"],
  "gmail.filter": ["Made a Gmail filter", "Make a Gmail filter", "Making a Gmail filter"],
  "gmail.trash": ["Moved mail to the trash", "Move mail to the trash", "Moving mail to the trash"],
  "gmail.filters": ["Listed your Gmail filters", "List your Gmail filters", "Listing your Gmail filters"],
  "gmail.filter_delete": ["Deleted a Gmail filter", "Delete a Gmail filter", "Deleting a Gmail filter"],
  "gmail.apply_filter": ["Applied a Gmail filter", "Apply a Gmail filter", "Applying a Gmail filter"],
  "approvals.list": ["Checked what waits for approval", "Check approvals", "Checking approvals"],
  "plan.add_option": ["Added an option to a decision", "Add an option to a decision", "Adding an option to a decision"],
  "calls.place": ["Placed a phone call", "Place a phone call", "Preparing a phone call"],
  "calls.status": ["Checked a phone call", "Check a phone call", "Checking a phone call"],
  "calendar.list": ["Checked your calendar", "Check your calendar", "Checking your calendar"],
  "memory.read": ["Read what it remembers", "Read memory", "Reading memory"],
  "memory.write": ["Remembered something", "Remember something", "Remembering something"],
  "history.search": ["Looked up what it did before", "Look up what it did before", "Looking up what it did before"],
  "archive.search": ["Searched your imported chats", "Search imported chats", "Searching imported chats"],
  "web.search": ["Searched the web", "Search the web", "Searching the web"],
  "chat.background": ["Started a background job", "Start a background job", "Starting a background job"],
};

// A mailbox that isn't Gmail has folders, not labels: name the steps for it.
const IMAP_STEPS = {
  "gmail.count": ["Counted messages", "Count messages", "Counting messages"],
  "gmail.archive": ["Archived mail", "Archive mail", "Archiving mail"],
  "gmail.label": ["Moved mail to a folder", "Move mail to a folder", "Moving mail to a folder"],
};
function stepNames(tool) {
  const imap = typeof me !== "undefined" && me?.mailbox?.kind === "imap";
  return (imap && IMAP_STEPS[tool]) || STEP_TOOLS[tool];
}

function toolLine(e) {
  const [done, todo] = stepNames(e.tool) || [`Used ${e.tool}`, `Use ${e.tool}`];
  if (e.status === "pending") return [`${todo}: waiting for your approval`, "wait"];
  if (e.status === "denied") return [`${todo}: not allowed`, "bad"];
  if (e.status === "error") return [`${todo}: failed`, "bad"];
  if (e.status === "running") return [`${todo}: running`, "wait"];
  return [done, "ok"];
}

// The live line beside the timer: what the turn is doing this moment, thinking or the tool that
// runs. A Discreto too old to say falls back to a job's own line (a mailbox scan's count), which
// otherwise stays below the steps.
function nowLine(now, status = "") {
  if (now?.kind === "thinking") return "Thinking";
  if (now?.kind === "reading") {
    const what = now.n > 1 ? `your ${now.n} files` : "your file";
    return now.text ? `Reading ${what} again, as text only` : `Reading ${what}`;
  }
  // A whole-mailbox read has its own count ("Reading all your mail: 42,000 of 180,000"): that
  // line says it all, so it's the one shown.
  if (now?.kind === "tool" && now.tool === "mail.scan" && status) return status;
  if (now?.kind === "tool") {
    const doing = stepNames(now.tool)?.[2] || `Using ${now.tool}`;
    return now.n > 1 ? `${doing} ×${now.n}` : doing;
  }
  return status || "";
}

const secs = (ms) => `${Math.max(1, Math.round(ms / 1000))}s`;

function stepRow(e) {
  const row = el("div", null, `step step-${e.kind}`);
  if (e.kind === "thought") {
    // One line, like the tool steps. The thinking itself opens on a tap; while Discreto is
    // still working, the newest thought shows a two-line snippet so you can see where it's at.
    const head = button(e.ms ? `Thought for ${secs(e.ms)}` : "Thought", () => {
      head.setAttribute("aria-expanded", String(row.classList.toggle("open")));
    }, "step-k step-toggle");
    head.setAttribute("aria-expanded", "false");
    head.append(el("span", "›", "steps-chev"));
    row.append(el("span", "·", "step-mark"), head, el("div", e.text, "step-text"));
  } else {
    const [line, tone] = toolLine(e);
    row.classList.add(tone);
    row.append(el("span", tone === "ok" ? "✓" : tone === "wait" ? "…" : "✗", "step-mark"), el("span", line, "step-k"));
  }
  return row;
}

// A steps block. Live, it opens and grows as steps arrive; finish() folds it under a
// "Worked for" line. Steps never change once shown, so new ones are only appended, except
// that a repeat of the tool on the last row raises that row's count.
function stepsBlock(trace, { live = false, ms = 0, count = 0, load = null } = {}) {
  const node = el("div", null, "steps");
  const head = el("button", null, "steps-head");
  head.type = "button";
  const label = el("span");
  head.append(label, el("span", "›", "steps-chev"));
  const body = el("div", null, "steps-body");
  node.append(head, body);
  let shown = 0;
  const t0 = Date.now();
  // load: an older reply's steps, fetched the first time the block is opened.
  let pending = load, failed = null;
  head.addEventListener("click", async () => {
    node.classList.toggle("open");
    if (!pending || !node.classList.contains("open")) return;
    const get = pending;
    pending = null;
    if (failed) failed.remove();
    const wait = failed = el("div", "Loading...", "step");
    body.insertBefore(wait, body.firstChild);
    try {
      const got = await get();
      wait.remove();
      failed = null;
      const done = body.lastChild;   // keep the Done row last
      const before = shown;
      add(Array.isArray(got.trace) ? got.trace : []);
      if (done && shown > before) body.append(done);
    } catch (err) {
      wait.textContent = `Couldn't load the steps: ${err.message}`;
      pending = get;
    }
  });
  // A live line on a job the turn waits on (a whole-mailbox scan), kept below the steps.
  const statusRow = el("div", null, "step-joblive");
  statusRow.hidden = true;
  body.append(statusRow);
  // The live line may already be gone (a finished block): then the rows just go at the end.
  // The same tool finishing several times in a row is one row with a count ("Searched the web ×6")
  // that goes up in place, so a long run of searches doesn't fill the screen.
  let run = null; // { tool, label, n } for the last row, while it is a finished tool step
  const add = (list) => {
    for (; shown < list.length; shown++) {
      const e = list[shown];
      const ok = e.kind !== "thought" && toolLine(e)[1] === "ok";
      if (ok && run && run.tool === e.tool) {
        run.n += 1;
        run.label.textContent = `${toolLine(e)[0]} ×${run.n}`;
        continue;
      }
      const row = stepRow(e);
      body.insertBefore(row, statusRow.parentNode === body ? statusRow : null);
      run = ok ? { tool: e.tool, label: row.querySelector(".step-k"), n: 1 } : null;
    }
  };
  let doing = "";
  const status = (text, now = null) => {
    statusRow.textContent = text || "";
    doing = nowLine(now, text);
    statusRow.hidden = !text || !node.classList.contains("live") || doing === text;
    paintLive();
  };
  const finish = (list, took) => {
    add(list);
    statusRow.remove();
    const n = list.length || count;
    label.textContent = `Worked for ${secs(took || Date.now() - t0)} · ${n} step${n === 1 ? "" : "s"}`;
    const done = el("div", null, "step step-done ok");
    done.append(el("span", "✓", "step-mark"), el("span", "Done", "step-k"));
    body.append(done);
    node.classList.remove("open", "live");
  };
  // "Working, 12s · Searching the web", the second half changing as the turn moves on.
  const paintLive = () => {
    if (!node.classList.contains("live")) return;
    const s = Math.round((Date.now() - t0) / 1000);
    const took = s < 90 ? `${s}s` : `${Math.round(s / 60)} min`;
    label.textContent = s < 4 ? `${doing || "Thinking"}...` : `Working, ${took}${doing ? ` · ${doing}` : ""}`;
  };
  if (live) {
    node.classList.add("open", "live");
    const tick = () => {
      if (!node.classList.contains("live")) return;
      paintLive();
      setTimeout(tick, 1000);
    };
    tick();
    add(trace);
  } else finish(trace, ms);
  // Ends the live timer when the block goes away without finishing (a cut-off turn).
  const stop = () => node.classList.remove("live");
  return { node, add, finish, stop, status };
}

// The context meter beside Send: how much of the model's context window the last reply used.
let lastContext = null; // { tokens, model }

function contextFrom(rawUsage) {
  const calls = rawUsage?.calls || [];
  const last = [...calls].reverse().find((c) => c.tokens_in != null);
  return last ? { tokens: (last.tokens_in || 0) + (last.tokens_out || 0), model: last.model } : null;
}

function renderContext() {
  const box = $("ctx-meter");
  if (!box) return;
  if (!lastContext) { box.hidden = true; return; }
  const ran = modelById(lastContext.model);
  const picked = modelById(currentPick().model);
  const size = picked?.context || ran?.context || 0;
  const used = lastContext.tokens;
  const pct = size ? Math.min(100, (used / size) * 100) : 0;
  const tip = size
    ? `${pct.toFixed(pct < 10 ? 1 : 0)}% · ${fmtTokens(used)} / ${fmtTokens(size)} context used`
    : `${fmtTokens(used)} tokens of context used`;
  box.hidden = false;
  box.title = tip;
  box.setAttribute("aria-label", tip);
  $("ctx-tip").textContent = tip;
  const circ = 2 * Math.PI * 8;
  const arc = $("ctx-arc");
  arc.setAttribute("stroke-dasharray", `${(pct / 100) * circ} ${circ}`);
  box.classList.toggle("warn", pct >= 80);
}

let lastCalls = null; // the model calls behind the last answer, for the shield's Models section

function setContext(rawUsage) {
  lastContext = contextFrom(rawUsage) || lastContext;
  if (rawUsage?.calls?.length) lastCalls = rawUsage.calls;
  renderContext();
}

function syncEmpty() {
  const empty = !$("messages").children.length;
  $("tab-chat").classList.toggle("is-empty", empty);
}

// The live steps block shows the timer now, so this only marks that a turn runs. Send stays
// open: a message sent meanwhile waits in the queue and goes out when the reply finishes.
function setThinking(on, reset = false) {
  $("thinking").hidden = true;
  busyTurns = reset ? 0 : Math.max(0, busyTurns + (on ? 1 : -1));
  on = busyTurns > 0;
  turnBusy = on;
  if (typeof paintAvatarMood === "function") paintAvatarMood();   // tests load this alone
  let along = false;
  try { along = on && canAlongside(); } catch { /* still loading */ }
  const label = !on ? "Send" : along ? "Send (the reply being written carries on in the background)" : "Queue (sends when this reply finishes)";
  $("chat-send").title = label;
  $("chat-send").setAttribute("aria-label", label);
  rainAnimate(on);
  if (!on) setTimeout(sendNext, 0); // after the finished turn's own clean-up
}

// Messages sent while a reply runs wait here, oldest first, and go out one at a time, each
// when the reply before it finishes. A switch to another conversation drops them (clearChat).
let turnBusy = false;
let busyTurns = 0;   // replies this page is waiting on: one, or more once some went to the background
let sendQueue = [];
let holdQueue = false; // agents paused: wait for the next message they send, not one failure each

// A message sent while a reply is still being written goes now, in a saved conversation: the
// reply being written carries on in the background and lands below when it's done. Incognito
// and a conversation not saved yet still queue it.
const ALONGSIDE_MAX = 4;
function canAlongside() {
  return !incognito && !holdQueue && Boolean(chatId || pendingTurn?.chat) && busyTurns < ALONGSIDE_MAX;
}

// The replies still on the page that are now finishing in the background.
function markBackground() {
  for (const m of $("messages").querySelectorAll(".msg.pending:not(.bg)")) {
    m.classList.add("bg");
    m.prepend(el("div", "Still working on this in the background. The answer shows up below when it's ready.", "bg-note"));
  }
}

// Background jobs a reply started (and ones still running when a conversation is opened): each
// shows as a live row at the end, and its answer is added when it's done.
const jobsShown = new Map();
function followJob(cid, job) {
  if (!job?.turn || jobsShown.has(job.turn) || cid !== chatId) return;
  const gen = chatGen;
  const node = el("div", null, "msg assistant pending bg");
  const steps = stepsBlock([], { live: true });
  const draft = draftBox();
  node.append(el("div", `Working in the background: ${job.title || "a job"}`, "bg-note"), steps.node, draft.node, stopButton(job.turn));
  $("messages").append(node);
  jobsShown.set(job.turn, node);
  if (nearEnd()) scrollToEnd();
  (async () => {
    let have = [], live = null, misses = 0;
    // About half an hour of looking; hidden or offline, it waits without counting.
    for (let i = 0; i < 1200; i++) {
      await pause(1500);
      if (gen !== chatGen) break;
      if (!pageVisible() || !navigator.onLine) { i--; continue; }
      try {
        const r = await liveSteps(job.turn, have);
        live = r.live;
        misses = 0;
        if (r.list.length > have.length) { have = r.list; steps.add(have); }
        steps.status(live.status, live.now);
        draft.show(live.draft);
      } catch (err) {
        if (!err.cutOff || ++misses > 120) break;
        continue;
      }
      if (!live.running) break;
    }
    steps.stop();
    if (jobsShown.get(job.turn) === node) jobsShown.delete(job.turn);
    node.remove();
    if (gen === chatGen && chatId === cid && live && !live.running) await showJobResult(cid, job);
  })();
}

async function showJobResult(cid, job) {
  let chat;
  try { chat = await api(`/api/chats/${encodeURIComponent(cid)}`); } catch { return; }
  if (chatId !== cid) return;
  const msg = [...(chat.messages || [])].reverse().find((m) => m.who === "assistant" && m.bg === job.title);
  if (!msg) return;
  const follow = nearEnd();
  addMessage("assistant", msg.text || "", { cls: msg.cls || "", bg: job.title, usage: msg.usage ? summarizeUsage({ usage: msg.usage, cost_usd: msg.cost_usd }) : null,
    trace: msg.trace || null, approvals: msg.approvals || 0, ts: msg.ts, scroll: follow });
  if (msg.approvals) refreshBadges();
  announceJob(`On ${job.title}: ${msg.text}`, 0);
}

// In a voice conversation in this chat, a background answer is read out once nothing else is
// going on (not while you talk or a reply plays).
function announceJob(text, tries) {
  if (!text || !voice || $("voice-panel").hidden || !voiceChatMode()) return;
  if (voice.announce(text)) return;
  if (tries < 40) setTimeout(() => announceJob(text, tries + 1), 3000);
}

function queueMessage(message, files, opts = {}) {
  sendQueue.push({ message, files, ...(opts.spoken ? { spoken: true } : {}) });
  paintQueue();
}

function sendNext() {
  if (turnBusy || holdQueue || !sendQueue.length) return;
  const { message, files, spoken } = sendQueue.shift();
  paintQueue();
  sendChat(message, files, spoken ? { spoken: true } : {});
}

function paintQueue() {
  const box = $("queue-row");
  box.replaceChildren();
  box.hidden = !sendQueue.length;
  sendQueue.forEach((q, i) => {
    const row = el("div", null, "queued");
    const what = q.message || q.files.map((f) => f.name).join(", ");
    const more = q.message && q.files.length ? ` (+${q.files.length} file${q.files.length > 1 ? "s" : ""})` : "";
    row.append(el("span", i ? "Then" : "Next", "queued-k"), el("span", what + more, "queued-t"));
    const x = button("", () => { sendQueue.splice(i, 1); paintQueue(); }, "icon-btn file-x");
    x.setAttribute("aria-label", "Don't send this");
    x.title = "Don't send this";
    x.append(icon(["M6 6l12 12", "M18 6L6 18"]));
    row.append(x);
    box.append(row);
  });
}

// Speed measured on this Discreto: output tokens per second of each model's calls, from
// the usage every reply carries (call time includes reading the prompt, so it runs a bit
// under the model's pure writing speed). Kept in this browser only, once per reply.
const SPEED_KEY = "discreto.model.speed";
// Read once and written back once per burst: opening a long chat notes every reply's speed,
// and parsing and writing the whole store for each one slowed the opening down on a phone.
let speedStore = null, speedSave = 0;
function speeds() {
  if (!speedStore) {
    try { speedStore = JSON.parse(localStorage.getItem(SPEED_KEY)); } catch { speedStore = null; }
    if (!speedStore || !Array.isArray(speedStore.seen) || typeof speedStore.models !== "object") speedStore = { seen: [], models: {} };
  }
  return speedStore;
}
function noteSpeed(usage, key) {
  const rows = usage?.by_model;
  if (!rows || !key) return;
  const all = speeds();
  if (all.seen.includes(key)) return;
  all.seen = [...all.seen, key].slice(-500);
  for (const [id, r] of Object.entries(rows)) {
    if (!(r.tokens_out > 0 && r.ms > 0)) continue;
    const m = all.models[id] || { out: 0, ms: 0, n: 0 };
    all.models[id] = { out: m.out + r.tokens_out, ms: m.ms + r.ms, n: m.n + 1 };
  }
  speedSave ||= setTimeout(() => {
    speedSave = 0;
    try { localStorage.setItem(SPEED_KEY, JSON.stringify(speedStore)); } catch {}
  }, 0);
}
function measuredSpeed(id) {
  const m = speeds().models?.[id];
  return m && m.n >= 1 && m.ms > 0 ? Math.round(m.out / (m.ms / 1000)) : null;
}

function summarizeUsage(out) {
  const u = out.usage || {};
  const t = u.totals || {};
  const models = Object.keys(u.by_model || {}).map((id) => modelById(id)?.label || id);
  const caveats = [...new Set(Object.keys(u.by_model || {}).map((id) => modelById(id)?.caveat).filter(Boolean))];
  return { models, caveats, tokens_in: t.tokens_in ?? null, tokens_out: t.tokens_out ?? null, ms: t.ms || 0, wall_ms: t.wall_ms || 0,
    cost: typeof out.cost_usd === "number" ? out.cost_usd : null };
}

function newTurnId() {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return "t" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// While a turn runs, ask for its steps every second and add the new ones to the live block.
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const pageVisible = () => document.visibilityState === "visible";
const nearEnd = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 200;

// The steps of a running turn, fetching only the new ones: the trace can be large.
async function liveSteps(turn, have) {
  const live = await api(`/api/chat/live?turn=${encodeURIComponent(turn)}&after=${have.length}`);
  const list = "count" in live ? have.concat(live.trace || []) : live.trace || [];
  return { live, list };
}

// The reply so far, while the model writes it, under the steps of a running turn.
function draftBox() {
  const box = el("div", null, "draft");
  let shown = "";
  return {
    node: box,
    // True when the text changed, so the caller keeps looking quickly while it's being written.
    show(text) {
      text = typeof text === "string" ? text : "";
      if (text === shown) return false;
      shown = text;
      box.replaceChildren(...(text ? [renderMarkdown(text)] : []));
      return true;
    },
  };
}

// Shows a running turn's steps as they happen. Waits while the page is hidden, so a phone
// in a pocket doesn't fetch every second.
function followTurn(turn, steps, draft = null) {
  let stop = false;
  let have = [];
  const gen = chatGen;
  // The first look comes quickly, so the first step shows at once; after that once a second
  // while steps come, easing to every 2 s while nothing new arrives (a long model call).
  let wait = 300, quiet = 0;
  (async () => {
    while (!stop) {
      await pause(wait);
      if (stop || gen !== chatGen) break;
      if (!pageVisible()) continue;
      try {
        const { list, live } = await liveSteps(turn, have);
        if (stop) break;
        steps.status(live.status, live.now);
        // A new conversation's id, known before its first reply: a message sent meanwhile can go
        // alongside in it.
        if (live.chat && !chatId && pendingTurn?.turn === turn && !pendingTurn.chat) { pendingTurn.chat = live.chat; }
        const follow = nearEnd();
        const writing = draft ? draft.show(live.draft) : false;
        quiet = list.length > have.length || writing ? 0 : quiet + 1;
        // While the reply is being written, a quicker look so it reads as it comes.
        wait = writing ? 700 : quiet >= 3 ? 2000 : 1000;
        const grew = list.length > have.length;
        if (grew) {
          have = list;
          steps.add(have);
        }
        if (follow && (writing || grew)) scrollToEnd();
      } catch (err) {
        if (err?.cutOff) { wait = 2000; continue; }   // a blip (no signal for a moment): keep following, slower
        break;   // an older Discreto without live steps: the block just keeps its timer
      }
    }
  })();
  return () => { stop = true; steps.stop(); };
}
// Forgets the turn this page follows, if it is still that one.
function dropTurn(turn) {
  if (pendingTurn?.turn !== turn) return;
  pendingTurn = null;
  saveChat();
}

// Stop under a running reply: Discreto ends the turn at its next step and keeps what it did, so
// "carry on" picks up from there. A model call already under way finishes first.
function stopButton(turn) {
  const b = button("Stop", async () => {
    b.disabled = true;
    b.textContent = "Stopping…";
    try {
      const out = await api("/api/chat/stop", { method: "POST", body: { turn } });
      if (!out.stopping) b.textContent = "Finishing…";
    } catch (err) {
      b.disabled = false;
      b.textContent = "Stop";
      showToast(err.status === 404 ? "This Discreto can't stop a reply yet." : `Couldn't stop it: ${err.message}`);
    }
  }, "link stop-turn");
  b.setAttribute("aria-label", "Stop this reply");
  return b;
}

// An incognito chat's earlier turns go back with each message, files too. Discreto keeps only
// what fits in 30 MB with this message's files, newest first, so the rest isn't uploaded at all.
function incogHistory(sent) {
  // Earlier files aren't sent again: their names go along, so the model knows they were there.
  return incogTurns.slice(-20).map((h) => {
    const { attachments, ...rest } = h;
    return attachments && attachments.length
      ? { ...rest, attachments: attachments.map((f) => ({ name: f.name, type: f.type })) }
      : rest;
  });
}

async function sendChat(message, files = takeAttachments(), { spoken = false, alongside = false } = {}) {
  // Sent over a reply still being written: that one carries on in the background.
  const over = alongside && turnBusy && !incognito ? chatId || pendingTurn?.chat || null : null;
  if (over) markBackground();
  addMessage("user", message, { files });
  const sent = files.map(({ name, type, data }) => ({ name, type, data }));
  paintPersona(); // picked before the first message, fixed after it
  setThinking(true);
  const { model, effort } = currentPick();
  const gen = chatGen;
  const turn = newTurnId();
  const incog = incognito;
  pendingTurn = incog ? null : { turn, prompt: message, ...(over && !chatId ? { chat: over } : {}), ...(chatId || over ? {} : { pick }) };
  saveChat();
  const pendingMsg = el("div", null, "msg assistant pending");
  const steps = stepsBlock([], { live: true });
  const draft = draftBox();
  pendingMsg.append(steps.node, draft.node, stopButton(turn));
  $("messages").append(pendingMsg);
  scrollToEnd();
  const unfollow = followTurn(turn, steps, draft);
  let resumed = false;
  try {
    const body = incog
      ? { message, incognito: true, history: incogHistory(sent), model, effort, turn, persona: personaId, ...styleBody(), attachments: sent, ...(spoken ? { spoken } : {}) }
      : { message, ...(spoken ? { spoken } : {}), chat_id: chatId || over, about: chatId || over ? null : chatAbout?.id || null, model, effort, turn, persona: personaId, ...styleBody(), attachments: sent,
          ...(over ? { alongside: true } : {}) };
    const out = await api("/api/chat", { method: "POST", body });
    unfollow();
    pendingMsg.remove();
    if (gen !== chatGen) { dropTurn(turn); return; } // switched to another conversation meanwhile
    if (incog) {
      incogTurns.push({ role: "user", content: message, attachments: sent }, { role: "assistant", content: out.reply || "" });
    } else {
      chatId = out.chat_id;
      rememberPick(chatId); // a model picked before the first message belongs to this chat
      chatTitle = out.title || chatTitle;
    }
    chatAbout = null;
    if (pendingTurn?.turn === turn) pendingTurn = null;   // a later message may be the one followed now
    holdQueue = false;   // a reply came back, so messages held behind a pause can go
    saveChat();
    showChatHead();
    const n = (out.pending_approvals || []).length;
    noteSpeed(out.usage, turn);
    const done = pendingMsg.classList.contains("bg") || out.background_done;
    addMessage("assistant", out.reply || "(no reply)", { approvals: n, usage: summarizeUsage(out),
      thinking: out.thinking || "", trace: out.trace || null, prompt: message, promptFiles: files,
      ...(done ? { bg: message.length > 80 ? message.slice(0, 77) + "..." : message } : {}) });
    for (const job of out.background || []) followJob(chatId, job);
    setContext(out.usage);
    if (n) refreshBadges();
    loadDecisions();
    return out.reply || "";
  } catch (err) {
    unfollow();
    pendingMsg.remove();
    if (gen !== chatGen) { dropTurn(turn); return; }
    // Cut off (no signal, the app switched away, a restart): Discreto may still be answering,
    // or have answered. Follow the turn and show the reply, rather than asking to run it twice.
    if (err.cutOff && incog) {
      addMessage("assistant", "The connection dropped before the reply came back. Incognito replies aren't saved anywhere, so ask again.", { cls: "error", prompt: message, promptFiles: files });
      return;
    }
    if (err.cutOff) { resumed = true; resumeTurn(chatId, turn, message); return; }
    if (err.chatId && !chatId) { chatId = err.chatId; rememberPick(chatId); showChatHead(); }
    if (pendingTurn?.turn === turn) pendingTurn = null;
    saveChat();
    if (err.status === 409 && /paused/.test(err.message)) {
      paintPause(true);
      holdQueue = true; // queued messages wait for the next one they send, after they resume
      addMessage("assistant", "Agents are paused. Resume them with the pause button, then Retry.", { cls: "error", prompt: message, promptFiles: files });
    } else if (err.status === 404 && chatId && /no such conversation/i.test(err.message)) {
      // Deleted on another device: the next message starts a new conversation.
      chatId = null;
      chatTitle = "";
      saveChat();
      showChatHead();
      addMessage("assistant", "This conversation was deleted. Retry, and your message starts a new one.", { cls: "error", prompt: message, promptFiles: files });
    } else addMessage("assistant", err.message, { cls: "error", prompt: message, promptFiles: files });
  } finally {
    if (gen === chatGen && !resumed) setThinking(false);
  }
}
// Saved conversations

function showChatHead() {
  paintPersona();
  avatarView?.setLook(effectiveLook(avatarLook, styleId));
  early(() => paintGlow(), null);   // the glowing box follows the avatar's color
  const head = $("chat-head");
  head.replaceChildren();
  head.classList.toggle("incog", incognito);
  const who = [styleId !== styleDefault ? styleName(styleId) : "", personaId !== "general" ? personaName(personaId) : ""]
    .filter(Boolean).join(" · ");
  const k = (first) => el("span", [first, who].filter(Boolean).join(" · "), "chat-head-k");
  if (incognito) {
    head.hidden = false;
    head.append(k("Incognito"), el("span", "Not saved or remembered. Gmail changes still wait for your approval.", "chat-head-t"));
    return;
  }
  const about = chatAbout?.text || (chatId && chatTitle);
  if (!about && who) {
    head.hidden = false;
    head.append(el("span", "This chat", "chat-head-k"), el("span", who, "chat-head-t"));
    return;
  }
  head.hidden = !about;
  if (!about) return;
  head.append(k(chatAbout || currentAbout ? "About" : "Conversation"), el("span", about, "chat-head-t"));
}

// The chat's picker, next to the conversations button: a personality (how Discreto talks, any
// time in the chat) and, until the first message, an expert persona (Financial advisor, Tax expert).
const personaList = () => (Array.isArray(offer?.personas) ? offer.personas : []);
const personaName = (id) => personaList().find((p) => p.id === id)?.name || "";
// What a message sends for the personality: the chat's pick when it's one Discreto offers.
function styleBody() {
  const tz = userTz();
  return { ...(knownStyle(styleId) ? { style: styleId } : {}), ...(tz ? { tz } : {}) };
}
function paintPersona() {
  const b = $("persona-btn");
  const started = !!$("messages").querySelector(".msg");
  b.parentElement.hidden = !styleList.length && (!personaList().length || started);
  b.classList.toggle("on", personaId !== "general" || (knownStyle(styleId) && styleId !== styleDefault));
  const parts = [styleName(styleId), personaId !== "general" ? personaName(personaId) : ""].filter(Boolean);
  const label = `How Discreto talks: ${parts.join(", ") || "default"}`;
  b.title = label;
  b.setAttribute("aria-label", label);
}
function closePersonaMenu() {
  keepFocus($("persona-menu"), $("persona-btn"));
  $("persona-menu").hidden = true;
  $("persona-btn").setAttribute("aria-expanded", "false");
}
function pickRow(item, selected, onPick, note = "") {
  const text = el("span", null, "m-text");
  text.append(el("span", item.name + note, "m-name"), el("span", item.detail || "", "m-meta"));
  return menuRow([text], { selected, onPick: () => { onPick(); closePersonaMenu(); showChatHead(); $("chat-input").focus(); } });
}
function openPersonaMenu() {
  const menu = $("persona-menu");
  menu.replaceChildren();
  if (styleList.length) {
    menu.append(el("div", "Personality", "m-head"));
    for (const st of styleList) {
      menu.append(pickRow(st, st.id === styleId, () => { styleId = st.id; stylePicked = true; },
        st.id === styleDefault ? " (default)" : ""));
    }
  }
  if (personaList().length && !$("messages").querySelector(".msg")) {
    menu.append(el("div", "Expert for this chat", "m-head"));
    for (const p of personaList()) menu.append(pickRow(p, p.id === personaId, () => { personaId = p.id; }));
  }
  menu.hidden = false;
  placeMenu(menu, $("persona-btn"));
  $("persona-btn").setAttribute("aria-expanded", "true");
  focusMenu(menu);
}

let currentAbout = null; // the plan item id the open saved conversation is about
let chatGen = 0;         // bumps on every switch, so a late reply never lands in another conversation

function unsentToBox(queue) {
  const words = queue.map((q) => q.message).filter(Boolean).join("\n\n");
  const input = $("chat-input");
  // Added to what's in the box, not dropped when it holds something; files go back too.
  if (words) { input.value = input.value.trim() ? `${input.value.trimEnd()}\n\n${words}` : words; autoGrow(); }
  const files = queue.flatMap((q) => q.files || []);
  if (files.length) {
    // Within the usual limits; any that don't fit are named, not silently dropped.
    let total = attachments.reduce((n, f) => n + (f.size || 0), 0), left = 0;
    for (const f of files) {
      if (attachments.length < ATTACH_MAX && total + (f.size || 0) <= ATTACH_TOTAL) { attachments.push(f); total += f.size || 0; }
      else left++;
    }
    paintAttachments();
    if (left) showToast(left === 1 ? "One queued file didn't fit with what's attached; attach it again." : `${left} queued files didn't fit with what's attached; attach them again.`);
  }
  showToast(queue.length === 1 ? "Your queued message wasn't sent." : `${queue.length} queued messages weren't sent.`);
}

function clearChat() {
  chatGen++;
  lastContext = null;
  lastCalls = null;
  renderContext();
  $("messages").replaceChildren();
  // Messages queued for the conversation you're leaving weren't sent: their words come back
  // to the box rather than vanish.
  if (sendQueue.length) unsentToBox(sendQueue);
  sendQueue = [];
  holdQueue = false;
  paintQueue();
  jobsShown.clear();   // their rows went with the messages; a reopened conversation follows them again
  setThinking(false, true);
  syncEmpty();
}

function setIncognito(on) {
  incognito = on;
  incogTurns = [];
  document.body.classList.toggle("incognito", on);
  document.documentElement.classList.toggle("incognito", on);
  if (on) startRain(); else stopRain();
}

// Incognito background: dim columns of glyphs drifting down behind the chat. It moves only
// while a reply is being worked on and holds a still frame otherwise. Built to cost little:
// - one canvas at CSS pixel size (no retina multiplier), opaque, so the browser skips blending
//   it with the page;
// - glyphs drawn once into a small atlas and copied with drawImage, never fillText per frame;
// - dimmer behind the text column through each column's alpha, not a CSS mask over the canvas
//   (a mask makes the browser recomposite the whole screen every frame);
// - paced by a timer at RAIN_FPS, so the page doesn't wake at the display's 60 to 120 Hz just to
//   skip frames, and no timer at all while still, hidden, or on another tab;
// - one still frame when the system asks for reduced motion.
const RAIN_GLYPHS = "0123456789ABCDEFHKLMNPRSTXZ#*+<>=:/\\|{}[]%&$@?!~^";
const RAIN_FPS = 20;
const RAIN_FADE = 0.09;                 // share of brightness lost at each fade step
const RAIN_ROWS_PER_S = [3, 8.4];       // each column's fall speed, slowest to fastest
let rain = null;
let rainWanted = false;                 // a reply is being worked on

const rainRand = (n) => Math.floor(Math.random() * n);
const rainSpeed = () => RAIN_ROWS_PER_S[0] + Math.random() * (RAIN_ROWS_PER_S[1] - RAIN_ROWS_PER_S[0]);

// Column brightness: full at the edges, 40% across the middle, where the chat text sits.
function rainColumnAlpha(x, w) {
  const f = x / w, lo = 0.4, edge = 0.22;
  if (f < edge) return 1 - (1 - lo) * (f / edge);
  if (f > 1 - edge) return lo + (1 - lo) * ((f - (1 - edge)) / edge);
  return lo;
}

// Row 0: trail glyphs, row 1: head glyphs, row 2: faint glyphs for the still frame.
function rainAtlas(font, step) {
  const a = document.createElement("canvas");
  a.width = RAIN_GLYPHS.length * step;
  a.height = step * 3;
  const g = a.getContext("2d");
  g.font = `${font}px ui-monospace, "SF Mono", Menlo, monospace`;
  g.textBaseline = "top";
  const tints = ["hsla(130 90% 50% / 0.30)", "hsla(120 100% 80% / 0.45)", "hsla(130 90% 55% / 0.12)"];
  tints.forEach((tint, row) => {
    g.fillStyle = tint;
    for (let i = 0; i < RAIN_GLYPHS.length; i++) g.fillText(RAIN_GLYPHS[i], i * step, row * step);
  });
  return a;
}

function rainCell(row, x, y) {
  const s = rain.step;
  rain.ctx.drawImage(rain.atlas, rainRand(RAIN_GLYPHS.length) * s, row * s, s, s, x, y, s, s);
}

function rainSize() {
  if (!rain) return;
  const w = window.innerWidth;
  // A phone's toolbars come and go while you scroll, which changes only the height. The canvas
  // keeps the tallest height seen at this width, so that never wipes the rain or restarts it.
  const h = w === rain.w ? Math.max(window.innerHeight, rain.h) : window.innerHeight;
  if (w === rain.w && h === rain.h) return;
  rain.w = w; rain.h = h;
  rain.canvas.width = w;
  rain.canvas.height = h;
  rain.canvas.style.height = `${h}px`;
  const font = w < 600 ? 13 : 15;
  rain.step = font + 3;
  rain.atlas = rainAtlas(font, rain.step);
  rain.rows = Math.ceil(h / rain.step);
  const cols = Math.ceil(w / rain.step);
  rain.drops = Array.from({ length: cols }, (_, c) => ({
    y: -Math.random() * rain.rows, speed: rainSpeed(), alpha: rainColumnAlpha(c * rain.step, w),
  }));
  rainStill();
}

function rainStill() {
  // Scattered faint glyphs: the frame shown before the first reply and under reduced motion.
  const { ctx, step } = rain;
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, rain.w, rain.h);
  rain.drops.forEach((d, c) => {
    ctx.globalAlpha = d.alpha * (0.4 + Math.random() * 0.6);
    for (let r = 0; r < rain.rows; r++) if (Math.random() < 0.35) rainCell(2, c * step, r * step);
  });
  ctx.globalAlpha = 1;
}

function rainFrame(dt) {
  const { ctx, step, w, h } = rain;
  ctx.globalAlpha = 1;
  // Trails fade in fixed steps of RAIN_FADE, 12 a second: smaller steps per frame round to
  // nothing on an 8-bit canvas and leave dim glyphs behind for good.
  rain.fadeDue += dt * 12;
  if (rain.fadeDue >= 1) {
    rain.fadeDue = Math.min(rain.fadeDue - 1, 1);
    ctx.fillStyle = `rgba(0, 0, 0, ${RAIN_FADE})`;
    ctx.fillRect(0, 0, w, h);
  }
  for (let c = 0; c < rain.drops.length; c++) {
    const d = rain.drops[c];
    const prev = Math.floor(d.y);
    d.y += d.speed * dt;
    const row = Math.floor(d.y);
    if (row !== prev && row >= 0) {
      const x = c * step;
      // The old head turns trail green, and the new head is a little brighter.
      if (prev >= 0) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = "#000";
        ctx.fillRect(x, prev * step, step, step);
        ctx.globalAlpha = d.alpha;
        rainCell(0, x, prev * step);
      }
      ctx.globalAlpha = d.alpha; // also for a head entering at the top, with no old head to clear
      rainCell(1, x, row * step);
    }
    if (d.y * step > h && Math.random() < 0.03 * dt * 12) { d.y = -Math.random() * 8; d.speed = rainSpeed(); }
  }
  ctx.globalAlpha = 1;
}

function rainShouldRun() {
  return !!rain && !rain.still && rainWanted && !document.hidden && !$("tab-chat").hidden;
}

function rainTick() {
  rain.timer = 0;
  if (!rainShouldRun()) { rain.last = 0; return; }
  rain.raf = requestAnimationFrame((t) => {
    rain.raf = 0;
    if (!rainShouldRun()) { rain.last = 0; return; }
    const dt = rain.last ? Math.min(0.25, (t - rain.last) / 1000) : 1 / RAIN_FPS;
    rain.last = t;
    rainFrame(dt);
    rain.timer = setTimeout(rainTick, 1000 / RAIN_FPS);
  });
}

// Starts or stops the motion to match the reply state, the tab and the page's visibility.
function rainKick() {
  if (!rain) return;
  if (rainShouldRun()) { if (!rain.timer && !rain.raf) rainTick(); }
  else {
    clearTimeout(rain.timer); cancelAnimationFrame(rain.raf);
    rain.timer = rain.raf = 0; rain.last = 0;
  }
}

function rainAnimate(on) {
  rainWanted = on;
  rainKick();
}

function rainResize() {
  if (!rain || rain.resizing) return;
  rain.resizing = requestAnimationFrame(() => { if (rain) { rain.resizing = 0; rainSize(); } });
}

function startRain() {
  if (rain) return;
  const canvas = document.createElement("canvas");
  canvas.id = "incog-rain";
  canvas.setAttribute("aria-hidden", "true");
  document.body.prepend(canvas);
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches || false;
  const ctx = canvas.getContext("2d", { alpha: false }) || canvas.getContext("2d");
  if (!ctx) { canvas.remove(); return; }
  rain = { canvas, ctx, still, last: 0, raf: 0, timer: 0, resizing: 0, w: 0, h: 0, fadeDue: 0 };
  rainSize();
  window.addEventListener("resize", rainResize);
  document.addEventListener("visibilitychange", rainKick);
  rainKick();
}

function stopRain() {
  if (!rain) return;
  clearTimeout(rain.timer);
  cancelAnimationFrame(rain.raf);
  cancelAnimationFrame(rain.resizing);
  window.removeEventListener("resize", rainResize);
  document.removeEventListener("visibilitychange", rainKick);
  rain.canvas.remove();
  rain = null;
}

function startChat(about = null, { incog = false } = {}) {
  openSeq++; // a conversation still opening doesn't land on top of this new one
  setIncognito(incog && !about);
  personaId = "general";
  styleId = styleDefault;
  stylePicked = false;
  chatId = null;
  pendingTurn = null; // a turn left behind in another conversation isn't this one's
  usePick({});
  chatAbout = about;
  currentAbout = about?.id || null;
  chatTitle = "";
  saveChat();
  clearChat();
  greet();
  showChatHead();
  $("chat-input").placeholder = about ? "Ask about this, or ask for a change"
    : incognito ? "Ask anything. This chat isn't saved." : "Ask anything privately...";
  closeChatsMenu();
  showTab("chat");   // loads the decisions too
  $("chat-input").focus();
}

let openSeq = 0; // the latest open wins, so two quick taps never leave the first one on screen
async function openChat(id) {
  closeChatsMenu();
  const my = ++openSeq;
  let chat;
  try { chat = await api(`/api/chats/${encodeURIComponent(id)}`); } catch (err) {
    if (my !== openSeq) return false;
    // Gone for good: start fresh. Anything else (locked storage, a restart): try again on the next visit.
    const current = id === chatId, gone = err.status === 404;
    if (current && gone) { chatId = null; pendingTurn = null; saveChat(); }
    else if (current) chatRestored = false;
    // The open conversation deleted on another device just starts fresh, with no message.
    if (!err.cutOff && !err.signedOut && !(current && gone)) showToast(`Couldn't open the conversation: ${err.message}`);
    loadDecisions();
    return false;
  }
  if (my !== openSeq) return false;
  const prevChat = incognito ? null : chatId;
  setIncognito(false);
  personaId = typeof chat.persona === "string" ? chat.persona : "general";
  styleId = typeof chat.style === "string" ? chat.style : styleDefault;
  stylePicked = false;
  chatId = chat.id;
  usePick(pickFor(chat.id));
  chatAbout = null;
  currentAbout = chat.about || null;
  chatTitle = chat.title;
  // This page was waiting on a reply here (saved across a reload) that is no longer running.
  const jobs = Array.isArray(chat.background) ? chat.background : [];
  const lostTurn = id === prevChat && !chat.running_turn && pendingTurn?.turn && !jobs.some((j) => j.turn === pendingTurn.turn);
  if (!chat.running_turn) pendingTurn = null;
  saveChat();
  // The same conversation opened again: its queue stays its queue, not "wasn't sent".
  // Only while its reply is still running here (followed again below), so nothing queued goes
  // out ahead of a send of ours that hasn't registered yet.
  const keep = id === prevChat && chat.running_turn ? sendQueue : [];
  const held = holdQueue;
  if (keep.length) sendQueue = [];
  clearChat();
  if (keep.length) { sendQueue = keep; holdQueue = held; paintQueue(); }
  let asked = "";
  for (const m of chat.messages || []) {
    const usage = m.usage ? summarizeUsage({ usage: m.usage, cost_usd: m.cost_usd }) : null;
    if (m.who === "assistant") noteSpeed(m.usage, `${chat.id}:${m.ts}`);
    if (m.who === "user") asked = m.text;
    const later = m.who === "assistant" && (m.trace_n || m.thinking_later) ? {
      steps: m.trace_n || 0, thinking: Boolean(m.thinking_later),
      load: () => api(`/api/chats/${encodeURIComponent(chat.id)}/detail?ts=${encodeURIComponent(m.ts)}`),
    } : null;
    addMessage(m.who, m.text, { ts: m.ts, cls: m.cls || "", approvals: 0, usage, thinking: m.thinking || "",
      trace: m.trace || null, prompt: m.who === "assistant" ? asked : "", scroll: false,
      files: Array.isArray(m.files) ? m.files : null, later, bg: m.who === "assistant" && m.bg ? String(m.bg) : "" });
    if (m.who === "assistant" && m.usage) setContext(m.usage);
  }
  scrollToEnd(); // once, not per message: each scroll forces a layout
  $("chat-input").placeholder = currentAbout ? "Ask about this, or ask for a change" : "Ask anything privately...";
  showChatHead();
  loadDecisions();
  for (const job of jobs) followJob(chat.id, job);
  if (chat.running_turn) resumeTurn(chat.id, chat.running_turn, asked);
  else if (lostTurn && (chat.messages || []).at(-1)?.who === "user") {
    // A restart ended it before it answered: the question is saved, so offer to send it again.
    addMessage("assistant", "No reply came back for that message. Tap Retry to send it again.", { cls: "error", prompt: asked });
  }
  return true;
}
// A reply still being written when the conversation was reopened: show its steps live,
// then reload the conversation once it's done, so the reply appears without a refresh.
let resumeSeq = 0;
function resumeTurn(id, turn, prompt = "") {
  const gen = chatGen;
  const mySeq = ++resumeSeq;
  pendingTurn = { turn, prompt };
  saveChat();
  const pendingMsg = el("div", null, "msg assistant pending");
  const steps = stepsBlock([], { live: true });
  const draft = draftBox();
  pendingMsg.append(steps.node, draft.node, stopButton(turn));
  $("messages").append(pendingMsg);
  scrollToEnd();
  setThinking(true);
  (async () => {
    let have = [], live = null, misses = 0;
    // Up to about 15 minutes of looking. Offline or hidden, it waits without counting;
    // cut off, it tries again.
    for (let i = 0; i < 600; i++) {
      await pause(1500);
      if (gen !== chatGen) return steps.stop();
      if (!pageVisible() || !navigator.onLine) { i--; continue; }
      try {
        const r = await liveSteps(turn, have);
        live = r.live;
        misses = 0;
        if (r.list.length > have.length) { have = r.list; steps.add(have); }
        steps.status(live.status, live.now);
        draft.show(live.draft);
      } catch (err) {
        // Stopped for good (the stopped page), or a real error: stop following.
        if (!err.cutOff || ++misses > 120 || $("app").hidden) break;
        continue;
      }
      if (!live.running) break;
    }
    steps.stop();
    if (gen !== chatGen) { dropTurn(turn); return; }
    pendingMsg.remove();
    // A newer Discreto says which conversation the turn was in, and null when it never had it.
    const target = live?.chat || id;
    const lost = live && !live.running && "chat" in live && !live.chat;
    if (target) {
      if (!chatId) { chatId = target; rememberPick(chatId); saveChat(); }
      // Reloading the conversation clears it, queue included. Messages queued for it still go,
      // once it's back, unless another conversation was opened meanwhile.
      // Taken out of the queue first, so the reload (which hands a leftover queue back to the
      // box as unsent) leaves them alone and they go once, from here.
      const waiting = sendQueue;
      sendQueue = [];
      paintQueue();
      const opened = await openChat(target);
      if (waiting.length) {
        // Back in the queue when this conversation is still the one open (reloaded, or the
        // reload failed and it stays); handed back to the box only if another was opened.
        if ((chatGen === gen + 1 || chatGen === gen) && chatId === target) { sendQueue = waiting.concat(sendQueue); paintQueue(); }
        else unsentToBox(waiting);
      }
      // Still running after all this time: reopening it started a new follow of the same turn,
      // which owns the busy state and the queue from here.
      if (resumeSeq !== mySeq) return;
      // Only this turn's own conversation: another one opened meanwhile has its own state.
      if ((opened && chatGen === gen + 1 && chatId === target) || (!opened && chatGen === gen)) setThinking(false);
      if (!opened) {
        // Couldn't reload it (no signal again): keep the turn, so the next visit tries again.
        if (gen === chatGen) addMessage("assistant", "Couldn't load the reply yet. Reopen this conversation in a moment.", { cls: "error" });
        return;
      }
    } else setThinking(false);
    dropTurn(turn);
    if (lost) addMessage("assistant", "No reply came back for that message. Tap Retry to send it again.", { cls: "error", prompt });
    else if (!target) addMessage("assistant", "Couldn't get the reply yet. It will be in your conversations once Discreto finishes.", { cls: "error" });
  })();
}
function closeChatsMenu() {
  keepFocus($("chats-menu"), $("chat-list"));
  $("chats-menu").hidden = true;
  $("chat-list").setAttribute("aria-expanded", "false");
}

async function openChatsMenu() {
  const menu = $("chats-menu");
  menu.hidden = false;
  $("chat-list").setAttribute("aria-expanded", "true");
  menu.replaceChildren(el("div", "Loading...", "m-head"));
  placeChatsMenu();
  try {
    chatList = await api("/api/chats");
    chatsMore = chatList.length >= CHATS_PAGE;
  } catch (err) {
    menu.replaceChildren(el("div", err.message, "m-head"));
    return;
  }
  renderChatsMenu();
  focusMenu(menu);
}

function placeChatsMenu() { placeMenu($("chats-menu"), $("chat-list")); }
// Opens a menu above or below its button, wherever there's more room, and no taller than that
// room, so its top is never cut off (it scrolls instead).
function placeMenu(menu, trigger) {
  const r = trigger.getBoundingClientRect();
  const vh = window.visualViewport?.height ?? window.innerHeight;
  const above = r.top - 20, below = vh - r.bottom - 20;
  const up = above > below;
  menu.classList.toggle("up", up);
  menu.style.maxHeight = `${Math.max(160, Math.min(up ? above : below, vh * 0.7))}px`;
  // Sideways too: on a phone the menu spans the screen 12px from each side; wider, it moves
  // back on screen if it would run off either edge.
  const vw = document.documentElement.clientWidth;
  const host = menu.offsetParent || menu.parentElement;
  menu.style.width = ""; menu.style.left = ""; menu.style.right = "";
  if (!host) return;
  if (vw <= 560) {
    menu.style.width = `${vw - 24}px`;
    menu.style.left = `${12 - host.getBoundingClientRect().left}px`;
    menu.style.right = "auto";
    return;
  }
  const box = menu.getBoundingClientRect();
  const shift = box.left < 12 ? 12 - box.left : box.right > vw - 12 ? (vw - 12) - box.right : 0;
  if (shift) {
    menu.style.left = `${box.left + shift - host.getBoundingClientRect().left}px`;
    menu.style.right = "auto";
  }
}

// An eye with a line through it.
const INCOG_ICON = ["M3 3l18 18", "M10.6 10.6a2 2 0 0 0 2.8 2.8",
  "M9.4 5.2A9.8 9.8 0 0 1 12 5c5 0 9 5 9 7a10.6 10.6 0 0 1-2.6 3.6",
  "M6.4 6.4C4.3 7.8 3 10 3 12c0 2 4 7 9 7a9.6 9.6 0 0 0 4.2-1"];

// The server lists conversations 50 at a time; older ones come on request.
const CHATS_PAGE = 50;
let chatsMore = false;
async function olderChats(row) {
  if (row.dataset.busy) return;
  row.dataset.busy = "1";
  row.querySelector(".m-text").textContent = "Loading...";
  const last = chatList[chatList.length - 1];
  const shown = chatList.length;
  try {
    const more = await api(`/api/chats?before=${encodeURIComponent(last.updated)}`);
    const have = new Set(chatList.map((c) => c.id));
    chatList = chatList.concat(more.filter((c) => !have.has(c.id)));
    chatsMore = more.length >= CHATS_PAGE;
  } catch (err) {
    showToast(`Couldn't load older conversations: ${err.message}`);
  }
  renderChatsMenu();
  // The redraw took away the row that had focus: put it on the first older conversation.
  const rows = $("chats-menu").querySelectorAll(".c-row .m-row");
  (rows[shown] || $("chats-menu").querySelector(".c-more") || rows[rows.length - 1])?.focus();
}

function renderChatsMenu() {
  const menu = $("chats-menu");
  menu.replaceChildren(el("div", "Your conversations", "m-head"));
  menu.append(menuRow([icon(["M12 5v14", "M5 12h14"]), el("span", "New chat", "m-text")], { onPick: () => startChat() }));
  menu.append(menuRow([icon(INCOG_ICON), el("span", "New incognito chat", "m-text")],
    { selected: incognito, onPick: () => startChat(null, { incog: true }) }));

  if ($("messages").querySelector(".msg")) {
    menu.append(menuRow([icon(COPY_ICON), el("span", "Copy this conversation", "m-text")],
      { onPick: () => { closeChatsMenu(); copyChat(); } }));
  }
  if (!chatList.length) menu.append(el("div", "No saved conversations yet.", "m-empty"));
  for (const c of chatList) {
    const row = el("div", null, "c-row");
    const text = el("span", null, "m-text");
    text.append(el("span", c.title, "m-name"));
    text.append(el("span", `${c.about ? "About a decision · " : ""}${since(c.updated)}`, "m-meta"));
    const pick = menuRow([text], { selected: c.id === chatId, onPick: () => openChat(c.id) });
    const del = button("", (e) => { e.stopPropagation(); askDelete(c, del); }, "icon-btn c-del");
    del.title = "Delete this conversation";
    del.setAttribute("aria-label", `Delete ${c.title}`);
    del.append(icon(["M5 7h14", "M10 11v6", "M14 11v6", "M7 7l1 12h8l1-12", "M9 7V4h6v3"]));
    row.append(pick, del);
    menu.append(row);
  }
  if (chatsMore && chatList.length) {
    const more = menuRow([el("span", "Show older conversations", "m-text")], { onPick: () => olderChats(more) });
    more.classList.add("c-more");
    menu.append(more);
  }
  placeChatsMenu();
}

// Two clicks to delete: the first turns the bin into a Delete button.
async function askDelete(c, del) {
  if (!del.classList.contains("armed")) {
    del.classList.add("armed");
    del.dataset.armedAt = String(Date.now());
    del.replaceChildren(el("span", "Delete"));
    setTimeout(() => { if (del.isConnected) renderChatsMenu(); }, 4000);
    return;
  }
  // A fast double tap is one tap, not a confirmation: deleting can't be undone.
  if (Date.now() - Number(del.dataset.armedAt || 0) < 800 || del.disabled) return;
  del.disabled = true;
  try { await api(`/api/chats/${encodeURIComponent(c.id)}`, { method: "DELETE" }); } catch (err) {
    showToast(`Not deleted: ${err.message}`);
    renderChatsMenu();
    return;
  }
  chatList = chatList.filter((x) => x.id !== c.id);
  if (c.id === chatId) startChat();
  renderChatsMenu();
}

$("chat-list").addEventListener("click", (e) => {
  e.stopPropagation();
  $("chats-menu").hidden ? openChatsMenu() : closeChatsMenu();
});
$("chats-menu").addEventListener("click", (e) => e.stopPropagation());
menuKeys($("chats-menu"), $("chat-list"), closeChatsMenu);
document.addEventListener("click", () => { if (!$("chats-menu").hidden) closeChatsMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("chats-menu").hidden) closeChatsMenu(); });
$("persona-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  $("persona-menu").hidden ? openPersonaMenu() : closePersonaMenu();
});
$("persona-menu").addEventListener("click", (e) => e.stopPropagation());
menuKeys($("persona-menu"), $("persona-btn"), closePersonaMenu);
document.addEventListener("click", () => { if (!$("persona-menu").hidden) closePersonaMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("persona-menu").hidden) closePersonaMenu(); });

// Decisions: what waits on you, asked in the chat with an option button each.
// Picking an option runs the steps Discreto froze for it, which is your
// approval, and sets the other options' steps aside.
let decSeq = 0; // several loads can overlap: only the latest reply paints, so a pick never reappears
let decSig = "", choosing = 0;
async function loadDecisions(force = false) {
  const seq = ++decSeq;
  let items = [];
  try { items = await api("/api/plan"); } catch { return; }
  if (seq !== decSeq) return;
  let open = items.filter((i) => i.owner === "you" && i.status !== "done" && i.options?.length);
  const box = $("decisions");
  // Nothing changed (the usual case after a chat turn), or a pick is running in a card here:
  // keep the cards as they are, so a half-made second tap or a pick's result isn't wiped.
  const sig = JSON.stringify([currentAbout, items.map((i) => [i.id, i.status, i.chosen?.label, i.text, i.note,
    (i.options || []).map((o) => o.label), i.steps?.waiting?.length || 0])]);
  if (!force && (choosing || (sig === decSig && box.childElementCount))) return;
  decSig = sig;
  box.replaceChildren();
  // A conversation about one decision shows just that one, so its buttons sit next to the answer.
  if (currentAbout) {
    const it = items.find((i) => i.id === currentAbout);
    open = open.filter((i) => i.id === currentAbout);
    box.hidden = !open.length;
    if (!open.length) {
      if (!it) return;
      box.hidden = false;
      if (it.options?.length) {
        box.append(el("div", it.chosen ? `Decided: ${it.chosen.label}.` : "This decision is closed.", "dec-head"));
        return;
      }
      // A plan item with nothing to pick: say what the conversation is about, and whether it's done.
      box.append(el("div", it.status === "done" ? "This conversation is about (done)" : "This conversation is about", "dec-head"));
      const card = el("div", null, "decision");
      card.append(el("div", it.text, "dec-q"));
      if (it.note) card.append(el("div", it.note, "dec-note"));
      const n = it.steps?.waiting?.length || 0;
      if (n) card.append(button(`${plural(n, "step")} waiting in Approvals`, () => showTab("approvals"), "link"));
      box.append(card);
      return;
    }
    box.append(el("div", "This conversation is about", "dec-head"));
    box.append(decisionCard(open[0], { asking: true }));
    return;
  }
  box.hidden = !open.length;
  if (!open.length) return;
  box.append(el("div", open.length === 1 ? "1 decision waits on you" : `${open.length} decisions wait on you`, "dec-head"));
  for (const it of open) box.append(decisionCard(it));
}

function decisionCard(it, { asking = false } = {}) {
  const card = el("div", null, "decision");
  const top = el("div", null, "dec-top");
  top.append(el("div", it.text, "dec-q"));
  if (!asking) {
    const ask = button("", () => startChat({ id: it.id, text: it.text }), "dec-ask");
    ask.append(icon(["M4 5h16v11H9l-5 4z"]), el("span", "Ask about this"));
    ask.title = "Ask Discreto about this decision, or ask for a change";
    top.append(ask);
  }
  card.append(top);
  if (it.note) card.append(el("div", it.note, "dec-note"));
  if (it.chosen?.note) card.append(el("div", `Last time: ${it.chosen.label}, ${it.chosen.note}.`, "dec-note bad"));
  const opts = el("div", null, "dec-opts");
  it.options.forEach((o, n) => {
    const row = el("div", null, "dec-opt");
    // An option with steps changes Gmail, so it takes a second tap.
    const b = o.steps?.length
      ? armTwoTaps(button(o.label, () => {}, "dec-btn"), `Tap again: ${o.label}`, () => choose(it, n, card))
      : button(o.label, () => choose(it, n, card), "dec-btn");
    if (o.unavailable) { b.disabled = true; b.dataset.unavailable = "1"; b.title = "This option's steps are gone. Ask Discreto to propose it again."; }
    row.append(b);
    const what = el("div", null, "dec-what");
    if (o.detail) what.append(el("div", o.detail));
    for (const st of o.steps || []) {
      what.append(el("div", st.reason));
      if (st.gmail_search) what.append(gmailLink(st.gmail_search, it.gmail_account, "See this mail in Gmail"));
    }
    if (!o.steps?.length && !o.detail) what.append(el("div", o.done === false ? "Asks again later." : "Changes nothing in Gmail."));
    row.append(what);
    opts.append(row);
  });
  card.append(opts);
  return card;
}

async function choose(it, n, card) {
  choosing++;
  try { return await chooseNow(it, n, card); } finally { choosing--; }
}
async function chooseNow(it, n, card) {
  card.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  const status = el("div", `Running: ${it.options[n].label}...`, "dec-status");
  card.append(status);
  try {
    const out = await api(`/api/plan/${encodeURIComponent(it.id)}/choose`, { method: "POST", body: pickBody(it, n) });
    const words = (out.results || []).map((r) => r.result?.error ? `Failed: ${r.result.error}` : resultWords(r.tool, r.result)).filter(Boolean);
    const msg = `You chose **${out.chosen}** for "${it.text}".${words.length ? " " + words.join(" ") : ""}${out.status === "failed" ? " A step failed, so the rest didn't run." : ""}`;
    // In a conversation the result is saved with it; on the home screen it shows as a toast,
    // since a note there would turn the screen into a conversation that isn't saved.
    if (chatId) {
      addMessage("assistant", msg, { cls: out.status === "failed" ? "error" : "note" });
      api(`/api/chats/${encodeURIComponent(chatId)}/note`, { method: "POST", body: { text: msg } }).catch(() => {});
    } else showToast(msg.replaceAll("**", ""));
    refreshBadges();
  } catch (err) {
    // The decision changed after it was shown: show it as it is now, and run nothing.
    if (err.status === 409) {
      await loadDecisions(true);
      const box = $("decisions");
      box.hidden = false;
      box.prepend(el("div", "This changed since you saw it. Look again before you pick.", "dec-status bad"));
      return;
    }
    status.textContent = err.message;
    status.classList.add("bad");
    card.querySelectorAll("button").forEach((b) => { b.disabled = b.dataset.unavailable === "1"; });
    return;
  }
  loadDecisions(true);
}

function autoGrow() {
  const t = $("chat-input");
  t.style.height = "auto";
  t.style.height = `${Math.min(t.scrollHeight, 240)}px`;
}

let sendWaiting = false;
$("chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (attachReading) {
    if (sendWaiting) return;
    sendWaiting = true;
    try { await attachIdle; } finally { sendWaiting = false; }
  }
  const input = $("chat-input");
  const message = input.value.trim();
  if (!message && !attachments.length) return;
  input.value = "";
  autoGrow();
  const files = takeAttachments();
  // Voice open and muted, in this chat: what you type is answered out loud.
  if (voice && !$("voice-panel").hidden && voiceChatMode() && voice.muted && message && !files.length && message.length <= 1000) {
    if (voice.say(message)) return;
  }
  if (turnBusy) {
    if (canAlongside()) { sendChat(message, files, { alongside: true }); return; }
    queueMessage(message, files);
    return;
  }
  holdQueue = false;
  if (sendQueue.length) { queueMessage(message, files); sendNext(); return; } // held ones go first
  sendChat(message, files);
});

// Voice (voice.js): hold to talk, the reply spoken as it streams, and cutting in by pressing
// or by talking. The reply comes from a fast model with no access to mail yet. Nothing is
// saved; the last few spoken turns live in this page until the voice panel closes.
const VOICE_BARGE_KEY = "discreto.voiceBarge";
const VOICE_MODELS_KEY = "discreto.voiceModels";
const VOICE_CONVO_KEY = "discreto.voiceConversation";
// Labs: live cards in voice (web/genui.js). Off unless turned on in Settings, on this device.
const VOICE_CARDS_KEY = "discreto.voiceCards";
const voiceCardsOn = () => localStorage.getItem(VOICE_CARDS_KEY) === "1";
let voiceCardView = null;
// Talking to this chat: a reply's live card goes in the chat, under that reply.
let chatCardView = null;
function chatCards() {
  if (!chatCardView) {
    const msg = [...$("messages").querySelectorAll(".msg.assistant:not(.pending)")].at(-1);
    if (!msg) return voiceCards();
    const box = el("div", null, "voice-cards in-chat");
    box.hidden = true;
    // The card goes first, above the reply's words.
    if (msg.mdNode?.parentNode === msg) msg.insertBefore(box, msg.mdNode); else msg.append(box);
    chatCardView = createCards(box, { onAction: (words) => voice?.say(words) });
  }
  return chatCardView;
}
function voiceCards() {
  voiceCardView ||= createCards($("voice-cards"), { onAction: (words) => voice?.say(words) });
  return voiceCardView;
}
const VOICE_CHAT_KEY = "discreto.voiceUseChat";
const VOICE_RATE_KEY = "discreto.voiceRate";
const DEVICE_TTS = "device";   // speak with a voice on this device; Discreto sends words only
const IS_IPHONE = /iPhone|iPad/.test(navigator.userAgent);
let voice = null;
let voiceOptions = null;   // { default, options } from Discreto, read once per page

// The models picked in the voice panel ({ stt, chat, tts, voice }); none means Discreto's own.
function voicePicks() {
  try { return JSON.parse(localStorage.getItem(VOICE_MODELS_KEY) || "null"); } catch { return null; }
}

// What goes to Discreto: an iPhone voice's name stays on the phone.
function voiceServerPicks() {
  const p = voicePicks();
  return p?.tts === DEVICE_TTS ? { ...p, voice: DEVICE_TTS } : p;
}

// The device voice to speak with, or null for Discreto's own voices.
function voiceDevicePick() {
  const p = voicePicks();
  if (p?.tts !== DEVICE_TTS || !globalThis.speechSynthesis) return null;
  return { name: p.voice, rate: Number(localStorage.getItem(VOICE_RATE_KEY)) || 1 };
}

// Voices on this device in the page's language, the better (Premium, Enhanced) ones first.
// Only voices that run on the device itself: Chrome's "Google" voices send the words to
// Google's servers, so they are left out.
function deviceVoices() {
  const synth = globalThis.speechSynthesis;
  if (!synth) return [];
  const lang = (navigator.language || "en").slice(0, 2).toLowerCase();
  const rank = (v) => (/premium/i.test(v.name) ? 0 : /enhanced/i.test(v.name) ? 1 : 2);
  return synth.getVoices().filter((v) => v.localService === true && v.lang?.toLowerCase().startsWith(lang))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

function paintVoiceRate() {
  const device = $("voice-tts").value.startsWith(`${DEVICE_TTS}|`);
  $("voice-rate-row").hidden = !device;
  const r = Number(localStorage.getItem(VOICE_RATE_KEY)) || 1;
  $("voice-rate").value = String(r);
  $("voice-rate-v").textContent = `${r.toFixed(1)}x`;
}

function voiceOptionLabel(o) { return o.note ? `${o.label || o.id} (${o.note})` : (o.label || o.id); }

async function loadVoiceModels() {
  if (!voiceOptions) {
    try { voiceOptions = await api("/api/voice/options"); } catch { return; }
  }
  const { options = {}, default: def = {} } = voiceOptions;
  const pick = { ...def, ...(voicePicks() || {}) };
  const fill = (sel, items, current) => {
    sel.replaceChildren(...items.map(([value, label]) => {
      const o = document.createElement("option");
      o.value = value; o.textContent = label; o.selected = value === current;
      return o;
    }));
  };
  fill($("voice-stt"), (options.stt || []).map((o) => [o.id, voiceOptionLabel(o)]), pick.stt);
  fill($("voice-chat"), (options.chat || []).map((o) => [o.id, voiceOptionLabel(o)]), pick.chat);
  const voices = [];
  for (const o of options.tts || []) for (const v of o.voices || []) voices.push([`${o.id}|${v}`, `${o.label || o.id}: ${v.replace(/_/g, " ")}${v === (o.voices || [])[0] && o.note ? ` (${o.note})` : ""}`]);
  const here = IS_IPHONE ? "iPhone" : "This device";
  for (const v of deviceVoices()) voices.push([`${DEVICE_TTS}|${v.name}`, `${here}: ${v.name}`]);
  fill($("voice-tts"), voices, `${pick.tts}|${pick.voice}`);
  paintVoiceRate();
}
// Safari lists its voices a moment after the page loads.
globalThis.speechSynthesis?.addEventListener?.("voiceschanged", () => { if (voiceOptions) loadVoiceModels(); });

function saveVoicePicks() {
  const value = $("voice-tts").value;
  const cut = value.indexOf("|");
  const tts = value.slice(0, cut), v = value.slice(cut + 1);
  const pick = { stt: $("voice-stt").value, chat: $("voice-chat").value, tts, voice: v };
  localStorage.setItem(VOICE_MODELS_KEY, JSON.stringify(pick));
  paintVoiceRate();
}

async function voiceSend(body, signal, path = "/api/voice/turn") {
  const bytes = enc.encode(JSON.stringify(body));
  const used = await ensureSession();
  let res = await signedFetch(used, path, "POST", bytes, signal);
  if (res.status === 401 && (await detailOf(res)) === "session expired") {
    if (session === used) session = null;
    res = await signedFetch(await ensureSession(), path, "POST", bytes, signal);
  }
  if (res.status === 401) throw new Error("Discreto didn't accept this sign-in. Reload the page and try again.");
  if ([502, 503, 504].includes(res.status)) {
    // Discreto's own refusal says why (pausing for an update, stopping): the banner says the same.
    let said = "";
    try { said = String((await res.clone().json()).detail || ""); } catch {}
    const words = await outageBanner(said);
    if (!words) throw new Error(plainDetail(said));
    watchRestart(words);
    throw cutOff();
  }
  if (res.status === 404) throw new Error("Discreto's server is older than this page. Start it again to update it.");
  if (res.ok) gate.used();
  return res;
}

// Be the chat: the words go into the open chat as a message, through its own model (with mail
// and memory), and the reply is spoken. A reply still on its way there comes first.
async function voiceAskChat(text) {
  if (turnBusy && canAlongside()) return sendChat(text, [], { spoken: true, alongside: true });
  if (turnBusy) {
    // Said over a reply still on its way: kept, and sent into the chat after it.
    queueMessage(text, [], { spoken: true });
    showToast("A chat reply is still on its way. I'll send what you said after it, in the chat.");
    return null;
  }
  return sendChat(text, [], { spoken: true });
}

function voiceChatMode() { return $("voice-chatmode").checked; }

function paintVoiceModes() {
  const chat = voiceChatMode();
  $("voice-panel").classList.toggle("chatmode", chat);
  $("voice-chat-pick").hidden = chat;   // the chat's own model answers
  $("voice-tochat").hidden = chat || !(voice?.log.length);
  $("voice-note").textContent = chat
    ? "Your words go to this chat, which can read your mail. Replies are read aloud. Tap to cut in."
    : "Hold to talk, or tap and talk. Press again to cut in. This voice can't read your mail, and nothing is saved.";
}

function voiceWords(state) {
  const barge = $("voice-barge").checked;
  const listen = $("voice-convo").checked ? "Listening... pause to send." : "Listening...";
  return { off: "Opening the microphone...", ready: $("voice-convo").checked ? "Tap to talk" : "Hold to talk", listening: listen, sending: "Thinking...",
    speaking: barge ? "Speaking. Press or talk to cut in." : "Speaking. Press to cut in." }[state] || "";
}

// Mute: the microphone is off, replies are still spoken (what you type here is answered aloud).
function paintMute(on = Boolean(voice?.muted)) {
  const b = $("voice-mute");
  b.classList.toggle("on", on);
  b.setAttribute("aria-pressed", on ? "true" : "false");
  b.querySelector(".voice-mute-t").textContent = on ? "Muted" : "Mute";
  b.title = on ? "Your microphone is off. Tap to turn it on." : "Turn your microphone off; replies still play";
  $("voice-panel").classList.toggle("muted", on);
}
$("voice-mute").addEventListener("click", () => { if (voice) voice.setMuted(!voice.muted); });

function voiceState(state) {
  $("voice-panel").dataset.state = state;
  if (state === "sending" || state === "listening") chatCardView = null;   // the next reply gets its own card
  paintAvatarMood();
  bubbleView?.wake();
  $("voice-stop").hidden = !(state === "speaking" || state === "sending" || state === "listening");
  const muted = Boolean(early(() => voice?.muted, false));
  $("voice-status").textContent = muted && state !== "speaking" && state !== "sending" && state !== "off"
    ? "Muted. Replies still play; type to talk." : voiceWords(state);
  $("voice-talk").setAttribute("aria-label", state === "listening" ? "Send" : state === "speaking" ? "Interrupt and talk" : voiceWords("ready"));
}

async function openVoice() {
  if (!voice) {
    voice = createVoice({
      send: voiceSend,
      onState: voiceState,
      onHeard: (text) => { $("voice-heard").textContent = text ? `You: ${text}` : ""; $("voice-said").textContent = ""; $("voice-timing").textContent = ""; },
      onSay: (text) => { const p = $("voice-said"); p.textContent = p.textContent ? `${p.textContent} ${text}` : text; },
      onDone: (text, timing, models) => {
        $("voice-said").textContent = text;
        $("voice-timing").textContent = timingLine(timing, models);
        paintVoiceModes();
      },
      onFirstSound: (ms) => { $("voice-timing").textContent = timingLine({ first_sound_ms: ms }); },
      picks: voiceServerPicks,
      deviceVoice: voiceDevicePick,
      onError: (msg) => showToast(msg),
      bargeIn: () => $("voice-barge").checked,
      conversation: () => $("voice-convo").checked,
      useChat: voiceChatMode,
      hear: (body, signal) => api("/api/voice/hear", { method: "POST", body, signal }),
      askChat: voiceAskChat,
      speak: (body, signal) => voiceSend(body, signal, "/api/voice/say"),
      onIdle: () => showToast("I stopped listening. Tap the mic to go on."),
      cards: voiceCardsOn,
      onUi: (part) => { const near = nearEnd(); (voiceChatMode() ? chatCards() : voiceCards()).apply(part); if (near && voiceChatMode()) scrollToEnd(); },
      onMuted: paintMute,
      onLater: (asking) => {
        showToast("Still working on that. I'll read the answer out when it's ready.");
        asking.then((reply) => { if (reply) announceJob(reply, 0); }).catch(() => {});
      },
    });
  }
  $("voice-panel").hidden = false;
  $("voice-btn").classList.add("on");
  voiceAvatarOpen();
  voiceState("off");
  paintVoiceModes();
  try {
    // The audio starts first, while this is still the tap itself: iPhone Safari only lets a
    // page's sound and the first device-voice utterance start from a tap, and a session can
    // take a few seconds to open.
    const opening = voice.open();
    opening.catch(() => {});   // handled below; this only stops a failure while the session opens counting as unhandled
    await ensureSession();
    await opening;
    if ($("voice-convo").checked) voice.listen();   // a conversation starts listening right away
  } catch (err) {
    if (err.closed) return;   // closed again before the microphone opened
    showToast(err.signedOut ? "Sign in first to talk to Discreto." : err.message);
    closeVoice();
  }
}

function closeVoice() {
  voice?.close();
  paintMute(false);
  voiceGrowWatch?.disconnect();
  chatCardView = null;
  voice?.clearHistory();
  $("voice-panel").hidden = true;
  $("voice-btn").classList.remove("on");
  $("voice-heard").textContent = "";
  $("voice-said").textContent = "";
  $("voice-timing").textContent = "";
  voiceCardView?.clear();
}

// Send to chat: the spoken conversation goes into the chat box, for you to send or change.
function voiceToChat() {
  const text = transcript(voice?.log);
  if (!text) return;
  const box = $("chat-input");
  box.value = box.value.trim() ? `${box.value.trim()}\n\n${text}` : text;
  autoGrow(box);
  voice.clearHistory();
  paintVoiceModes();
  closeVoice();
  box.focus();
}

$("voice-convo").checked = localStorage.getItem(VOICE_CONVO_KEY) !== "0";
$("voice-convo").addEventListener("change", (e) => {
  localStorage.setItem(VOICE_CONVO_KEY, e.target.checked ? "1" : "0");
  if (voice) { voiceState(voice.state); if (e.target.checked) voice.listen(); }
});
$("voice-chatmode").checked = localStorage.getItem(VOICE_CHAT_KEY) !== "0";
$("voice-chatmode").addEventListener("change", (e) => {
  localStorage.setItem(VOICE_CHAT_KEY, e.target.checked ? "1" : "0");
  paintVoiceModes();
});
$("voice-tochat").addEventListener("click", voiceToChat);
// Stop: cuts the spoken reply off at once and doesn't listen again until you tap the mic. In
// Use this chat, a reply still being written lands in the chat as text, unspoken.
$("voice-stop").addEventListener("click", () => voice?.interrupt());

$("voice-barge").checked = localStorage.getItem(VOICE_BARGE_KEY) !== "0";
$("voice-barge").addEventListener("change", (e) => {
  localStorage.setItem(VOICE_BARGE_KEY, e.target.checked ? "1" : "0");
  if (voice) voiceState(voice.state);
});
$("voice-btn").addEventListener("click", () => { if ($("voice-panel").hidden) openVoice(); else closeVoice(); });
$("voice-close").addEventListener("click", closeVoice);
$("voice-models-btn").addEventListener("click", async () => {
  const box = $("voice-models");
  box.hidden = !box.hidden;
  $("voice-models-btn").setAttribute("aria-expanded", String(!box.hidden));
  if (!box.hidden) await loadVoiceModels();
});
for (const id of ["voice-stt", "voice-chat", "voice-tts"]) $(id).addEventListener("change", saveVoicePicks);
$("voice-models-reset").addEventListener("click", () => {
  localStorage.removeItem(VOICE_MODELS_KEY); localStorage.removeItem(VOICE_RATE_KEY); loadVoiceModels();
});
$("voice-rate").addEventListener("input", () => {
  localStorage.setItem(VOICE_RATE_KEY, $("voice-rate").value);
  paintVoiceRate();
});
{
  const talk = $("voice-talk");
  talk.addEventListener("pointerdown", (e) => {
    if (e.button > 0) return;
    e.preventDefault();
    try { talk.setPointerCapture(e.pointerId); } catch { /* not supported */ }
    voice?.press();
  });
  for (const ev of ["pointerup", "pointercancel"]) talk.addEventListener(ev, () => voice?.release());
  talk.addEventListener("contextmenu", (e) => e.preventDefault());
  talk.addEventListener("keydown", (e) => {
    if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); voice?.press(); }
  });
  talk.addEventListener("keyup", (e) => { if (e.key === " " || e.key === "Enter") voice?.release(); });
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("voice-panel").hidden) closeVoice(); });
// The microphone is never left open behind your back.
document.addEventListener("visibilitychange", () => { if (document.hidden && !$("voice-panel").hidden) closeVoice(); });

// The avatar: at the top of the chat when it's on in Settings. Tap it to talk.
function voiceLevels() {
  const v = early(() => voice, null);
  if (!v?.taps && !v?.deviceSpeaking) return null;
  const now = performance.now();
  if (now - meterAt > 8) { meterAt = now; voiceMeter.update(now); }
  return voiceMeter.levels;
}

function avatarMood() {
  const vs = early(() => voice?.state, "off");
  if (vs === "listening") return "listening";
  if (vs === "speaking") return "speaking";
  if (vs === "sending" || early(() => turnBusy, false)) return "thinking";
  return "idle";
}

function paintAvatarMood() { const m = avatarMood(); avatarView?.setState(m); early(() => voiceAvatarView, null)?.setState(m); }

// The avatar in the voice bar: large while the chat has little in it, so it's what you look at
// while you talk; it shrinks once the conversation fills the chat. A tap switches the size.
let voiceAvatarView = null, voiceBig = false, voiceBigPinned = false, voiceGrowWatch = null;
function paintVoiceAvatar() {
  const on = avatarLook.on;
  $("voice-avatar").hidden = !on;
  if (on && !voiceAvatarView) voiceAvatarView = createAvatar($("voice-avatar-canvas"), { look: effectiveLook(avatarLook, early(() => styleId, "chief")), getLevels: voiceLevels });
  if (!on && voiceAvatarView) { voiceAvatarView.destroy(); voiceAvatarView = null; }
  voiceAvatarView?.setLook(effectiveLook(avatarLook, early(() => styleId, "chief")));
  $("voice-panel").classList.toggle("big", on && voiceBig);
  voiceAvatarView?.redraw();
}
function voiceAvatarOpen() {
  voiceBigPinned = false;
  voiceBig = $("messages").children.length < 2;
  paintVoiceAvatar();
  voiceGrowWatch?.disconnect();
  voiceGrowWatch = new MutationObserver(() => {
    if (voiceBig && !voiceBigPinned && $("messages").children.length >= 2) { voiceBig = false; paintVoiceAvatar(); }
  });
  voiceGrowWatch.observe($("messages"), { childList: true });
}
$("voice-avatar").addEventListener("click", () => { voiceBig = !voiceBig; voiceBigPinned = true; paintVoiceAvatar(); });
$("voice-more").addEventListener("click", () => {
  const box = $("voice-options");
  box.hidden = !box.hidden;
  $("voice-more").setAttribute("aria-expanded", String(!box.hidden));
});

function paintAvatar() {
  const dock = $("avatar-dock");
  dock.hidden = !avatarLook.on;
  if (avatarLook.on && !avatarView) avatarView = createAvatar($("avatar-canvas"), { look: effectiveLook(avatarLook, early(() => styleId, "chief")), getLevels: voiceLevels });
  if (!avatarLook.on && avatarView) { avatarView.destroy(); avatarView = null; }
  avatarView?.setLook(effectiveLook(avatarLook, early(() => styleId, "chief")));
  if (early(() => voiceAvatarView, null) || !$("voice-panel").hidden) paintVoiceAvatar();
  paintAvatarMood();
  $("voice-panel").classList.toggle("viz-on", avatarLook.bubble);
  $("voice-bubble-canvas").hidden = !avatarLook.bubble;
  if (avatarLook.bubble && !bubbleView) {
    bubbleView = createBubble($("voice-bubble-canvas"), {
      meter: { update: () => { meterAt = performance.now(); return voiceMeter.update(meterAt); } },
      getState: () => early(() => voice?.state, "off"),
      getHue: () => effectiveLook(avatarLook, early(() => styleId, "chief")).hue,
    });
  }
  if (!avatarLook.bubble && bubbleView) { bubbleView.destroy(); bubbleView = null; }
}

// The glowing chat box (Settings > Chat box), on this device only.
const GLOW_KEY = "discreto.glowBox";
const glowWanted = () => localStorage.getItem(GLOW_KEY) === "1";
let glowView = null;
function paintGlow() {
  const on = glowWanted();
  document.body.classList.toggle("glow-box", on);
  const hue = effectiveLook(avatarLook, early(() => styleId, "chief")).hue;
  document.body.style.setProperty("--glow-h", String(hue));
  $("glow-canvas").hidden = !on;
  if (on && !glowView) {
    glowView = createGlow($("glow-canvas"), {
      getLevels: voiceLevels,
      getHue: () => effectiveLook(avatarLook, early(() => styleId, "chief")).hue,
      isBusy: () => early(() => turnBusy, false) || ["listening", "speaking", "sending"].includes(early(() => voice?.state, "off")),
      onLevel: (k) => document.body.style.setProperty("--glow-k", k.toFixed(2)),
    });
  }
  if (!on && glowView) { glowView.destroy(); glowView = null; document.body.style.removeProperty("--glow-k"); }
}
paintGlow();

function setAvatar(change) {
  avatarLook = saveAvatar({ ...avatarLook, ...change });
  paintAvatar();
  paintGlow();
  return avatarLook;
}

$("avatar-dock").addEventListener("click", () => { if ($("voice-panel").hidden) openVoice(); else closeVoice(); });
paintAvatar();

// Settings: turn the avatar and bubble on, and pick its look. The preview cycles through
// idle, listening, thinking and speaking when tapped, with a made-up voice.
function avatarSettings() {
  const box = el("div", null, "avatar-set");
  const preview = el("button", null, "avatar-preview");
  preview.type = "button";
  preview.setAttribute("aria-label", "Preview. Tap to see it listen, think and speak.");
  const cv = el("canvas");
  cv.setAttribute("aria-hidden", "true");
  preview.append(cv);
  const cap = el("span", "Idle. Tap to try.", "meta");
  let demo = 0;
  const fake = () => {
    const st = ["idle", "listening", "thinking", "speaking"][demo];
    const t = performance.now() / 1000;
    const syl = Math.max(0, Math.sin(t * 19) * 0.6 + Math.sin(t * 8) * 0.4);
    if (st === "speaking") return { out: 0.3 + 0.5 * syl, mid: 0.3 + 0.5 * syl, high: 0.3 * syl, mic: 0 };
    if (st === "listening") return { mic: 0.3 + 0.4 * syl, out: 0, high: 0.2 * syl };
    return {};
  };
  avatarPreview?.destroy();   // the last Settings visit's preview
  const view = avatarPreview = createAvatar(cv, { look: effectiveLook(avatarLook, early(() => styleId, "chief")), getLevels: fake });
  preview.addEventListener("click", () => {
    demo = (demo + 1) % 4;
    const st = ["idle", "listening", "thinking", "speaking"][demo];
    view.setState(st);
    cap.textContent = `${st[0].toUpperCase()}${st.slice(1)}. Tap again.`;
  });
  const repaint = () => { view.setLook(effectiveLook(avatarLook, early(() => styleId, "chief"))); paintPicks(); };

  const toggle = (label, key, note) => {
    const l = el("label", null, "avatar-toggle");
    const b = el("input");
    b.type = "checkbox";
    b.checked = Boolean(avatarLook[key]);
    b.addEventListener("change", () => { setAvatar({ [key]: b.checked }); repaint(); });
    l.append(b, el("span", label));
    if (note) l.append(el("span", note, "meta"));
    return l;
  };
  const chips = (label, list, key) => {
    const row = el("div", null, "avatar-row");
    row.setAttribute("role", "radiogroup");
    row.setAttribute("aria-label", label);
    row.append(el("span", label, "avatar-row-k"));
    for (const it of list) {
      const b = button(it.name, () => { setAvatar({ [key]: it.id }); repaint(); }, "avatar-chip");
      b.dataset.key = key; b.dataset.val = it.id;
      b.setAttribute("role", "radio");
      row.append(b);
    }
    return row;
  };
  const colors = el("div", null, "avatar-row");
  colors.setAttribute("role", "radiogroup");
  colors.setAttribute("aria-label", "Color");
  colors.append(el("span", "Color", "avatar-row-k"));
  for (const h of HUES) {
    const b = button("", () => { setAvatar({ hue: h }); repaint(); }, "avatar-swatch");
    b.style.background = `hsl(${h}, 50%, 62%)`;   // CSSOM, which the page's CSP allows
    b.dataset.key = "hue"; b.dataset.val = String(h);
    b.setAttribute("role", "radio");
    b.setAttribute("aria-label", `Color ${h}`);
    colors.append(b);
  }
  const looks = el("div", null, "avatar-looks");
  looks.append(chips("Shape", SHAPES, "shape"), colors, chips("Face", FACES, "face"), chips("Extra", EXTRAS, "extra"));
  function paintPicks() {
    const eff = effectiveLook(avatarLook, early(() => styleId, "chief"));
    for (const b of looks.querySelectorAll("[data-key]")) {
      const k = b.dataset.key;
      const on = String(eff[k]) === b.dataset.val;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", String(on));
      // Following the personality: color, face and extra come from it.
      b.disabled = avatarLook.follow && k !== "shape";
    }
  }
  paintPicks();
  const head = el("div", null, "avatar-head");
  const capBox = el("div", null, "avatar-cap");
  capBox.append(cap);
  head.append(preview, capBox);
  box.append(
    toggle("Show the avatar at the top of the chat", "on", "Tap it to talk."),
    toggle("Speech bubble that moves with the voice", "bubble", "In voice, around what you and Discreto say."),
    head, looks,
    toggle("Match the chat's personality", "follow", "Color, face and extra change with the personality."),
    toggle("Calm", "calm", "Still poses only. Reduce Motion on this device does the same."),
  );
  return box;
}

// Attachments: images and PDFs, from the + menu, drag and drop or paste. Images are made smaller
// here first. They go to Discreto with the message; a saved chat keeps them with the conversation
// on its encrypted volume, an incognito chat keeps them in this page only.
const CLIP_ICON = ["M21 11l-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7"];
const ATTACH_MAX = 8, FILE_MAX = 20 * 1024 * 1024, IMAGE_SIDE = 2048;
const ATTACH_TOTAL = 30 * 1024 * 1024; // all files one message sends, as Discreto allows
let attachments = []; // [{ name, type, data (base64), size, thumb }]

const asBase64 = (blob) => new Promise((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(",", 2)[1] || "");
  r.onerror = () => fail(r.error);
  r.readAsDataURL(blob);
});

async function readAttachment(file) {
  if (file.type === "application/pdf") {
    if (file.size > FILE_MAX) throw new Error(`${file.name} is over 20 MB`);
    return { name: file.name, type: file.type, data: await asBase64(file), size: file.size, thumb: null };
  }
  if (!file.type.startsWith("image/")) throw new Error(`${file.name}: only images and PDFs can be attached`);
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error(`${file.name}: this browser can't open that image`); }
  const scale = Math.min(1, IMAGE_SIDE / Math.max(bmp.width, bmp.height));
  let blob = file, type = file.type;
  if (scale < 1 || file.size > 1.5 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(type)) {
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.85));
    type = "image/jpeg";
  }
  bmp.close?.();
  if (!blob || blob.size > FILE_MAX) throw new Error(`${file.name} is too big`);
  const name = type === file.type ? file.name : file.name.replace(/\.[^.]+$/, "") + ".jpg";
  const data = await asBase64(blob);
  // A data: URL, not a blob: one: the page's CSP allows img-src 'self' data: only.
  return { name, type, data, size: blob.size, thumb: `data:${type};base64,${data}` };
}

// Files still being read (a big photo takes a moment on a phone). Send waits for them, so a
// message never goes without a file you added, and the file never slips into the next one.
let attachReading = 0;
let attachIdle = Promise.resolve();
function addAttachments(list) {
  const files = Array.from(list || []);
  if (!files.length) return attachIdle;
  attachReading += files.length;
  paintAttachments();
  attachIdle = attachIdle.then(async () => {
    for (const file of files) {
      try {
        if (attachments.length >= ATTACH_MAX) { showToast(`Up to ${ATTACH_MAX} files a message.`); continue; }
        try {
          const got = await readAttachment(file);
          const total = attachments.reduce((n, a) => n + (a.size || 0), 0) + got.size;
          if (total > ATTACH_TOTAL) showToast(`${file.name} would take this message past 30 MB of files. Send it in the next one.`);
          else attachments.push(got);
        } catch (err) { showToast(err.message); }
      } finally {
        attachReading--;
        paintAttachments();
      }
    }
    $("chat-input").focus();
  });
  return attachIdle;
}

function takeAttachments() {
  const out = attachments;
  attachments = [];
  paintAttachments();
  return out;
}

function fileChips(files, onRemove = null) {
  const row = el("div", null, "file-chips");
  files.forEach((f, i) => {
    const chip = el("span", null, "file-chip");
    if (f.thumb) {
      const img = document.createElement("img");
      img.src = f.thumb;
      img.alt = "";
      chip.append(img);
    } else chip.append(icon(f.type === "application/pdf" ? ["M7 3h7l5 5v13H7z", "M14 3v5h5"] : CLIP_ICON));
    chip.append(el("span", f.name, "file-name"));
    if (onRemove) {
      const x = button("", () => onRemove(i), "icon-btn file-x");
      x.setAttribute("aria-label", `Remove ${f.name}`);
      x.append(icon(["M6 6l12 12", "M18 6L6 18"]));
      chip.append(x);
    }
    row.append(chip);
  });
  return row;
}

function paintAttachments() {
  const box = $("attach-row");
  box.replaceChildren();
  box.hidden = !attachments.length && !attachReading;
  if (attachments.length) box.append(fileChips(attachments, (i) => { attachments.splice(i, 1); paintAttachments(); }));
  if (attachReading) box.append(el("span", attachReading === 1 ? "Reading a file…" : `Reading ${attachReading} files…`, "file-chip reading"));
}

$("file-input").addEventListener("change", (e) => { addAttachments(e.target.files); e.target.value = ""; });
$("chat-input").addEventListener("paste", (e) => {
  const files = e.clipboardData?.files;
  if (files?.length) { e.preventDefault(); addAttachments(files); }
});
{
  const zone = $("tab-chat");
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes("Files");
  let depth = 0;
  zone.addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; zone.classList.add("drop"); } });
  zone.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; zone.classList.remove("drop"); } });
  zone.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  zone.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    zone.classList.remove("drop");
    addAttachments(e.dataTransfer.files);
  });
}

// The + button: a new chat, or a new incognito one.
function closeNewMenu() {
  keepFocus($("new-menu"), $("chat-new"));
  $("new-menu").hidden = true;
  $("chat-new").setAttribute("aria-expanded", "false");
}
function openNewMenu() {
  const menu = $("new-menu");
  menu.replaceChildren(
    menuRow([icon(CLIP_ICON), el("span", "Add photos or PDFs", "m-text")],
      { onPick: () => { closeNewMenu(); $("file-input").click(); } }),
    menuRow([icon(["M12 5v14", "M5 12h14"]), el("span", "New chat", "m-text")],
      { onPick: () => { closeNewMenu(); startChat(); } }),
    menuRow([icon(INCOG_ICON), el("span", null, "m-text")], {
      selected: incognito, onPick: () => { closeNewMenu(); startChat(null, { incog: true }); } }));
  const t = menu.lastChild.querySelector(".m-text");
  t.append(el("span", "New incognito chat", "m-name"), el("span", "Not saved, nothing remembered", "m-meta"));
  menu.hidden = false;
  placeMenu(menu, $("chat-new"));
  $("chat-new").setAttribute("aria-expanded", "true");
  focusMenu(menu);
}
$("chat-new").addEventListener("click", (e) => {
  e.stopPropagation();
  $("new-menu").hidden ? openNewMenu() : closeNewMenu();
});
$("new-menu").addEventListener("click", (e) => e.stopPropagation());
menuKeys($("new-menu"), $("chat-new"), closeNewMenu);
document.addEventListener("click", () => { if (!$("new-menu").hidden) closeNewMenu(); });
// iPhone Safari often sends no click for a tap on plain text, so a tap outside an open menu
// closes it on the press itself. A press on the menu or its own button is left to their clicks.
document.addEventListener("pointerdown", (e) => {
  for (const [menu, trigger, close] of [["model-menu", "model-trigger", closeModelMenu],
    ["chats-menu", "chat-list", closeChatsMenu], ["persona-menu", "persona-btn", closePersonaMenu],
    ["new-menu", "chat-new", closeNewMenu]]) {
    const m = $(menu), t = $(trigger);
    if (m && !m.hidden && !m.contains(e.target) && !(t && t.contains(e.target))) close();
  }
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("new-menu").hidden) closeNewMenu(); });

for (const q of SUGGESTIONS) $("suggestions").append(button(q.label, () => sendChat(q.prompt || q.label), "chip-btn"));
greet();
syncEmpty();
let chatRestored = false;
loaders.chat = () => {
  // Reopen the conversation this tab had open, once Discreto is reachable. A first message
  // sent just before a reload has no conversation yet: follow its turn instead.
  if (!chatRestored && chatId) { chatRestored = true; return openChat(chatId); }
  if (!chatRestored && pendingTurn) { chatRestored = true; resumeTurn(null, pendingTurn.turn, pendingTurn.prompt); return loadDecisions(); }
  chatRestored = true;
  return loadDecisions();
};

$("chat-input").addEventListener("input", autoGrow);
$("chat-input").addEventListener("keydown", (e) => {
  // On a phone, Return is a new line (there is no Shift) and the Send button sends.
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !matchMedia("(pointer: coarse)").matches) {
    e.preventDefault();
    $("chat-form").requestSubmit();
  }
});

// Cards

// Seconds a card's Archive or Delete waits before it reaches the mailbox, so a mistap costs nothing.
const CARD_GRACE_S = 5;

function cardFacts(pairs) {
  const dl = el("dl", null, "facts");
  for (const [k, v] of pairs) if (v) dl.append(el("dt", k), el("dd", v));
  return dl;
}

// The next 8 AM that is at least a few hours off; next Monday's for "Next week".
function snoozeTime(kind, date) {
  const t = date ? new Date(`${date}T08:00`) : new Date();
  if (!date) {
    t.setHours(8, 0, 0, 0);
    if (kind === "week") t.setDate(t.getDate() + (((8 - t.getDay()) % 7) || 7));
    else t.setDate(t.getDate() + 1);
  }
  return t.getTime() / 1000;
}

// A redraw (opening Cards again, a reconnect) keeps the row of a card you just acted on, so an
// Archive still counting down, or the Undo after it, isn't lost with the old row.
const CARD_KEEP_MS = 120000;
function keptCardRows(list) {
  const keep = new Map();
  for (const li of list.children) {
    const id = li.dataset?.card;
    if (!id) continue;
    if (li.dataset.acting || (li.dataset.touched && Date.now() - Number(li.dataset.touched) < CARD_KEEP_MS)) keep.set(id, li);
  }
  return keep;
}

async function loadCards() {
  const list = $("cards");
  // First open: a line while the cards come, not a blank tab.
  if (!list.children.length) list.append(el("li", "Loading...", "meta"));
  let cards;
  try { cards = await api("/api/cards"); } catch (err) {
    list.querySelectorAll(":scope > li.meta").forEach((n) => { if (n.textContent === "Loading...") n.remove(); });
    throw err;
  }
  const keep = keptCardRows(list);
  const rows = cards.filter((c) => c.status === "open").map((c) => keep.get(c.id) || cardItem(c));
  // A card just archived or deleted is no longer open, but its row (and its Undo) stays where it was.
  const openIds = new Set(rows.map((r) => r.dataset?.card));
  [...list.children].forEach((li, i) => {
    const id = li.dataset?.card;
    if (id && keep.has(id) && !openIds.has(id)) rows.splice(Math.min(i, rows.length), 0, li);
  });
  list.replaceChildren(...rows);
  if (!rows.length) list.append(el("li", "Nothing needs you right now.", "meta"));
}

function cardItem(c) {
  const li = el("li", null, "card");
  li.dataset.card = c.id;
  const top = el("div", null, "card-top");
  // Older cards said "Draft reply", but Discreto never drafts mail: the reply is yours to write.
  if (c.action) top.append(chip(c.action === "Draft reply" ? "Reply" : c.action, "kind k-label"));
  top.append(el("strong", c.title, "card-title"));
  const from = c.sender_name || c.sender;
  // With more than one mailbox, the card says which one the email is in.
  const inBox = c.account ? ` · in ${c.account}` : "";
  li.append(top, el("div", c.body), el("div", `${from ? `From ${from}` : "New mail"}${inBox} · ${since(c.created)}`, "meta"));
  const actions = el("div", null, "actions");
  const more = el("div", null, "actions card-more");
  more.hidden = true;
  const panel = el("div", null, "card-panel");
  panel.hidden = true;
  // What a tap did, with its Undo, sits over the card while the card's own content stays in
  // place, hidden: the card keeps its exact height and nothing below it moves.
  const cover = el("div", null, "card-cover");
  cover.hidden = true;
  li.append(actions, more, panel, cover);
  const who = c.sender || "this sender";
  const busy = (on) => { for (const b of li.querySelectorAll(".actions button")) b.disabled = on; };
  const show = (...nodes) => { panel.replaceChildren(...nodes); panel.hidden = !nodes.length; };
  const covered = (...rows) => {
    // Remember when the card was last acted on; an empty cover means it's back as it was.
    if (rows.length) li.dataset.touched = String(Date.now()); else delete li.dataset.touched;
    cover.replaceChildren(...rows.map((r) => { const row = el("div", null, "cover-row"); row.append(...r); return row; }));
    cover.hidden = !rows.length;
    li.classList.toggle("covered", rows.length > 0);
    const first = cover.querySelector("button");
    if (first && li.contains(document.activeElement)) first.focus({ preventScroll: true });
  };
  const fail = (err) => { covered(); busy(false); show(el("p", `Couldn't do that: ${err.message}`, "error")); };
  // Done with for good: the card's own buttons go, and anything shown next goes in the panel.
  const settle = () => { covered(); li.dataset.touched = String(Date.now()); actions.hidden = true; more.hidden = true; };

  // A status change: handled, not useful, snoozed. Each says what happened, with an Undo.
  const setStatus = async (body, words) => {
    busy(true);
    try {
      const out = await api(`/api/cards/${c.id}`, { method: "POST", body });
      refreshBadges();
      const undo = button("Undo", async () => {
        undo.disabled = true;
        try { await api(`/api/cards/${c.id}`, { method: "POST", body: { status: "open" } }); } catch (err) { showError("cards", err); }
        delete li.dataset.touched;
        loadCards().catch((err) => showError("cards", err));
      });
      covered([el("p", typeof words === "function" ? words(out) : words), undo]);
    } catch (err) { fail(err); }
  };

  // Archive or Delete, after a few seconds to change your mind.
  const act = (action) => () => {
    busy(true);
    let left = CARD_GRACE_S, stopped = false;
    const verb = action === "archive" ? "Archiving" : "Deleting";
    const line = el("p", `${verb} in ${left}...`);
    const stop = button("Undo", () => { stopped = true; clearInterval(tick); delete li.dataset.acting; busy(false); covered(); });
    li.dataset.acting = "1";
    covered([line, stop]);
    const tick = setInterval(async () => {
      if (stopped) return;
      if (--left > 0) { line.textContent = `${verb} in ${left}...`; return; }
      clearInterval(tick);
      stop.disabled = true;
      line.textContent = `${verb}...`;
      let out;
      try { out = await api(`/api/cards/${c.id}/act`, { method: "POST", body: { action } }); } catch (err) { fail(err); return; }
      finally { delete li.dataset.acting; }
      if (out.status === "gone") { refreshBadges(); covered([el("p", out.message)]); return; }
      if (out.status !== "ok") { fail(new Error(out.message || "the mailbox refused")); return; }
      refreshBadges();
      afterAct(action, out);
    }, 1000);
  };

  // Done: an Undo, and an offer to do the same for all mail like it, shown as a filter to approve.
  const afterAct = (action, out) => {
    const done = action === "archive" ? "Archived." : "Moved to Trash. It stays there 30 days.";
    const undo = button("Undo", async () => {
      undo.disabled = true;
      try {
        await api(`/api/cards/${c.id}/undo`, { method: "POST", body: { approval_id: out.approval_id } });
        delete li.dataset.touched;
        loadCards().catch((err) => showError("cards", err));
        refreshBadges();
      } catch (err) { undo.disabled = false; showError("cards", err); }
    });
    if (!out.sender) { covered([el("p", done), undo]); return; }
    // The filter offer opens in the panel below only on a tap, so the card itself doesn't grow.
    const verb = action === "archive" ? "Archive" : "Delete";
    const like = button(`${verb} all like it`, () => {
      settle();
      const offer = el("div", null, "actions");
      offer.append(button("Yes, show the filter", () => similar(action, "sender"), "primary"));
      if (out.domain) offer.append(button(`Everyone at ${out.domain}`, () => similar(action, "domain")));
      show(el("p", `${done} ${verb} all mail from ${out.sender} too?`, "meta"), offer);
    });
    like.title = `Make a filter for all mail from ${out.sender}. You approve it first.`;
    covered([el("p", done), undo], [like]);
  };

  // The filter Discreto would make and the older mail it would move. Nothing happens before you approve.
  const similar = async (action, scope) => {
    show(el("p", "Checking which mail it would match...", "meta"));
    let p;
    try { p = await api(`/api/cards/${c.id}/similar`, { method: "POST", body: { action, scope } }); } catch (err) { show(el("p", `Couldn't make a filter: ${err.message}`, "error")); return; }
    const f = p.filter, s = p.sweep;
    const older = s.error ? `Couldn't count: ${s.error}` : s.count ? `${plural(s.count, "email")} already in your mail` : "None";
    const nodes = [el("p", `A filter for mail from ${p.who}`, "card-panel-h")];
    nodes.push(cardFacts([["Matches", f.matches], ["Does", f.does], ["Also moves", older]]));
    if (f.error) nodes.push(el("p", f.error, "meta"));
    const row = el("div", null, "actions");
    const decide = async (id, approve) => api(`/api/approvals/${id}`, { method: "POST", body: { approve } });
    const go = (withSweep) => async () => {
      for (const b of row.querySelectorAll("button")) b.disabled = true;
      try {
        // A step that ran and failed answers with an error in its result: say so, and leave the
        // older mail alone (it waits in Approvals) rather than move it with no filter made.
        const failed = (out) => out?.result?.error;
        if (f.approval_id) {
          const out = await decide(f.approval_id, true);
          if (failed(out)) { show(el("p", `The filter wasn't made: ${failed(out)}. The older mail wasn't moved; it waits in Approvals.`, "error")); refreshBadges(); return; }
        }
        if (s.approval_id) {
          const out = await decide(s.approval_id, withSweep);
          if (withSweep && failed(out)) { show(el("p", `${f.approval_id ? "Filter made, but the" : "The"} older mail wasn't moved: ${failed(out)}.`, "error")); refreshBadges(); return; }
        }
        const what = [f.approval_id && "Filter made", withSweep && s.approval_id && `${plural(s.count, "older email")} moved`].filter(Boolean).join(", ");
        show(el("p", `${what}. Undo any of it in Log.`));
      } catch (err) { show(el("p", `Couldn't finish: ${err.message}. See Approvals.`, "error")); }
      refreshBadges();
    };
    if (f.approval_id && s.approval_id) row.append(button("Approve filter and older mail", go(true), "primary"), button("Filter only", go(false)));
    else if (f.approval_id) row.append(button("Approve filter", go(false), "primary"));
    else if (s.approval_id) row.append(button("Move older mail", go(true), "primary"));
    row.append(button("Cancel", async () => {
      try { await api(`/api/cards/${c.id}/similar/cancel`, { method: "POST" }); } catch (err) { showError("cards", err); }
      show(); refreshBadges();
    }));
    nodes.push(row);
    show(...nodes);
  };

  // Unsubscribe opens the sender's own page in your browser, or an email in your mail app.
  const unsubscribe = () => {
    const u = c.unsubscribe;
    const nodes = [];
    const row = el("div", null, "actions");
    if (u.https && u.https.startsWith("https:")) {
      const a = el("a", `Open ${u.host}`, "button");
      a.href = u.https; a.target = "_blank"; a.rel = "noopener noreferrer";
      row.append(a);
      nodes.push(el("p", `Opens ${who}'s unsubscribe page at ${u.host} in your browser. Discreto doesn't visit it.`, "meta"));
    } else if (u.mailto) {
      const a = el("a", "Write the email", "button");
      a.href = `mailto:${u.mailto}?subject=${encodeURIComponent(u.subject || "unsubscribe")}`;
      row.append(a);
      nodes.push(el("p", `Opens your mail app with an email to ${u.mailto}. You send it; Discreto never sends mail.`, "meta"));
    }
    if (c.sender) row.append(button("Also delete their mail", () => similar("trash", "sender")));
    nodes.push(row);
    show(...nodes);
  };

  const snooze = () => {
    const row = el("div", null, "actions");
    const pick = el("input");
    pick.type = "date";
    // Tomorrow on this device's calendar (toISOString's date is UTC, a day ahead by evening in the US).
    const tmr = new Date(Date.now() + 86400000);
    pick.min = `${tmr.getFullYear()}-${String(tmr.getMonth() + 1).padStart(2, "0")}-${String(tmr.getDate()).padStart(2, "0")}`;
    pick.setAttribute("aria-label", "Snooze until");
    const at = (t) => setStatus({ status: "snoozed", until: t }, (out) => `Snoozed until ${new Date(out.until * 1000).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.`);
    pick.addEventListener("change", () => { if (pick.value) at(snoozeTime("date", pick.value)); });
    row.append(button("Tomorrow", () => at(snoozeTime("day"))), button("Next week", () => at(snoozeTime("week"))), pick);
    show(el("p", "Bring it back:", "meta"), row);
  };

  if (c.can_act) {
    const arch = button("Archive", act("archive"), "primary");
    arch.title = "Archive this email in your mailbox. You get a few seconds to undo, and Undo after that.";
    const del = button("Delete", act("trash"));
    del.title = "Move this email to Trash, where it stays 30 days.";
    actions.append(arch, del);
  } else {
    const handled = button("Handled", () => setStatus({ status: "done" }, "Cleared."), "primary");
    handled.title = "You've dealt with it. The card goes away.";
    actions.append(handled);
  }
  const talk = button("Discuss", () => startChat({ id: `card:${c.id}`, text: c.title }));
  talk.title = "Ask about this email, or have Discreto draft a reply for you to send.";
  const toggle = button("More", () => { more.hidden = !more.hidden; toggle.setAttribute("aria-expanded", String(!more.hidden)); });
  toggle.setAttribute("aria-expanded", "false");
  actions.append(talk, toggle);
  more.append(button("Snooze", snooze));
  if (c.unsubscribe) more.append(button("Unsubscribe", unsubscribe));
  const nope = button("Not useful", () => setStatus({ status: "not_useful" }, (out) => out.muted
    ? `Noted. No more cards like this from ${out.muted}.` : "Noted. Discreto learns to skip mail like this."));
  nope.title = "Discreto stops making cards like this one. Forget it in Memory to get these cards back.";
  more.append(nope);
  if (c.can_act) more.append(button("Clear card", () => setStatus({ status: "done" }, "Cleared. The email stays where it is.")));
  return li;
}

$("triage").addEventListener("click", async () => {
  const b = $("triage");
  b.disabled = true;
  b.textContent = "Checking...";
  try {
    const out = await api("/api/triage", { method: "POST" });
    b.textContent = `Checked ${plural(out.scanned, "email")}, ${plural(out.created, "new card")}`;
    await loadCards();
  } catch (err) {
    if (err.status === 409 && /paused/.test(err.message)) { paintPause(true); showError("cards", new Error("Agents are paused. Resume them with the pause button.")); }
    else showError("cards", err);
    b.textContent = "Check mail now";
  } finally {
    setTimeout(() => { b.disabled = false; b.textContent = "Check mail now"; }, 3000);
  }
});

// Approvals
//
// Each step is drawn as a card: a colored kind, a short title, a few facts as
// chips, and every sender or filter on its own line. The server's own sentence
// stays under "Exact wording", and the raw step under "Technical details".

const KINDS = {
  "calls.place": { name: "Phone call", cls: "k-danger", group: "Phone calls" },
  "gmail.label": { name: "Label", cls: "k-label", group: "Label past mail" },
  "gmail.filter": { name: "New filter", cls: "k-filter", group: "New filters for new mail" },
  "gmail.apply_filter": { name: "Apply filter", cls: "k-filter", group: "Apply filters to past mail" },
  "gmail.filter_delete": { name: "Delete filters", cls: "k-danger", group: "Delete old filters" },
  "gmail.trash": { name: "Trash", cls: "k-danger", group: "Move to Trash" },
  "gmail.archive": { name: "Archive", cls: "k-archive", group: "Archive" },
  "gmail.labels": { name: "Labels", cls: "k-label", group: "Tidy labels" },
};

function countIn(reason) {
  const m = /([\d,]+) (?:inbox |existing )?messages/.exec(reason || "");
  return m ? m[1] : null;
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function chip(text, cls) {
  return el("span", text, `chip${cls ? " " + cls : ""}`);
}

// A long list shown five at a time, with the rest one tap away.
function itemList(items, noun, render) {
  const box = el("div", null, "items");
  const head = el("div", plural(items.length, noun), "items-head");
  const ul = el("ul", null, "item-list");
  const show = (n) => {
    ul.replaceChildren();
    for (const [i, it] of items.slice(0, n).entries()) {
      const li = el("li");
      render(li, it, i);
      ul.append(li);
    }
  };
  show(5);
  box.append(head, ul);
  if (items.length > 5) {
    let open = false;
    const more = button(`Show all ${items.length}`, () => {
      open = !open;
      show(open ? items.length : 5);
      more.textContent = open ? "Show fewer" : `Show all ${items.length}`;
    }, "link");
    box.append(more);
  }
  return box;
}

// "from x.com -> skip inbox, label Shopping" as a match line and action chips.
function renderFilter(li, summary) {
  const i = summary.indexOf(" -> ");
  const match = i >= 0 ? summary.slice(0, i) : summary;
  const acts = i >= 0 ? summary.slice(i + 4).split(", ") : [];
  li.append(el("div", match, "f-match"));
  if (acts.length) {
    const row = el("div", null, "chips");
    for (const a of acts) row.append(chip(a, /trash/.test(a) ? "c-bad" : ""));
    li.append(row);
  }
}

function senderOf(r) {
  const a = r.args || {};
  if (Array.isArray(a.senders)) return a.senders;
  if (a.sender) return [a.sender];
  return [];
}

const phoneWords = (to) => String(to || "").replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "+1 ($1) $2-$3");

// Everything the phone agent is told, in the open: nothing about a call sits behind a fold.
function callDetails(a) {
  const dl = el("dl", null, "conn-facts call-facts");
  const row = (k, v) => {
    const items = (Array.isArray(v) ? v : [v]).filter(Boolean);
    if (items.length) dl.append(el("dt", k), ...items.map((x) => el("dd", x)));
  };
  row("What it's for", a.goal);
  row("What the phone agent is told", (a.facts || []).map((f) => `${f.label}: ${f.value}`));
  row("What it asks", a.questions || []);
  row("What it may agree to", a.may_agree_to?.length ? a.may_agree_to : "Nothing. It only asks and passes on.");
  row("What it must refuse", a.never || []);
  row("On voicemail", a.voicemail ? `It says: ${a.voicemail}` : "It hangs up.");
  row("If the call needs you", a.ring_me ? "It rings your own phone." : "It doesn't ring you.");
  return dl;
}

function describeStep(r) {
  const a = (r.args && typeof r.args === "object") ? r.args : {};
  const n = countIn(r.reason);
  const senders = senderOf(r);
  const facts = [];
  let title = r.tool;
  let body = null;
  const who = a.category ? `Gmail's ${a.category} tab` : (senders.length ? plural(senders.length, "sender") : "every sender");
  const days = a.older_than_days ? `Older than ${a.older_than_days} days` : null;
  if (r.tool === "calls.place") {
    title = `Call ${a.recipient}`;
    facts.push(chip(phoneWords(a.to), "c-strong"), chip(`For ${a.on_behalf_of}`), chip("Recorded, goes to Telebee", "c-warn"));
    if (a.language) facts.push(chip(`Language: ${a.language}`));
    body = callDetails(a);
  } else if (r.tool === "gmail.label") {
    title = `Label ${n || ""} messages from ${who}`.replace("  ", " ");
    if (a.label) facts.push(chip(`Label: ${a.label}`, "c-strong"));
    if (a.to_category) facts.push(chip(`Move to ${a.to_category}`));
    if (days) facts.push(chip(days));
    facts.push(chip("Nothing else changes", "c-ok"));
  } else if (r.tool === "gmail.filter") {
    title = `Filter new mail from ${who}`;
    if (a.label) facts.push(chip(`Label: ${a.label}`, "c-strong"));
    if (a.trash) facts.push(chip("Goes to Trash", "c-bad"));
    else if (a.skip_inbox === false || String(a.skip_inbox).toLowerCase() === "false") facts.push(chip("Stays in inbox", "c-ok"));
    else facts.push(chip("Skips the inbox"));
    if (a.to_category) facts.push(chip(`Move to ${a.to_category}`));
    if (a.replaces) facts.push(chip("Replaces an old filter"));
    facts.push(chip("Existing mail unchanged", "c-ok"));
  } else if (r.tool === "gmail.trash") {
    title = `Trash ${n || ""} messages from ${who}`.replace("  ", " ");
    if (days) facts.push(chip(days));
    facts.push(chip("Starred kept", "c-ok"), chip("Restorable for 30 days"));
  } else if (r.tool === "gmail.archive") {
    title = `Archive ${n || ""} inbox messages from ${who}`.replace("  ", " ");
    if (a.label) facts.push(chip(`Label: ${a.label}`, "c-strong"));
    if (days) facts.push(chip(days));
    facts.push(chip("Stays in All Mail", "c-ok"));
  } else if (r.tool === "gmail.apply_filter") {
    const sum = String(a.summary || "");
    const i = sum.indexOf(" -> ");
    const match = i >= 0 ? sum.slice(0, i) : sum;
    const acts = i >= 0 ? sum.slice(i + 4).split(", ") : [];
    const from = /^from (.*)$/.exec(match);
    const list = from ? from[1].split(" OR ") : [];
    title = `Apply a filter to ${n || "past"} messages${list.length > 1 ? ` from ${plural(list.length, "sender")}` : ""}`;
    for (const act of acts) if (act.startsWith("label ")) facts.push(chip(`Label: ${act.slice(6)}`, "c-strong"));
    facts.push(chip("Label: Discreto", "c-strong"));
    for (const act of acts) {
      if (act === "skip inbox") {
        facts.push(chip("Leaves the inbox"));
        const st = a.starred && a.starred !== "0" ? a.starred : null;
        if (!a.include_starred) facts.push(chip("Starred stay in inbox", "c-ok"));
        else if (st && a.unstar) facts.push(chip(`Unstars ${st}, marked Discreto/Unstarred`, "c-warn"));
        else if (st) facts.push(chip(`${st} starred move too, keep star`));
      }
      else if (!act.startsWith("label ")) facts.push(chip(act));
    }
    facts.push(chip("Filter unchanged", "c-ok"));
    if (list.length > 1) body = itemList(list, "sender", (li, x) => li.append(el("span", x, "sender")));
    else if (match) { body = el("ul", null, "item-list"); const li = el("li"); renderFilter(li, sum); body.append(li); }
  } else if (r.tool === "gmail.filter_delete") {
    let summaries = Array.isArray(a.summaries) ? a.summaries : [];
    if (!summaries.length) {
      const m = /^Delete the Gmail filter: (.*)\. Mail it already/.exec(r.reason || "");
      if (m) summaries = [m[1]];
    }
    const k = summaries.length || (Array.isArray(a.filter_ids) ? a.filter_ids.length : 1);
    title = a.stale ? `Delete ${plural(k, "stale filter")}` : `Delete ${plural(k, "filter")}`;
    if (a.stale) {
      const d = a.stale_days || 365;
      const span = d % 365 === 0 ? (d === 365 ? "a year" : `${d / 365} years`) : `${d} days`;
      facts.push(chip(`No matching mail in ${span}`));
    }
    facts.push(chip("Mail stays where it is", "c-ok"));
    const searches = Array.isArray(a.searches) ? a.searches : [];
    // Stale filters match nothing recent, so each row opens everything that filter ever matched.
    if (summaries.length) body = itemList(summaries, "filter", (li, sum, i) => {
      renderFilter(li, sum);
      if (searches[i]) li.append(gmailLink(searches[i], r.gmail_account, "All its mail in Gmail"));
    });
  } else if (r.tool === "gmail.labels") {
    const create = Array.isArray(a.create) ? a.create : [];
    const rename = Array.isArray(a.rename) ? a.rename : [];
    const del = Array.isArray(a.delete) ? a.delete : [];
    const k = create.length + rename.length + del.length;
    title = `Tidy ${plural(k, "label")}`;
    if (create.length) facts.push(chip(`${plural(create.length, "parent label")} added`, "c-strong"));
    if (rename.length) facts.push(chip(`${plural(rename.length, "rename")}`));
    if (del.length) facts.push(chip(`${plural(del.length, "label")} deleted`, "c-bad"));
    facts.push(chip("No mail moves", "c-ok"));
    const rows = [
      ...create.map((x) => ({ text: `Add ${x}, so its labels nest under it` })),
      ...rename.map((x) => ({ text: `Rename ${x.from} to ${x.to}` })),
      ...del.map((x) => ({ text: `Delete ${x.name} (on ${Number(x.messages || 0).toLocaleString()} messages)`, name: x.name })),
    ];
    if (rows.length) body = itemList(rows, "label", (li, x) => {
      li.append(el("span", x.text));
      if (x.name) li.append(gmailLink(`label:${x.name.toLowerCase().replace(/[\s/]+/g, "-")}`, r.gmail_account, "Its mail in Gmail"));
    });
  }
  if (!body && senders.length) {
    body = itemList(senders, "sender", (li, s) => li.append(el("span", s, "sender")));
  }
  return { title, facts, body };
}

// Approvals: what waits for a yes comes first, then the plan, which you can edit.
// A plan item that carries steps shows them in place to approve; one with nothing to
// approve says so, and can be reworded, removed, ticked off or sent to Discreto for steps.

function stepWords(st) {
  const bits = [];
  if (st.approved) bits.push(`${st.approved} approved`);
  if (st.denied) bits.push(`${st.denied} denied`);
  if (st.gone) bits.push(`${st.gone} set aside`);
  return bits.join(", ");
}

// Why an open item has nothing to approve, in a word.
function planState(it, waiting) {
  if (waiting.length) return null;
  if (it.options?.length) return chip("Decision", "c-strong");
  if (it.note && /\b(after|until|once|waits?|blocked)\b/i.test(it.note)) return chip("Blocked", "c-warn");
  return null;   // the list it's in already says whose it is
}

function planRow(it, pendingById) {
  const li = el("li", null, it.status === "done" ? "plan-item done" : "plan-item");
  // Only the box toggles done: a tap on the words while reading must not. A decision has no
  // box at all, since it closes by choosing an option, and done would release every option's steps.
  const row = el("div", null, "plan-row");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = it.status === "done";
  box.setAttribute("aria-label", it.status === "done" ? "Mark not done" : "Mark done");
  if (it.auto_done) { box.disabled = true; box.title = "Done: every step was decided"; }
  box.addEventListener("change", async () => {
    box.disabled = true;
    try {
      await api(`/api/plan/${encodeURIComponent(it.id)}`, { method: "POST", body: { done: box.checked } });
    } catch (err) { box.checked = !box.checked; box.disabled = false; showToast(err.message); return; }
    reloadApprovals();
  });
  const text = el("span", it.text, "plan-text");
  if (!(it.options?.length && it.status !== "done")) row.append(box);
  row.append(text);
  li.append(row);
  const st = it.steps;
  const waiting = (st?.waiting || []).map((a) => pendingById.get(a)).filter(Boolean);
  const open = it.status !== "done";
  const sub = el("div", null, "plan-sub");
  const state = open ? planState(it, waiting) : null;
  if (state) sub.append(state);
  if (it.note) sub.append(el("span", it.note, "meta"));
  if (sub.childNodes.length) li.append(sub);
  if (st) {
    const past = stepWords(st);
    if (open && waiting.length) {
      const more = el("details", null, "plan-steps");
      more.open = true;
      more.append(el("summary", `${plural(waiting.length, "step")} to review${past ? ` (${past})` : ""}`));
      const cards = waiting.map((r) => approvalCard(r));
      const ul = el("ul", null, "plan-cards");
      if (cards.length > 1) {
        const head = el("li", null, "group-head");
        head.append(el("span", "Each step shows exactly what it changes."));
        const many = cards.filter((c) => c.approve).length;
        if (many > 1) head.append(approveAllButton(cards, many));
        ul.append(head);
      }
      ul.append(...cards);
      more.append(ul);
      li.append(more);
    } else if (past) {
      li.append(el("div", `${plural(st.total, "step")}: ${past}`, "meta"));
    }
  }
  if (it.chosen) li.append(el("div", `You chose: ${it.chosen.label}${it.chosen.note ? ` (${it.chosen.note})` : ""}`, "meta"));
  if (!open) return li;
  const acts = el("div", null, "plan-acts");
  if (it.options?.length) acts.append(button("Decide in Chat", () => startChat({ id: it.id, text: it.text }), "link"));
  else if (!waiting.length) {
    const ask = it.owner === "you" ? "Help with this" : "Propose steps";
    acts.append(button(ask, () => askAboutPlan(it), "link"));
  }
  acts.append(button("Edit", () => editPlanRow(li, it), "link"));
  const rm = button("Remove", () => {}, "link danger-link");
  armTwoTaps(rm, "Tap again to remove", async () => {
    rm.disabled = true;
    try {
      await api(`/api/plan/${encodeURIComponent(it.id)}`, { method: "DELETE" });
    } catch (err) { rm.disabled = false; showToast(`Not removed: ${err.message}`); return; }
    showToast(waiting.length ? "Removed. Its steps still wait, under Other steps." : "Removed from the plan.");
    reloadApprovals();
  });
  acts.append(rm);
  li.append(acts);
  return li;
}

// Rewords an item and its note in place.
function editPlanRow(li, it) {
  if (li.querySelector(".plan-edit")) return;
  const form = el("form", null, "plan-edit");
  const t = el("textarea");
  t.value = it.text;
  t.rows = 2;
  t.maxLength = 400;
  t.setAttribute("aria-label", "Item");
  const n = el("input");
  n.type = "text";
  n.value = it.note || "";
  n.maxLength = 200;
  n.placeholder = "Note, like what it waits on (optional)";
  n.setAttribute("aria-label", "Note");
  const save = el("button", "Save", "primary");
  save.type = "submit";
  const cancel = button("Cancel", () => { form.remove(); li.classList.remove("editing"); });
  const row = el("div", null, "actions");
  row.append(save, cancel);
  form.append(t, n, row);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    save.disabled = true;
    try {
      await api(`/api/plan/${encodeURIComponent(it.id)}`, { method: "PATCH", body: { text: t.value, note: n.value } });
    } catch (err) { save.disabled = false; showToast(`Not saved: ${err.message}`); return; }
    form.remove();   // saved: the redraw below no longer waits on this form
    li.classList.remove("editing");
    reloadApprovals();
  });
  li.classList.add("editing");
  li.append(form);
  t.focus();
}

// Opens a chat about the item and asks Discreto for exact steps, each to approve.
function askAboutPlan(it) {
  startChat({ id: it.id, text: it.text });
  sendChat(it.owner === "you"
    ? `Help me with this: ${it.text}. Tell me exactly what to do, and propose any steps you can take for me.`
    : `Propose the exact steps for this, with counts, so I can approve them: ${it.text}`);
}

// After a change that saved: a failed reload is a reload problem, not "not saved".
// A step still running keeps its card: the list is redrawn once nothing runs, so a step's
// result (a failure above all) never vanishes with the old list.
let approvalsRunning = 0, approvalsReloadDue = false;
function loadApprovalsWhenIdle() {
  if (approvalsRunning) { approvalsReloadDue = true; return Promise.resolve(); }
  return loadApprovals();
}
// A redraw would throw away an edit form that's open or a to-do half typed: wait for those.
function approvalsBeingEdited() {
  const tab = $("tab-approvals");
  if (!tab || tab.hidden) return false;
  return Boolean(tab.querySelector(".plan-edit") || [...tab.querySelectorAll(".plan-add input")].some((i) => i.value.trim()));
}
let approvalsEditWait = null;
const reloadApprovals = () => {
  if (approvalsRunning) { approvalsReloadDue = true; return; }
  if (approvalsBeingEdited()) {
    clearTimeout(approvalsEditWait);
    approvalsEditWait = setTimeout(reloadApprovals, 4000);
    return;
  }
  approvalsReloadDue = false;
  loadApprovals().catch((err) => showError("approvals", err));
};

// Called after each decision, so counts on the tab follow what's left.
let approvalSyncs = [];
let approvalsLeft = 0;
function syncApprovalCounts() {
  approvalSyncs.forEach((f) => f());
}

async function loadApprovals() {
  // Both at once: the plan doesn't wait on the approvals.
  let planError = null;
  const [rows, items] = await Promise.all([api("/api/approvals"),
    api("/api/plan").catch((err) => { planError = err; return []; })]);
  approvalSyncs = [];
  const all = rows.filter((r) => r.status === "pending");
  const byId = new Map(all.map((r) => [r.id, r]));
  const open = items.filter((i) => i.status !== "done");
  const now = open.filter((i) => i.options?.length || (i.steps?.waiting || []).some((a) => byId.has(a)));
  const claimed = new Set(now.flatMap((i) => (i.steps?.waiting || []).filter((a) => byId.has(a))));
  const loose = all.filter((r) => !claimed.has(r.id));
  const decisions = now.filter((i) => i.options?.length).length;

  const head = $("approvals-summary");
  approvalsLeft = all.length;
  const summary = () => {
    const bits = [];
    if (approvalsLeft) bits.push(`${plural(approvalsLeft, "step")} ${approvalsLeft === 1 ? "waits" : "wait"} for your approval`);
    if (decisions) bits.push(`${plural(decisions, "decision")} to make in Chat`);
    head.textContent = bits.length
      ? `${bits.join(", and ")}. Nothing changes until you approve.`
      : "Nothing waits for your approval right now.";
  };
  summary();
  approvalSyncs.push(summary);

  const nowBox = $("plan-now");
  nowBox.replaceChildren();
  nowBox.hidden = !now.length;
  if (now.length) {
    const ul = el("ul", null, "plan-list");
    for (const it of now) ul.append(planRow(it, byId));
    nowBox.append(ul);
  }

  const list = $("approvals");
  list.replaceChildren();
  if (loose.length) {
    const order = Object.keys(KINDS);
    const groups = new Map();
    for (const r of loose) {
      const key = KINDS[r.tool] ? r.tool : "other";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const rank = (k) => (order.includes(k) ? order.indexOf(k) : order.length);
    const keys = [...groups.keys()].sort((x, y) => rank(x) - rank(y));
    for (const key of keys) {
      const items = groups.get(key);
      const g = KINDS[key] ? KINDS[key].group : "Other steps";
      const h = el("li", null, "group-head");
      const name = el("span", `${g} (${items.length})`);
      h.append(name);
      const cards = items.map((r) => approvalCard(r));
      // Phone calls are approved one by one, each on its own card.
      if (items.length > 1 && key !== "calls.place") h.append(approveAllButton(cards, items.length, name, g));
      list.append(h, ...cards);
      // A long group (a big cleanup proposes many steps) shows its first 25; the rest are a tap
      // away, and Approve all still covers every one.
      if (cards.length > APPROVALS_SHOWN) {
        const extra = cards.slice(APPROVALS_SHOWN);
        extra.forEach((c) => { c.hidden = true; });
        const more = el("li", null, "group-more");
        more.append(button(`Show all ${items.length}`, () => { extra.forEach((c) => { c.hidden = false; }); more.remove(); }, "link"));
        list.insertBefore(more, extra[0]);
      }
    }
  }

  renderPlan(open.filter((i) => !now.includes(i)), items.filter((i) => i.status === "done"), byId);
  // The plan couldn't be read: say so, rather than show an empty plan as if it were.
  if (planError) $("plan").replaceChildren(el("p", `Couldn't load the plan: ${planError.message}`, "error"));
}

// The rest of the plan, nothing in it to approve: your to-dos and Discreto's list.
function renderPlan(rest, done, byId) {
  const box = $("plan");
  box.replaceChildren();
  box.hidden = false;
  box.append(el("h2", "Plan", "plan-title"),
    el("p", "Nothing here changes anything by itself. Edit or remove what's wrong, or ask Discreto to propose steps.", "meta"));
  const sections = [["you", "Your to-dos", "ul"], ["discreto", "Discreto's list", "ol"]];
  for (const [owner, heading, tag] of sections) {
    const mine = rest.filter((i) => i.owner === owner);
    if (!mine.length && owner !== "you") continue;
    const sec = el("div", null, "plan-sec");
    sec.append(el("h3", `${heading} (${mine.length})`));
    const list = el(tag, null, "plan-list");
    for (const it of mine) list.append(planRow(it, byId));
    sec.append(list);
    if (owner === "you") sec.append(addTodoForm());
    box.append(sec);
  }
  if (done.length) {
    // Built when first opened, and kept open across redraws if it was.
    const more = el("details", null, "plan-done");
    more.append(el("summary", `${done.length} done`));
    const dl = el("ul", null, "plan-list");
    const fill = () => { if (!dl.children.length) for (const it of done) dl.append(planRow(it, byId)); };
    more.addEventListener("toggle", () => { planDoneOpen = more.open; if (more.open) fill(); });
    if (planDoneOpen) { fill(); more.open = true; }
    more.append(dl);
    box.append(more);
  }
}
let planDoneOpen = false;
const APPROVALS_SHOWN = 25;

function addTodoForm() {
  const form = el("form", null, "plan-add");
  const input = el("input");
  input.type = "text";
  input.maxLength = 400;
  input.placeholder = "Add a to-do";
  input.setAttribute("aria-label", "Add a to-do");
  const add = el("button", "Add");
  add.type = "submit";
  form.append(input, add);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!input.value.trim()) return;
    add.disabled = true;
    try {
      await api("/api/plan", { method: "POST", body: { text: input.value } });
    } catch (err) { add.disabled = false; showToast(`Not added: ${err.message}`); return; }
    input.value = "";   // added: the redraw below no longer waits on this text
    reloadApprovals();
  });
  return form;
}

// One tap arms it, a second tap within five seconds runs each step in turn.
function approveAllButton(cards, n, head = null, name = "") {
  const b = button(`Approve all ${n}`, () => {}, "primary");
  const left = () => cards.filter((c) => typeof c.approve === "function").length;
  let running = false;
  // A step decided on its own card: the counts follow, and the button goes below two steps.
  approvalSyncs.push(() => {
    const k = left();
    if (head) head.textContent = `${name} (${k})`;
    if (running) return;
    b.hidden = k < 2;
    if (!b.hidden && /^Approve all \d+$/.test(b.textContent)) b.textContent = `Approve all ${k}`;
  });
  return armTwoTaps(b, () => `Tap again to approve all ${left()}`, async () => {
    running = true;
    b.disabled = true;
    const todo = cards.filter((c) => c.approve);
    // While the batch runs, the cards' own buttons hide, so one step is never sent twice.
    todo.forEach((c) => c.querySelector(".actions")?.setAttribute("hidden", ""));
    for (let i = 0; i < todo.length; i++) {
      if (typeof todo[i].approve !== "function") continue; // decided by hand meanwhile
      b.textContent = `Approving ${i + 1} of ${todo.length}...`;
      const ok = await todo[i].approve();
      if (!ok) {
        todo.slice(i + 1).forEach((c) => c.approve && c.querySelector(".actions")?.removeAttribute("hidden"));
        b.disabled = false;
        b.textContent = "Approve the rest";
        running = false;
        return;
      }
    }
    b.textContent = `All ${todo.length} approved`;
    setTimeout(reloadApprovals, 3000);
  });
}

// Opens Gmail's own search for the mail a step would touch, in the account Discreto works on.
function gmailLink(search, account, label = "Open matching mail in Gmail") {
  // authuser picks the signed-in account by address; a /u/<address>/ path gives Gmail a 404.
  const who = account ? `?authuser=${encodeURIComponent(account)}` : "";
  const a = el("a", label, "gmail-link");
  a.href = `https://mail.google.com/mail/${who}#search/${encodeURIComponent(search)}`;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function approvalCard(r) {
  const kind = KINDS[r.tool] || { name: r.tool, cls: "" };
  const li = el("li", null, "card");
  const { title, facts, body } = describeStep(r);
  const top = el("div", null, "card-top");
  top.append(chip(kind.name, `kind ${kind.cls}`), el("strong", title, "card-title"));
  li.append(top);
  if (facts.length) {
    const row = el("div", null, "chips");
    row.append(...facts);
    li.append(row);
  }
  if (body) li.append(body);
  if (r.gmail_search) li.append(gmailLink(r.gmail_search, r.gmail_account));
  const exact = el("details");
  exact.append(el("summary", "Exact wording"), el("div", r.reason, "reason"));
  const tech = el("details");
  // Filled the first time it's opened: a big step's arguments are long, and rarely read.
  const raw = el("pre");
  tech.append(el("summary", "Technical details"), raw);
  tech.addEventListener("toggle", () => {
    if (tech.open && !raw.textContent) raw.textContent = typeof r.args === "string" ? r.args : JSON.stringify(r.args, null, 2);
  });
  li.append(exact, tech, el("div", `Proposed ${when(r.created)}`, "meta"));
  const actions = el("div", null, "actions");
  const status = el("div", null, "step-status");
  status.hidden = true;
  const isCall = r.tool === "calls.place";
  const approveBtn = button(isCall ? "Place this call" : "Approve", () => decide(true), "primary");
  const denyBtn = button("Deny", () => decide(false), "danger");
  actions.append(approveBtn, denyBtn);
  // Returns true when the step ran (or was denied) without an error. A second tap while it
  // runs gets the same answer, not a second request.
  let inFlight = null;
  const decide = (approve) => inFlight || (inFlight = decideOnce(approve).finally(() => { inFlight = null; }));
  const decideOnce = async (approve) => {
    approvalsRunning++;
    try { return await decideStep(approve); } finally {
      approvalsRunning--;
      if (!approvalsRunning && approvalsReloadDue) setTimeout(reloadApprovals, 3000);
    }
  };
  const decideStep = async (approve) => {
    actions.hidden = true;
    li.classList.add("working");
    status.hidden = false;
    status.className = "step-status";
    status.replaceChildren(el("span", null, "spinner"),
      el("span", approve && isCall ? " Placing the call..." : approve ? " Approved. Making the change in Gmail, big steps can take a minute..." : " Denying..."));
    let ok = true, final = false;
    try {
      const out = await api(`/api/approvals/${r.id}`, { method: "POST", body: { approve } });
      const res = out && out.result;
      if (res?.turn && chatId && res.chat_id === chatId) followJob(chatId, { turn: res.turn, title: res.title });
      if (!approve) status.textContent = "Denied. Nothing changed.";
      else if (res && res.error) { ok = false; final = true; status.textContent = `Failed: ${res.error}`; }
      else if (res && Array.isArray(res.failed) && res.failed.length) {
        // Some of it ran: that's not a plain Done, and Approve all stops here.
        ok = false; final = true;
        status.textContent = `Partly done. ${resultWords(r.tool, res)} ${res.failed.length} couldn't be changed: ${res.failed.map((x) => x.error || x).join("; ").slice(0, 300)}.${out.undo ? " You can undo what ran in Log." : ""}`;
      }
      else status.textContent = `Done. ${resultWords(r.tool, res)}${out.undo ? " You can undo it in Log." : ""}`;
    } catch (err) {
      if (err.status === 404) status.textContent = "Already decided, elsewhere or earlier.";
      else if (err.status === 409 && /already|decision|replaced/i.test(err.message)) {
        // Already ran (a step runs once), still running, replaced, or a decision's step: the
        // server says which. Still running or replaced isn't a success: Approve all stops there.
        status.textContent = err.message.replace(/ \(409\)$/, "");
        ok = !/failed|running|replaced/i.test(err.message);
        final = true;
      } else { ok = false; final = !err.cutOff; status.textContent = `Failed: ${err.message}`; }
    }
    li.classList.remove("working");
    li.classList.add(ok ? "done" : "failed");
    status.classList.add(ok ? "ok" : "bad");
    // Try again only when the request was cut off: a step that ran and failed is spent, and the
    // server would only say so. Ask Discreto to propose it again instead.
    if (!ok && !final) { actions.hidden = false; approveBtn.textContent = "Try again"; }
    else { actions.remove(); delete li.approve; }
    if (!ok && final) delete li.approve;
    const spent = !li.contains(actions);
    if (spent) { approvalsLeft = Math.max(0, approvalsLeft - 1); syncApprovalCounts(); }
    if (!ok && final && !/propose it again|running|replaced|Partly done/.test(status.textContent)) status.textContent += " Ask Discreto to propose it again.";
    refreshBadges();
    return ok;
  };
  if (!isCall) li.approve = () => decide(true);   // what Approve all runs: never a phone call
  li.append(status, actions);
  return li;
}

function resultWords(tool, res) {
  if (!res || typeof res !== "object") return "";
  if (tool === "calls.place") return res.placed ? `Calling ${res.recipient} now. Its chat shows the call; Stop there hangs up, and how it went is posted when it's over.` : "";
  const n = (x) => Number(x).toLocaleString();
  const bits = [];
  if (typeof res.changed === "number") bits.push(`${n(res.changed)} messages changed`);
  if (typeof res.kept === "number") bits.push(`${n(res.kept)} kept, ${n(res.for_review)} labeled for review`);
  if (res.left_inbox) bits.push(`${n(res.left_inbox)} left the inbox`);
  if (res.unstarred) bits.push(`${n(res.unstarred)} unstarred`);
  if (typeof res.deleted === "number") bits.push(`${n(res.deleted)} filters deleted`);
  if (Array.isArray(res.already_gone) && res.already_gone.length) bits.push(`${n(res.already_gone.length)} already gone`);
  if (res.filter_id && tool === "gmail.filter") bits.push(res.already_there ? "the same filter was already there, so it was kept" : "filter created");
  if (res.replaced_filter) bits.push("old filter deleted");
  if (res.filters_made) bits.push(`${n(res.filters_made)} filters recreated`);
  if (res.filters_deleted) bits.push(`${n(res.filters_deleted)} filters deleted`);
  if (res.labels_created) bits.push(`${n(res.labels_created)} labels added`);
  if (res.labels_renamed) bits.push(`${n(res.labels_renamed)} labels renamed`);
  if (res.labels_recolored && res.labels_recolored.length) bits.push(`${n(res.labels_recolored.length)} given the nearest color Gmail allows, since Gmail no longer accepts their old color`);
  if (res.labels_deleted) bits.push(`${n(res.labels_deleted)} labels deleted`);
  if (res.labels_changed) bits.push(`${n(res.labels_changed)} labels put back`);
  if (res.problems && res.problems.length) bits.push(`problems: ${res.problems.join("; ")}`);
  if (res.kept_replied) bits.push(`${n(res.kept_replied)} kept because you replied in their thread`);
  if (res.more_left) bits.push("more matched than one step covers, so another step is needed");
  return bits.length ? bits.join(", ") + "." : "";
}

// Memory

let memSeq = 0; // replies can land out of order while typing: only the latest search shows
async function loadMemory() {
  const q = $("memory-q").value.trim();
  const list = $("memory");
  const seq = ++memSeq;
  if (!list.children.length) list.append(el("li", "Loading...", "meta"));
  let facts;
  try { facts = await api(`/api/memory${q ? `?q=${encodeURIComponent(q)}` : ""}`); } catch (err) {
    list.querySelectorAll(":scope > li.meta").forEach((n) => { if (n.textContent === "Loading...") n.remove(); });
    throw err;
  }
  if (seq !== memSeq) return;
  clearError("memory");
  list.replaceChildren();
  if (!facts.length) list.append(el("li", q ? "Nothing matches." : "Nothing saved yet. Tell Discreto a preference in Chat, or add one above.", "meta"));
  // The server sends at most 200: say so, so older notes don't seem lost.
  if (facts.length >= 200) list.append(el("li", q ? "Showing the first 200 matches. Search for more words to narrow it." : "Showing your newest 200. Search to find older ones.", "meta"));
  const from = { you: "Added by you", card: "From card feedback", agent: "Learned in chat" };
  // Never the raw source id (a muted sender's reads "card-mute:alice@x.com|newsletter").
  const source = (s) => from[s] || (/^import:/.test(s || "") ? `Imported from ${MEMIMP_GUIDES[s.slice(7)]?.name || "another assistant"}`
    : /^card-mute:/.test(s || "") ? "From card feedback" : "Learned in chat");
  for (const f of facts) {
    const li = el("li");
    li.append(el("div", f.statement), el("div", `${source(f.source)} · ${since(f.created)}`, "meta"));
    const actions = el("div", null, "actions");
    // Forgetting can't be undone, so it takes a second tap.
    const forget = button("Forget", () => {}, "danger");
    armTwoTaps(forget, "Tap again to forget", async () => {
      forget.disabled = true;
      try { await api(`/api/memory/${f.id}`, { method: "DELETE" }); } catch (err) {
        forget.disabled = false;
        if (err.status !== 404) { showError("memory", err); return; }
      }
      loadMemory().catch((err) => showError("memory", err));
    });
    actions.append(forget);
    li.append(actions);
    list.append(li);
  }
}

$("memory-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const statement = $("memory-new").value.trim();
  const save = $("memory-form").querySelector("button[type=submit], button:not([type])");
  if (!statement || save?.disabled) return;   // a second tap or Enter while saving saves once
  if (save) save.disabled = true;
  try {
    await api("/api/memory", { method: "POST", body: { subject: "note", statement } });
    $("memory-new").value = "";
    await loadMemory();
    refreshBadges();
  } catch (err) { showError("memory", err); }
  finally { if (save) save.disabled = false; }
});

// Import memories from another assistant: pick it, follow its steps, paste or choose a file,
// untick what shouldn't come along, save. The enclave splits and checks the text and saves the
// notes as data; nothing goes anywhere else.
const memimp = { assistant: null, items: [] };
function memimpPick(a) {
  memimp.assistant = a;
  const g = MEMIMP_GUIDES[a];
  for (const b of $("memimp-pick").querySelectorAll("button")) b.setAttribute("aria-checked", String(b.dataset.a === a));
  $("memimp-steps").replaceChildren(...g.steps.map((s) => el("li", s)));
  $("memimp-prompt").textContent = MEMIMP_PROMPT;
  $("memimp-prompt-box").hidden = false;
  $("memimp-file-label").hidden = false;
  $("memimp-text").placeholder = `Paste ${g.name}'s answer here`;
  memimpReset();
}
function memimpReset() {
  memimp.seq = (memimp.seq || 0) + 1;   // a preview still on its way is for the old text
  memimp.items = [];
  $("memimp-list").hidden = true;
  $("memimp-list").replaceChildren();
  $("memimp-save-row").hidden = true;
  $("memimp-preview").disabled = !memimp.assistant || !$("memimp-text").value.trim();
}
function memimpCount() {
  const n = memimp.items.filter((i) => i.on).length;
  $("memimp-save").textContent = n === 1 ? "Save 1 memory" : `Save ${n} memories`;
  $("memimp-save").disabled = !n;
}
for (const b of $("memimp-pick").querySelectorAll("button")) b.addEventListener("click", () => memimpPick(b.dataset.a));
$("memimp-text").addEventListener("input", () => { $("memimp-msg").textContent = ""; memimpReset(); });
$("memimp-copy").addEventListener("click", async () => {
  const ok = await copyText(MEMIMP_PROMPT);
  $("memimp-copy").textContent = ok ? "Copied" : "Select and copy it";
  setTimeout(() => { $("memimp-copy").textContent = "Copy prompt"; }, 2000);
});
$("memimp-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    $("memimp-text").value = await textFromFile(file.name, await file.arrayBuffer());
    $("memimp-msg").textContent = `Read ${file.name}.`;
  } catch (err) { $("memimp-msg").textContent = err.message; }
  e.target.value = "";
  memimpReset();
});
$("memimp-preview").addEventListener("click", async () => {
  const text = $("memimp-text").value.slice(0, MEMIMP_MAX);
  if (!memimp.assistant || !text.trim()) return;
  $("memimp-preview").disabled = true;
  $("memimp-msg").textContent = "Reading it...";
  try {
    const mine = memimp.seq;
    const res = await api("/api/memory/import/preview", { method: "POST", body: { assistant: memimp.assistant, text } });
    if (mine !== memimp.seq) {
      if ($("memimp-msg").textContent === "Reading it...") $("memimp-msg").textContent = "";
      return;
    }
    memimp.items = res.items.map((i) => ({ ...i, on: !i.flag || i.flag === "inferred" }));
    const list = $("memimp-list");
    list.replaceChildren();
    for (const it of memimp.items) {
      const li = el("li", null, it.flag === "blocked" || it.flag === "secret" ? "blocked" : "");
      const box = el("input");
      box.type = "checkbox";
      box.checked = it.on;
      box.disabled = it.flag === "blocked" || it.flag === "secret";
      box.setAttribute("aria-label", it.statement);
      box.addEventListener("change", () => { it.on = box.checked; memimpCount(); });
      const body = el("div");
      body.append(el("div", it.statement));
      if (it.flag) body.append(el("div", MEMIMP_FLAGS[it.flag], "meta"));
      li.append(box, body);
      li.addEventListener("click", (ev) => { if (ev.target !== box && !box.disabled) { box.checked = !box.checked; box.dispatchEvent(new Event("change")); } });
      list.append(li);
    }
    list.hidden = !memimp.items.length;
    $("memimp-save-row").hidden = !memimp.items.length;
    memimpCount();
    const held = memimp.items.filter((i) => i.flag && i.flag !== "inferred").length;
    $("memimp-msg").textContent = !memimp.items.length ? "Found nothing to import. Paste the whole answer, one item per line."
      : `Found ${memimp.items.length}. Untick anything you don't want kept${held ? `; ${held} need a look` : ""}.${res.truncated || $("memimp-text").value.length > MEMIMP_MAX ? " The text was too long, so only the start was read." : ""}`;
  } catch (err) { $("memimp-msg").textContent = `Couldn't read it: ${err.message}`; }
  $("memimp-preview").disabled = false;
});
$("memimp-cancel").addEventListener("click", () => { $("memimp-text").value = ""; $("memimp-msg").textContent = ""; memimpReset(); });
$("memimp-save").addEventListener("click", async () => {
  const items = memimp.items.filter((i) => i.on).map(({ subject, statement }) => ({ subject, statement }));
  if (!items.length) return;
  $("memimp-save").disabled = true;
  try {
    const res = await api("/api/memory/import", { method: "POST", body: { assistant: memimp.assistant, items } });
    $("memimp-msg").textContent = `Saved ${res.added} ${res.added === 1 ? "memory" : "memories"} from ${MEMIMP_GUIDES[memimp.assistant].name}.` +
      (res.skipped ? ` ${res.skipped} left out as repeats or unsafe.` : "");
    $("memimp-text").value = "";
    memimpReset();
    await loadMemory();
    refreshBadges();
  } catch (err) {
    $("memimp-msg").textContent = `Couldn't save: ${err.message}`;
    $("memimp-save").disabled = false;
  }
});


// Archive: full exports from other assistants, read and kept in the enclave. Chats and files
// to browse, and one search across both. Imported text is shown as text; an assistant's reply
// goes through the same safe Markdown as Discreto's own.
const arch = { view: "chats", source: "", offset: 0, q: "", seq: 0, pick: null, polling: null };
const ARCH_NAMES = { chatgpt: "ChatGPT", claude: "Claude", grok: "Grok", muse: "Muse", other: "Other" };
const PAGE_N = 50;

function archPick(a) {
  arch.pick = a;
  for (const b of $("archive-pick").querySelectorAll("button")) b.setAttribute("aria-checked", String(b.dataset.a === a));
  $("archive-steps").replaceChildren(...EXPORT_GUIDES[a].steps.map((t) => el("li", t)));
  $("archive-file-row").hidden = false;
  $("archive-go").disabled = !$("archive-file").files.length;
}
for (const b of $("archive-pick").querySelectorAll("button")) b.addEventListener("click", () => archPick(b.dataset.a));
$("archive-file").addEventListener("change", () => { $("archive-go").disabled = !$("archive-file").files.length || !arch.pick; $("archive-msg").textContent = ""; });
$("memory-to-archive").addEventListener("click", () => showTab("archive"));

function archJobText(job) {
  const c = job.counts || {};
  const parts = [];
  if (c.chats || c.updated_chats) parts.push(`${c.chats || 0} chats${c.updated_chats ? ` (${c.updated_chats} updated)` : ""}`);
  if (c.files) parts.push(`${c.files} files`);
  if (job.state === "running") return `Reading the export in the enclave${parts.length ? `: ${parts.join(", ")} so far` : ""}...`;
  if (job.state === "failed") return `The import stopped: ${job.error || "unknown error"}`;
  const skipped = c.skipped_files ? ` ${c.skipped_files} files were too large or out of room and were left out.` : "";
  return parts.length ? `Imported ${parts.join(" and ")} from ${ARCH_NAMES[c.source] || "the export"}.${skipped}`
    : `Nothing new to import from that file.${skipped}`;
}

function archPoll() {
  clearTimeout(arch.polling);
  arch.polling = setTimeout(async () => {
    try {
      const s = await api("/api/archive", { quiet: true });
      arch.pollFails = 0;
      if (s.job) $("archive-msg").textContent = archJobText(s.job);
      if (s.job && s.job.running) { archPoll(); return; }
      $("archive-progress").hidden = true;
      $("archive-go").disabled = false;
      await loadArchive().catch((err) => showError("archive", err));
    } catch {
      // A few misses in a row (a restart, say): stop asking every 2 s and say so.
      arch.pollFails = (arch.pollFails || 0) + 1;
      if (arch.pollFails < 5) { archPoll(); return; }
      arch.pollFails = 0;
      $("archive-msg").textContent = "Couldn't check on the import. Open Archive again to see where it stands.";
      $("archive-go").disabled = false;
    }
  }, 2000 * Math.min(4, 1 + (arch.pollFails || 0)));
}

$("archive-go").addEventListener("click", async () => {
  const file = $("archive-file").files[0];
  if (!file || !arch.pick) return;
  $("archive-go").disabled = true;
  const bar = $("archive-progress");
  bar.hidden = false;
  bar.value = 0;
  $("archive-msg").textContent = `Sending ${file.name} (${bytesText(file.size)}) to the enclave...`;
  try {
    await uploadExport(file, EXPORT_GUIDES[arch.pick].source, (path, body) => api(path, { method: "POST", body }),
      (sent, total) => {
        bar.value = Math.round((sent / total) * 100);
        $("archive-msg").textContent = `Sending ${file.name}: ${bytesText(sent)} of ${bytesText(total)}. Keep this page open.`;
      });
    $("archive-file").value = "";
    $("archive-msg").textContent = "Reading the export in the enclave...";
    archPoll();
  } catch (err) {
    bar.hidden = true;
    $("archive-go").disabled = false;
    $("archive-msg").textContent = `Couldn't import: ${err.message}`;
  }
});

function archSources(sources, storage) {
  const box = $("archive-sources");
  box.replaceChildren();
  const keys = Object.keys(sources || {});
  if (!keys.length) {
    box.append(el("p", storage === "locked" ? "Unlock storage to see your archive." : "Nothing imported yet. Open Import an export to start.", "meta"));
    return;
  }
  for (const k of keys) {
    const v = sources[k];
    const d = el("div", null, "src");
    d.append(el("span", `${v.name}: ${v.chats} chats, ${v.files} files${v.bytes ? ` (${bytesText(v.bytes)})` : ""}`));
    const del = button("Delete", () => {}, "danger");
    armTwoTaps(del, "Tap again to delete", async () => {
      del.disabled = true;
      try { await api(`/api/archive/source/${k}`, { method: "DELETE" }); await loadArchive(); }
      catch (err) { del.disabled = false; showError("archive", err); }
    });
    d.append(del);
    box.append(d);
  }
}

function archItem(title, sub, onOpen, snippet) {
  const li = el("li");
  li.append(el("div", title, "t"));
  if (snippet) {
    const sn = el("div", null, "s");
    for (const p of snippetParts(snippet)) sn.append(p.hit ? el("mark", p.text) : document.createTextNode(p.text));
    li.append(sn);
  }
  if (sub) li.append(el("div", sub, "meta"));
  li.tabIndex = 0;
  li.addEventListener("click", onOpen);
  li.addEventListener("keydown", (e) => { if (e.key === "Enter") onOpen(); });
  return li;
}

async function loadArchive({ more = false } = {}) {
  const seq = ++arch.seq;
  if (!more) arch.offset = 0;
  const src = arch.source ? `source=${arch.source}&` : "";
  const list = $("archive-list");
  if (!more) {
    const s = await api("/api/archive");
    if (seq !== arch.seq) return;
    archSources(s.sources, s.storage);
    if (s.storage === "locked" && me && me.role !== "member") {   // nothing to list until unlock
      clearError("archive");
      list.replaceChildren();
      $("archive-more").hidden = true;
      return;
    }
    if (s.job && (s.job.running || !$("archive-msg").textContent)) $("archive-msg").textContent = archJobText(s.job);
    if (s.job && s.job.running) archPoll();
  }
  clearError("archive");
  let rows, kind;
  if (arch.q) {
    kind = "search";
    rows = await api(`/api/archive/search?${src}q=${encodeURIComponent(arch.q)}&offset=${arch.offset}`);
  } else {
    kind = arch.view;
    rows = await api(`/api/archive/${arch.view}?${src}offset=${arch.offset}&limit=${PAGE_N}`);
  }
  if (seq !== arch.seq) return;
  if (!more) list.replaceChildren();
  for (const r of rows) {
    const when = r.updated || r.created;
    if (kind === "chats") {
      list.append(archItem(r.title, `${ARCH_NAMES[r.source] || r.source} · ${r.messages} messages${when ? ` · ${since(when)}` : ""}`, () => openArchiveChat(r.id)));
    } else if (kind === "files") {
      list.append(archItem(r.name, `${ARCH_NAMES[r.source] || r.source} · ${bytesText(r.size)}${when ? ` · ${since(when)}` : ""}`, () => openArchiveFile(r.id)));
    } else {
      const sub = `${ARCH_NAMES[r.source] || r.source} · ${r.kind === "file" ? "file" : r.role === "user" ? "you" : "reply"}${r.created ? ` · ${since(r.created)}` : ""}`;
      list.append(archItem(r.title, sub, () => (r.kind === "file" ? openArchiveFile(r.file_id) : openArchiveChat(r.chat_id, r.idx)), r.snippet));
    }
  }
  arch.offset += rows.length;
  arch.hasMore = rows.length >= (kind === "search" ? 30 : PAGE_N);
  $("archive-more").hidden = !arch.hasMore;
  $("archive-note").textContent = !more && !rows.length ? (arch.q ? "Nothing matches." : "") : "";
  $("archive-chat").hidden = true;
  list.hidden = false;
}

// A long imported chat comes a page at a time (the server sends 300 messages); Show earlier
// and Show later fetch the next page on either side.
function archMsg(c, m) {
  const d = el("div", null, `am ${m.role === "user" ? "user" : ""}`);
  d.append(el("div", m.role === "user" ? "You" : m.role === "tool" ? "Tool" : ARCH_NAMES[c.source] || "Assistant", "who"));
  d.append(m.role === "user" ? el("div", m.text) : renderMarkdown(m.text));
  return d;
}
function archPager(c, id, first, last) {
  const box = $("archive-msgs");
  box.querySelectorAll(".am-more").forEach((b) => b.remove());
  const total = c.total ?? c.items.length;
  const pageButton = (label, start, before) => {
    const b = button(label, async () => {
      b.disabled = true;
      try {
        const more = await api(`/api/archive/chat/${encodeURIComponent(id)}?start=${start}`);
        const items = before ? more.items.filter((m) => m.idx < first) : more.items.filter((m) => m.idx > last);
        const nodes = items.map((m) => archMsg(c, m));
        if (before) {
          const anchor = box.querySelector(".am"), top = anchor ? anchor.getBoundingClientRect().top : 0;
          box.prepend(...nodes);
          if (anchor) window.scrollBy(0, anchor.getBoundingClientRect().top - top);   // stay in place
        } else box.append(...nodes);
        if (items.length) {
          if (before) first = items[0].idx; else last = items[items.length - 1].idx;
        }
        archPager(c, id, first, last);
      } catch (err) { b.disabled = false; showToast(`Couldn't load more: ${err.message}`); }
    }, "link am-more");
    return b;
  };
  if (first > 0) box.prepend(pageButton("Show earlier messages", Math.max(0, first - 300), true));
  if (last + 1 < total) box.append(pageButton("Show later messages", last + 1, false));
}
async function openArchiveChat(id, hitIdx) {
  const mine = arch.openSeq = (arch.openSeq || 0) + 1;
  try {
    const q = Number.isInteger(hitIdx) ? `?around=${hitIdx}` : "";
    const c = await api(`/api/archive/chat/${encodeURIComponent(id)}${q}`);
    if (mine !== arch.openSeq) return;   // a later tap opened something else
    $("archive-chat-title").textContent = c.title;
    $("archive-chat-meta").textContent = `${ARCH_NAMES[c.source] || c.source} · ${c.total ?? c.items.length} messages${c.created ? ` · started ${since(c.created)}` : ""}`;
    const box = $("archive-msgs");
    box.replaceChildren();
    let hitEl = null;
    for (const m of c.items) {
      const d = archMsg(c, m);
      if (m.idx === hitIdx) { d.classList.add("hit"); hitEl = d; }
      box.append(d);
    }
    if (c.items.length) archPager(c, id, c.items[0].idx, c.items[c.items.length - 1].idx);
    const fl = $("archive-chat-files");
    fl.replaceChildren(...c.files.map((f) => archItem(f.name, bytesText(f.size), () => openArchiveFile(f.id))));
    $("archive-list").hidden = true;
    $("archive-more").hidden = true;
    $("archive-chat").hidden = false;
    (hitEl || $("archive-chat")).scrollIntoView({ block: hitEl ? "center" : "start" });
  } catch (err) { showError("archive", err); }
}

const SHOW_INLINE = /^image\/(png|jpeg|gif|webp)$/;
function archShowDoc(title, meta, nodes) {
  $("archive-chat-title").textContent = title;
  $("archive-chat-meta").textContent = meta;
  $("archive-msgs").replaceChildren(...nodes);
  $("archive-chat-files").replaceChildren();
  $("archive-list").hidden = true;
  $("archive-more").hidden = true;
  $("archive-chat").hidden = false;
  $("archive-chat").scrollIntoView({ block: "start" });
}
async function openArchiveFile(id) {
  try {
    const f = await api(`/api/archive/file/${encodeURIComponent(id)}`);
    if (f.data && SHOW_INLINE.test(f.mime)) {
      const img = el("img");
      img.src = `data:${f.mime};base64,${f.data}`;
      img.alt = f.name;
      const save = el("a", "Save this file");
      save.href = img.src;
      save.download = f.name;
      archShowDoc(f.name, `${ARCH_NAMES[f.source] || f.source} · image`, [img, el("p", null), save]);
    } else if (f.data && /\.(md|markdown|txt|text|json|csv|html?|xml|ya?ml|log)$/i.test(f.name) && f.data.length < 4_000_000) {
      // A text file is shown, as text, not downloaded.
      let txt = "";
      try { txt = new TextDecoder().decode(Uint8Array.from(atob(f.data), (ch) => ch.charCodeAt(0))); } catch { txt = ""; }
      const save = el("a", "Save this file");
      save.href = `data:application/octet-stream;base64,${f.data}`;
      save.download = f.name;
      archShowDoc(f.name, `${ARCH_NAMES[f.source] || f.source} · text file`, [el("div", txt, "am"), el("p", null), save]);
    } else if (f.data) {
      const a = el("a");
      a.href = `data:application/octet-stream;base64,${f.data}`;
      a.download = f.name;
      document.body.append(a);
      a.click();
      a.remove();
    } else if (f.text) {
      archShowDoc(f.name, `${ARCH_NAMES[f.source] || f.source} · text file`, [el("div", f.text, "am")]);
    } else {
      $("archive-msg").textContent = `${f.name} was listed in the export, but its contents weren't in it.`;
    }
  } catch (err) { showError("archive", err); }
}

$("archive-back").addEventListener("click", () => { $("archive-chat").hidden = true; $("archive-list").hidden = false; $("archive-more").hidden = !arch.hasMore; });
$("archive-more").addEventListener("click", () => loadArchive({ more: true }).catch((err) => showError("archive", err)));
$("archive-source").addEventListener("change", () => { arch.source = $("archive-source").value; loadArchive().catch((err) => showError("archive", err)); });
for (const b of $("archive-view").querySelectorAll("button")) {
  b.addEventListener("click", () => {
    arch.view = b.dataset.v;
    for (const x of $("archive-view").querySelectorAll("button")) x.classList.toggle("on", x === b);
    $("archive-q").value = "";
    arch.q = "";
    loadArchive().catch((err) => showError("archive", err));
  });
}
let archTimer = null;
$("archive-q").addEventListener("input", () => {
  clearTimeout(archTimer);
  archTimer = setTimeout(() => { arch.q = $("archive-q").value.trim(); loadArchive().catch((err) => showError("archive", err)); }, 300);
});

// Import a saved database (one recovered from an old volume) into the unlocked storage.
$("import-file").addEventListener("change", (e) => { $("import-go").disabled = !e.target.files.length; });
$("import-go").addEventListener("click", async () => {
  const file = $("import-file").files[0];
  const msg = $("import-msg");
  if (!file) return;
  if (file.size > 64 * 1024 * 1024) { msg.textContent = "That file is larger than 64 MB."; return; }
  $("import-go").disabled = true;
  msg.textContent = `Importing ${file.name}...`;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const res = await api("/api/storage/import", { method: "POST", body: { data: btoa(bin), name: file.name } });
    const names = { facts: "memories", cards: "cards", approvals: "approvals", history: "history entries",
      episodes: "chat summaries", instances: "run records", kv: "settings" };
    const parts = Object.entries(res.tables).filter(([, c]) => c.added).map(([t, c]) => `${c.added} ${names[t] || t}`);
    msg.textContent = parts.length ? `Imported ${parts.join(", ")}.` : "Nothing new to import; it was all here already.";
    $("import-file").value = "";
    await loadMemory();
    refreshBadges();
  } catch (err) {
    msg.textContent = `Couldn't import: ${err.message}`;
    $("import-go").disabled = false;
  }
});

let memoryTimer = null;
$("memory-q").addEventListener("input", () => {
  clearTimeout(memoryTimer);
  memoryTimer = setTimeout(() => loadMemory().catch((err) => showError("memory", err)), 300);
});

// Log

const num = (n) => (n === null || n === undefined ? "?" : Number(n).toLocaleString());

function usageTable(rows) {
  const table = el("table", null, "usage");
  const head = el("tr");
  for (const h of ["Model", "Role", "Calls", "Tokens in", "Tokens out", "Time", "Tok/s"]) head.append(el("th", h));
  table.append(head);
  for (const r of rows) {
    const tr = el("tr");
    tr.append(el("td", r.model), el("td", r.role), el("td", num(r.calls)), el("td", num(r.tokens_in)),
      el("td", num(r.tokens_out)), el("td", `${((r.ms || 0) / 1000).toFixed(1)}s`), el("td", num(tokPerSec(r.tokens_out, r.ms))));
    table.append(tr);
  }
  const wrap = el("div", null, "table-wrap");
  wrap.append(table);
  return wrap;
}

function usageRows(byModel) {
  return Object.entries(byModel || {}).map(([model, m]) => ({ model, role: (m.roles || []).join(", "), ...m }));
}

function usageSummary(entries) {
  const byModel = {};
  let runs = 0;
  for (const e of entries) {
    if (e.kind !== "model-usage") continue;
    runs += 1;
    noteSpeed(e.data, `log:${e.id ?? e.ts}`); // background runs count toward each model's measured speed
    for (const [model, m] of Object.entries(e.data.by_model || {})) {
      const t = (byModel[model] ||= { calls: 0, tokens_in: 0, tokens_out: 0, ms: 0, roles: [] });
      t.calls += m.calls; t.tokens_in += m.tokens_in; t.tokens_out += m.tokens_out; t.ms += m.ms;
      for (const r of m.roles || []) if (!t.roles.includes(r)) t.roles.push(r);
    }
  }
  const box = $("log-usage");
  box.replaceChildren();
  if (!runs) return;
  box.append(el("strong", `Models used in the last ${runs} run${runs === 1 ? "" : "s"}`), usageTable(usageRows(byModel)));
}

const TOOL_WORDS = {
  "mail.search": "searched mail", "mail.read": "read a message", "mail.stats": "measured the mailbox",
  "mail.scan": "scanned the mailbox", "gmail.count": "counted matching mail", "gmail.filters": "listed Gmail filters",
  "gmail.archive": "archive", "gmail.label": "label mail", "gmail.filter": "new filter", "gmail.trash": "move to Trash",
  "gmail.filter_delete": "delete filters", "gmail.apply_filter": "apply a filter to past mail",
  "gmail.labels": "tidy labels", "approvals.list": "checked what waits for you", "history.search": "looked up past steps", "memory.read": "looked up memory", "memory.write": "saved to memory",
  "calls.place": "phone call", "calls.status": "checked a phone call",
  "cards.create": "made a card", "calendar.list": "read the calendar",
};
const toolWords = (t) => TOOL_WORDS[t] || t || "";
const first = (text, n = 220) => (text && text.length > n ? text.slice(0, n - 1) + "..." : text || "");
function parsePreview(p) { try { return JSON.parse(p); } catch { return null; } }

// One plain sentence per entry; the raw entry stays one tap away.
// The run a usage or error line is about; the server writes it without its slash ("triage").
function runName(run) {
  const r = String(run || "").replace(/^\//, "");
  return r === "triage" ? "Inbox check" : r === "chat" || !r ? "Chat" : r;
}

function logLine(e) {
  const d = e.data || {};
  switch (e.kind) {
    case "proposal":
      if (d.verdict === "ask") return { text: `Proposed for your approval: ${first(d.summary || toolWords(d.tool))}`, show: true };
      if (d.verdict === "deny") return { text: `Blocked by policy: ${toolWords(d.tool)} (${d.reason})`, show: true, bad: true };
      return { text: `Agent ${toolWords(d.tool)}`, show: false };
    case "undo":
      return { text: `You undid: ${first(d.of || toolWords(d.tool))}. ${first(d.summary || "")}`, show: true };
    case "approval":
      return { text: `You ${d.approved ? "approved" : "denied"}: ${first(d.summary || toolWords(d.tool))}`, show: true };
    case "result": {
      const r = parsePreview(d.preview);
      const err = r && r.error;
      if (err) return { text: `Failed, ${toolWords(d.tool)}: ${first(String(err))}`, show: true, bad: true };
      if (d.tool === "undo") return { text: `Undo done. ${resultWords(d.tool, r)}`, show: true };
      if (d.tool === "calls.place") return { text: `Phone call. ${resultWords(d.tool, r)}`, show: true };
      if (String(d.tool || "").startsWith("gmail.") && !["gmail.count", "gmail.filters"].includes(d.tool)) {
        return { text: `Done, ${toolWords(d.tool)}. ${resultWords(d.tool, r)}`, show: true };
      }
      return { text: `Agent ${toolWords(d.tool)}`, show: false };
    }
    case "model-usage": {
      const t = d.totals || {};
      return { text: `${runName(d.run)} via ${d.via || "?"}: ${num(t.calls)} model calls, ${((t.ms || 0) / 1000).toFixed(1)}s`, show: true, usage: true };
    }
    case "agent error": return { text: `${runName(d.run)} failed${d.via ? ` (via ${d.via})` : ""}${d.error ? `: ${first(d.error)}` : ""}`, show: true, bad: true };
    case "decision": return d.failed
      ? { text: `You chose "${first(d.chose || "")}", and a step failed`, show: true, bad: true }
      : { text: `You chose "${first(d.chose || "")}"`, show: true };
    case "archive": case "mailbox": case "connectors": case "calls": case "feed": case "members": {
      const what = { archive: "Archive", mailbox: "Mailbox", connectors: "Connectors", calls: "Phone calls", feed: "Feed", members: "People" }[e.kind];
      const bad = Boolean(d.error) || /fail/i.test(d.event || "");
      return { text: `${what}: ${d.event || "update"}${d.error ? `: ${first(d.error)}` : ""}`, show: true, bad };
    }
    case "mail-scan": return { text: `Mailbox scan ${d.event}${d.error ? `: ${first(d.error)}` : ""}`, show: true, bad: !!d.error };
    case "storage": return { text: `Storage ${d.event}${d.error ? `: ${first(d.error)}` : ""}`, show: true, bad: !!d.error };
    case "idle": return { text: `Idle stop: ${d.event}${d.idle_minutes ? ` after ${d.idle_minutes} minutes` : ""}${d.error ? `: ${first(d.error)}` : ""}`, show: true, bad: !!d.error };
    case "pause": return { text: d.paused ? "Agents paused" : "Agents resumed", show: true };
    case "google": return { text: `Gmail: ${d.event}`, show: true, bad: /failed/.test(d.event || "") };
    case "gmail-log": return { text: `Couldn't write the Gmail log entry: ${first(d.error)}`, show: true, bad: true };
    case "mcp":
      if (d.event) return { text: `Claude connector: ${d.event}`, show: true };
      return { text: `Claude used ${d.tool}`, show: false };
    default: return { text: `${e.kind} ${d.tool || d.event || ""}`, show: false };
  }
}

async function loadRuns() {
  const box = $("log-runs");
  let out;
  try { out = await api("/api/instances"); } catch { return; }
  box.replaceChildren(); // after the fetch, so two loads close together don't both draw
  const rows = out.instances || [];
  if (!rows.length) return;
  box.append(el("strong", "Discreto runs"));
  const table = el("table");
  const head = el("tr");
  for (const h of ["Version", "Started", "Ran for", "Ended"]) head.append(el("th", h));
  table.append(head);
  for (const r of rows.slice(0, 15)) {
    const tr = el("tr");
    const now = r.id === out.current;
    tr.append(el("td", `v${r.version}`), el("td", since(r.started)), el("td", duration(r.last_seen - r.started)),
      el("td", now ? "running now" : (r.ended || `last seen ${since(r.last_seen)}`), now ? "now" : ""));
    table.append(tr);
  }
  const wrap = el("div", null, "table-wrap");
  wrap.append(table);
  box.append(wrap);
  if (rows.some((r) => !r.ended && r.id !== out.current)) {
    box.append(el("div", "Runs with no end were stopped by an update or a restart; the time is up to their last check-in.", "meta"));
  }
}

// Approved steps, newest first, each with an Undo that reverses exactly the messages it changed.
let historyAll = false;
async function loadHistory() {
  const box = $("log-history");
  let rows;
  try { rows = await api("/api/history"); } catch { return; }
  box.replaceChildren();
  if (!rows.length) return;
  box.append(el("strong", "Approved steps"));
  box.append(el("p", "Tap a row for details. Undo reverses exactly what a step changed.", "meta"));
  const list = el("ul", null, "history");
  const shown = historyAll ? rows : rows.slice(0, 10);
  for (const r of shown) list.append(historyRow(r));
  box.append(list);
  if (rows.length > shown.length) {
    box.append(button(`Show all ${rows.length}`, () => { historyAll = true; loadHistory(); }, "link"));
  }
}

// One compact row per decided step: kind, title, one line of what happened, and a small Undo.
// Tapping the row opens the exact wording and what undo would do.
function historyRow(r) {
  const kind = KINDS[r.tool] || { name: r.tool, cls: "" };
  const li = el("li", null, "h-row");
  let title;
  try { title = describeStep(r).title; } catch { title = first(r.reason, 120); }
  const verb = r.status === "approved" ? "" : "Denied · ";
  const res = r.status === "approved" && r.result ? ` · ${resultWords(r.tool, r.result).replace(/\.$/, "")}` : "";
  // A button, so the row opens by keyboard and VoiceOver says whether it's open.
  const main = el("button", null, "h-main");
  main.type = "button";
  main.setAttribute("aria-expanded", "false");
  main.append(el("div", title, "h-title"), el("div", `${verb}${since(r.decided || r.created)}${res}`, "h-meta"));
  const side = el("div", null, "h-side");
  const detail = el("div", null, "h-detail");
  detail.hidden = true;
  if (r.can_undo && !r.undone) detail.append(el("div", `Undo would ${r.undo.charAt(0).toLowerCase()}${r.undo.slice(1)}`, "undo-would"));
  else if (r.status === "approved" && r.why_not && !r.undone) detail.append(el("div", `No undo: ${r.why_not}.`, "meta"));
  detail.append(el("div", r.reason, "meta"));
  main.addEventListener("click", () => {
    detail.hidden = !detail.hidden;
    li.classList.toggle("open", !detail.hidden);
    main.setAttribute("aria-expanded", String(!detail.hidden));
  });

  const note = (text, cls) => { side.replaceChildren(el("span", text, `h-note ${cls || ""}`)); };
  if (r.undone) {
    const ur = r.undo_result || {};
    note(ur.error ? "Undo failed" : `Undone ${since(r.undone)}`, ur.error ? "bad" : "ok");
    if (ur.error) detail.prepend(el("div", `Undo failed: ${ur.error}`, "bad"));
  } else if (r.can_undo) {
    let armed = 0, timer = null;
    // An earlier try that failed (or was cut off by a restart) says so, and the button offers it again.
    const earlier = r.undo_result?.error;
    if (earlier) detail.prepend(el("div", `Last undo failed: ${earlier}`, "bad"));
    const label = earlier ? "Try again" : "Undo";
    const b = button(label, async (e) => {
      e.stopPropagation();
      if (!armed) {
        armed = Date.now();
        b.textContent = "Confirm";
        detail.hidden = false;
        main.setAttribute("aria-expanded", "true");
        li.classList.add("open");
        timer = setTimeout(() => { armed = 0; b.textContent = label; }, 5000);
        return;
      }
      if (Date.now() - armed < 800) return; // the same double tap
      clearTimeout(timer);
      side.replaceChildren(el("span", null, "spinner"));
      try {
        const out = await api(`/api/history/${r.id}/undo`, { method: "POST" });
        const ur = out.result || {};
        note(ur.error ? "Undo failed" : "Undone", ur.error ? "bad" : "ok");
        if (!ur.error) detail.querySelector(".undo-would")?.remove();
        detail.prepend(el("div", ur.error ? `Undo failed: ${ur.error}` : `Undone. ${resultWords(r.tool, ur)}`, ur.error ? "bad" : "ok"));
        // A failed undo stays open on the server, so it can be tried again from here.
        if (ur.error) { armed = 0; b.textContent = "Try again"; side.append(b); }
      } catch (err) {
        // Cut off or refused before it ran: the button comes back so it can be tried again.
        armed = 0;
        b.textContent = "Try again";
        side.replaceChildren(b);
        detail.prepend(el("div", `Undo didn't run: ${err.message}`, "bad"));
      }
    }, "danger small");
    side.append(b);
  } else {
    note(r.status === "approved" ? "No undo" : "Denied");
  }
  li.append(chip(kind.name, `kind ${kind.cls}`), main, side, detail);
  return li;
}

async function loadLog() {
  // The check reads the whole file and may fail on its own: the entries still show.
  const [entries, check] = await Promise.all([api("/api/log"),
    api("/api/log/verify").catch(() => ({ ok: false, error: "couldn't check it just now" }))]);
  $("log-verify").textContent = check.ok
    ? `Run log intact: ${check.entries} entries since this run started, chain and signatures check out.`
    : `Run log check failed: ${check.error}`;
  loadRuns();
  loadHistory();
  loadSpeed().catch(() => {});
  const shown = entries.slice(-300);
  usageSummary(shown);
  logShown = shown;
  paintLog();
}

// The entries last loaded, so "Show every entry" redraws the list without asking Discreto again.
let logShown = [];
function paintLog() {
  const all = $("log-all").checked;
  const list = $("log");
  list.replaceChildren();
  let hidden = 0;
  for (const e of [...logShown].reverse()) {
    const line = logLine(e);
    if (!line.show && !all) { hidden += 1; continue; }
    const li = el("li", null, line.bad ? "bad" : "");
    li.append(el("div", line.text, "line"), el("div", since(e.ts), "meta"));
    const { user, ...data } = e.data;
    const det = el("details");
    det.append(el("summary", "Details"));
    // Built when first opened: 300 entries of formatted JSON up front slow the tab down.
    det.addEventListener("toggle", () => {
      if (!det.open || det.dataset.built) return;
      det.dataset.built = "1";
      if (e.kind === "model-usage") {
        det.append(usageTable(usageRows(data.by_model)));
        det.append(usageTable((data.calls || []).map((c) => ({ ...c, calls: 1, role: c.role + (c.fallback_from ? ` (fallback from ${c.fallback_from})` : "") + (c.error ? " (failed)" : "") }))));
      } else {
        det.append(el("pre", JSON.stringify({ kind: e.kind, task: e.task_id, ...data }, null, 2)));
      }
    });
    li.append(det);
    list.append(li);
  }
  if (hidden) list.append(el("li", `${hidden} routine agent steps hidden. Tick "Show every entry" to see them.`, "meta"));
}

// Speed: what Discreto timed in its enclave since it started, slowest first.
async function loadSpeed() {
  teleFlush();
  const t = await api("/api/telemetry");
  const box = $("log-speed");
  box.replaceChildren();
  const det = el("details", null, "speed");
  const ms = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
  const lp = t.load_p50 || {};
  const head = [`Speed since ${since(t.since)}`];
  if (lp.first_data) head.push(`page ready in ${ms(lp.first_data)}`);
  const slow = (t.client || []).find((r) => r.key === "/api/chat");
  if (slow) head.push(`chat replies ${ms(slow.p50)} typical`);
  const errs = (t.server_errors || []).length + (t.client_errors || []).length;
  if (errs) head.push(`${errs} recent errors`);
  det.append(el("summary", head.join(", ")));
  const table = (title, rows) => {
    if (!rows.length) return;
    det.append(el("div", title, "meta"));
    const tb = el("table", null, "usage");
    const hr = el("tr");
    for (const h of ["What", "Count", "Typical", "Slow (p95)", "Max"]) hr.append(el("th", h));
    tb.append(hr);
    for (const r of rows.slice(0, 15)) {
      const tr = el("tr", null, r.errors ? "bad" : "");
      tr.append(el("td", r.key + (r.errors ? ` (${r.errors} failed)` : "")), el("td", String(r.n)),
        el("td", ms(r.p50)), el("td", ms(r.p95)), el("td", ms(r.max)));
      tb.append(tr);
    }
    const wrap = el("div", null, "table-wrap");   // scrolls sideways on a phone, not the page
    wrap.append(tb);
    det.append(wrap);
  };
  table("On your device, end to end", t.client || []);
  table("Inside Discreto", (t.server || []).filter((r) => !r.key.startsWith("tool ")));
  table("Agent tools", (t.server || []).filter((r) => r.key.startsWith("tool ")));
  const errors = [...(t.client_errors || []).map((e) => `Page: ${e.message} (${e.where})`),
    ...(t.server_errors || []).map((e) => `Server: ${e.key} answered ${e.status}`)];
  if (errors.length) {
    det.append(el("div", "Recent errors", "meta"));
    const ul = el("ul", null, "speed-errors");
    for (const e of errors.slice(0, 10)) ul.append(el("li", e));
    det.append(ul);
  }
  const foot = [];
  if (t.memory_mb) foot.push(`peak memory ${Math.round(t.memory_mb)} MB`);
  if (t.threads) foot.push(`${t.threads} threads`);
  foot.push("kept in Discreto's memory only, cleared on restart");
  det.append(el("div", foot.join(", "), "meta"));
  box.append(det);
}

$("log-all").addEventListener("change", paintLog);

// Pause

let paused = false;
function paintPause(p) {
  paused = p;
  const b = $("pause");
  const label = paused ? "Agents are paused. Resume agents" : "Pause agents";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.setAttribute("aria-pressed", String(paused));
  b.classList.toggle("on", paused);
}
$("pause").addEventListener("click", async () => {
  const b = $("pause");
  b.disabled = true;
  try {
    const out = await api("/api/pause", { method: "POST", body: { paused: !paused } });
    paintPause(out.paused);
    // Resumed: messages that waited while agents were paused go out now.
    if (!out.paused && holdQueue) { holdQueue = false; sendNext(); }
  } catch (err) { showToast(err.message); }
  b.disabled = false;
});

// Verification details: what the shield in the rail vouches for.


function platformName(doc) {
  const t = (doc && doc.enclaveMeasurement && doc.enclaveMeasurement.measurement && doc.enclaveMeasurement.measurement.type) || "";
  if (t.includes("tdx") && t.includes("snp")) return "AMD SEV-SNP or Intel TDX";
  if (t.includes("tdx")) return "Intel TDX";
  if (t.includes("snp")) return "AMD SEV-SNP";
  return "";
}

function paintVerify(stateName) {
  const b = $("verify-btn");
  b.classList.remove("pending", "ok", "bad");
  b.classList.add(stateName);
  const label = stateName === "ok" ? "Enclave verified. Show what was checked"
    : stateName === "bad" ? "Enclave not verified. Show why" : "Checking the enclave";
  b.title = label;
  b.setAttribute("aria-label", label);
  // Not by colour alone: a failed check shows an exclamation mark in the shield, not a tick.
  const mark = b.querySelectorAll("svg path")[1];
  if (mark) mark.setAttribute("d", stateName === "bad" ? "M12 7.5v5M12 15.8v.4" : "M9 12l2 2 4-4");
}

// How a chat stays private, end to end: what the checks below protect.
const PRIVACY_POINTS = [
  "Your messages are encrypted to a key this page checked against the enclave's attestation.",
  "Discreto reads your mail inside the enclave, and keeps chats and memory on an encrypted disk. With a passkey, your data there has a key of its own.",
  "To answer, it sends mail text to the model you pick. Every model runs in Tinfoil's attested enclaves.",
  "If you connect Claude, Claude gets Discreto's answers, not your raw mail.",
];

function privacyExplainer() {
  const box = el("details", null, "vd-privacy");
  box.open = !localStorage.getItem("discreto.privacySeen");
  box.addEventListener("toggle", () => { if (!box.open) localStorage.setItem("discreto.privacySeen", "1"); });
  box.append(el("summary", "How your chats stay private"));
  const list = el("ul", null, "vd-points");
  for (const p of PRIVACY_POINTS) list.append(el("li", p));
  const flow = el("div", null, "vd-flow");
  const node = (title, lines) => {
    const n = el("div", null, "vd-node");
    n.append(el("div", title, "vd-node-t"));
    for (const l of lines) n.append(el("div", l, "meta"));
    return n;
  };
  flow.append(
    node("This page", ["Checks the attestation", "Encrypts to the enclave"]),
    el("span", "⇄", "vd-arrow"),
    node("Discreto enclave", ["Agent and mail tools", "Storage only your key opens"]),
    el("span", "⇄", "vd-arrow"),
    node("Model you pick", ["Tinfoil: attested enclave"]),
  );
  box.append(list, flow);
  return box;
}

// The checks the page ran, grouped the way they protect you. Each group is done when all
// of its steps passed.
const VERIFY_GROUPS = [
  { title: "Runtime is isolated", steps: ["verifyEnclave", "compareMeasurements"], badge: "Attested",
    lead: "Discreto runs inside genuine confidential hardware, and the code in it matches the signed release in your config repo.",
    key: ["Enclave code fingerprint", (d) => d.enclaveFingerprint],
    more: (d) => [
      ["text", "The hardware sends a measurement signed by the chip maker's keys. It covers the enclave and the code running in it, and this page checked both."],
      ["Hardware", platformName(d)],
      ["Enclave endpoint", d.enclaveHost],
      ["Measurement type", d.enclaveMeasurement?.measurement?.type],
      ...((d.enclaveMeasurement?.measurement?.registers) || []).map((r, i) => [`Register ${i}`, r]),
    ] },
  { title: "Data is encrypted", steps: ["verifyCertificate"], badge: "Attested",
    lead: "Your messages are encrypted to keys made inside the enclave, and this page checked those keys before sending anything.",
    key: ["Enclave encryption key", (d) => d.hpkePublicKey || d.tlsPublicKey],
    more: (d) => [
      ["text", "The attestation names the keys the enclave holds. What this page sends, and each reply, is encrypted to its post-quantum key when it has one (ML-KEM-768 with X25519), else to its HPKE key, so no one in between, Tinfoil or the cloud host included, can read it."],
      ["TLS key fingerprint", d.tlsPublicKey],
      ["HPKE public key", d.hpkePublicKey],
      ["Post-quantum key (SHA-256)", d.hpkePQKeyFingerprint],
    ] },
  { title: "Code is auditable", steps: ["fetchDigest", "verifyCode"], badge: "Verified",
    lead: "The code comes from your config repo, built by GitHub Actions and recorded in the Sigstore transparency log.",
    key: ["Source code fingerprint", (d) => d.codeFingerprint],
    more: (d) => {
      const repo = d.configRepo || CONFIG_REPO;
      return [
        ["text", "The config repo pins exactly what runs in the enclave. Sigstore shows the release was built from it by GitHub Actions, and gives the measurement the enclave must match."],
        ["Config repo", repo, `https://github.com/${repo}`],
        ["Release", d.releaseTag, d.releaseTag ? `https://github.com/${repo}/releases/tag/${encodeURIComponent(d.releaseTag)}` : ""],
        ["Release digest", d.releaseDigest],
        ["Sigstore", d.releaseDigest ? "View on Sigstore" : "", d.releaseDigest ? `https://search.sigstore.dev/?hash=${encodeURIComponent(d.releaseDigest)}` : ""],
      ];
    } },
];

const ROUTE_WORDS = { tinfoil: "Tinfoil", venice: "Venice", aci: "Phala" };

function atTime(v) {
  if (!v) return "";
  const d = typeof v === "number" ? new Date(v * 1000) : new Date(v);
  return isNaN(d) ? String(v) : d.toLocaleString();
}

// What the last answer's model ran on and what was checked about it, route by route.
// Only Tinfoil's own router is checked by Discreto on that route; the GPU checks behind
// each route are done by others, and the text says who.
function modelFacts(call) {
  const a = call.attestation || {};
  const name = modelById(call.model)?.label || call.model;
  const route = call.provider || a.provider || "tinfoil";
  if (route === "tinfoil" && !call.attestation) {
    return { ok: false, name, route, key: ["", ""], rows: [],
      lead: `${name} answered on Tinfoil, before Discreto kept a record of each check. Your next message will show it here.` };
  }
  if (route === "tinfoil") {
    const steps = Object.values(a.steps || {});
    // SDK 0.16 reports "passed"; 0.15 reported "success". A check where every step was only
    // skipped checked nothing, so at least one step must have passed.
    const passed = (x) => x === "success" || x === "passed";
    const ok = a.verified && steps.length && steps.every((x) => passed(x) || x === "skipped") && steps.some(passed);
    const repo = a.repo || "unknown";
    const registry = a.trust === "registry";
    const codeLink = repo === "unknown" ? "" : registry
      ? `https://registry.tinfoil.sh/${repo.split("@")[0]}`
      : a.release ? `https://github.com/${repo}/releases/tag/${encodeURIComponent(a.release)}` : `https://github.com/${repo}`;
    return {
      ok, name, route,
      lead: `${name} answered on Tinfoil. Before sending, Discreto checked Tinfoil's router enclave. The router checks the model's enclave before forwarding, and that enclave checks its NVIDIA GPUs at boot.`,
      key: ["Router enclave fingerprint", a.fingerprint],
      rows: [
        ["text", "The GPU check is chained to the model enclave's CPU attestation: if a GPU isn't in confidential computing mode, the enclave never starts, and the router only forwards to enclaves whose measurement matches their signed release. Discreto sees the model enclave's name, not its attestation."],
        ["Model", name],
        ["Served by", a.served_by],
        ["GPU", "NVIDIA, checked at boot by the model enclave (per Tinfoil)"],
        ["Router", a.router],
        ["Router hardware", a.platform],
        ["Router code", a.release ? `${repo} ${a.release}` : repo, codeLink],
        ["Vouched for by", registry ? "Tinfoil's public config registry" : a.trust === "repo" ? "GitHub release (older check)" : ""],
        ["Checked", atTime(a.verified_at)],
        ["Checked by", a.verifier ? `Tinfoil SDK ${a.verifier}, inside Discreto` : ""],
        ["How it chains", "Tinfoil's attestation docs", "https://docs.tinfoil.sh/verification/attestation-architecture"],
      ],
    };
  }
  if (route === "venice") {
    return {
      ok: Boolean(call.attestation) && a.nonce_bound !== false, name, route,
      lead: `${name} answered on Venice, encrypted end to end. Discreto checked Venice's Intel TDX quote and that the model's key was made in that enclave. Venice doesn't publish the code its enclave runs, so Discreto can't check which code read your message, and it doesn't check the NVIDIA GPU evidence on this route.`,
      key: ["Model key binding", a.key_binding],
      rows: [
        ["Model", name],
        ["Hardware", a.tee_provider ? `Intel TDX (${a.tee_provider})` : "Intel TDX"],
        ["GPU", "NVIDIA evidence not checked by Discreto"],
        ["TCB status", a.tcb_status],
        ["Bound to this request", a.nonce_bound ? "Yes" : a.nonce_bound === false ? "No" : ""],
        ...Object.entries(a.measurements || {}).slice(0, 6).map(([k, v]) => [k.toUpperCase(), String(v)]),
        ["Checked", atTime(a.checked_at)],
      ],
    };
  }
  const ident = Object.entries(a).filter(([k, v]) => typeof v === "string" && !["provider", "host", "keyset_digest", "tcb_status"].includes(k)).slice(0, 6);
  return {
    ok: Boolean(call.attestation) && a.nonce_bound !== false, name, route,
    lead: `${name} answered on Phala. Discreto checked the gateway's Intel TDX quote and pinned code. The gateway checks the NVIDIA GPU host and signs a receipt saying so, which Discreto checks.`,
    key: ["Gateway keyset digest", a.keyset_digest],
    rows: [
      ["Model", name],
      ["Gateway", a.host],
      ["Hardware", "Intel TDX"],
      ["GPU", "NVIDIA, checked by Phala's gateway"],
      ["TCB status", a.tcb_status],
      ["Bound to this request", a.nonce_bound ? "Yes" : a.nonce_bound === false ? "No" : ""],
      ...ident,
      ["Checked", atTime(a.checked_at)],
    ],
  };
}

function modelSection() {
  const calls = (lastCalls || []).filter((c) => c.role !== "worker");
  const call = [...calls].reverse().find((c) => !c.error) || [...calls].reverse()[0];
  const sec = el("details", null, "vd-sec");
  sec.open = true;
  const sum = el("summary");
  sum.append(el("span", "Model check", "vd-sec-t"));
  sec.append(sum);
  if (!call) {
    sum.append(el("span", "·", "vd-mark"));
    sec.append(el("p", "Send a message, and the model that answers it shows here with how it was checked.", "vd-lead"));
    return sec;
  }
  if (call.error) {
    sec.classList.add("failed");
    sum.append(el("span", "✗", "vd-mark"));
    sec.append(el("p", `${modelById(call.model)?.label || call.model} failed: ${call.error}`, "vd-err"));
    return sec;
  }
  const f = modelFacts(call);
  sec.classList.add(f.ok ? "success" : "pending");
  sum.append(el("span", f.ok ? "✓" : "·", "vd-mark"));
  sec.append(el("p", f.lead, "vd-lead"));
  if (f.key[1]) {
    const card = el("div", null, "vd-key");
    const head = el("div", null, "vd-key-h");
    head.append(el("span", f.key[0]));
    if (f.ok) head.append(el("span", "Attested ✓", "vd-badge"));
    card.append(head, el("div", f.key[1], "vd-key-v"));
    sec.append(card);
  }
  const rows = f.rows.filter(([, v]) => v);
  if (rows.length) {
    const more = el("details", null, "vd-more");
    const ms = el("summary", "Show additional info");
    more.addEventListener("toggle", () => { ms.textContent = more.open ? "Hide additional info" : "Show additional info"; });
    more.append(ms);
    const list = el("dl", null, "vd-facts");
    for (const [k, v, href] of rows) {
      if (k === "text") more.append(el("p", v, "meta"));
      else factRow(list, k, v, href);
    }
    more.append(list);
    sec.append(more);
  }
  return sec;
}

function factRow(list, k, v, href) {
  if (!v) return;
  list.append(el("dt", k));
  const dd = el("dd");
  if (href) {
    const a = el("a", v);
    a.href = href; a.target = "_blank"; a.rel = "noopener";
    dd.append(a);
  } else dd.append(el("span", v));
  list.append(dd);
}

function verifySection(g, doc) {
  const steps = doc.steps || {};
  const states = g.steps.map((k) => (steps[k] && steps[k].status) || "pending");
  const st = states.includes("failed") ? "failed" : states.every((x) => x === "success") ? "success" : "pending";
  const sec = el("details", null, `vd-sec ${st}`);
  sec.open = true;
  const sum = el("summary");
  sum.append(el("span", g.title, "vd-sec-t"), el("span", st === "success" ? "✓" : st === "failed" ? "✗" : "·", "vd-mark"));
  sec.append(sum);
  const err = g.steps.map((k) => steps[k]?.status === "failed" && steps[k].error).find(Boolean);
  sec.append(el("p", err || g.lead, err ? "vd-err" : "vd-lead"));
  const value = g.key[1](doc);
  if (value) {
    const card = el("div", null, "vd-key");
    const head = el("div", null, "vd-key-h");
    head.append(el("span", g.key[0]));
    if (st === "success") head.append(el("span", `${g.badge} ✓`, "vd-badge"));
    card.append(head, el("div", value, "vd-key-v"));
    sec.append(card);
  }
  const rows = g.more(doc).filter(([, v]) => v);
  if (rows.length) {
    const more = el("details", null, "vd-more");
    const ms = el("summary", "Show additional info");
    more.addEventListener("toggle", () => { ms.textContent = more.open ? "Hide additional info" : "Show additional info"; });
    more.append(ms);
    const list = el("dl", null, "vd-facts");
    for (const [k, v, href] of rows) {
      if (k === "text") more.append(el("p", v, "meta"));
      else factRow(list, k, v, href);
    }
    more.append(list);
    sec.append(more);
  }
  return sec;
}

function renderVerify() {
  const body = $("verify-body");
  const doc = verifyDoc || {};
  const ok = verifiedOk && Boolean(doc.securityVerified);
  const notYet = !ok && !verifyDoc && !verifyError;
  $("verify-title").textContent = ok ? "Enclave verified" : notYet ? "Not checked yet" : "Enclave not verified";
  body.replaceChildren();
  const banner = el("div", null, `vd-banner ${ok ? "ok" : notYet ? "" : "bad"}`);
  banner.append(el("p", ok
    ? "Discreto runs in a hardware enclave. This page sent nothing until the checks below passed."
    : notYet ? "Discreto isn't running, so there's no enclave to check yet. This page checks it before it sends anything or lets you sign in."
    : `This page did not send anything to Discreto, because a check failed${verifyError ? `: ${verifyError}` : "."}`));
  if (platformName(doc)) banner.append(el("p", `Hardware attested by: ${platformName(doc)}`, "vd-hw"));
  body.append(banner, privacyExplainer());
  for (const g of VERIFY_GROUPS) body.append(verifySection(g, doc));
  body.append(modelSection());
  const facts = el("dl", null, "vd-facts vd-run");
  factRow(facts, "Checked", doc.verifiedAt ? new Date(doc.verifiedAt).toLocaleString() : "");
  if (doc.verifier && doc.verifier.version) factRow(facts, "Checked by", `Tinfoil verifier ${doc.verifier.version}, running in this page`);
  factRow(facts, "Page", `Discreto v${PAGE_VERSION}`);
  // A release can update only the page, so the server can be on an older version.
  if (runInfo && runInfo.version) factRow(facts, "Server", `Discreto v${runInfo.version}${runInfo.started ? `, since ${since(runInfo.started)}` : ""}`);
  if (runInfo && runInfo.idleMinutes) factRow(facts, "Idle stop", `after ${runInfo.idleMinutes} minutes without use`);
  body.append(facts);
  const raw = el("details", null, "vd-raw");
  raw.append(el("summary", "Full verification record"));
  const pre = el("pre", JSON.stringify(doc, null, 2));
  raw.append(pre, button("Copy", async (e) => {
    try { await navigator.clipboard.writeText(pre.textContent); e.target.textContent = "Copied"; } catch {}
  }));
  body.append(raw);
}

$("ctx-meter").addEventListener("click", () => {
  const m = $("ctx-meter");
  m.classList.add("show");
  setTimeout(() => m.classList.remove("show"), 3000);
});
$("verify-btn").addEventListener("click", () => { renderVerify(); $("verify-dialog").showModal(); });
$("verify-close").addEventListener("click", () => $("verify-dialog").close());
$("verify-dialog").addEventListener("click", (e) => { if (e.target === $("verify-dialog")) $("verify-dialog").close(); });

// On a phone-sized page outside the iPhone app, the tabs go to the bottom of the screen,
// in thumb reach as in the app, and the shield and pause move to a slim bar at the top.
const phoneWidth = matchMedia("(max-width: 640px)");
const phoneTop = document.createElement("div");
phoneTop.className = "phone-top";
phoneTop.hidden = true;
document.querySelector("#app .content").prepend(phoneTop);
// The gear and pause sit together at the right of the slim top bar.
const phoneEnd = document.createElement("div");
phoneEnd.className = "phone-end";
phoneTop.append(phoneEnd);
// Before sign-in the same shield sits in the page's top bar, so it looks the same before
// and after.
function placeRail() {
  const phone = phoneWidth.matches && !inApp;
  const rail = document.querySelector("#app .rail");
  document.documentElement.classList.toggle("phone-tabs", phone);
  if ($("app").hidden) $("topbar").append($("verify-btn"));
  else if (phone) phoneTop.prepend($("verify-btn"));
  else rail.prepend($("verify-btn"));
  if (phone) phoneEnd.append($("settings-btn"), $("pause"));
  else rail.append($("settings-btn"), $("pause"));
  phoneTop.hidden = !phone;
}
placeRail();
phoneWidth.addEventListener("change", placeRail);
// While a text box has focus the keyboard is up, so the bottom bar steps aside for it.
const TYPED = "textarea, input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit])";
document.addEventListener("focusin", (e) => {
  if (e.target instanceof Element && e.target.matches(TYPED)) document.documentElement.classList.add("typing");
});
document.addEventListener("focusout", () => setTimeout(() => {
  const a = document.activeElement;
  if (!(a instanceof Element && a.matches(TYPED))) document.documentElement.classList.remove("typing");
  settleScroll();
}, 0));
// iPhone Safari lets the page scroll past its end while the keyboard is up, and leaves it
// there once the keyboard closes: the chat slides under the top buttons and the chat box
// floats mid-screen. Once nothing is being typed, bring the page back to its real end.
function pageEnd() {
  const seen = Math.max(window.innerHeight, window.visualViewport?.height ?? 0);
  return Math.max(0, document.documentElement.scrollHeight - seen);
}
function settleScroll() {
  if (document.documentElement.classList.contains("typing")) return;
  const end = pageEnd();
  if (window.scrollY > end + 1) window.scrollTo(0, end);
}
window.visualViewport?.addEventListener("resize", () => setTimeout(settleScroll, 50));
window.addEventListener("resize", () => setTimeout(settleScroll, 50));
window.addEventListener("scrollend", settleScroll);

// Pull to refresh in Safari's view inside the iPhone app, which has none of its own. The
// app opens the page with ?shell=safari; Safari itself has pull to refresh, so only then.
if (new URLSearchParams(location.search).get("shell") === "safari") {
  const NEED = 80;
  const pull = el("div", null, "pull-refresh");
  const ico = el("span", "\u21bb", "pull-ico");
  pull.setAttribute("aria-hidden", "true");
  pull.append(ico);
  document.body.append(pull);
  let y0 = null, dy = 0;
  const draw = () => {
    pull.style.transform = `translateY(${Math.min(dy, NEED * 1.5) * 0.6 - 44}px)`;
    ico.style.transform = `rotate(${dy * 3}deg)`;
    pull.classList.toggle("show", dy > 8);
    pull.classList.toggle("ready", dy >= NEED);
  };
  document.addEventListener("touchstart", (e) => {
    const t = e.target instanceof Element ? e.target : null;
    // A pull that starts in a box scrolled down inside the page scrolls that box back up.
    let inner = false;
    for (let n = t; n && n !== document.body; n = n.parentElement) if (n.scrollTop > 0) { inner = true; break; }
    const free = !inner && !t?.closest("textarea, input, select, dialog, .model-menu, .suggestions");
    y0 = window.scrollY <= 0 && e.touches.length === 1 && free ? e.touches[0].clientY : null;
    dy = 0;
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (y0 === null) return;
    dy = window.scrollY > 0 ? 0 : Math.max(0, e.touches[0].clientY - y0);
    draw();
  }, { passive: true });
  const end = () => {
    if (y0 !== null && dy >= NEED) {
      pull.classList.add("busy");
      location.reload();
    } else {
      dy = 0;
      draw();
    }
    y0 = null;
  };
  document.addEventListener("touchend", end, { passive: true });
  document.addEventListener("touchcancel", () => { y0 = null; dy = 0; draw(); }, { passive: true });
}

// The iPhone app's tab bar, Home Screen actions and Siri call in here.
if (inApp) {
  document.documentElement.classList.add("in-ios-app");
  globalThis.discretoShell = Object.freeze({
    showTab(name) { if (!$("app").hidden && PAGES.includes(name)) showTab(name); },
    // A new chat with the question typed in. It waits for Send, so nothing goes out unseen.
    // A half-typed message is kept, in its chat: the question goes after it, on a new line.
    ask(text) {
      if ($("app").hidden) return;
      const typed = $("chat-input").value.trim();
      if (typed) { showTab("chat"); $("chat-input").focus(); } else startChat();
      const q = String(text || "");
      $("chat-input").value = (typed ? `${typed}\n${q}` : q).slice(0, 4000);
      autoGrow();
    },
    newChat() { if (!$("app").hidden) startChat(); },
    async refresh() {
      if ($("app").hidden) return;
      await refreshBadges();
      const name = tabFromHash();
      if (loaders[name]) await loaders[name]().catch((err) => showError(name, err));
    },
  });
}

$("blocked-retry").addEventListener("click", () => location.reload());

if (SHARED) {
  for (const id of ["remember", "storage-remember"]) {
    const box = $(id);
    box.checked = false; box.disabled = true; box.hidden = true;
    box.parentElement.lastChild.textContent = "Keys aren't remembered on a github.io address.";
  }
}

// "Remember on this device" keeps keys unencrypted, so where a passkey can lock them
// with Face ID or Touch ID instead (offered once signed in), the box isn't shown.
async function paintRemember() {
  if (SHARED) return;
  const passkeyFirst = hasVault() || (!localStorage.getItem("discreto.passkeyDeclined") && await passkeysAvailable());
  for (const id of ["remember", "storage-remember"]) {
    $(id).checked = false;
    $(id).parentElement.hidden = passkeyFirst;
  }
}

// Boot

(async () => {
  if (FRAMED) return;
  // A new device picks up the encrypted keys from the config repo; Touch ID or
  // Face ID with the synced passkey opens them.
  // "Forget" on this device also stops that, until keys are saved here again.
  // A device whose keys also came from there follows a newer copy made for this site.
  // The keys' copy and the health check go out together: they don't depend on each other.
  const up = isUp();
  // An invited person's device keeps its own passkey: the owner's published keys aren't for it.
  const memberHere = Boolean(INVITE) || isMemberDevice();
  // Pausing is the owner's: on an invited person's device it stays out of view from the start,
  // not only once who they are has loaded.
  if (memberHere) $("pause").hidden = true;
  const pub = !memberHere && !localStorage.getItem(SKIP_PUBLISHED) ? publishedVault(CONFIG_REPO) : null;
  const adopt = async () => { if (pub) adoptVault(bootVault = await pub); };
  if (!(await up)) { await adopt(); if (memberHere) showMemberStopped(); else showStopped(); noteNotHere(); return; }
  // Checking the enclave doesn't need the keys' copy, so it no longer waits for GitHub.
  const verified = verify();
  await adopt();
  if (!(await verified)) return;
  // A newer Discreto than this page: reload now, before any Face ID, not after signing in.
  const tag = String(verifyDoc?.releaseTag || "").replace(/^v/, "");
  if (/^\d+\.\d+\.\d+$/.test(tag)) checkPageVersion(tag);
  await paintRemember();
  if (INVITE) showInvite();
  else if (memberHere && !token) showMemberLogin(true);
  else if (token) await start();
  else showLogin();
})();
