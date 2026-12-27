import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { captureAssets, type CapturePage } from "../../src/assets/service";
import type { DraftScript } from "../../src/editorial/schemas";
import { createDraft } from "../../src/state/store";
import type { DnsLookup } from "../../src/sources/safeFetch";
import { readJson } from "../../src/util/files";
import type { AssetsManifest } from "../../src/render/types";

const publicLookup: DnsLookup = async () => [{ address: "93.184.216.34", family: 4 }];

const script: DraftScript = {
  draftId: "2026-12-27-auto-001", format: "single_explainer", language: "en-IN",
  loop: { enabled: true, openingHookLine: "h", closingBridgeLine: "b", visualLoopMotif: "m" }, targetDurationSec: 40,
  scenes: [
    { id: "s1", kind: "hook", narration: "n", onScreenText: "t", captionLines: ["n"], visual: { type: "placeholder_presenter" }, durationSecEstimate: 3 },
    { id: "s2", kind: "screenshot", narration: "n", onScreenText: "Repo", captionLines: ["n"], visual: { type: "source_screenshot", sourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4" }, durationSecEstimate: 4 },
    { id: "s3", kind: "screenshot", narration: "n", onScreenText: "Broken", captionLines: ["n"], visual: { type: "source_screenshot", sourceUrl: "https://example.com/fail" }, durationSecEstimate: 4 },
    { id: "s4", kind: "stat_card", narration: "n", onScreenText: "3 sizes", captionLines: ["n"], visual: { type: "card", cardData: { sizes: 3 } }, durationSecEstimate: 4 }
  ],
  metadata: { youtubeTitle: "t", youtubeDescription: "d", youtubeTags: ["ai"], instagramCaption: "c #ai #llm #deepseek", hashtags: ["#ai", "#llm", "#deepseek"], coverText: "Cover text here", firstComment: "q?", aiDisclosureRequired: true },
  sources: [{ title: "s", url: "https://github.com/deepseek-ai/DeepSeek-V4" }], claims: []
};

function draftAt() {
  const rootDir = mkdtempSync(join(tmpdir(), "assets-"));
  const draft = createDraft(rootDir, { day: "2026-12-27", slot: "auto", format: "single_explainer", title: "DeepSeek V4", company: "deepseek", candidateIds: ["c1"], primarySourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4", sourceUrls: ["https://github.com/deepseek-ai/DeepSeek-V4"], canonicalUrls: ["https://github.com/deepseek-ai/DeepSeek-V4"], entities: [], autoEligible: true, autoBlockReasons: [], confidence: "high" });
  return { rootDir, draft, workDir: join(rootDir, "work") };
}

it("captures proof screenshots and falls back to branded cards on failure", async () => {
  const { draft, workDir } = draftAt();
  const capture: CapturePage = vi.fn(async (url, outPath) => {
    if (url.includes("fail")) throw new Error("navigation timeout");
    writeFileSync(outPath, Buffer.alloc(4096, 1));
    return { finalUrl: url, title: "ok" };
  });
  const result = await captureAssets({ draft, script, workDir, maxScreenshots: 4, capture, lookup: publicLookup, now: new Date("2026-12-27T03:00:00Z") });
  expect(result.manifest.shots).toEqual([
    { sceneId: "s2", file: "assets/shot-s2.png", fallback: false, sourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4", capturedAt: "2026-12-27T03:00:00.000Z" },
    { sceneId: "s3", file: "", fallback: true, sourceUrl: "https://example.com/fail", capturedAt: "2026-12-27T03:00:00.000Z" }
  ]);
  expect(result.warnings).toHaveLength(1);
  expect(result.warnings[0]).toContain("screenshot failed for s3");
  expect(existsSync(join(workDir, draft.draftId, "assets", "shot-s2.png"))).toBe(true);
  expect(readJson<AssetsManifest>(result.manifestPath).shots).toHaveLength(2);
});

it("enforces the screenshot cap and blocks private URLs before capture", async () => {
  const { draft, workDir } = draftAt();
  const capture: CapturePage = vi.fn(async (url, outPath) => { writeFileSync(outPath, Buffer.alloc(4096, 1)); return { finalUrl: url, title: "ok" }; });
  const privateScript: DraftScript = { ...script, scenes: script.scenes.map((s) => (s.id === "s3" ? { ...s, visual: { ...s.visual, sourceUrl: "http://127.0.0.1/secret" } } : s)) };
  const capped = await captureAssets({ draft, script: privateScript, workDir, maxScreenshots: 1, capture, lookup: publicLookup });
  expect(capture).toHaveBeenCalledTimes(1);
  expect(capped.manifest.shots.every((s) => s.sceneId === "s3" ? s.fallback : true)).toBe(true);
  expect(capped.warnings.some((w) => w.includes("screenshot cap reached"))).toBe(true);
  const blocked = await captureAssets({ draft, script: privateScript, workDir, maxScreenshots: 4, capture, lookup: publicLookup });
  expect(capture).toHaveBeenCalledTimes(2); // only s2 captured; s3 blocked by SSRF guard
  expect(blocked.manifest.shots.find((s) => s.sceneId === "s3")?.fallback).toBe(true);
});
