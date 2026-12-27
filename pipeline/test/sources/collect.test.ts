import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { collectAll } from "../../src/sources/collect";

it("collects sources, isolates failures, writes snapshots and clusters", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "collect-"));
  const sources = [
    { id: "s1", name: "S1", url: "https://example.com/1", adapter: "rss" as const, category: "model_labs" as const, weight: 1, contextOnly: false, enabled: true, official: true },
    { id: "s2", name: "S2", url: "https://example.com/2", adapter: "rss" as const, category: "community" as const, weight: 0.6, contextOnly: false, enabled: true, official: false },
    { id: "bad", name: "Bad", url: "https://bad.example/rss", adapter: "rss" as const, category: "community" as const, weight: 0.5, contextOnly: false, enabled: true, official: false }
  ];
  const xml = (title: string, link: string) => `<rss><channel><item><title>${title}</title><link>${link}</link><description>Body</description><pubDate>Sun, 27 Dec 2026 03:00:00 GMT</pubDate></item></channel></rss>`;
  const ctx = { getText: async (u: string) => { if (u.includes("bad")) throw new Error("boom"); return xml("DeepSeek-V4 launch", u.endsWith("/2") ? "https://example.com/post-2" : "https://example.com/post"); }, getJson: async () => { throw new Error("unused"); }, renderPage: async () => ({ finalUrl: "", html: "" }) };
  const result = await collectAll({ sources, workDir, ctx, now: new Date("2026-12-27T04:00:00Z") });
  expect(result.candidates).toHaveLength(2);
  expect(new Set(result.candidates.map((x) => x.clusterId)).size).toBe(1);
  expect(result.sourceRuns.find((r) => r.sourceId === "bad")?.ok).toBe(false);
  expect(readFileSync(join(workDir, "candidates.json"), "utf8")).toContain("DeepSeek-V4 launch");
  const snapshot = readFileSync(join(workDir, result.candidates[0]!.fullTextPath), "utf8");
  expect(snapshot).toContain("Body");
});
