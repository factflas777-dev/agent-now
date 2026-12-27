import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import { runEditorialStage, runFactCheckStage, type ModelRunner } from "../../src/editorial/engine";
import type { DraftScript } from "../../src/editorial/schemas";
import { loadSources } from "../../src/sources/registry";
import type { Candidate } from "../../src/sources/normalize";
import { readDraft } from "../../src/state/store";
import { readJson } from "../../src/util/files";

const cfg = loadConfig(process.cwd(), {});
const sources = loadSources(process.cwd());
const DAY = "2026-12-27";

function candidate(id: string, sourceId: string, title: string, url: string, clusterId: string, company: string | null): Candidate {
  return { id, sourceId, category: "open_weight", title, url, canonicalUrl: url, publishedAt: "2026-12-27T01:00:00.000Z", author: null, excerpt: `${title} excerpt`, fullTextPath: `snapshots/${sourceId}/${id}.txt`, clusterId, clusterSources: [sourceId], entities: [`company:${company ?? "acme"}`, `model:${id}`], company, contextOnly: false, scoreSignals: { sourceWeight: 1, clusterSize: 1, recencyHours: 2, officialPrimary: sourceId === "deepseek_github" } };
}

function makeWork(): { rootDir: string; workDir: string } {
  const rootDir = mkdtempSync(join(tmpdir(), "engine-"));
  const workDir = join(rootDir, "work");
  mkdirSync(join(workDir, "snapshots", "deepseek_github"), { recursive: true });
  mkdirSync(join(workDir, "snapshots", "techcrunch_ai"), { recursive: true });
  writeFileSync(join(workDir, "snapshots", "deepseek_github", "c1.txt"), "DeepSeek-V4 release notes: 3 sizes, 82 on the benchmark.", "utf8");
  writeFileSync(join(workDir, "snapshots", "techcrunch_ai", "c2.txt"), "Acme launched a design tool.", "utf8");
  const candidates = [candidate("c1", "deepseek_github", "DeepSeek-V4 release", "https://github.com/deepseek-ai/DeepSeek-V4", "cl1", "deepseek"), candidate("c2", "techcrunch_ai", "Acme launches design tool", "https://techcrunch.com/2026/12/27/acme-tool", "cl2", null)];
  writeFileSync(join(workDir, "candidates.json"), JSON.stringify({ generatedAt: "2026-12-27T01:00:00.000Z", candidates, clusters: [], sourceRuns: [] }), "utf8");
  return { rootDir, workDir };
}

