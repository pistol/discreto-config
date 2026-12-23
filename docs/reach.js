// Can this device reach Discreto at all? Answers the Start page's "why isn't it up" question
// live, even while Discreto is stopped, without sending anything about the person.
//
// probe() is a no-cors request: it resolves on any answer from the host (even an error page)
// and fails only when the network never reaches it (a VPN or firewall that drops the host,
// no DNS, no route). It reads nothing and carries no cookies or keys.

// Tinfoil's own always-on hosts. If neither answers, this network can't reach Tinfoil at all.
export const TINFOIL_HOSTS = ["https://atc.tinfoil.sh/", "https://tinfoil.sh/"];

// How long after GitHub says Start finished before the page calls it a network problem.
export const GRACE_MS = 25000;

export const NO_TINFOIL = "This network can't reach Tinfoil, where Discreto runs. If you're on a VPN, try split tunneling or turn it off, then reload.";
export const NO_DISCRETO = "Discreto is running, but this network can't reach it. If you're on a VPN, try split tunneling or turn it off, then reload.";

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
    return { ok: run.conclusion === "success", url: run.html_url };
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

// What the page says when Discreto's health check isn't answering. healthUrl is Discreto's own
// /healthz: reaching it no-cors means the host answers this network (it may still be starting).
// started: true once GitHub says the Start run succeeded, at startedAt (ms).
export async function diagnose(healthUrl, { started = false, startedAt = 0, now = Date.now(), ...opts } = {}) {
  if (!(await tinfoilReachable(opts))) return NO_TINFOIL;
  if (started && now - startedAt >= GRACE_MS && !(await probe(healthUrl, opts))) return NO_DISCRETO;
  return null;
}
