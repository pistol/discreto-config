// Can this device reach Discreto at all? Answers the Start page's "why isn't it up" question
// live, even while Discreto is stopped, without sending anything about the person.
//
// probe() is a no-cors request: it resolves on any answer from the host (even an error page)
// and fails only when the network never reaches it (a VPN or firewall that drops the host,
// no DNS, no route). It reads nothing and carries no cookies or keys.

// Tinfoil's own always-on hosts. If neither answers, this network can't reach Tinfoil at all.
export const TINFOIL_HOSTS = ["https://atc.tinfoil.sh/", "https://tinfoil.sh/"];

// How long after GitHub says Start finished the page looks for Discreto itself, whatever
// Tinfoil's check says.
export const GRACE_MS = 25000;

export const NO_TINFOIL = "This network can't reach Tinfoil, where Discreto runs. If you're on a VPN, try split tunneling or turn it off, then reload.";
export const NO_DISCRETO = "Discreto is running, but this network can't find it. Some networks remember a missing address for up to 30 minutes. Try cellular, or turn off your VPN if you use one. This page keeps trying.";

export async function probe(url, { timeoutMs = 6000, fetchFn = fetch } = {}) {
  try {
    const signal = timeoutMs && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
    await fetchFn(url, { mode: "no-cors", cache: "no-store", credentials: "omit", signal });
    return true;
  } catch {
    return false;
  }
}

// Discreto's own health check, read the way the page reads it (a normal request, so the browser
// must be allowed to read the answer). Says how it failed, so the Start page can name the cause:
// timeout (no answer in time: a slow route, like a VPN), blocked (the browser got no readable
// answer: dropped on the way, a content blocker, or a page opened from another address than the
// one Discreto allows), status (an HTTP error, with its code) or answer (something that isn't
// Discreto's health check).
export async function checkHealth(url, { timeoutMs = 6000, fetchFn = fetch, now = () => Date.now() } = {}) {
  const t0 = now();
  try {
    const signal = timeoutMs && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
    const r = await fetchFn(url, { cache: "no-store", signal });
    if (!r.ok) return { ok: false, why: "status", status: r.status, ms: now() - t0 };
    let body = null;
    try { body = await r.json(); } catch { /* not JSON */ }
    if (!body || body.ok !== true) return { ok: false, why: "answer", ms: now() - t0 };
    return { ok: true, ms: now() - t0 };
  } catch (err) {
    const name = err?.name || "";
    return { ok: false, why: name === "TimeoutError" || name === "AbortError" ? "timeout" : "blocked", ms: now() - t0 };
  }
}

// One line on a failed health check, for the Start page.
export function healthWords(fail, timeoutMs = 6000) {
  if (!fail || fail.ok) return "";
  if (fail.why === "timeout") return `no answer within ${Math.round(timeoutMs / 1000)} s (a slow route, like a VPN)`;
  if (fail.why === "status") return `it answered with an HTTP ${fail.status} error`;
  if (fail.why === "answer") return "something other than Discreto answered";
  return "this browser got no readable answer (dropped on the way, a content blocker, or this page opened from another address than Discreto allows)";
}

export const UP_NOT_HERE = (fail, timeoutMs) => `Discreto is running, but this browser's check of it failed: ${healthWords(fail, timeoutMs)}. This page keeps trying every 5 seconds.`;

// Is Discreto up? Asked of Tinfoil's always-on attestation service, never of Discreto's own
// address. Tinfoil takes that address out of DNS while Discreto is stopped, and a router that is
// asked for it then may remember "doesn't exist" for up to 30 minutes, long after Discreto is up
// (Dec 29: the Start page counted to 221 s on WiFi while cellular worked). So nothing here may
// look the address up until this says "up". It decides only when to look: the enclave check
// (enclave-check.js) is the same either way. Tinfoil is told which instance is meant, no more.
const ATTESTATIONS = "https://atc.tinfoil.sh/attestation";
export async function tinfoilSays(enclaveUrl, { timeoutMs = 5000, fetchFn = fetch } = {}) {
  try {
    const signal = timeoutMs && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
    const r = await fetchFn(ATTESTATIONS, {
      method: "POST", cache: "no-store", credentials: "omit", signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enclaveUrl: new URL(enclaveUrl).origin }),
    });
    const text = await r.text();
    if (r.ok) return JSON.parse(text).domain === new URL(enclaveUrl).host ? "up" : "unknown";
    return r.status === 500 && /failed to build attestation/i.test(text) ? "down" : "unknown";
  } catch {
    return "unknown";
  }
}

// While waiting for a start: may the page look for Discreto itself yet? Yes once Tinfoil sees it,
// or GitHub's Start run (which ends when Discreto answers GitHub) finished a while ago. If neither
// can say, after longer than a start takes (44 to 70 s, Dec 2026), so a fault in Tinfoil's check
// never keeps a running Discreto out of reach.
export const BLIND_MS = 75000, DOUBT_MS = 180000;
export function mayLook({ says, t0, startedAt = 0, now = Date.now() }) {
  if (says === "up") return true;
  if (startedAt && (says === "unknown" || now - startedAt >= GRACE_MS)) return true;
  return now - t0 >= (says === "unknown" ? BLIND_MS : DOUBT_MS);
}

