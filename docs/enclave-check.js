// The enclave check with the Tinfoil SDK 2.x (web/vendor/tinfoil-2.1.0.js), behind the small
// interface the page and scripts/verify_attestation.mjs used with SDK 1.4.0: new SecureClient
// ({ enclaveURL, configRepo }), ready(), getVerificationDocument() and fetch().
//
// What 2.x checks: the enclave's fresh attestation (a new nonce each time), the hardware quote
// against Tinfoil's signed policy for that machine (firmware and microcode minimums included),
// the release's Sigstore provenance for the pinned GitHub config repo, and that the keys it
// seals to are the attested ones. In a browser every request body and its answer are sealed
// to the enclave's attested HPKE key (EHBP), the post-quantum one when the enclave offers it.
//
// getVerificationDocument() keeps the 1.4.0 field names the page shows (steps, fingerprints,
// release), and adds the SDK's own report as `report`.
// Way back to 1.4.0: point app.js and verify_attestation.mjs at vendor/tinfoil-1.4.0.js again
// (git revert of the commit that added this file); nothing on the server changes.
import { EnclaveHTTPClient, SDK_VERSION } from "./vendor/tinfoil-2.1.0.js?v=1";

export const SDK = `tinfoil-js ${SDK_VERSION}`;
const SNP = "https://tinfoil.sh/predicate/sev-snp-guest/v2";
const TDX = "https://tinfoil.sh/predicate/tdx-guest/v2";

function status(s) {
  if (!s) return { status: "pending" };
  if (s.status === "passed") return { status: "success" };
  if (s.status === "failed") return { status: "failed", error: s.message || "failed" };
  if (s.status === "skipped") return { status: "skipped" };
  return { status: "pending" };
}

function worst(...xs) {
  for (const k of ["failed", "pending", "skipped"]) {
    const hit = xs.find((x) => x.status === k);
    if (hit) return hit;
  }
  return xs[0];
}

function measurement(m) {
  if (!m) return undefined;
  if (m.platform === "sev-snp") return { type: SNP, registers: [m.launch].filter(Boolean) };
  const regs = ["mrtd", "rtmr0", "rtmr1", "rtmr2", "rtmr3"].map((k) => m[k]).filter(Boolean);
  return { type: TDX, registers: regs };
}

async function sha256Hex(hex) {
  if (!hex || hex.length % 2) return "";
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function fingerprint(m) {
  if (!m || !m.registers.length) return "";
  if (m.registers.length === 1) return m.registers[0];
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(m.type + m.registers.join("")));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

// The SDK report (its JSON form) in the shape the page reads.
export async function toDoc(report, configRepo, host) {
  const r = report ? JSON.parse(JSON.stringify(report)) : { steps: [] };
  const by = Object.fromEntries((r.steps || []).map((s) => [s.layer, status(s)]));
  const f = r.verified_facts;
  const p = r.partial_facts || {};
  const code = measurement(f ? f.code_measurement : p.expected && p.expected.code_measurement);
  const enclave = measurement(f ? f.enclave_measurement : p.measured && p.measured.cpu_measurement);
  const key = (id) => ((f && f.crypto_material) || []).find((c) => c.id === id)?.data || "";
  return {
    configRepo: (f && f.config_repo) || configRepo,
    enclaveHost: host,
    releaseTag: f ? f.code_tag : undefined,
    releaseDigest: f ? f.code_digest : undefined,
    codeMeasurement: code,
    enclaveMeasurement: enclave ? { measurement: enclave } : undefined,
    codeFingerprint: await fingerprint(code),
    enclaveFingerprint: await fingerprint(enclave),
    tlsPublicKey: key("tls"),
    hpkePublicKey: key("hpke"),
    // Bodies are sealed to this one when the enclave offers it (ML-KEM-768 with X25519); shown
    // by its SHA-256, since the key itself is about 1,200 bytes.
    hpkePQKeyFingerprint: await sha256Hex(key("hpke-pq")),
    securityVerified: Boolean(f) && !Object.values(by).some((s) => s.status === "failed"),
    freshnessExpiresAt: f ? f.freshness_expires_at : undefined,
    verifiedAt: r.metadata && r.metadata.verified_at,
    verifier: { name: SDK, version: r.metadata && r.metadata.verifier ? r.metadata.verifier.version : "" },
    steps: {
      fetchDigest: by.provenance || status(),
      verifyCode: by.provenance || status(),
      verifyEnclave: worst(by.envelope || status(), by.quote || status()),
      compareMeasurements: by.policy || status(),
      verifyCertificate: by.policy || status(),
    },
    report: r,
  };
}

async function latestRelease(repo) {
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: "application/vnd.github+json" } });
  } catch (err) {
    throw new Error(`Failed to fetch the latest release of ${repo}: ${err && err.message ? err.message : err}`);
  }
  if (!res.ok) throw new Error(`Failed to fetch the latest release of ${repo}: GitHub answered ${res.status}`);
  const tag = (await res.json()).tag_name;
  if (typeof tag !== "string" || !tag) throw new Error(`Failed to fetch the latest release of ${repo}: no tag`);
  return tag;
}

function reportIn(err) {
  for (let e = err, i = 0; e && i < 8; e = e.cause, i++) if (e.report) return e.report;
  return undefined;
}

export class SecureClient {
  constructor({ enclaveURL, configRepo }) {
    this.host = new URL(enclaveURL).host;
    this.configRepo = configRepo;
    this.client = null;
    this.doc = undefined;
  }

  async ready() {
    try {
      this.client = await EnclaveHTTPClient.create(this.host, { kind: "repoPin", repo: this.configRepo },
        { transport: { kind: "ehbp" } });
    } catch (err) {
      this.doc = await toDoc(reportIn(err), this.configRepo, this.host);
      const name = err && err.name ? err.name : "Error";
      let msg = err && err.message ? err.message : String(err);
      const step = this.doc.report.steps?.find((s) => s.status === "failed");
      if (step && step.message && !msg.includes(step.message)) msg += `: ${step.message}`;
      throw new Error(`${name}: ${msg}`);
    }
    this.doc = await toDoc(this.client.currentVerification(), this.configRepo, this.host);
    // As 1.4.0 did: the enclave must run the config repo's latest release, not an older signed
    // one. While a release rolls out, the release is published shortly before the enclave
    // restarts on it; the page waits that out (app.js isRolloutGap) and never accepts the old.
    const latest = await latestRelease(this.configRepo);
    if (this.doc.releaseTag !== latest) {
      this.doc.securityVerified = false;
      this.doc.steps.fetchDigest = { status: "failed", error: `the latest release is ${latest}` };
      this.client = null;
      throw new Error(`Code measurement mismatch: the enclave runs ${this.doc.releaseTag || "an unknown release"}, ` +
        `and the latest release of ${this.configRepo} is ${latest}`);
    }
  }

  async getVerificationDocument() {
    return this.doc;
  }

  fetch(url, init) {
    if (!this.client) return Promise.reject(new Error("the enclave isn't verified"));
    return this.client.fetch(url, init);
  }
}
