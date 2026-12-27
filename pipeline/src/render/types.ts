import { z } from "zod";
import { BrandSchema } from "../config";
import { DraftFormatSchema } from "../state/schemas";

const VisualSchema = z.object({
  type: z.enum(["placeholder_presenter", "source_screenshot", "card", "cover"]),
  sourceUrl: z.string().optional(), screenshotHint: z.string().optional(),
  cardData: z.record(z.string(), z.union([z.string(), z.number()])).optional()
});
export const CaptionChunkSchema = z.object({ text: z.string().min(1), startSec: z.number().min(0), endSec: z.number().positive(), sceneId: z.string().min(1) });
export type CaptionChunk = z.infer<typeof CaptionChunkSchema>;

export const TimelineSceneSchema = z.object({
  id: z.string().min(1), kind: z.string().min(1), startSec: z.number().min(0), endSec: z.number().positive(),
  narration: z.string().min(1), onScreenText: z.string().min(1), captionLines: z.array(z.string().min(1)).min(1), visual: VisualSchema,
  audioStartSec: z.number().min(0), audioEndSec: z.number().min(0)
});
export const TimelineSchema = z.object({
  draftId: z.string().min(1), format: DraftFormatSchema, fps: z.number().int().positive(), durationSec: z.number().positive(),
  narrationDurationSec: z.number().positive(), wordCount: z.number().int().min(0),
  scenes: z.array(TimelineSceneSchema).min(1), captionChunks: z.array(CaptionChunkSchema).min(1)
});
export type Timeline = z.infer<typeof TimelineSchema>;

export const AssetShotSchema = z.object({ sceneId: z.string(), file: z.string(), fallback: z.boolean(), sourceUrl: z.string().nullable(), capturedAt: z.string().nullable() });
export type AssetShot = z.infer<typeof AssetShotSchema>;
export const AssetsManifestSchema = z.object({ draftId: z.string(), shots: z.array(AssetShotSchema) });
export type AssetsManifest = z.infer<typeof AssetsManifestSchema>;

export const RenderAssetSchema = z.object({ src: z.string().nullable(), sourceUrl: z.string().nullable(), capturedAt: z.string().nullable(), fallback: z.boolean() });
export const RenderSceneSchema = TimelineSceneSchema.extend({ asset: RenderAssetSchema.nullable() });
export type RenderScene = z.infer<typeof RenderSceneSchema>;
export const RenderPropsSchema = z.object({
  draftId: z.string().min(1), day: z.string().min(1), format: DraftFormatSchema, brand: BrandSchema,
  loop: z.object({ enabled: z.boolean(), openingHookLine: z.string(), closingBridgeLine: z.string(), visualLoopMotif: z.string() }),
  cta: z.string().min(1), disclosureText: z.string().min(1), coverText: z.string().min(1),
  width: z.literal(1080), height: z.literal(1920), fps: z.literal(30),
  durationSec: z.number().positive(), audioSrc: z.string().min(1),
  scenes: z.array(RenderSceneSchema).min(1), captionChunks: z.array(CaptionChunkSchema).min(1),
  wordCount: z.number().int().min(0), targetDurationSec: z.number().positive()
});
export type RenderProps = z.infer<typeof RenderPropsSchema>;
