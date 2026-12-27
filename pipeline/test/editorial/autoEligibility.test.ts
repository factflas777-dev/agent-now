import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import { evaluateAutoEligibility, filterUnseenCandidates, isOfficialSourceUrl, precheckAutoEligibility } from "../../src/editorial/autoEligibility";
import type { DraftScript, EditorialPlanDraft, FactCheckResult } from "../../src/editorial/schemas";
import type { Candidate } from "../../src/sources/normalize";
import { StoryMemory } from "../../src/state/memory";
import { createDraft, listDrafts } from "../../src/state/store";

const cfg = loadConfig(process.cwd(), {}).pipeline;
const official = new Set<string>();

const plan: EditorialPlanDraft = {
  draftId: "2026-12-27-auto-001", slot: "auto", format: "single_explainer", title: "DeepSeek V4 open weights arrive", category: "open_weight",
  storyIds: ["c1"], primarySourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4",
  sources: [{ title: "DeepSeek GitHub", url: "https://github.com/deepseek-ai/DeepSeek-V4", role: "primary" }],
  angle: "Open weights release", whyToday: "Official release", autoEligible: true, autoBlockReasons: [], confidence: "high"
};
const script: DraftScript = {
  draftId: plan.draftId, format: "single_explainer", language: "en-IN",
  loop: { enabled: true, openingHookLine: "DeepSeek just dropped V4.", closingBridgeLine: "And that is why open weights matter.", visualLoopMotif: "blue grid fade" },
  targetDurationSec: 45,
  scenes: [
    { id: "s1", kind: "hook", narration: "DeepSeek just dropped V4 with 3 sizes.", onScreenText: "DeepSeek V4 is here", captionLines: ["DeepSeek just dropped V4 with 3 sizes."], visual: { type: "placeholder_presenter" }, durationSecEstimate: 4 },
    { id: "s2", kind: "stat_card", narration: "It scores 82 percent on the benchmark.", onScreenText: "82%", captionLines: ["It scores 82 percent on the benchmark."], visual: { type: "card", cardData: { score: "82%" } }, durationSecEstimate: 4 },
    { id: "s3", kind: "cta", narration: "Follow for daily AI updates.", onScreenText: "Follow", captionLines: ["Follow for daily AI updates."], visual: { type: "placeholder_presenter" }, durationSecEstimate: 4 }
  ],
  metadata: { youtubeTitle: "DeepSeek V4 open weights released", youtubeDescription: "desc", youtubeTags: ["ai"], instagramCaption: "cap #ai #deepseek #llm", hashtags: ["#ai", "#deepseek", "#llm"], coverText: "DeepSeek V4 open weights", firstComment: "What would you build?", aiDisclosureRequired: true },
  sources: [{ title: "DeepSeek GitHub", url: "https://github.com/deepseek-ai/DeepSeek-V4" }, { title: "Independent benchmark", url: "https://artificialanalysis.ai/models/deepseek-v4" }],
  claims: [{ text: "V4 comes in 3 sizes", sourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4", quote: "3 sizes" }, { text: "It scores 82 percent on the benchmark", sourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4", quote: "82" }]
};
const factCheck: FactCheckResult = { draftId: plan.draftId, verdict: "pass", claimChecks: [{ claim: "scores 82 percent on the benchmark", supported: true, evidenceQuote: "82", sourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4", severity: "critical" }], unsupportedClaims: [], revisionInstructions: [] };
const emptyMemory = () => new StoryMemory("2026-12-27", []);
const evaluate = (over: Partial<Parameters<typeof evaluateAutoEligibility>[0]> = {}) =>
  evaluateAutoEligibility({ plan, script, factCheck, company: "deepseek", officialSourceUrls: official, memory: emptyMemory(), cfg, qaPassed: true, ...over });

describe("official source detection", () => {
  it("accepts official domains, GitHub owners, HF orgs and registry URLs, and rejects lookalikes", () => {
    expect(isOfficialSourceUrl("https://openai.com/index/gpt-5", official, cfg)).toBe(true);
    expect(isOfficialSourceUrl("https://blogs.nvidia.com/blog/x", official, cfg)).toBe(true);
    expect(isOfficialSourceUrl("https://github.com/deepseek-ai/DeepSeek-V4", official, cfg)).toBe(true);
    expect(isOfficialSourceUrl("https://huggingface.co/deepseek-ai/DeepSeek-V4", official, cfg)).toBe(true);
    expect(isOfficialSourceUrl("https://example.org/news", new Set(["https://example.org/news"]), cfg)).toBe(true);
    expect(isOfficialSourceUrl("https://techcrunch.com/2026/12/27/x", official, cfg)).toBe(false);
    expect(isOfficialSourceUrl("https://evil-openai.com/gpt", official, cfg)).toBe(false);
    expect(isOfficialSourceUrl("https://openai.com.evil.com/gpt", official, cfg)).toBe(false);
    expect(isOfficialSourceUrl("http://127.0.0.1/x", official, cfg)).toBe(false);
  });
});

describe("auto-eligibility", () => {
  it("passes a clean official, sourced, verified, QA-passed draft", () => {
    expect(evaluate()).toEqual({ eligible: true, reasons: [] });
    expect(precheckAutoEligibility({ plan, officialSourceUrls: official, memory: emptyMemory(), cfg })).toEqual({ eligible: true, reasons: [] });
  });

  it("precheck blocks low confidence, non-official primaries and model-flagged drafts", () => {
    const low = precheckAutoEligibility({ plan: { ...plan, confidence: "medium" }, officialSourceUrls: official, memory: emptyMemory(), cfg });
    expect(low.reasons).toContain("plan_confidence_not_high");
    const blog = precheckAutoEligibility({ plan: { ...plan, primarySourceUrl: "https://techcrunch.com/x" }, officialSourceUrls: official, memory: emptyMemory(), cfg });
    expect(blog.reasons).toContain("primary_source_not_official");
    const flagged = precheckAutoEligibility({ plan: { ...plan, autoEligible: false, autoBlockReasons: ["funding news"] }, officialSourceUrls: official, memory: emptyMemory(), cfg });
    expect(flagged.reasons).toContain("funding news");
  });

  it("enforces fact-check, numeric citation, benchmark corroboration and banned-topic rules", () => {
    expect(evaluate({ factCheck: { ...factCheck, verdict: "needs_revision" } }).reasons).toContain("fact_check_not_passed");
    expect(evaluate({ factCheck: { ...factCheck, claimChecks: [{ ...factCheck.claimChecks[0]!, supported: false, severity: "critical" }] } }).reasons).toContain("critical_unsupported_claim");
    const uncited = { ...script, scenes: script.scenes.map((s, i) => (i === 0 ? { ...s, narration: `${s.narration} That is 42 times faster.` } : s)) };
    expect(evaluate({ script: uncited }).reasons.some((r) => r.startsWith("uncited_numbers:") && r.includes("42"))).toBe(true);
    const noIndependent = { ...script, sources: [script.sources[0]!] };
    expect(evaluate({ script: noIndependent }).reasons).toContain("benchmark_claim_missing_independent_source");
    const rumor = { ...script, scenes: script.scenes.map((s, i) => (i === 1 ? { ...s, onScreenText: "Reportedly 82%" } : s)) };
    expect(evaluate({ script: rumor }).reasons).toContain("banned_topic:rumor_or_leak");
    expect(evaluate({ qaPassed: false }).reasons).toContain("qa_gates_failed");
    expect(evaluate({ plan: { ...plan, primarySourceUrl: "https://techcrunch.com/x" } }).reasons).toContain("primary_source_not_official");
  });

  it("enforces 7-day duplicate and yesterday-auto-company rules from story memory", () => {
    const root = mkdtempSync(join(tmpdir(), "auto-"));
    const base = { format: "single_explainer" as const, candidateIds: ["c"], sourceUrls: ["https://x.com/a"], entities: [], autoEligible: false, autoBlockReasons: [], confidence: "medium" as const };
    createDraft(root, { ...base, day: "2026-12-26", slot: "auto", title: "Qwen 4 open weights", company: "deepseek", primarySourceUrl: "https://qwen.ai/4", canonicalUrls: ["https://qwen.ai/4"] });
    const yesterday = new StoryMemory("2026-12-27", listDrafts(root));
    expect(evaluate({ memory: yesterday }).reasons).toContain("same_company_as_yesterday_auto:deepseek");
    const root2 = mkdtempSync(join(tmpdir(), "auto-"));
    createDraft(root2, { ...base, day: "2026-12-24", slot: "approval", title: "DeepSeek V4 open weights arrive", company: "openai", primarySourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4", canonicalUrls: ["https://github.com/deepseek-ai/DeepSeek-V4"] });
    expect(evaluate({ memory: new StoryMemory("2026-12-27", listDrafts(root2)) }).reasons.some((r) => r.startsWith("duplicate_within_7_days:"))).toBe(true);
  });

  it("filters candidates already used in the last 30 days", () => {
    const root = mkdtempSync(join(tmpdir(), "auto-"));
    const base = { format: "single_explainer" as const, candidateIds: ["c"], sourceUrls: ["https://x.com/a"], autoEligible: false, autoBlockReasons: [], confidence: "medium" as const };
    createDraft(root, { ...base, day: "2026-12-01", slot: "auto", title: "Old story", company: "openai", primarySourceUrl: "https://openai.com/a", canonicalUrls: ["https://openai.com/a"], entities: ["model:gpt-9"] });
    const memory = new StoryMemory("2026-12-27", listDrafts(root));
    const cand = (id: string, url: string, entities: string[]): Candidate => ({ id, sourceId: "s", category: "model_labs", title: id, url, canonicalUrl: url, publishedAt: null, author: null, excerpt: "", fullTextPath: "", clusterId: id, clusterSources: ["s"], entities, company: null, contextOnly: false, scoreSignals: { sourceWeight: 1, clusterSize: 1, recencyHours: 1, officialPrimary: true } });
    const out = filterUnseenCandidates([cand("seen-url", "https://openai.com/a", []), cand("seen-entity", "https://x.com/b", ["model:gpt-9"]), cand("fresh", "https://x.com/c", ["model:new"])], memory);
    expect(out.map((c) => c.id)).toEqual(["fresh"]);
  });
});
