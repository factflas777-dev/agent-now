import { existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { z } from "zod";
import type { AppConfig } from "../config";
import { DraftScriptSchema, SourceRefSchema, type DraftScript } from "../editorial/schemas";
import { DraftFormatSchema, DraftRecordSchema, DraftSlotSchema, type DraftRecord, type DraftSlot, type PlatformPublish } from "../state/schemas";
import { listDrafts, writeDraft } from "../state/store";
import { applyTransition, canTransition } from "../state/transitions";
import { readJson, writeJsonAtomic } from "../util/files";
import { istInstant } from "../util/time";
import { autoSchedule, createZernioClient, type ScheduleSpec, type ZernioClient } from "./zernio";

const HttpUrl = z.string().regex(/^https?:\/\//);
const DraftId = z.string().regex(/^\d{4}-\d{2}-\d{2}-(auto|approval)-\d{3}$/);

export const PublishMetadataSchema = z.object({
  draftId: DraftId, day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slot: DraftSlotSchema, format: DraftFormatSchema,
  title: z.string().min(1), hook: z.string().min(1),
  videoPath: z.string().min(1), previewPath: z.string().min(1), coverPath: z.string().min(1), thumbPath: z.string().min(1).nullable(),
  mediaUrl: HttpUrl, coverUrl: HttpUrl, thumbUrl: HttpUrl.nullable(),
  durationSec: z.number().positive(), wordCount: z.number().int().nonnegative(),
  sources: z.array(SourceRefSchema).min(1), hashtags: z.array(z.string()),
  stagedAt: z.string(), expiresAt: z.string(), revisionCount: z.number().int().min(0), autoEligible: z.boolean()
});
export type PublishMetadata = z.infer<typeof PublishMetadataSchema>;

const DurationSchema = z.object({ durationSec: z.number().positive() });

export type StageStatus = "awaiting_approval" | "scheduled" | "published" | "partially_published" | "failed";
export interface StageResult {
  draftId: string; slot: DraftSlot; ok: boolean; status: StageStatus;
  mediaUrl: string | null; coverUrl: string | null; scheduledFor: string | null; error: string | null;
}
export type StageClient = Pick<ZernioClient, "uploadFile" | "publishDraft">;
export interface StageArgs {
  cfg: AppConfig; rootDir: string; workDir: string; day: string; draftId?: string;
  client?: StageClient; env?: NodeJS.ProcessEnv; now?: Date;
}

export function publishMetadataPath(rootDir: string, day: string, draftId: string): string {
  return join(rootDir, "content", day, draftId, "publish.json");
}

function relativePath(rootDir: string, path: string): string {
  return relative(rootDir, path).split(sep).join("/");
}

function countWords(script: DraftScript): number {
  return script.scenes.reduce((sum, scene) => sum + scene.narration.trim().split(/\s+/).filter(Boolean).length, 0);
}

export async function runStage(args: StageArgs): Promise<StageResult[]> {
  const { cfg, rootDir, workDir, day } = args;
  const now = args.now ?? new Date();
  const drafts = listDrafts(rootDir).filter((d) => d.day === day && d.status === "rendered" && (!args.draftId || d.draftId === args.draftId));
  if (drafts.length === 0) return [];
  if (!cfg.accounts.instagram || !cfg.accounts.youtube) {
    throw new Error("Missing Zernio account ids in config/accounts.json (run setup to fill them)");
  }
  const client: StageClient = args.client ?? createZernioClient(cfg.accounts, args.env ?? process.env);
  const stagedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + cfg.schedule.draftTtlHours * 3_600_000).toISOString();
  const results: StageResult[] = [];

  for (const draft of drafts) {
    let current: DraftRecord = draft;
    try {
      const script = DraftScriptSchema.parse(readJson(join(rootDir, "content", day, draft.draftId, "script.json")));
      const outDir = join(workDir, draft.draftId, "output");
      const finalPath = join(outDir, "final.mp4");
      const previewPath = join(outDir, "preview.mp4");
      const coverPath = join(outDir, "cover.jpg");
      const thumbPath = join(outDir, "thumb.jpg");
      const hasThumb = existsSync(thumbPath);
      const durationSec = DurationSchema.parse(readJson(join(workDir, draft.draftId, "timeline.json"))).durationSec;
      for (const required of [finalPath, previewPath, coverPath, ...(hasThumb ? [thumbPath] : [])]) {
        if (!existsSync(required)) throw new Error(`missing render output ${relativePath(rootDir, required)}`);
      }

      const video = await client.uploadFile({ path: finalPath, filename: `${draft.draftId}-final.mp4`, contentType: "video/mp4" });
      const cover = await client.uploadFile({ path: coverPath, filename: `${draft.draftId}-cover.jpg`, contentType: "image/jpeg" });
      const thumb = hasThumb ? await client.uploadFile({ path: thumbPath, filename: `${draft.draftId}-thumb.jpg`, contentType: "image/jpeg" }) : null;

      const metadata: PublishMetadata = PublishMetadataSchema.parse({
        draftId: draft.draftId, day, slot: draft.slot, format: draft.format, title: draft.title, hook: script.loop.openingHookLine,
        videoPath: relativePath(rootDir, finalPath), previewPath: relativePath(rootDir, previewPath),
        coverPath: relativePath(rootDir, coverPath), thumbPath: hasThumb ? relativePath(rootDir, thumbPath) : null,
        mediaUrl: video.url, coverUrl: cover.url, thumbUrl: thumb?.url ?? null,
        durationSec, wordCount: countWords(script), sources: script.sources, hashtags: script.metadata.hashtags,
        stagedAt, expiresAt, revisionCount: draft.revisionCount, autoEligible: draft.autoEligible
      });
      writeJsonAtomic(publishMetadataPath(rootDir, day, draft.draftId), metadata);

      current = applyTransition(current, { to: "staged", actor: "stage", note: "media uploaded to Zernio", at: now });
      // A re-staged revision must get a fresh Telegram preview and reminder cycle.
      current = DraftRecordSchema.parse({
        ...current, stagedAt, expiresAt, mediaUrl: video.url, coverUrl: cover.url, scheduledFor: null,
        telegramMessageId: null, remindedAt: null, failureReason: null
      });
      writeDraft(rootDir, current);

      if (draft.slot === "approval") {
        current = applyTransition(current, { to: "awaiting_approval", actor: "stage", note: "preview queued for Telegram approval", at: now });
        writeDraft(rootDir, current);
        results.push({ draftId: draft.draftId, slot: draft.slot, ok: true, status: "awaiting_approval", mediaUrl: video.url, coverUrl: cover.url, scheduledFor: null, error: null });
        continue;
      }

      const slotDate = istInstant(day, cfg.schedule.autoSlotTime);
      const schedule: ScheduleSpec = autoSchedule(now, slotDate, cfg.schedule.autoSlotBufferMinutes);
      const publishNow = "publishNow" in schedule;
      const outcomes = await client.publishDraft({
        draftId: draft.draftId, script, mediaUrl: video.url, coverUrl: cover.url, thumbUrl: thumb?.url ?? null, accounts: cfg.accounts, schedule
      });
      const platforms = { instagram: outcomes.instagram, youtube: outcomes.youtube };
      const okStatuses = publishNow ? new Set<PlatformPublish["status"]>(["published"]) : new Set<PlatformPublish["status"]>(["pending"]);
      const igOk = okStatuses.has(platforms.instagram.status);
      const ytOk = okStatuses.has(platforms.youtube.status);
      const failureParts = [
        ...(igOk ? [] : [`instagram: ${platforms.instagram.error ?? platforms.instagram.status}`]),
        ...(ytOk ? [] : [`youtube: ${platforms.youtube.error ?? platforms.youtube.status}`])
      ];
      const failureSummary = failureParts.join("; ");

      if (!igOk && !ytOk) {
        const reason = `publish failed: ${failureSummary}`;
        current = applyTransition(current, { to: "failed", actor: "stage", note: reason.slice(0, 300), at: now });
        current = DraftRecordSchema.parse({ ...current, platforms, failureReason: reason.slice(0, 500) });
        writeDraft(rootDir, current);
        results.push({ draftId: draft.draftId, slot: draft.slot, ok: false, status: "failed", mediaUrl: video.url, coverUrl: cover.url, scheduledFor: null, error: reason });
        continue;
      }

      const scheduledFor = publishNow ? now.toISOString() : (schedule as Extract<ScheduleSpec, { scheduledFor: string }>).scheduledFor;
      current = applyTransition(current, {
        to: "scheduled", actor: "stage", at: now,
        note: publishNow ? `slot window reached; publishing immediately at ${scheduledFor}` : `auto post scheduled for ${scheduledFor}`
      });
      current = DraftRecordSchema.parse({ ...current, scheduledFor, platforms });
      writeDraft(rootDir, current);

      if (!publishNow) {
        results.push({ draftId: draft.draftId, slot: draft.slot, ok: true, status: "scheduled", mediaUrl: video.url, coverUrl: cover.url, scheduledFor, error: failureSummary || null });
        continue;
      }
      if (igOk && ytOk) {
        current = applyTransition(current, { to: "published", actor: "stage", note: "published immediately to YouTube Shorts and Instagram Reels", at: now });
        writeDraft(rootDir, current);
        results.push({ draftId: draft.draftId, slot: draft.slot, ok: true, status: "published", mediaUrl: video.url, coverUrl: cover.url, scheduledFor, error: null });
      } else {
        current = applyTransition(current, { to: "partially_published", actor: "stage", note: `partial publish: ${failureSummary}`.slice(0, 300), at: now });
        writeDraft(rootDir, current);
        results.push({ draftId: draft.draftId, slot: draft.slot, ok: true, status: "partially_published", mediaUrl: video.url, coverUrl: cover.url, scheduledFor, error: failureSummary });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      let failed = current;
      if (canTransition(current.status, "failed")) {
        failed = applyTransition(current, { to: "failed", actor: "stage", note: `stage failed: ${message}`.slice(0, 300), at: now });
      }
      failed = DraftRecordSchema.parse({ ...failed, failureReason: `stage failed: ${message}`.slice(0, 500) });
      writeDraft(rootDir, failed);
      results.push({ draftId: draft.draftId, slot: draft.slot, ok: false, status: "failed", mediaUrl: failed.mediaUrl, coverUrl: failed.coverUrl, scheduledFor: null, error: `stage failed: ${message}` });
    }
  }
  return results;
}
