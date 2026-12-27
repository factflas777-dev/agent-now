import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fixtureCapture, makeGradientPng } from "../src/assets/fixtureCapture";
import { FixtureTtsProvider } from "../src/audio/fixtureTts";
import { decodeWav } from "../src/audio/wav";
import { run as runDaily } from "../src/commands/daily";
import { runDryDay, type DryDayDeps } from "../src/daily";
import type { RemotionBackend } from "../src/render/backend";
import type { MediaInspector } from "../src/render/qa";
import type { Timeline } from "../src/render/types";
import { readJson } from "../src/util/files";

const repoRoot = process.cwd();
const fixtureDir = join(repoRoot, "pipeline", "test", "fixtures", "day-001");
const DAY = "2026-12-27";
const AUTO = `${DAY}-auto-001`;
const APPROVAL = `${DAY}-approval-001`;

// Fake renderer + inspector keep the full stage chain offline: no Chromium, no ffmpeg, no network.
function fakeDeps(workDir: string): DryDayDeps {
  const backend: RemotionBackend = {
    async renderVideo(req) { writeFileSync(req.outputLocation, Buffer.from(`fake-video:${req.compositionId}`)); },
    async renderStill(req) { writeFileSync(req.output, Buffer.from(`fake-still:${req.compositionId}`)); }
  };
  const draftIdOf = (file: string): string => file.split(/[\\/]/).at(-3)!;
  const inspector: MediaInspector = {
    async probe(file) {
      const preview = file.endsWith("preview.mp4");
      const timeline = readJson<Timeline>(join(workDir, draftIdOf(file), "timeline.json"));
      return {
        width: preview ? 720 : 1080, height: preview ? 1280 : 1920, fps: 30, videoCodec: "h264", pixFmt: "yuv420p", profile: "High",
        durationSec: timeline.durationSec, sizeBytes: 4 * 1024 * 1024, hasAudio: true, audioCodec: "aac", audioSampleRate: 48000
      };
    },
    async meanVolumeDb() { return -16; },
    async extractGrayFrame() { return new Uint8Array(1024).fill(120); },
    async extractAudioPcm(file) { return decodeWav(readFileSync(join(workDir, draftIdOf(file), "audio", "narration.wav"))).samples; }
  };
  return { backend, inspector, remux: async () => undefined };
}

interface StoredReport { passed: boolean; checks: Array<{ id: string; passed: boolean; skipped?: boolean }>; }

