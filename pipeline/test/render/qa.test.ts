import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import type { DraftScript, EditorialPlanDraft, FactCheckResult } from "../../src/editorial/schemas";
import type { MediaInfo } from "../../src/render/media";
import { createMediaInspector, evaluateDraftQa, hammingDistance, phashFromGray, QA_GATE_IDS, runQaStage, type MediaInspector } from "../../src/render/qa";
import type { Timeline } from "../../src/render/types";
import type { DraftRecord } from "../../src/state/schemas";
import { StoryMemory } from "../../src/state/memory";
import { createDraft, readDraft, writeDraft } from "../../src/state/store";
import { applyTransition } from "../../src/state/transitions";

const cfg = loadConfig(process.cwd(), {}).pipeline;
const DAY = "2026-12-27";
const DRAFT = `${DAY}-approval-001`;

// 102 words: 20 + 20 + 11 "open weights" pairs, inside the 100-145 single_explainer budget.
const filler = (pairs: number): string => `${Array.from({ length: pairs }, () => "open weights").join(" ")}.`;

function makeScript(words: "ok" | "short" = "ok"): DraftScript {
  return {
    draftId: DRAFT, format: "single_explainer", language: "en-IN",
    loop: { enabled: true, openingHookLine: "Open weights are here.", closingBridgeLine: "That is why open weights win.", visualLoopMotif: "grid pulse" },
    targetDurationSec: 40,
    scenes: [
      { id: "s1", kind: "hook", narration: words === "ok" ? filler(20) : "Too short.", onScreenText: "Open weights", captionLines: ["Open weights are here."], visual: { type: "placeholder_presenter" }, durationSecEstimate: 12 },
      { id: "s2", kind: "stat_card", narration: filler(20), onScreenText: "Open", captionLines: ["Open weights."], visual: { type: "card", cardData: { open: "yes" } }, durationSecEstimate: 12 },
      { id: "s3", kind: "cta", narration: filler(11), onScreenText: "Follow", captionLines: ["Follow for daily AI updates."], visual: { type: "placeholder_presenter" }, durationSecEstimate: 8 }
    ],
    metadata: { youtubeTitle: "Open weights arrive", youtubeDescription: "desc", youtubeTags: ["ai"], instagramCaption: "cap #ai #llm #open", hashtags: ["#ai", "#llm", "#open"], coverText: "Open weights arrive now", firstComment: "Try it?", aiDisclosureRequired: true },
    sources: [{ title: "DeepSeek GitHub", url: "https://github.com/deepseek-ai/DeepSeek-V4" }], claims: []
  };
}

const planEntry: EditorialPlanDraft = {
  draftId: DRAFT, slot: "approval", format: "single_explainer", title: "DeepSeek V4 open weights arrive", category: "open_weight",
  storyIds: ["c1"], primarySourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4",
  sources: [{ title: "DeepSeek GitHub", url: "https://github.com/deepseek-ai/DeepSeek-V4", role: "primary" }],
  angle: "Open weights", whyToday: "Official release", autoEligible: false, autoBlockReasons: ["not official"], confidence: "medium"
};

const factCheck: FactCheckResult = { draftId: DRAFT, verdict: "pass", claimChecks: [], unsupportedClaims: [], revisionInstructions: [] };

const timeline: Timeline = {
  draftId: DRAFT, format: "single_explainer", fps: 30, durationSec: 40, narrationDurationSec: 30, wordCount: 102,
  scenes: [
    { id: "s1", kind: "hook", startSec: 0, endSec: 12, narration: "a", onScreenText: "Open weights", captionLines: ["Open weights are here."], visual: { type: "placeholder_presenter" }, audioStartSec: 0.2, audioEndSec: 11 },
    { id: "s2", kind: "stat_card", startSec: 12, endSec: 24, narration: "b", onScreenText: "Open", captionLines: ["Open weights."], visual: { type: "card" }, audioStartSec: 11.2, audioEndSec: 21 },
    { id: "s3", kind: "cta", startSec: 24, endSec: 40, narration: "c", onScreenText: "Follow", captionLines: ["Follow for daily AI updates."], visual: { type: "placeholder_presenter" }, audioStartSec: 21.2, audioEndSec: 30 }
  ],
  captionChunks: [
    { text: "Open weights", startSec: 0.2, endSec: 10.2, sceneId: "s1" },
    { text: "Open weights", startSec: 10.2, endSec: 21.2, sceneId: "s2" },
    { text: "Follow for daily AI updates", startSec: 21.2, endSec: 30.2, sceneId: "s3" }
  ]
};

