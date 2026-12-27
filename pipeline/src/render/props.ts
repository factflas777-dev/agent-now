import type { AppConfig } from "../config";
import type { DraftScript } from "../editorial/schemas";
import { RenderPropsSchema, type AssetsManifest, type RenderProps, type Timeline } from "./types";

export function publicWorkPath(draftId: string, relPath: string): string {
  return `work/${draftId}/${relPath.replace(/^\/+/, "")}`;
}

export function buildRenderProps(input: { cfg: AppConfig; day: string; draftId: string; script: DraftScript; timeline: Timeline; assets: AssetsManifest; audioRelPath: string }): RenderProps {
  const { cfg, draftId, script, timeline, assets } = input;
  const shots = new Map(assets.shots.map((s) => [s.sceneId, s]));
  const scenes = timeline.scenes.map((s) => {
    const shot = shots.get(s.id);
    const src = shot && !shot.fallback && shot.file ? publicWorkPath(draftId, shot.file) : null;
    return { ...s, asset: shot ? { src, sourceUrl: shot.sourceUrl, capturedAt: shot.capturedAt, fallback: shot.fallback || !src } : null };
  });
  return RenderPropsSchema.parse({
    draftId, day: input.day, format: script.format, brand: cfg.brand, loop: script.loop,
    cta: cfg.brand.cta, disclosureText: cfg.brand.disclosureText, coverText: script.metadata.coverText,
    width: 1080, height: 1920, fps: 30, durationSec: timeline.durationSec, audioSrc: publicWorkPath(draftId, input.audioRelPath),
    scenes, captionChunks: timeline.captionChunks, wordCount: timeline.wordCount, targetDurationSec: script.targetDurationSec
  });
}
