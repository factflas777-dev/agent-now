import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJsonAtomic } from "../util/files";
import { DraftRecordSchema, type DraftFormat, type DraftRecord, type DraftSlot } from "./schemas";

export function draftPath(rootDir: string, draftId: string): string { return join(rootDir, "state", "drafts", `${draftId}.json`); }
export function readDraft(rootDir: string, draftId: string): DraftRecord { return DraftRecordSchema.parse(readJson(draftPath(rootDir, draftId))); }
export function writeDraft(rootDir: string, draft: DraftRecord): void { writeJsonAtomic(draftPath(rootDir, draft.draftId), draft); }
export function listDrafts(rootDir: string): DraftRecord[] {
  const dir = join(rootDir, "state", "drafts");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => DraftRecordSchema.parse(readJson(join(dir, f))));
}

export interface CreateDraftInput {
  day: string; slot: DraftSlot; plannedSlot?: DraftSlot; format: DraftFormat; title: string; company: string | null;
  candidateIds: string[]; primarySourceUrl: string; sourceUrls: string[]; canonicalUrls: string[]; entities: string[];
  autoEligible: boolean; autoBlockReasons: string[]; confidence: "high" | "medium" | "low"; now?: Date;
}
export function createDraft(rootDir: string, input: CreateDraftInput): DraftRecord {
  const now = (input.now ?? new Date()).toISOString();
  const prefix = `${input.day}-${input.slot}-`;
  const used = listDrafts(rootDir).filter((d) => d.draftId.startsWith(prefix)).map((d) => Number(d.draftId.slice(prefix.length)));
  const draftId = `${prefix}${String(Math.max(0, ...used) + 1).padStart(3, "0")}`;
  const draft = DraftRecordSchema.parse({
    draftId, day: input.day, slot: input.slot, plannedSlot: input.plannedSlot ?? input.slot, format: input.format, status: "planned",
    title: input.title, company: input.company, candidateIds: input.candidateIds, primarySourceUrl: input.primarySourceUrl,
    sourceUrls: input.sourceUrls, canonicalUrls: input.canonicalUrls, entities: input.entities, autoEligible: input.autoEligible,
    autoBlockReasons: input.autoBlockReasons, confidence: input.confidence, revisionCount: 0, createdAt: now, updatedAt: now,
    stagedAt: null, expiresAt: null, mediaUrl: null, coverUrl: null, scheduledFor: null, factCheckVerdict: null, telegramMessageId: null, remindedAt: null, alertedAt: null,
    platforms: { instagram: {}, youtube: {} }, failureReason: null,
    history: [{ at: now, actor: "pipeline", from: "planned", to: "planned", note: "created" }]
  });
  writeDraft(rootDir, draft);
  return draft;
}