// Discreto is up (since upAt) and this browser's own check still fails: what to say, or null to
// keep waiting. Its address may exist a little before Discreto answers, so not at once.
const NOT_FOUND_MS = 15000, NOT_HERE_MS = 45000;
export async function whyNotHere(healthUrl, { fail, upAt, now = Date.now(), checkMs = 6000, ...opts }) {
  if (!fail || fail.ok || !upAt || now - upAt < NOT_FOUND_MS) return null;
  if (fail.why !== "blocked" && now - upAt < NOT_HERE_MS) return null;
  if (!(await probe(healthUrl, opts))) return (await tinfoilReachable(opts)) ? NO_DISCRETO : NO_TINFOIL;
  return now - upAt >= NOT_HERE_MS ? UP_NOT_HERE(fail, checkMs) : null;
}

// Whether a request may go to Discreto's address now, for every call outside the start wait.
// Discreto stops after an hour without use, so for 45 minutes after a use that worked it goes
// straight there. After that, or once Discreto stopped answering or said it's stopping or
// updating, Tinfoil is asked first. The time of the last use is kept across reloads.
const USED_KEY = "discreto.lastUse";
export const FRESH_MS = 45 * 60 * 1000;
const SAID_UP_MS = 30000, SAID_DOWN_MS = 3000;
export function createGate(enclaveUrl, { store = globalThis.localStorage, now = () => Date.now(), says = tinfoilSays } = {}) {
  let doubt = false, last = "", lastAt = 0, asking = null;
  const usedAt = () => { try { return Number(store.getItem(USED_KEY)) || 0; } catch { return 0; } };
  const keep = (t) => { try { if (t) store.setItem(USED_KEY, String(t)); else store.removeItem(USED_KEY); } catch { /* private mode */ } };
  return {
    // unknown: what to answer when Tinfoil's check can't say (its fault mustn't lock Discreto out).
    async open({ unknown = true, timeoutMs = 5000 } = {}) {
      const age = now() - usedAt();
      if (!doubt && age >= 0 && age < FRESH_MS) return true;
      if (!last || now() - lastAt >= (last === "up" ? SAID_UP_MS : SAID_DOWN_MS)) {
        // Calls made side by side share one question.
        await (asking ||= says(enclaveUrl, { timeoutMs }).then((s) => { last = s; lastAt = now(); }).finally(() => { asking = null; }));
      }
      return last === "up" || (last === "unknown" && unknown);
    },
    // Whether Tinfoil's last answer was that Discreto isn't up.
    saidDown: () => last === "down",
    // A call Discreto counts as use worked.
    used() { if (!doubt) keep(now()); },
    // It stopped answering, or said it's about to go away.
    doubt() { doubt = true; keep(0); },
    // It answers its health check as usual. seen: just found up after a start or on opening the
    // page, so the calls that follow at once needn't ask Tinfoil again.
    sure({ seen = false } = {}) { doubt = false; if (seen) { last = "up"; lastAt = now(); } },
  };
}

export async function tinfoilReachable(opts = {}) {
  const got = await Promise.all(TINFOIL_HOSTS.map((u) => probe(u, opts)));
  return got.some(Boolean);
}

// Did the Start run GitHub got at or after since (ms) finish, and how? null while it runs or
// before it's listed. The token needs Actions read on the repo, which Start already has.
export async function startRun(repo, workflow, token, since, { fetchFn = fetch } = {}) {
  try {
    const r = await fetchFn(`https://api.github.com/repos/${repo}/actions/workflows/${workflow}/runs?event=workflow_dispatch&per_page=5`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" }, cache: "no-store",
    });
    if (!r.ok) return null;
    const runs = ((await r.json()).workflow_runs || [])
      .filter((x) => Date.parse(x.created_at) >= since - 15000 && /deploy/i.test(x.display_title || x.name || ""));
    const run = runs.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
    if (!run || run.status !== "completed") return null;
    // A run that ends in seconds found Discreto running or starting and did nothing, so its end
    // doesn't say Discreto answers; a real start takes 44 s or more.
    const real = Date.parse(run.updated_at) - Date.parse(run.created_at) >= 35000;
    return { ok: run.conclusion === "success", url: run.html_url, real };
  } catch {
    return null;
  }
}

// A start or update GitHub is running now (queued or in progress): when it began, in ms, or 0.
// Start waits on it instead of asking for another, so a second tap doesn't fire a second run.
export async function activeStart(repo, workflow, token, { fetchFn = fetch, now = Date.now() } = {}) {
  try {
    const r = await fetchFn(`https://api.github.com/repos/${repo}/actions/workflows/${workflow}/runs?event=workflow_dispatch&per_page=10`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" }, cache: "no-store",
    });
    if (!r.ok) return 0;
    const live = ((await r.json()).workflow_runs || []).filter((x) =>
      ["queued", "in_progress", "waiting", "pending", "requested"].includes(x.status) &&
      /deploy|update/i.test(x.display_title || x.name || "") &&
      now - Date.parse(x.created_at) < 15 * 60 * 1000);
    return live.length ? Math.min(...live.map((x) => Date.parse(x.created_at))) : 0;
  } catch {
    return 0;
  }
}
