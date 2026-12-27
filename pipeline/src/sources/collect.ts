import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import pLimit from "p-limit";
import { collectSource } from "./adapters";
import { clusterCandidates, type ClusterSummary } from "./cluster";
import { sanitizeText, toCandidate, type Candidate } from "./normalize";
import type { AdapterContext, RawItem, SourceDef } from "./types";

export interface SourceRun { sourceId: string; ok: boolean; items: number; error?: string; }
export interface CollectResult { generatedAt: string; candidates: Candidate[]; clusters: ClusterSummary[]; sourceRuns: SourceRun[]; }

export async function collectAll(input: { sources: SourceDef[]; workDir: string; ctx: AdapterContext; now?: Date; concurrency?: number }): Promise<CollectResult> {
  const now = input.now ?? new Date();
  const limit = pLimit(input.concurrency ?? 6);
  const active = input.sources.filter((s) => s.enabled);
  const results = await Promise.all(active.map((source) => limit(async () => {
    try {
      const items = await collectSource(source, input.ctx);
      const added: Candidate[] = [];
      const snaps: Array<{ path: string; raw: RawItem & { fullText: string } }> = [];
      for (const raw of items) {
        const probe = toCandidate(raw, source, { now, fullTextPath: "" });
        const snapshotPath = join("snapshots", source.id, `${probe.id}.txt`);
        snaps.push({ path: snapshotPath, raw: { ...raw, fullText: sanitizeText(raw.fullText || raw.excerpt, 20_000) } });
        added.push({ ...probe, fullTextPath: snapshotPath });
      }
      return { run: { sourceId: source.id, ok: true, items: items.length } as SourceRun, added, snaps };
    } catch (err) {
      return { run: { sourceId: source.id, ok: false, items: 0, error: err instanceof Error ? err.message : String(err) } as SourceRun, added: [] as Candidate[], snaps: [] as Array<{ path: string; raw: RawItem & { fullText: string } }> };
    }
  })));
  const sourceRuns = results.map((r) => r.run);
  const collected = results.flatMap((r) => r.added);
  const snapshots = new Map(results.flatMap((r) => r.snaps.map((s) => [s.path, s.raw] as const)));
  const dedup = new Map<string, Candidate>();
  for (const c of collected) {
    const existing = dedup.get(c.id);
    if (!existing || c.scoreSignals.sourceWeight > existing.scoreSignals.sourceWeight) dedup.set(c.id, c);
  }
  const clustered = clusterCandidates([...dedup.values()]);
  for (const c of clustered.candidates) {
    const raw = snapshots.get(c.fullTextPath);
    if (!raw) continue;
    const path = join(input.workDir, c.fullTextPath);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `Title: ${raw.title}\nURL: ${raw.url}\n\n${raw.fullText}\n`, "utf8");
  }
  const result: CollectResult = { generatedAt: now.toISOString(), candidates: clustered.candidates, clusters: clustered.clusters, sourceRuns };
  mkdirSync(input.workDir, { recursive: true });
  writeFileSync(join(input.workDir, "candidates.json"), JSON.stringify(result, null, 2), "utf8");
  return result;
}
