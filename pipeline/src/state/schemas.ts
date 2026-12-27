import { z } from "zod";

const HttpUrl = z.string().regex(/^https?:\/\//);
export const DraftStatusSchema = z.enum(["planned", "scripted", "verified", "rendered", "staged", "held_fact_check", "scheduled", "awaiting_approval", "approved", "revising", "publishing", "published", "partially_published", "publish_failed", "skipped", "expired", "failed"]);
export type DraftStatus = z.infer<typeof DraftStatusSchema>;
export const DraftSlotSchema = z.enum(["auto", "approval"]);
export type DraftSlot = z.infer<typeof DraftSlotSchema>;
export const DraftFormatSchema = z.enum(["single_explainer", "roundup", "tool_spotlight"]);
export type DraftFormat = z.infer<typeof DraftFormatSchema>;

export const PlatformPublishSchema = z.object({
  status: z.enum(["not_attempted", "pending", "published", "failed"]).default("not_attempted"),
  postId: z.string().nullable().default(null),
  url: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
  attempts: z.number().int().min(0).default(0)
});
export type PlatformPublish = z.infer<typeof PlatformPublishSchema>;
export const HistoryEntrySchema = z.object({ at: z.string(), actor: z.string(), from: DraftStatusSchema, to: DraftStatusSchema, note: z.string() });
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

export const DraftRecordSchema = z.object({
  draftId: z.string().regex(/^\d{4}-\d{2}-\d{2}-(auto|approval)-\d{3}$/),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  slot: DraftSlotSchema,
  plannedSlot: DraftSlotSchema,
  format: DraftFormatSchema,
  status: DraftStatusSchema,
  title: z.string().min(1),
  company: z.string().nullable(),
  candidateIds: z.array(z.string()),
  primarySourceUrl: HttpUrl,
  sourceUrls: z.array(HttpUrl),
  canonicalUrls: z.array(z.string()),
  entities: z.array(z.string()),
  autoEligible: z.boolean(),
  autoBlockReasons: z.array(z.string()),
  confidence: z.enum(["high", "medium", "low"]),
  revisionCount: z.number().int().min(0).max(3),
  createdAt: z.string(),
  updatedAt: z.string(),
  stagedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  mediaUrl: z.string().nullable(),
  coverUrl: z.string().nullable(),
  scheduledFor: z.string().nullable(),
  factCheckVerdict: z.enum(["pass", "needs_revision", "fail"]).nullable(),
  telegramMessageId: z.number().int().nullable(),
  remindedAt: z.string().nullable(),
  alertedAt: z.string().nullable().default(null),
  platforms: z.object({ instagram: PlatformPublishSchema, youtube: PlatformPublishSchema }),
  failureReason: z.string().nullable(),
  history: z.array(HistoryEntrySchema).min(1)
});
export type DraftRecord = z.infer<typeof DraftRecordSchema>;