const finalInfo: MediaInfo = { width: 1080, height: 1920, fps: 30, videoCodec: "h264", pixFmt: "yuv420p", profile: "High", durationSec: 40, sizeBytes: 20 * 1024 * 1024, hasAudio: true, audioCodec: "aac", audioSampleRate: 48000 };
const previewInfo: MediaInfo = { ...finalInfo, width: 720, height: 1280, sizeBytes: 5 * 1024 * 1024 };

const steadyAudio = (seconds = 40): Float32Array => {
  const out = new Float32Array(24000 * seconds);
  for (let i = 0; i < out.length; i++) out[i] = i % 2 === 0 ? 0.2 : -0.2;
  return out;
};
const gradientFrame = (): Uint8Array => Uint8Array.from({ length: 1024 }, (_, i) => ((i % 32) * 7 + Math.floor(i / 32) * 3) % 256);

function makeInspector(over: { final?: Partial<MediaInfo>; volumeDb?: number; firstFrame?: Uint8Array; lastFrame?: Uint8Array; audio?: Float32Array } = {}): MediaInspector {
  const audio = over.audio ?? steadyAudio();
  return {
    async probe(file) { return file.endsWith("final.mp4") ? { ...finalInfo, ...over.final } : previewInfo; },
    async meanVolumeDb() { return over.volumeDb ?? -16; },
    async extractGrayFrame(_file, which) { return which === "first" ? over.firstFrame ?? gradientFrame() : over.lastFrame ?? gradientFrame(); },
    async extractAudioPcm() { return audio; }
  };
}

