import { normalizeTitle, type Candidate } from "./normalize";

export interface ClusterSummary { clusterId: string; candidateIds: string[]; sourceIds: string[]; title: string; entities: string[]; score: number; }
export const CLUSTER_THRESHOLD = 0.62;

export function titleTrigrams(title: string): Set<string> {
  const s = ` ${normalizeTitle(title)} `; const out = new Set<string>();
  for (let i = 0; i < s.length - 2; i++) out.add(s.slice(i, i + 3));
  return out;
}
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0; let inter = 0; for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}
export function clusterCandidates(input: Candidate[]): { candidates: Candidate[]; clusters: ClusterSummary[] } {
  const candidates = structuredClone(input).sort((a, b) => b.scoreSignals.sourceWeight - a.scoreSignals.sourceWeight || a.id.localeCompare(b.id));
  const clusters: Array<{ id: string; members: Candidate[]; keys: Set<string>; grams: Array<Set<string>>; }> = [];
  for (const c of candidates) {
    const keys = c.entities.filter((e) => !e.startsWith("company:"));
    const grams = titleTrigrams(c.title);
    const match = clusters.find((cl) => keys.some((k) => cl.keys.has(k)) || cl.grams.some((g) => jaccard(g, grams) >= CLUSTER_THRESHOLD));
    if (match) {
      c.clusterId = match.id; match.members.push(c); keys.forEach((k) => match.keys.add(k)); match.grams.push(grams);
    } else {
      clusters.push({ id: c.id, members: [c], keys: new Set(keys), grams: [grams] });
    }
  }
  const summaries: ClusterSummary[] = clusters.map((cl) => {
    const ids = [...new Set(cl.members.flatMap((m) => m.clusterSources))];
    for (const m of cl.members) { m.clusterSources = ids; m.scoreSignals.clusterSize = cl.members.length; m.clusterId = cl.id; }
    return { clusterId: cl.id, candidateIds: cl.members.map((m) => m.id), sourceIds: ids, title: cl.members[0]!.title, entities: [...cl.keys], score: Math.max(...cl.members.map((m) => m.scoreSignals.sourceWeight)) + (ids.length - 1) * 0.35 };
  });
  return { candidates, clusters: summaries };
}
