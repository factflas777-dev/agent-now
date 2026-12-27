import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FixtureTtsProvider } from "../../src/audio/fixtureTts";
import { buildTimeline, type TimelineInputSegment } from "../../src/audio/service";
import { loadConfig } from "../../src/config";
import { DraftScriptSchema, EditorialPlanSchema, FactCheckResultSchema } from "../../src/editorial/schemas";
import { CLUSTER_THRESHOLD, jaccard, titleTrigrams } from "../../src/sources/cluster";
import type { CollectResult } from "../../src/sources/collect";
import type { Candidate } from "../../src/sources/normalize";

const root = process.cwd();
const dir = join(root, "pipeline", "test", "fixtures", "day-001");
const readFixture = <T>(...parts: string[]): T => JSON.parse(readFileSync(join(dir, ...parts), "utf8")) as T;
const cfg = loadConfig(root, {});
const collected = readFixture<CollectResult>("candidates.json");
const plan = EditorialPlanSchema.parse(readFixture("model", "plan.json"));
const drafts = plan.drafts.map((pd) => ({
  plan: pd,
  script: DraftScriptSchema.parse(readFixture("model", `${pd.draftId}.script.json`)),
  factCheck: FactCheckResultSchema.parse(readFixture("model", `${pd.draftId}.factcheck.json`))
}));
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

