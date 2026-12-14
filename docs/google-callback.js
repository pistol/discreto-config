import { ENCLAVE_URL } from "./config.js";

const q = new URLSearchParams(location.search);
const out = new URLSearchParams();
for (const k of ["state", "code", "scope", "error"]) if (q.has(k)) out.set(k, q.get(k));
let target = null;
try {
  const u = new URL(ENCLAVE_URL);
  if (u.protocol === "https:" && out.has("state")) target = `${u.origin}/google/callback?${out}`;
} catch {}
if (target) location.replace(target);
else document.getElementById("msg").textContent = "This sign-in link is incomplete. Go back to Discreto and choose Sign in with Google again.";
