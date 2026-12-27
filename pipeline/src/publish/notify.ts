import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { AppConfig } from "../config";
import { DraftScriptSchema, EditorialPlanSchema, FactCheckResultSchema, type DraftScript, type FactCheckResult } from "../editorial/schemas";
import { DraftRecordSchema, type DraftRecord } from "../state/schemas";
import { listDrafts, writeDraft } from "../state/store";
import { readJson, writeJsonAtomic } from "../util/files";
import { PublishMetadataSchema } from "./stage";
import { createTelegramClient, formatPreviewMessage, previewKeyboard, type TelegramClient } from "./telegram";

// Drafts still in these states when the daily run ends mean the pipeline stopped early or held the draft for review.
const ALERT_STATUSES = new Set<DraftRecord["status"]>(["failed", "held_fact_check", "planned", "scripted", "verified"]);
const NoteStateSchema = z.object({ day: z.string(), notes: z.array(z.string()) });

export type NotifyTelegram = Pick<TelegramClient, "sendMessage" | "sendVideo">;
export interface NotifyArgs {
  cfg: AppConfig; rootDir: string; workDir: string; day: string; chatId?: string; client?: NotifyTelegram; env?: NodeJS.ProcessEnv; now?: Date;
}
export interface NotifyResult {
  previewsSent: string[]; previewsFailed: string[]; alertsSent: string[]; alertsFailed: string[]; notesSent: string[];
}

export function notifyStatePath(rootDir: string, day: string): string {
  return join(rootDir, "state", "notify", `${day}.json`);
}

export function formatScriptMessage(script: DraftScript): string {
  return [
    `📝 Script (${script.format})`,
    script.scenes.map((s) => s.narration.trim()).join(" "),
    "",
    "📱 Instagram caption:",
    script.metadata.instagramCaption,
    "",
    `💬 YouTube first comment: ${script.metadata.firstComment}`
  ].join("\n").slice(0, 4096);
}

export function formatAlertMessage(draft: DraftRecord, factCheck?: FactCheckResult | null): string {
  const lines = [`⚠️ ${draft.title}`, `Draft: ${draft.draftId} • status: ${draft.status}`];
  if (draft.failureReason) lines.push(`Reason: ${draft.failureReason}`);
  if (draft.status === "held_fact_check" && factCheck) {
    lines.push(`Fact-check verdict: ${factCheck.verdict}`);
    for (const instruction of factCheck.revisionInstructions.slice(0, 4)) lines.push(`• ${instruction}`);
  }
  if (draft.status === "planned" || draft.status === "scripted" || draft.status === "verified") {
    lines.push("The daily pipeline stopped before this draft finished. Check the latest GitHub Actions run summary.");
  }
  return lines.join("\n").slice(0, 4096);
}

async function sendWithOneRetry<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (first) {
    try { return await fn(); } catch (second) { throw second ?? first; }
  }
}

export async function runNotify(args: NotifyArgs): Promise<NotifyResult> {
  const { rootDir, day } = args;
  const env = args.env ?? process.env;
  const chatId = args.chatId ?? env.TELEGRAM_CHAT_ID ?? "";
  if (!chatId) throw new Error("Missing TELEGRAM_CHAT_ID");
  const client: NotifyTelegram = args.client ?? createTelegramClient(env);
  const nowIso = (args.now ?? new Date()).toISOString();
  const result: NotifyResult = { previewsSent: [], previewsFailed: [], alertsSent: [], alertsFailed: [], notesSent: [] };

  for (const draft of listDrafts(rootDir).filter((d) => d.day === day)) {
    if (draft.status !== "awaiting_approval" || draft.telegramMessageId !== null) continue;
    try {
      const script = DraftScriptSchema.parse(readJson(join(rootDir, "content", day, draft.draftId, "script.json")));
      const factCheck = FactCheckResultSchema.parse(readJson(join(rootDir, "content", day, draft.draftId, "factcheck.json")));
      const publish = PublishMetadataSchema.parse(readJson(join(rootDir, "content", day, draft.draftId, "publish.json")));
      const previewPath = resolve(rootDir, publish.previewPath);
      if (!existsSync(previewPath)) throw new Error(`missing preview video ${publish.previewPath}`);
      const sent = await sendWithOneRetry(() => client.sendVideo({
        chatId, videoPath: previewPath, caption: formatPreviewMessage({ draft, script, factCheck }), replyMarkup: previewKeyboard(draft.draftId),
        width: 720, height: 1280, durationSec: publish.durationSec
      }));
      writeDraft(rootDir, DraftRecordSchema.parse({ ...draft, telegramMessageId: sent.message_id, updatedAt: nowIso }));
      result.previewsSent.push(draft.draftId);
      // Convenience follow-up with the full script and caption; the preview with buttons has already been delivered.
      try { await client.sendMessage({ chatId, text: formatScriptMessage(script) }); } catch { /* non-fatal */ }
    } catch {
      result.previewsFailed.push(draft.draftId);
    }
  }

  const alertCandidates = listDrafts(rootDir).filter((d) => d.day === day && ALERT_STATUSES.has(d.status) && d.alertedAt === null);
  for (const draft of alertCandidates) {
    let factCheck: FactCheckResult | null = null;
    if (draft.status === "held_fact_check") {
      const factCheckPath = join(rootDir, "content", day, draft.draftId, "factcheck.json");
      if (existsSync(factCheckPath)) factCheck = FactCheckResultSchema.parse(readJson(factCheckPath));
    }
    try {
      await sendWithOneRetry(() => client.sendMessage({ chatId, text: formatAlertMessage(draft, factCheck) }));
      writeDraft(rootDir, DraftRecordSchema.parse({ ...draft, alertedAt: nowIso, updatedAt: nowIso }));
      result.alertsSent.push(draft.draftId);
    } catch {
      result.alertsFailed.push(draft.draftId);
    }
  }

  const planPath = join(args.workDir, "editorial", "plan.json");
  if (existsSync(planPath)) {
    const plan = EditorialPlanSchema.parse(readJson(planPath));
    const statePath = notifyStatePath(rootDir, day);
    const state = existsSync(statePath) ? NoteStateSchema.parse(readJson(statePath)) : { day, notes: [] };
    const notes: Array<{ key: string; text: string }> = [];
    if (plan.drafts.length === 0) {
      notes.push({ key: "no_news", text: "📭 No publish-worthy AI news today. Nothing was posted — no filler." });
    } else if (plan.drafts.length === 1) {
      notes.push({ key: "one_reel", text: "📉 Only 1 publish-worthy story today — one draft was prepared. Not forcing filler." });
    }
    for (const note of notes) {
      if (state.notes.includes(note.key)) continue;
      try {
        await client.sendMessage({ chatId, text: note.text });
        state.notes.push(note.key);
        writeJsonAtomic(statePath, { day, notes: state.notes });
        result.notesSent.push(note.key);
      } catch { /* notes are best-effort; they never block a run */ }
    }
  }

  return result;
}
