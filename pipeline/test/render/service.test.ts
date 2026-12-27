import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import type { DraftScript } from "../../src/editorial/schemas";
import type { RemotionBackend, RenderStillRequest, RenderVideoRequest } from "../../src/render/backend";
import { runRenderStage } from "../../src/render/service";
import type { AssetsManifest, Timeline } from "../../src/render/types";
import type { DraftFormat } from "../../src/state/schemas";
import { createDraft, readDraft, writeDraft } from "../../src/state/store";
import { applyTransition } from "../../src/state/transitions";
import { readJson } from "../../src/util/files";

const cfg = loadConfig(process.cwd(), {});
const DAY = "2026-12-27";
const DRAFT = `${DAY}-auto-001`;

function scriptFor(format: DraftFormat): DraftScript {
  return {
    draftId: DRAFT, format, language: "en-IN",
    loop: { enabled: true, openingHookLine: "DeepSeek dropped V4.", closingBridgeLine: "That is why open weights win.", visualLoopMotif: "grid pulse" },
    targetDurationSec: 40,
    scenes: [
      { id: "s1", kind: "hook", narration: "DeepSeek dropped V4.", onScreenText: "DeepSeek V4", captionLines: ["DeepSeek dropped V4."], visual: { type: "placeholder_presenter" }, durationSecEstimate: 3 },
      { id: "s2", kind: "stat_card", narration: "It ships in three sizes.", onScreenText: "3 sizes", captionLines: ["It ships in three sizes."], visual: { type: "card", cardData: { sizes: 3 } }, durationSecEstimate: 4 },
      { id: "s3", kind: "cta", narration: "Follow for daily AI updates.", onScreenText: "Follow", captionLines: ["Follow for daily AI updates."], visual: { type: "placeholder_presenter" }, durationSecEstimate: 3 }
    ],
    metadata: { youtubeTitle: "DeepSeek V4", youtubeDescription: "desc", youtubeTags: ["ai"], instagramCaption: "cap #ai #llm #deepseek", hashtags: ["#ai", "#llm", "#deepseek"], coverText: "DeepSeek V4 open weights arrive", firstComment: "Try it?", aiDisclosureRequired: true },
    sources: [{ title: "DeepSeek GitHub", url: "https://github.com/deepseek-ai/DeepSeek-V4" }], claims: []
  };
}

