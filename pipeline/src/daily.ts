import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fixtureCapture, fixtureLookup } from "./assets/fixtureCapture";
import { runAssetsStage, type CapturePage } from "./assets/service";
import { FixtureTtsProvider } from "./audio/fixtureTts";
import { runAudioStage, type TtsProvider } from "./audio/service";
import { loadConfig } from "./config";
import { runEditorialStage, runFactCheckStage, type ModelRunner } from "./editorial/engine";
import { FixtureModelRunner } from "./editorial/fixtureModel";
import type { RemotionBackend } from "./render/backend";
import { runQaStage, type MediaInspector } from "./render/qa";
import { runRenderStage, type Remux } from "./render/service";
import type { DnsLookup } from "./sources/safeFetch";
import { loadSources } from "./sources/registry";
import { listDrafts } from "./state/store";
import { readJson, writeJsonAtomic } from "./util/files";

export const FIXTURE_DAY = "2026-12-27";

export interface DryDayDeps {
  model?: ModelRunner;
  tts?: TtsProvider;
  normalize?: (rawWavPath: string, outWavPath: string) => Promise<void>;
  capture?: CapturePage;
  lookup?: DnsLookup;
  backend?: RemotionBackend;
  remux?: Remux;
  inspector?: MediaInspector;
}
export interface DryDayInput { repoRoot?: string; workRoot?: string; day?: string; fixtureDir?: string; now?: Date; deps?: DryDayDeps; }
export interface DryDraftSummary {
  draftId: string; slot: string; format: string; status: string; title: string;
  durationSec: number | null; wordCount: number | null; qaPassed: boolean | null;
  finalPath: string | null; previewPath: string | null; coverPath: string | null; thumbPath: string | null;
}
export interface DryDaySummary {
  runId: string; day: string; mode: "dry_run"; startedAt: string; finishedAt: string;
  sandboxRoot: string; sandboxWorkDir: string; dataQuality: string;
  drafts: DryDraftSummary[]; stages: Array<{ name: string; ok: boolean; detail: unknown }>; errors: string[];
  runReportPath: string; summaryPath: string;
}

export async function runDryDay(input: DryDayInput = {}): Promise<DryDaySummary> {
  const repoRoot = input.repoRoot ?? process.cwd();
  const workRoot = input.workRoot ?? join(repoRoot, "work");
  const day = input.day ?? FIXTURE_DAY;
  const fixtureDir = input.fixtureDir ?? join(repoRoot, "pipeline", "test", "fixtures", "day-001");
  const deps = input.deps ?? {};
  const startedAt = (input.now ?? new Date()).toISOString();

  // Fresh sandbox keeps committed state/content untouched and makes repeat dry runs deterministic (draft IDs stay -001).
  const sandboxRoot = join(workRoot, "dry-run");
  const sandboxWork = join(sandboxRoot, "work");
  rmSync(sandboxRoot, { recursive: true, force: true });
  mkdirSync(sandboxWork, { recursive: true });
  cpSync(join(repoRoot, "config"), join(sandboxRoot, "config"), { recursive: true });
  copyFileSync(join(fixtureDir, "candidates.json"), join(sandboxWork, "candidates.json"));
  cpSync(join(fixtureDir, "snapshots"), join(sandboxWork, "snapshots"), { recursive: true });

  const cfg = loadConfig(sandboxRoot, {});
  const sources = loadSources(sandboxRoot);
  const model = deps.model ?? new FixtureModelRunner(join(fixtureDir, "model"));
  const now = input.now ?? new Date();
  const stages: Array<{ name: string; ok: boolean; detail: unknown }> = [];
  const errors: string[] = [];
  const step = async <T>(name: string, fn: () => Promise<T>): Promise<T | null> => {
    try { const detail = await fn(); stages.push({ name, ok: true, detail }); return detail; }
    catch (err) { const message = err instanceof Error ? err.message : String(err); errors.push(`${name}: ${message}`); stages.push({ name, ok: false, detail: message }); return null; }
  };

  const editorial = await step("editorial", async () => {
    const res = await runEditorialStage({ cfg, sources, model, rootDir: sandboxRoot, workDir: sandboxWork, day, now });
    return { dataQuality: res.plan.dataQuality, drafts: res.drafts.map((d) => ({ draftId: d.draftId, slot: d.slot, status: d.status })) };
  });
  const dataQuality = editorial?.dataQuality ?? "unknown";
  await step("factcheck", () => runFactCheckStage({ cfg, model, rootDir: sandboxRoot, workDir: sandboxWork, day, now }));
  await step("assets", () => runAssetsStage({ cfg, rootDir: sandboxRoot, workDir: sandboxWork, day, capture: deps.capture ?? fixtureCapture, lookup: deps.lookup ?? fixtureLookup }));
  await step("audio", () => runAudioStage({
    cfg, rootDir: sandboxRoot, workDir: sandboxWork, day, tts: deps.tts ?? FixtureTtsProvider,
    // Fixture audio is already deterministic and loud; skip ffmpeg loudnorm so the dry run needs no audio normalization step.
    normalize: deps.normalize ?? (async (raw, out) => { copyFileSync(raw, out); }), now
  }));
  await step("render", () => runRenderStage({ cfg, rootDir: sandboxRoot, workDir: sandboxWork, day, repoRoot, backend: deps.backend, remux: deps.remux, now }));
  await step("qa", () => runQaStage({ cfg, rootDir: sandboxRoot, workDir: sandboxWork, day, sources, inspector: deps.inspector, now }));

  const draftSummaries: DryDraftSummary[] = listDrafts(sandboxRoot).filter((d) => d.day === day).map((d) => {
    const draftWork = join(sandboxWork, d.draftId);
    const timelinePath = join(draftWork, "timeline.json");
    const reportPath = join(draftWork, "qa", "report.json");
    const timeline = existsSync(timelinePath) ? readJson<{ durationSec: number; wordCount: number }>(timelinePath) : null;
    const report = existsSync(reportPath) ? readJson<{ passed: boolean }>(reportPath) : null;
    const output = (name: string): string | null => { const p = join(draftWork, "output", name); return existsSync(p) ? p : null; };
    return {
      draftId: d.draftId, slot: d.slot, format: d.format, status: d.status, title: d.title,
      durationSec: timeline?.durationSec ?? null, wordCount: timeline?.wordCount ?? null, qaPassed: report?.passed ?? null,
      finalPath: output("final.mp4"), previewPath: output("preview.mp4"), coverPath: output("cover.jpg"), thumbPath: output("thumb.jpg")
    };
  });

  const finishedAt = new Date().toISOString();
  const runId = `${day}-dry-run`;
  const runReportPath = join(sandboxRoot, "state", "runs", `${runId}.json`);
  writeJsonAtomic(runReportPath, { runId, day, mode: "dry_run", startedAt, finishedAt, dataQuality, stages, drafts: draftSummaries, errors });
  const summaryPath = join(sandboxRoot, "run-summary.json");
  const summary: DryDaySummary = { runId, day, mode: "dry_run", startedAt, finishedAt, sandboxRoot, sandboxWorkDir: sandboxWork, dataQuality, drafts: draftSummaries, stages, errors, runReportPath, summaryPath };
  writeJsonAtomic(summaryPath, summary);
  return summary;
}
