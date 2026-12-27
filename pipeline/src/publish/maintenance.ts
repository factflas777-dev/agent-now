import type { AppConfig } from "../config";
import { DraftRecordSchema, type DraftRecord } from "../state/schemas";
import { listDrafts, writeDraft } from "../state/store";
import { applyTransition } from "../state/transitions";
import { runReconcile, type ReconcileClient, type ReconcileResult } from "./reconcile";
import { formatIst } from "./telegram";

export interface MaintenanceArgs {
  cfg: AppConfig; rootDir: string; env?: NodeJS.ProcessEnv; now?: Date; remind?: boolean;
  client?: ReconcileClient; notifyOwner?: (text: string) => Promise<void>; stalePublishingMs?: number;
}
export interface MaintenanceResult {
  reconcile: ReconcileResult; expired: string[]; remindersSent: string[]; remindersFailed: string[];
}

export function formatReminderMessage(draft: DraftRecord): string {
  const expires = draft.expiresAt ? ` It expires ${formatIst(draft.expiresAt)}.` : "";
  return `⏰ Reminder: ${draft.title} (${draft.draftId}) is still waiting for approval.${expires} Use the buttons on the preview message: Approve & Post, Edit, Regenerate or Skip.`.slice(0, 4096);
}

export async function runMaintenance(args: MaintenanceArgs): Promise<MaintenanceResult> {
  const { cfg, rootDir } = args;
  const now = args.now ?? new Date();
  const nowIso = now.toISOString();
  const reconcile = await runReconcile({
    cfg, rootDir, env: args.env, now, client: args.client, notifyOwner: args.notifyOwner, stalePublishingMs: args.stalePublishingMs
  });
  const result: MaintenanceResult = { reconcile, expired: [], remindersSent: [], remindersFailed: [] };

  for (const draft of listDrafts(rootDir).filter((d) => d.status === "awaiting_approval")) {
    if (!draft.expiresAt || now.getTime() < Date.parse(draft.expiresAt)) continue;
    writeDraft(rootDir, DraftRecordSchema.parse({
      ...applyTransition(draft, { to: "expired", actor: "maintenance", note: "draft TTL elapsed", at: now }),
      updatedAt: nowIso
    }));
    result.expired.push(draft.draftId);
  }

  if (args.remind) {
    for (const draft of listDrafts(rootDir).filter((d) => d.status === "awaiting_approval" && d.remindedAt === null)) {
      if (draft.expiresAt && now.getTime() >= Date.parse(draft.expiresAt)) continue;
      if (!args.notifyOwner) continue;
      try {
        await args.notifyOwner(formatReminderMessage(draft));
        writeDraft(rootDir, DraftRecordSchema.parse({ ...draft, remindedAt: nowIso, updatedAt: nowIso }));
        result.remindersSent.push(draft.draftId);
      } catch {
        result.remindersFailed.push(draft.draftId);
      }
    }
  }
  return result;
}