function renderedDraft(rootDir: string, slot: "auto" | "approval" = "approval"): DraftRecord {
  const draft = createDraft(rootDir, { day: DAY, slot, format: "single_explainer", title: "DeepSeek V4 open weights arrive", company: "deepseek", candidateIds: ["c1"], primarySourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4", sourceUrls: ["https://github.com/deepseek-ai/DeepSeek-V4"], canonicalUrls: ["https://github.com/deepseek-ai/DeepSeek-V4"], entities: [], autoEligible: slot === "auto", autoBlockReasons: [], confidence: slot === "auto" ? "high" : "medium" });
  let d = applyTransition(draft, { to: "scripted", actor: "t", note: "t" });
  d = applyTransition(d, { to: "verified", actor: "t", note: "t" });
  d = applyTransition(d, { to: "rendered", actor: "t", note: "t" });
  writeDraft(rootDir, d);
  return d;
}

function touchOutputs(workDir: string, draftId: string): void {
  const out = join(workDir, draftId, "output");
  mkdirSync(out, { recursive: true });
  for (const name of ["final.mp4", "preview.mp4", "cover.jpg", "thumb.jpg"]) writeFileSync(join(out, name), "x");
}

function evaluate(rootDir: string, draft: DraftRecord, over: { script?: DraftScript; timeline?: Timeline; inspector?: MediaInspector; plan?: EditorialPlanDraft; slot?: "auto" | "approval" } = {}) {
  const workDir = join(rootDir, "work");
  touchOutputs(workDir, draft.draftId);
  return evaluateDraftQa({
    cfg, draft, planEntry: over.plan ?? { ...planEntry, draftId: draft.draftId, slot: over.slot ?? draft.slot }, script: { ...(over.script ?? makeScript()), draftId: draft.draftId },
    factCheck: { ...factCheck, draftId: draft.draftId }, timeline: { ...(over.timeline ?? timeline), draftId: draft.draftId },
    officialSourceUrls: new Set<string>(), memory: new StoryMemory(DAY, []), inspector: over.inspector ?? makeInspector(),
    finalPath: join(workDir, draft.draftId, "output", "final.mp4"), previewPath: join(workDir, draft.draftId, "output", "preview.mp4"),
    coverPath: join(workDir, draft.draftId, "output", "cover.jpg"), thumbPath: join(workDir, draft.draftId, "output", "thumb.jpg"), now: new Date("2026-12-27T05:00:00Z")
  });
}

const reasonsOf = (report: Awaited<ReturnType<typeof evaluateDraftQa>>, id: string): string[] => report.checks.find((c) => c.id === id)?.reasons ?? [];

describe("pHash and QA gates", () => {
  it("computes identical hashes for identical frames and a Hamming distance for different frames", () => {
    const a = gradientFrame();
    const b = Uint8Array.from(a, (v) => 255 - v);
    expect(phashFromGray(a)).toBe(phashFromGray(Uint8Array.from(a)));
    expect(hammingDistance(phashFromGray(a), phashFromGray(a))).toBe(0);
    const d = hammingDistance(phashFromGray(a), phashFromGray(b));
    expect(d).toBeGreaterThan(6);
    expect(d).toBeLessThanOrEqual(64);
    expect(() => phashFromGray(new Uint8Array(10))).toThrow("32x32");
  });

  it("passes a clean rendered approval draft through all nine gates", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "qa-"));
    const draft = renderedDraft(rootDir);
    const report = await evaluate(rootDir, draft);
    expect(report.passed).toBe(true);
    expect(report.checks.map((c) => c.id)).toEqual([...QA_GATE_IDS]);
    expect(report.checks.every((c) => c.passed)).toBe(true);
    expect(report.checks.find((c) => c.id === "auto_eligibility")).toMatchObject({ passed: true, skipped: true });
    expect(report.metrics).toMatchObject({ durationSec: 40, sizeBytes: 20 * 1024 * 1024, wordCount: 102, phashDistance: 0, boundaryRmsDeltaDb: 0, trailingSilenceMs: 0, meanVolumeDb: -16, captionTotalSec: 30 });
  });

  it("fails editorial, caption-sync and safety gates with specific reasons", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "qa-"));
    const draft = renderedDraft(rootDir);
    const short = await evaluate(rootDir, draft, { script: makeScript("short") });
    expect(short.passed).toBe(false);
    expect(short.checks.find((c) => c.id === "editorial")?.reasons).toContain("word_budget:64_not_in_100-145");

    const badTimeline: Timeline = { ...timeline, draftId: draft.draftId, narrationDurationSec: 30, captionChunks: [...timeline.captionChunks.slice(0, 2), { ...timeline.captionChunks[2]!, endSec: timeline.captionChunks[2]!.startSec }] };
    const captions = await evaluate(rootDir, draft, { timeline: badTimeline });
    expect(reasonsOf(captions, "caption_sync").some((r) => r.startsWith("caption_narration_mismatch:"))).toBe(true);
    expect(reasonsOf(captions, "caption_sync")).toContain("zero_duration_chunks:1");

    const unsafeScript: DraftScript = { ...makeScript(), scenes: makeScript().scenes.map((s, i) => (i === 1 ? { ...s, narration: `${s.narration} Guaranteed returns for everyone.` } : s)) };
    const unsafe = await evaluate(rootDir, draft, { script: unsafeScript });
    expect(reasonsOf(unsafe, "safety")).toContain("safety_violation:guaranteed_returns");
    expect(reasonsOf(unsafe, "safety")).toContain("safety_violation:unverified_absolute");
  });

  it("fails the media gate when the final or preview breaks the delivery contract", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "qa-"));
    const draft = renderedDraft(rootDir);
    const report = await evaluate(rootDir, draft, { inspector: makeInspector({ final: { width: 1280, height: 720, fps: 24, videoCodec: "vp9", durationSec: 90, sizeBytes: 100 * 1024 * 1024, audioCodec: "mp3" }, volumeDb: -40 }) });
    expect(report.passed).toBe(false);
    const reasons = reasonsOf(report, "media");
    expect(reasons).toEqual(expect.arrayContaining(["final_dimensions:1280x720", "final_fps:24", "final_video_codec:vp9", "final_audio:mp3", "duration_outside_25_75:90.00", "duration_outside_format_target:90.00s_not_in_33-57", "final_too_large:104857600", "audio_too_quiet:-40dB"]));
  });

  it("fails the loop gate on pHash distance, boundary loudness mismatch and trailing silence", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "qa-"));
    const draft = renderedDraft(rootDir);
    const first = gradientFrame();
    const last = Uint8Array.from(first, (v) => 255 - v);
    const audio = new Float32Array(24000);
    for (let i = 0; i < audio.length; i++) {
      if (i < 2400) audio[i] = i % 2 === 0 ? 0.2 : -0.2;
      else if (i >= audio.length - 3000) audio[i] = i % 2 === 0 ? 0.001 : -0.001;
      else audio[i] = i % 2 === 0 ? 0.2 : -0.2;
    }
    const report = await evaluate(rootDir, draft, { inspector: makeInspector({ firstFrame: first, lastFrame: last, audio }) });
    expect(report.passed).toBe(false);
    const reasons = reasonsOf(report, "loop");
    expect(reasons.some((r) => r.startsWith("phash_distance:") && Number(r.split(":")[1]) > 6)).toBe(true);
    expect(reasons.some((r) => r.startsWith("boundary_rms_delta:"))).toBe(true);
    expect(reasons).toContain("trailing_silence_ms:125");
  });

  it("fails auto drafts that are not officially sourced, and flags malformed schemas", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "qa-"));
    const auto = renderedDraft(rootDir, "auto");
    const report = await evaluate(rootDir, auto, { slot: "auto", plan: { ...planEntry, draftId: auto.draftId, slot: "auto", primarySourceUrl: "https://news.example.com/deepseek-v4" } });
    expect(report.passed).toBe(false);
    expect(reasonsOf(report, "auto_eligibility")).toContain("primary_source_not_official");
    expect(report.checks.find((c) => c.id === "auto_eligibility")?.skipped).toBeUndefined();

    const broken = await evaluateDraftQa({ cfg, draft: auto, planEntry: { ...planEntry, draftId: auto.draftId } as EditorialPlanDraft, script: { draftId: auto.draftId } as DraftScript, factCheck: { ...factCheck, draftId: auto.draftId }, timeline, officialSourceUrls: new Set(), memory: new StoryMemory(DAY, []), inspector: makeInspector(), finalPath: "final.mp4", previewPath: "preview.mp4", coverPath: "cover.jpg", thumbPath: "thumb.jpg", now: new Date() });
    expect(broken.passed).toBe(false);
    expect(broken.checks[0]).toMatchObject({ id: "schema", passed: false });
    expect(broken.checks.slice(1).every((c) => !c.passed && c.reasons[0] === "not_evaluated: schema_invalid")).toBe(true);
  });
});

