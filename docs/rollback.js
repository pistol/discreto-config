// Storage rollback check, kept apart from app.js so it can be tested on its own.
// gen: the unlock count Discreto reports for its volume; seen: the highest this device has seen.
// A lower count than before means an older copy of the volume was brought back.
export function generationCheck(gen, seen) {
  if (typeof gen !== "number" || !Number.isFinite(gen) || gen < 1) return { keep: seen, rolledBack: false };
  if (gen < seen) return { keep: seen, rolledBack: true };
  return { keep: gen, rolledBack: false };
}