function scriptFor(draftId: string, format: DraftScript["format"]): DraftScript {
  return {
    draftId, format, language: "en-IN",
    loop: { enabled: true, openingHookLine: "Hook line here.", closingBridgeLine: "And that loops back to the hook.", visualLoopMotif: "blue grid" },
    targetDurationSec: 40,
    scenes: [
      { id: "s1", kind: "hook", narration: "DeepSeek just dropped V4.", onScreenText: "DeepSeek V4", captionLines: ["DeepSeek just dropped V4."], visual: { type: "placeholder_presenter" }, durationSecEstimate: 3 },
      { id: "s2", kind: "stat_card", narration: "It has 3 sizes.", onScreenText: "3 sizes", captionLines: ["It has 3 sizes."], visual: { type: "card", cardData: { sizes: 3 } }, durationSecEstimate: 4 },
      { id: "s3", kind: "cta", narration: "Follow for daily AI updates.", onScreenText: "Follow", captionLines: ["Follow for daily AI updates."], visual: { type: "placeholder_presenter" }, durationSecEstimate: 3 }
    ],
    metadata: { youtubeTitle: "DeepSeek V4", youtubeDescription: "desc", youtubeTags: ["ai"], instagramCaption: "cap #ai #llm #deepseek", hashtags: ["#ai", "#llm", "#deepseek"], coverText: "DeepSeek V4 drops now", firstComment: "Try it?", aiDisclosureRequired: true },
    sources: [{ title: "Source", url: "https://github.com/deepseek-ai/DeepSeek-V4" }],
    claims: [{ text: "V4 has 3 sizes", sourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4", quote: "3 sizes" }]
  };
}

const planResponse = (over: Record<string, unknown> = {}) => ({
  day: DAY, dataQuality: "normal",
  drafts: [
    { draftId: `${DAY}-auto-001`, slot: "auto", format: "single_explainer", title: "DeepSeek V4 open weights arrive", category: "open_weight", storyIds: ["c1"], primarySourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4", sources: [{ title: "DeepSeek GitHub", url: "https://github.com/deepseek-ai/DeepSeek-V4", role: "primary" }], angle: "Open weights", whyToday: "Official release", autoEligible: true, autoBlockReasons: [], confidence: "high" },
    { draftId: `${DAY}-approval-001`, slot: "approval", format: "tool_spotlight", title: "Acme launches design tool", category: "product_launches", storyIds: ["c2"], primarySourceUrl: "https://techcrunch.com/2026/12/27/acme-tool", sources: [{ title: "TechCrunch", url: "https://techcrunch.com/2026/12/27/acme-tool", role: "primary" }], angle: "Tool demo", whyToday: "Trending", autoEligible: false, autoBlockReasons: ["not official"], confidence: "medium" }
  ],
  ...over
});

describe("editorial stages", () => {
  it("plans, writes scripts, fact-checks (with one revision) and moves drafts through state", async () => {
    const { rootDir, workDir } = makeWork();
    const fcCount = new Map<string, number>();
    const model: ModelRunner = {
      async run(req) {
        const input = req.input as { draftId?: string; format?: DraftScript["format"] };
        if (req.stage === "plan") return { data: req.schema.parse(planResponse()) };
        if (req.stage === "script") return { data: req.schema.parse(scriptFor(input.draftId!, input.format!)) };
        if (req.stage === "revise") return { data: req.schema.parse({ ...scriptFor(input.draftId!, input.format!), scenes: scriptFor(input.draftId!, input.format!).scenes.map((s, i) => (i === 1 ? { ...s, onScreenText: "3 sizes, verified" } : s)) }) };
        if (req.stage === "factcheck") {
          const n = (fcCount.get(input.draftId!) ?? 0) + 1; fcCount.set(input.draftId!, n);
          const auto = input.draftId!.includes("-auto-");
          const verdict = auto ? "pass" : "needs_revision";
          return { data: req.schema.parse({ draftId: input.draftId, verdict, claimChecks: [], unsupportedClaims: auto ? [] : ["unsupported claim"], revisionInstructions: auto ? [] : ["Tighten the claim"] }) };
        }
        throw new Error(`unexpected stage ${req.stage}`);
      }
    };
    const ed = await runEditorialStage({ cfg, sources, model, rootDir, workDir, day: DAY, now: new Date("2026-12-27T01:30:00Z") });
    expect(ed.drafts.map((d) => [d.draftId, d.slot, d.status])).toEqual([[`${DAY}-auto-001`, "auto", "scripted"], [`${DAY}-approval-001`, "approval", "scripted"]]);
    expect(readDraft(rootDir, `${DAY}-auto-001`).history.map((h) => h.to)).toEqual(["planned", "scripted"]);
    expect(existsSync(join(rootDir, "content", DAY, `${DAY}-auto-001`, "script.json"))).toBe(true);
    expect(readJson<{ drafts: Array<{ draftId: string }> }>(join(workDir, "editorial", "plan.json")).drafts.map((d) => d.draftId)).toEqual([`${DAY}-auto-001`, `${DAY}-approval-001`]);

    const fc = await runFactCheckStage({ cfg, model, rootDir, workDir, day: DAY, now: new Date("2026-12-27T02:00:00Z") });
    expect(fc).toEqual({ verified: [`${DAY}-auto-001`], held: [`${DAY}-approval-001`] });
    expect(readDraft(rootDir, `${DAY}-auto-001`)).toMatchObject({ status: "verified", factCheckVerdict: "pass" });
    expect(readDraft(rootDir, `${DAY}-approval-001`)).toMatchObject({ status: "held_fact_check", factCheckVerdict: "needs_revision" });
    expect(fcCount.get(`${DAY}-approval-001`)).toBe(2);
    const revisedScript = readJson<DraftScript>(join(rootDir, "content", DAY, `${DAY}-approval-001`, "script.json"));
    expect(revisedScript.scenes[1]!.onScreenText).toBe("3 sizes, verified");
    expect(existsSync(join(rootDir, "content", DAY, `${DAY}-approval-001`, "factcheck.json"))).toBe(true);
  });

  it("converts an auto draft that fails the code precheck into an approval draft", async () => {
    const { rootDir, workDir } = makeWork();
    const plan = planResponse();
    plan.drafts[0]!.primarySourceUrl = "https://techcrunch.com/2026/12/27/acme-tool";
    const model: ModelRunner = {
      async run(req) {
        const input = req.input as { draftId?: string; format?: DraftScript["format"] };
        if (req.stage === "plan") return { data: req.schema.parse(plan) };
        if (req.stage === "script") return { data: req.schema.parse(scriptFor(input.draftId!, input.format!)) };
        throw new Error(`unexpected ${req.stage}`);
      }
    };
    const ed = await runEditorialStage({ cfg, sources, model, rootDir, workDir, day: DAY, now: new Date("2026-12-27T01:30:00Z") });
    const first = ed.drafts[0]!;
    expect(first.draftId).toBe(`${DAY}-approval-001`);
    expect(first).toMatchObject({ slot: "approval", plannedSlot: "auto", autoEligible: false });
    expect(first.autoBlockReasons).toContain("primary_source_not_official");
  });
});