describe("runQaStage", () => {
  function seed(rootDir: string, scriptJson: unknown): void {
    cpSync(join(process.cwd(), "config"), join(rootDir, "config"), { recursive: true });
    const workDir = join(rootDir, "work");
    const draft = renderedDraft(rootDir);
    mkdirSync(join(rootDir, "content", DAY, draft.draftId), { recursive: true });
    writeFileSync(join(rootDir, "content", DAY, draft.draftId, "script.json"), JSON.stringify(scriptJson), "utf8");
    writeFileSync(join(rootDir, "content", DAY, draft.draftId, "factcheck.json"), JSON.stringify({ ...factCheck, draftId: draft.draftId }), "utf8");
    mkdirSync(join(workDir, "editorial"), { recursive: true });
    writeFileSync(join(workDir, "candidates.json"), JSON.stringify({ generatedAt: "2026-12-27T01:00:00Z", candidates: [], clusters: [], sourceRuns: [] }), "utf8");
    writeFileSync(join(workDir, "editorial", "plan.json"), JSON.stringify({ day: DAY, dataQuality: "normal", drafts: [{ ...planEntry, draftId: draft.draftId }] }), "utf8");
    mkdirSync(join(workDir, draft.draftId), { recursive: true });
    writeFileSync(join(workDir, draft.draftId, "timeline.json"), JSON.stringify({ ...timeline, draftId: draft.draftId }), "utf8");
    touchOutputs(workDir, draft.draftId);
  }

  it("keeps a passing draft in rendered and writes its QA report", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "qa-stage-"));
    seed(rootDir, { ...makeScript(), draftId: DRAFT });
    const results = await runQaStage({ cfg: loadConfig(rootDir, {}), rootDir, workDir: join(rootDir, "work"), day: DAY, inspector: makeInspector(), now: new Date("2026-12-27T05:00:00Z") });
    expect(results).toEqual([{ draftId: DRAFT, passed: true, failedGates: [], reportPath: join(rootDir, "work", DRAFT, "qa", "report.json") }]);
    expect(readDraft(rootDir, DRAFT).status).toBe("rendered");
  });

  it("fails a draft whose script file does not validate and records the reason", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "qa-stage-"));
    seed(rootDir, { not: "a script" });
    const results = await runQaStage({ cfg: loadConfig(rootDir, {}), rootDir, workDir: join(rootDir, "work"), day: DAY, inspector: makeInspector() });
    expect(results[0]).toMatchObject({ draftId: DRAFT, passed: false });
    expect(results[0]!.failedGates[0]).toBe("schema");
    expect(results[0]!.failedGates.length).toBeGreaterThan(1);
    const draft = readDraft(rootDir, DRAFT);
    expect(draft.status).toBe("failed");
    expect(draft.failureReason).toContain("QA failed: schema:");
  });
});

it("createMediaInspector exposes the four media operations", () => {
  const inspector = createMediaInspector();
  expect(Object.keys(inspector).sort()).toEqual(["extractAudioPcm", "extractGrayFrame", "meanVolumeDb", "probe"]);
});
