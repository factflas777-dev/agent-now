import { expect, it } from "vitest";
import { clusterCandidates } from "../../src/sources/cluster";
import type { Candidate } from "../../src/sources/normalize";

const c = (id: string, title: string, entities: string[], sourceId = id): Candidate => ({ id, sourceId, category: "open_weight", title, url: `https://e.com/${id}`, canonicalUrl: `https://e.com/${id}`, publishedAt: "2026-12-27T00:00:00.000Z", author: null, excerpt: "", fullTextPath: "", clusterId: id, clusterSources: [sourceId], entities, company: null, contextOnly: false, scoreSignals: { sourceWeight: 1, clusterSize: 1, recencyHours: 1, officialPrimary: true } });

it("merges same repo/model and similar titles, but not unrelated same-company stories", () => {
  const result = clusterCandidates([
    c("a", "DeepSeek V4 released", ["company:deepseek", "model:deepseek-v4"]),
    c("b", "DeepSeek V4 is here", ["company:deepseek", "model:deepseek-v4"]),
    c("c", "DeepSeek V4 released today", ["company:deepseek"]),
    c("d", "OpenAI cuts API prices", ["company:openai"]),
    c("e", "OpenAI launches new agent", ["company:openai"])
  ]);
  expect(new Set(result.candidates.slice(0, 3).map((x) => x.clusterId)).size).toBe(1);
  expect(result.candidates[3]!.clusterId).not.toBe(result.candidates[4]!.clusterId);
  expect(result.clusters.find((x) => x.candidateIds.includes("a"))?.sourceIds.length).toBe(3);
});