describe("fixture day-001", () => {
  it("matches the editorial schemas, word budgets and metadata limits", () => {
    expect(plan.day).toBe("2026-12-27");
    expect(drafts.map((d) => [d.plan.draftId, d.plan.slot, d.plan.format])).toEqual([
      ["2026-12-27-auto-001", "auto", "single_explainer"],
      ["2026-12-27-approval-001", "approval", "roundup"]
    ]);
    for (const { plan: pd, script, factCheck } of drafts) {
      const budget = cfg.pipeline.formats[script.format];
      expect(script.draftId).toBe(pd.draftId);
      expect(script.format).toBe(pd.format);
      expect(factCheck.draftId).toBe(pd.draftId);
      expect(factCheck.verdict).toBe("pass");
      expect(factCheck.claimChecks.every((c) => c.supported)).toBe(true);
      expect(script.loop.enabled).toBe(true);
      expect(script.scenes.length).toBeGreaterThanOrEqual(3);
      const total = script.scenes.reduce((n, s) => n + words(s.narration), 0);
      expect(total).toBeGreaterThanOrEqual(budget.minWords);
      expect(total).toBeLessThanOrEqual(budget.maxWords);
      for (const s of script.scenes) {
        expect(s.captionLines.join(" ")).toBe(s.narration);
        for (const line of s.captionLines) { expect(words(line)).toBeLessThanOrEqual(12); expect(words(line)).toBeGreaterThanOrEqual(2); }
      }
      expect(script.metadata.youtubeTitle.length).toBeLessThanOrEqual(100);
      expect(script.metadata.youtubeTags.join(",").length).toBeLessThanOrEqual(500);
      expect(script.metadata.youtubeDescription.length).toBeLessThanOrEqual(5000);
      expect(script.metadata.hashtags.length).toBeGreaterThanOrEqual(3);
      expect(script.metadata.hashtags.length).toBeLessThanOrEqual(5);
      expect(script.metadata.aiDisclosureRequired).toBe(true);
      // middle scenes carry the screenshots (first/last become loop bookends)
      const shots = script.scenes.filter((s) => s.visual.type === "source_screenshot").map((s) => s.id);
      expect(shots.length).toBeGreaterThanOrEqual(1);
      for (const id of shots) { expect(script.scenes[0]!.id).not.toBe(id); expect(script.scenes[script.scenes.length - 1]!.id).not.toBe(id); }
    }
  });

  it("backs every auto narration number and claim with verbatim snapshot evidence", () => {
    const byId = new Map(collected.candidates.map((c) => [c.id, c]));
    const snap = (c: Candidate): string => readFileSync(join(dir, c.fullTextPath), "utf8");
    const auto = drafts.find((d) => d.plan.slot === "auto")!;
    const numbers = [...new Set(auto.script.scenes.flatMap((s) => s.narration.match(/\b\d+(?:[.,]\d+)*\b/g) ?? []))];
    expect(numbers).toEqual(["128"]);
    const claimText = auto.script.claims.map((c) => `${c.text} ${c.quote}`).join(" ");
    for (const n of numbers) expect(claimText).toContain(n);
    for (const batch of drafts) {
      const story = collected.candidates.filter((c) => batch.plan.storyIds.some((id) => byId.get(id)?.clusterId === c.clusterId));
      expect(story.length).toBeGreaterThanOrEqual(1);
      for (const claim of batch.script.claims) {
        const source = story.find((c) => c.url === claim.sourceUrl || c.canonicalUrl === claim.sourceUrl);
        expect(source, `claim source ${claim.sourceUrl}`).toBeTruthy();
        expect(snap(source!)).toContain(claim.quote);
      }
      for (const check of batch.factCheck.claimChecks) {
        const source = story.find((c) => c.url === check.sourceUrl || c.canonicalUrl === check.sourceUrl);
        expect(source, `fact-check source ${check.sourceUrl}`).toBeTruthy();
        expect(snap(source!)).toContain(check.evidenceQuote);
      }
    }
  });

  it("produces exact-frame timelines with in-sync captions and non-silent loop boundaries", async () => {
    const expected: Record<string, { durationSec: number; words: number }> = {
      "2026-12-27-auto-001": { durationSec: 47.2, words: 115 },
      "2026-12-27-approval-001": { durationSec: 69, words: 168 }
    };
    for (const { script } of drafts) {
      const segments: TimelineInputSegment[] = [];
      for (const scene of script.scenes) for (const line of scene.captionLines) {
        const audio = await FixtureTtsProvider.synthesize(line);
        segments.push({ sceneId: scene.id, text: line, samples: audio.samples, sampleRate: audio.sampleRate });
      }
      const { timeline, pcm, sampleRate } = buildTimeline({ draftId: script.draftId, format: script.format, script, segments, fps: 30 });
      const want = expected[script.draftId]!;
      expect(timeline.durationSec).toBeCloseTo(want.durationSec, 6);
      expect(Math.abs(timeline.durationSec * 30 - Math.round(timeline.durationSec * 30))).toBeLessThan(1e-6);
      expect(timeline.wordCount).toBe(want.words);
      const chunkTotal = timeline.captionChunks.reduce((n, c) => n + (c.endSec - c.startSec), 0);
      expect(Math.abs(chunkTotal - timeline.narrationDurationSec)).toBeLessThan(0.25);
      expect(timeline.captionChunks.every((c) => c.endSec <= timeline.durationSec + 1e-6 && c.endSec > c.startSec)).toBe(true);
      const window = Math.floor(0.1 * sampleRate);
      const rms = (a: Float32Array) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
      expect(Math.abs(20 * Math.log10(rms(pcm.subarray(0, window)) / rms(pcm.subarray(pcm.length - window))))).toBeLessThan(0.1);
      expect(Math.abs(pcm[pcm.length - 1]!)).toBeGreaterThan(0.002);
      expect(pcm.length).toBe(Math.round(timeline.durationSec * sampleRate));
    }
  });

  it("keeps the two drafts distinct for the dedupe gate", () => {
    const [auto, approval] = drafts;
    const a = auto!.script, b = approval!.script;
    expect(jaccard(titleTrigrams(auto!.plan.title), titleTrigrams(approval!.plan.title))).toBeLessThan(CLUSTER_THRESHOLD);
    expect(jaccard(titleTrigrams(a.metadata.youtubeTitle), titleTrigrams(approval!.plan.title))).toBeLessThan(CLUSTER_THRESHOLD);
    expect(jaccard(titleTrigrams(b.metadata.youtubeTitle), titleTrigrams(auto!.plan.title))).toBeLessThan(CLUSTER_THRESHOLD);
    const byId = new Map(collected.candidates.map((c) => [c.id, c]));
    const entitiesFor = (storyIds: string[]) => {
      const clusterIds = new Set(storyIds.map((id) => byId.get(id)?.clusterId));
      return new Set(collected.candidates.filter((c) => clusterIds.has(c.clusterId)).flatMap((c) => c.entities).filter((e) => !e.startsWith("company:")));
    };
    const aEnt = entitiesFor(auto!.plan.storyIds), bEnt = entitiesFor(approval!.plan.storyIds);
    expect([...aEnt].filter((e) => bEnt.has(e))).toEqual([]);
    expect(byId.get("c1")?.company).not.toBe(byId.get("c3")?.company);
    for (const c of collected.candidates) expect(existsSync(join(dir, c.fullTextPath))).toBe(true);
  });
});
