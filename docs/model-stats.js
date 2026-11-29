// Intelligence and typical speed for the chat models, shown in the model menu.
// Intelligence: Artificial Analysis Intelligence Index v5.0.2 (artificialanalysis.ai),
// as a share of Claude Opus 5.5 at max effort, which scores 59. Read 2026-11-29.
// Speed: Artificial Analysis's median output speed in tokens per second, measured at
// other providers (none of Tinfoil, Phala or Venice is benchmarked there), so the menu
// prefers the speed measured on this Discreto once a model has a few replies.
// Update these by hand when the index or the catalog moves; nothing here is fetched.
export const OPUS = { name: "Claude Opus 5.5", score: 59 };
export const STATS_READ = "Nov 29, 2026";

const BASE = {
  kimi: { score: 47, tps: 36 },
  glm: { score: 32, tps: 79 },
  deepseek: { score: 32, tps: 181 },
  inkling: { score: 31, tps: 103 },
  // Index v5 is mostly multi-step agent work, where these two score 0, so their number
  // looks harsher than they feel in a short chat.
  gemma: { score: 4, tps: 36, weak: true },
  gptoss: { score: 4, tps: 200, weak: true },
  llama: { score: null, tps: 64 },
};

const BY_ID = {
  "kimi-k3-1-pro": "kimi", "e2ee-kimi-k3-1-pro-p": "kimi", "phala-kimi-k3-1-pro": "kimi",
  "glm-5-3": "glm", "phala-glm-5-3": "glm",
  "deepseek-v4-1-flash": "deepseek", "phala-deepseek-v4-1-flash": "deepseek",
  "inkling-2-small": "inkling", "gemma4-31b": "gemma", "gpt-oss-120b": "gptoss", "llama3-3-70b": "llama",
};

// { pct, weak, tps } for a model id, or null when it isn't in the table.
export function statsFor(id) {
  const b = BASE[BY_ID[id]];
  if (!b) return null;
  return { pct: b.score == null ? null : Math.round((b.score / OPUS.score) * 100), weak: !!b.weak, tps: b.tps };
}
