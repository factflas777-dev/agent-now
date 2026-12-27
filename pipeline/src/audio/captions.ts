export const MIN_CHUNK_SEC = 0.35;

export function chunkWords(text: string): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const count = Math.min(3, Math.max(1, Math.ceil(words.length / 4)));
  const base = Math.floor(words.length / count); const extra = words.length % count;
  const out: string[] = []; let idx = 0;
  for (let c = 0; c < count; c++) { const size = base + (c < extra ? 1 : 0); out.push(words.slice(idx, idx + size).join(" ")); idx += size; }
  return out;
}

export function apportionDurations(chunks: string[], totalSec: number): number[] {
  const n = chunks.length; if (n === 0) return [];
  if (!(totalSec > 0)) throw new Error("totalSec must be positive");
  const floor = Math.min(MIN_CHUNK_SEC, totalSec / n);
  const weights = chunks.map((c) => Math.max(1, c.replace(/\s+/g, "").length));
  const durs = new Array<number>(n).fill(0); const pinned = new Set<number>(); let remaining = totalSec;
  for (let iter = 0; iter <= n; iter++) {
    const weightSum = weights.reduce((sum, w, i) => (pinned.has(i) ? sum : sum + w), 0);
    let changed = false;
    for (let i = 0; i < n; i++) {
      if (pinned.has(i)) continue;
      const d = remaining * (weights[i]! / weightSum);
      if (d < floor - 1e-12) { pinned.add(i); durs[i] = floor; remaining -= floor; changed = true; }
    }
    if (!changed) { for (let i = 0; i < n; i++) if (!pinned.has(i)) durs[i] = remaining * (weights[i]! / weightSum); break; }
  }
  const sum = durs.reduce((a, b) => a + b, 0);
  durs[n - 1] = Math.max(floor, durs[n - 1]! + (totalSec - sum));
  return durs;
}