function seed(format: DraftFormat = "single_explainer") {
  const rootDir = mkdtempSync(join(tmpdir(), "render-"));
  const workDir = join(rootDir, "work");
  const draft = createDraft(rootDir, { day: DAY, slot: "auto", format, title: "DeepSeek V4", company: "deepseek", candidateIds: ["c1"], primarySourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4", sourceUrls: ["https://github.com/deepseek-ai/DeepSeek-V4"], canonicalUrls: ["https://github.com/deepseek-ai/DeepSeek-V4"], entities: [], autoEligible: true, autoBlockReasons: [], confidence: "high" });
  const script = scriptFor(format);
  mkdirSync(join(rootDir, "content", DAY, DRAFT), { recursive: true });
  writeFileSync(join(rootDir, "content", DAY, DRAFT, "script.json"), JSON.stringify(script), "utf8");
  const timeline: Timeline = {
    draftId: DRAFT, format, fps: 30, durationSec: 12.5, narrationDurationSec: 9.2, wordCount: 120,
    scenes: [
      { ...script.scenes[0]!, startSec: 0, endSec: 5, audioStartSec: 0.3, audioEndSec: 3.1 },
      { ...script.scenes[1]!, startSec: 5, endSec: 9.5, audioStartSec: 3.22, audioEndSec: 6.8 },
      { ...script.scenes[2]!, startSec: 9.5, endSec: 12.5, audioStartSec: 6.92, audioEndSec: 9.2 }
    ],
    captionChunks: [
      { text: "DeepSeek dropped V4", startSec: 0.3, endSec: 3.1, sceneId: "s1" },
      { text: "It ships in three sizes", startSec: 3.22, endSec: 6.8, sceneId: "s2" },
      { text: "Follow for daily AI updates", startSec: 6.92, endSec: 9.2, sceneId: "s3" }
    ]
  };
  const assets: AssetsManifest = { draftId: DRAFT, shots: [{ sceneId: "s2", file: "assets/shot-s2.png", fallback: false, sourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4", capturedAt: "2026-12-27T03:00:00.000Z" }] };
  const draftWork = join(workDir, DRAFT);
  mkdirSync(join(draftWork, "assets"), { recursive: true });
  mkdirSync(join(draftWork, "audio"), { recursive: true });
  writeFileSync(join(draftWork, "timeline.json"), JSON.stringify(timeline), "utf8");
  writeFileSync(join(draftWork, "assets", "manifest.json"), JSON.stringify(assets), "utf8");
  writeFileSync(join(draftWork, "assets", "shot-s2.png"), Buffer.alloc(2048, 7));
  writeFileSync(join(draftWork, "audio", "narration.wav"), Buffer.alloc(2048, 1));
  let walked = applyTransition(draft, { to: "scripted", actor: "t", note: "t" });
  walked = applyTransition(walked, { to: "verified", actor: "t", note: "t" });
  writeDraft(rootDir, walked);
  return { rootDir, workDir };
}

function fakeBackend(failFor: (id: string) => boolean = () => false) {
  const videoCalls: RenderVideoRequest[] = [];
  const stillCalls: RenderStillRequest[] = [];
  const backend: RemotionBackend = {
    async renderVideo(req) { videoCalls.push(req); if (failFor(req.compositionId)) throw new Error(`boom ${req.compositionId}`); writeFileSync(req.outputLocation, Buffer.from("video")); },
    async renderStill(req) { stillCalls.push(req); writeFileSync(req.output, Buffer.from("image")); }
  };
  return { backend, videoCalls, stillCalls };
}

const noRemux = async (): Promise<void> => undefined;

describe("render stage", () => {
  it("renders final, preview, cover and thumb, copies work assets and moves the draft to rendered", async () => {
    const { rootDir, workDir } = seed();
    const fake = fakeBackend();
    const results = await runRenderStage({ cfg, rootDir, workDir, day: DAY, backend: fake.backend, remux: noRemux, now: new Date("2026-12-27T04:00:00Z") });
    expect(results[0]).toMatchObject({ draftId: DRAFT, ok: true, usedFallback: false });
    expect(fake.videoCalls.map((c) => c.compositionId)).toEqual(["Explainer", "Explainer"]);
    expect(fake.videoCalls[0]!.crf).toBe(cfg.pipeline.render.crf);
    expect(fake.videoCalls[0]!.scale).toBe(1);
    expect(fake.videoCalls[1]!.crf).toBe(cfg.pipeline.render.previewCrf);
    expect(fake.videoCalls[1]!.scale).toBeCloseTo(720 / 1080, 6);
    expect(fake.stillCalls.map((c) => c.compositionId)).toEqual(["Cover", "Thumb"]);
    const props = readJson<{ audioSrc: string; scenes: Array<{ asset: { src: string } | null }> }>(join(workDir, DRAFT, "render", "props.json"));
    expect(props.audioSrc).toBe(`work/${DRAFT}/audio/narration.wav`);
    expect(props.scenes[1]!.asset?.src).toBe(`work/${DRAFT}/assets/shot-s2.png`);
    expect(existsSync(join(workDir, "remotion-public", "work", DRAFT, "audio", "narration.wav"))).toBe(true);
    expect(existsSync(join(workDir, "remotion-public", "work", DRAFT, "assets", "shot-s2.png"))).toBe(true);
    expect(existsSync(join(workDir, DRAFT, "output", "final.mp4"))).toBe(true);
    const draft = readDraft(rootDir, DRAFT);
    expect(draft.status).toBe("rendered");
    expect(draft.history.at(-1)).toMatchObject({ from: "verified", to: "rendered", actor: "render" });
  });

  it("retries once and falls back to the Explainer composition for other formats", async () => {
    const { rootDir, workDir } = seed("roundup");
    const fake = fakeBackend((id) => id === "Roundup");
    const results = await runRenderStage({ cfg, rootDir, workDir, day: DAY, backend: fake.backend, remux: noRemux });
    expect(results[0]).toMatchObject({ draftId: DRAFT, ok: true, usedFallback: true });
    expect(fake.videoCalls.map((c) => c.compositionId)).toEqual(["Roundup", "Roundup", "Explainer", "Explainer"]);
    expect(readDraft(rootDir, DRAFT).history.at(-1)?.note).toContain("fallback");
  });

  it("marks the draft failed when both attempts fail and no fallback remains", async () => {
    const { rootDir, workDir } = seed("single_explainer");
    const fake = fakeBackend(() => true);
    const results = await runRenderStage({ cfg, rootDir, workDir, day: DAY, backend: fake.backend, remux: noRemux });
    expect(results[0]).toMatchObject({ draftId: DRAFT, ok: false });
    expect(results[0]!.error).toContain("render failed");
    expect(fake.videoCalls).toHaveLength(2);
    const draft = readDraft(rootDir, DRAFT);
    expect(draft.status).toBe("failed");
    expect(draft.failureReason).toContain("boom");
  });
});
