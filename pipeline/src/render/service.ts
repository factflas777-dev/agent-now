import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "../config";
import { DraftScriptSchema, type DraftScript } from "../editorial/schemas";
import type { DraftRecord } from "../state/schemas";
import { listDrafts, writeDraft } from "../state/store";
import { applyTransition } from "../state/transitions";
import { readJson, writeJsonAtomic } from "../util/files";
import { createRemotionBackend, type RemotionBackend } from "./backend";
import { compositionIdFor } from "./compositions";
import { remuxFaststart } from "./media";
import { buildRenderProps } from "./props";
import { AssetsManifestSchema, TimelineSchema, type AssetsManifest, type RenderProps, type Timeline } from "./types";

export function preparePublicAssets(workDir: string, draftId: string): string {
  const publicDir = join(workDir, "remotion-public");
  const target = join(publicDir, "work", draftId);
  rmSync(target, { recursive: true, force: true });
  for (const rel of ["audio/narration.wav", "assets"]) {
    const from = join(workDir, draftId, rel);
    if (!existsSync(from)) throw new Error(`Missing render input ${rel} for ${draftId}`);
    cpSync(from, join(target, rel), { recursive: true });
  }
  return publicDir;
}

export interface RenderOutputs { final: string; preview: string; cover: string; thumb: string; }
export interface RenderDraftResult { draftId: string; ok: boolean; usedFallback: boolean; outputs?: RenderOutputs; error?: string; }
export type Remux = (filePath: string) => Promise<void>;

async function renderAll(opts: {
  cfg: AppConfig; backend: RemotionBackend; props: RenderProps; compositionId: string; outputs: RenderOutputs; remux: Remux;
}): Promise<void> {
  const { cfg, backend, props, compositionId, outputs, remux } = opts;
  const r = cfg.pipeline.render;
  const inputProps = props as unknown as Record<string, unknown>;
  await backend.renderVideo({ compositionId, inputProps, outputLocation: outputs.final, width: r.width, height: r.height, scale: 1, crf: r.crf, audioBitrate: r.audioBitrate, concurrency: r.renderConcurrency });
  await backend.renderVideo({ compositionId, inputProps, outputLocation: outputs.preview, width: r.previewWidth, height: r.previewHeight, scale: r.previewWidth / r.width, crf: r.previewCrf, audioBitrate: r.previewAudioBitrate, concurrency: r.renderConcurrency });
  await backend.renderStill({ compositionId: "Cover", inputProps, output: outputs.cover, imageFormat: "jpeg", width: r.width, height: r.height });
  await backend.renderStill({ compositionId: "Thumb", inputProps, output: outputs.thumb, imageFormat: "jpeg", width: 1280, height: 720 });
  await remux(outputs.final);
  await remux(outputs.preview);
}

export async function renderDraft(input: {
  cfg: AppConfig; rootDir: string; workDir: string; repoRoot?: string;
  draft: DraftRecord; script: DraftScript; timeline: Timeline; assets: AssetsManifest;
  backend?: RemotionBackend; remux?: Remux; now?: Date;
}): Promise<RenderDraftResult> {
  const now = input.now ?? new Date();
  const remux = input.remux ?? ((p: string) => remuxFaststart(p));
  const primary = compositionIdFor(input.draft.format);
  try {
    const publicDir = preparePublicAssets(input.workDir, input.draft.draftId);
    const backend = input.backend ?? createRemotionBackend({ repoRoot: input.repoRoot ?? input.rootDir, publicDir });
    const props = buildRenderProps({ cfg: input.cfg, day: input.draft.day, draftId: input.draft.draftId, script: input.script, timeline: input.timeline, assets: input.assets, audioRelPath: "audio/narration.wav" });
    writeJsonAtomic(join(input.workDir, input.draft.draftId, "render", "props.json"), props);
    const outputDir = join(input.workDir, input.draft.draftId, "output");
    mkdirSync(outputDir, { recursive: true });
    const outputs: RenderOutputs = { final: join(outputDir, "final.mp4"), preview: join(outputDir, "preview.mp4"), cover: join(outputDir, "cover.jpg"), thumb: join(outputDir, "thumb.jpg") };
    let usedFallback = false;
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try { await renderAll({ cfg: input.cfg, backend, props, compositionId: primary, outputs, remux }); lastError = null; break; }
      catch (err) { lastError = err; }
    }
    if (lastError !== null && primary !== "Explainer") {
      try { await renderAll({ cfg: input.cfg, backend, props, compositionId: "Explainer", outputs, remux }); usedFallback = true; lastError = null; }
      catch (err) { lastError = err; }
    }
    if (lastError !== null) throw lastError;
    const rendered = applyTransition(input.draft, { to: "rendered", actor: "render", note: usedFallback ? `rendered with Explainer fallback (${primary} failed)` : `rendered (${primary})`, at: now });
    writeDraft(input.rootDir, rendered);
    return { draftId: input.draft.draftId, ok: true, usedFallback, outputs };
  } catch (err) {
    const message = `render failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
    const failed: DraftRecord = { ...applyTransition(input.draft, { to: "failed", actor: "render", note: message.slice(0, 280), at: now }), failureReason: message };
    writeDraft(input.rootDir, failed);
    return { draftId: input.draft.draftId, ok: false, usedFallback: false, error: message };
  }
}

export async function runRenderStage(args: {
  cfg: AppConfig; rootDir: string; workDir: string; day: string; draftId?: string; repoRoot?: string;
  backend?: RemotionBackend; remux?: Remux; now?: Date;
}): Promise<RenderDraftResult[]> {
  const drafts = listDrafts(args.rootDir).filter((d) => d.day === args.day && d.status === "verified" && (!args.draftId || d.draftId === args.draftId));
  // Remotion's bundle() snapshots the public dir once, so every draft's work files must be copied before the first bundle.
  for (const draft of drafts) {
    try { preparePublicAssets(args.workDir, draft.draftId); } catch { /* renderDraft records the failure on the draft */ }
  }
  const backend = args.backend ?? createRemotionBackend({ repoRoot: args.repoRoot ?? args.rootDir, publicDir: join(args.workDir, "remotion-public") });
  const results: RenderDraftResult[] = [];
  for (const draft of drafts) {
    const script = DraftScriptSchema.parse(readJson(join(args.rootDir, "content", args.day, draft.draftId, "script.json")));
    const timeline = TimelineSchema.parse(readJson(join(args.workDir, draft.draftId, "timeline.json")));
    const assets = AssetsManifestSchema.parse(readJson(join(args.workDir, draft.draftId, "assets", "manifest.json")));
    results.push(await renderDraft({ cfg: args.cfg, rootDir: args.rootDir, workDir: args.workDir, repoRoot: args.repoRoot, draft, script, timeline, assets, backend, remux: args.remux, now: args.now }));
  }
  return results;
}