describe("dry-run daily pipeline", () => {
  const savedDryRun = process.env.DRY_RUN;
  afterEach(() => { if (savedDryRun === undefined) delete process.env.DRY_RUN; else process.env.DRY_RUN = savedDryRun; });

  it("runs editorial → factcheck → assets → audio → render → qa offline and writes the summary", async () => {
    const workRoot = mkdtempSync(join(tmpdir(), "dry-day-"));
    const sandboxWork = join(workRoot, "dry-run", "work");
    const summary = await runDryDay({ repoRoot, workRoot, day: DAY, fixtureDir, now: new Date("2026-12-27T02:00:00.000Z"), deps: fakeDeps(sandboxWork) });

    expect(summary.errors).toEqual([]);
    expect(summary.stages.map((s) => [s.name, s.ok])).toEqual([
      ["editorial", true], ["factcheck", true], ["assets", true], ["audio", true], ["render", true], ["qa", true]
    ]);
    expect(summary.dataQuality).toBe("normal");
    // listDrafts() sorts by draftId, so "approval" precedes "auto".
    expect(summary.drafts.map((d) => [d.draftId, d.slot, d.format, d.status, d.qaPassed, d.durationSec, d.wordCount])).toEqual([
      [APPROVAL, "approval", "roundup", "rendered", true, 69, 168],
      [AUTO, "auto", "single_explainer", "rendered", true, 47.2, 115]
    ]);

    const reportOf = (draftId: string): StoredReport => readJson<StoredReport>(join(sandboxWork, draftId, "qa", "report.json"));
    for (const draftId of [AUTO, APPROVAL]) {
      const draft = summary.drafts.find((d) => d.draftId === draftId)!;
      expect(draft.finalPath).toBe(join(sandboxWork, draftId, "output", "final.mp4"));
      expect(existsSync(draft.finalPath!)).toBe(true);
      expect(existsSync(draft.previewPath!)).toBe(true);
      expect(existsSync(draft.coverPath!)).toBe(true);
      expect(existsSync(draft.thumbPath!)).toBe(true);
      const report = reportOf(draftId);
      expect(report.passed).toBe(true);
      expect(report.checks.map((c) => c.id)).toEqual(["schema", "editorial", "fact_check", "auto_eligibility", "dedupe", "media", "caption_sync", "loop", "safety"]);
      expect(report.checks.every((c) => c.passed)).toBe(true);
    }
    expect(reportOf(AUTO).checks.find((c) => c.id === "auto_eligibility")).toEqual({ id: "auto_eligibility", passed: true, reasons: [] });
    expect(reportOf(APPROVAL).checks.find((c) => c.id === "auto_eligibility")).toMatchObject({ passed: true, skipped: true });

    const shotsOf = (draftId: string): Array<{ sceneId: string; file: string; fallback: boolean }> =>
      readJson<{ shots: Array<{ sceneId: string; file: string; fallback: boolean }> }>(join(sandboxWork, draftId, "assets", "manifest.json")).shots;
    expect(shotsOf(AUTO).map((s) => s.sceneId)).toEqual(["s3"]);
    expect(shotsOf(APPROVAL).map((s) => s.sceneId)).toEqual(["s3", "s5"]);
    for (const draftId of [AUTO, APPROVAL]) {
      for (const shot of shotsOf(draftId)) {
        expect(shot.fallback).toBe(false);
        const png = readFileSync(join(sandboxWork, draftId, shot.file));
        expect(png.length).toBeGreaterThan(1024);
        expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      }
    }

    // Sandbox files only: the dry run never touches repo state/content and never calls Zernio or Telegram.
    expect(summary.runId).toBe(`${DAY}-dry-run`);
    expect(summary.sandboxRoot).toBe(join(workRoot, "dry-run"));
    expect(summary.sandboxWorkDir).toBe(sandboxWork);
    expect(summary.runReportPath).toBe(join(workRoot, "dry-run", "state", "runs", `${DAY}-dry-run.json`));
    expect(readJson<{ runId: string; mode: string; errors: string[] }>(summary.summaryPath)).toMatchObject({ runId: `${DAY}-dry-run`, mode: "dry_run", errors: [] });
    expect(readJson<{ runId: string; drafts: unknown[] }>(summary.runReportPath)).toMatchObject({ runId: `${DAY}-dry-run` });
    expect(existsSync(join(workRoot, "dry-run", "state", "drafts", `${AUTO}.json`))).toBe(true);
    expect(existsSync(join(workRoot, "dry-run", "content", DAY, AUTO, "script.json"))).toBe(true);
    expect(existsSync(join(workRoot, "dry-run", "content", DAY, APPROVAL, "captions.srt"))).toBe(true);
  });

  it("rebuilds the sandbox on every run so draft ids stay deterministic", async () => {
    const workRoot = mkdtempSync(join(tmpdir(), "dry-day-repeat-"));
    const first = await runDryDay({ repoRoot, workRoot, day: DAY, fixtureDir, deps: fakeDeps(join(workRoot, "dry-run", "work")) });
    const second = await runDryDay({ repoRoot, workRoot, day: DAY, fixtureDir, deps: fakeDeps(join(workRoot, "dry-run", "work")) });
    expect(first.errors).toEqual([]);
    expect(second.errors).toEqual([]);
    expect(second.drafts.map((d) => d.draftId)).toEqual([APPROVAL, AUTO]);
    expect(second.drafts.map((d) => d.qaPassed)).toEqual([true, true]);
  });

  it("ships deterministic offline capture and TTS fixtures", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fixture-helpers-"));
    const out = join(dir, "shot.png");
    const captured = await fixtureCapture("https://github.com/deepseek-ai/DeepSeek-V4", out);
    expect(captured).toEqual({ finalUrl: "https://github.com/deepseek-ai/DeepSeek-V4", title: "Fixture capture" });
    expect(readFileSync(out).equals(makeGradientPng(720, 960))).toBe(true);
    const audio = await FixtureTtsProvider.synthesize("DeepSeek released open weights today");
    expect(audio.sampleRate).toBe(24000);
    expect(audio.samples.length).toBe(Math.round(5 * 0.4 * 24000));
    expect(Math.abs(audio.samples[audio.samples.length - 1]!)).toBeGreaterThan(0.002);
  });

  it("refuses to run live from the daily command", async () => {
    delete process.env.DRY_RUN;
    await expect(runDaily([], {})).rejects.toThrow(/dry-run/i);
  });
});
