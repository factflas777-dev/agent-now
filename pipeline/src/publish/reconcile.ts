import type { AppConfig } from "../config";
import { DraftRecordSchema, type DraftStatus, type PlatformPublish } from "../state/schemas";
import { listDrafts, writeDraft } from "../state/store";
import { applyTransition } from "../state/transitions";
import { formatPublishOutcome, summarizePublishFailures } from "./approval";
import { createZernioClient, type PostState, type PostStateLeg, type ZernioClient, type ZernioPlatform } from "./zernio";

const PLATFORMS: readonly ZernioPlatform[] = ["instagram", "youtube"];
const DEFAULT_STALE_PUBLISHING_MS = 15 * 60_000;

export type ReconcileClient = Pick<ZernioClient, "getPost">;
export interface ReconcileTransition { draftId: string; from: DraftStatus; to: DraftStatus; }
export interface ReconcileResult {
  checked: string[]; updated: string[]; transitioned: ReconcileTransition[];
  alertsSent: string[]; alertsFailed: string[]; errors: string[];
}
export interface ReconcileArgs {
  cfg: AppConfig; rootDir: string; env?: NodeJS.ProcessEnv; now?: Date;
  client?: ReconcileClient; notifyOwner?: (text: string) => Promise<void>; stalePublishingMs?: number;
}

export function reconcileTransitionResult(platforms: { instagram: PlatformPublish; youtube: PlatformPublish }): "published" | "partially_published" | "publish_failed" | null {
  const ig = platforms.instagram.status;
  const yt = platforms.youtube.status;
  const terminal = (s: PlatformPublish["status"]) => s === "published" || s === "failed";
  if (!terminal(ig) || !terminal(yt)) return null;
  if (ig === "published" && yt === "published") return "published";
  return ig === "published" || yt === "published" ? "partially_published" : "publish_failed";
}

function pickLeg(state: PostState, platform: ZernioPlatform, accountId: string): PostStateLeg | null {
  if (accountId) {
    const byAccount = state.legs.find((l) => l.accountId === accountId);
    if (byAccount) return byAccount;
  }
  const byPlatform = state.legs.find((l) => l.platform === platform);
  if (byPlatform) return byPlatform;
  return state.legs.length === 1 ? state.legs[0]! : null;
}

export async function runReconcile(args: ReconcileArgs): Promise<ReconcileResult> {
  const { cfg, rootDir } = args;
  const now = args.now ?? new Date();
  const nowIso = now.toISOString();
  const staleMs = args.stalePublishingMs ?? DEFAULT_STALE_PUBLISHING_MS;
  const result: ReconcileResult = { checked: [], updated: [], transitioned: [], alertsSent: [], alertsFailed: [], errors: [] };
  const drafts = listDrafts(rootDir).filter((d) => d.status === "scheduled" || d.status === "publishing");
  if (drafts.length === 0) return result;
  const client: ReconcileClient = args.client ?? createZernioClient(cfg.accounts, args.env ?? process.env);

  for (const draft of drafts) {
    result.checked.push(draft.draftId);
    const platforms: { instagram: PlatformPublish; youtube: PlatformPublish } = {
      instagram: { ...draft.platforms.instagram }, youtube: { ...draft.platforms.youtube }
    };
    let changed = false;
    for (const platform of PLATFORMS) {
      const leg = platforms[platform];
      if (leg.status !== "pending" || !leg.postId) continue;
      try {
        const state = await client.getPost(leg.postId);
        const match = pickLeg(state, platform, cfg.accounts[platform]);
        if (!match) continue;
        const url = match.url ?? leg.url;
        if (match.status === "published") {
          platforms[platform] = { status: "published", postId: leg.postId, url, error: null, attempts: leg.attempts };
          changed = true;
        } else if (match.status === "failed" || match.status === "cancelled") {
          platforms[platform] = { status: "failed", postId: leg.postId, url, error: match.error ?? `destination status ${match.status}`, attempts: leg.attempts };
          changed = true;
        } else if (url !== leg.url) {
          platforms[platform] = { ...leg, url };
          changed = true;
        }
      } catch (err) {
        result.errors.push(`${draft.draftId}:${platform}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    let next = reconcileTransitionResult(platforms);
    // A publishing draft that never reached a recorded result (workflow killed mid-publish) is failed here so retry_platform can re-attempt it with the same idempotency keys.
    const stale = draft.status === "publishing" && now.getTime() - Date.parse(draft.updatedAt) >= staleMs;
    if (!next && stale) {
      for (const platform of PLATFORMS) {
        if (platforms[platform].status !== "published" && platforms[platform].status !== "failed") {
          platforms[platform] = { ...platforms[platform], status: "failed", error: "publishing interrupted before result was recorded; retry is safe (same idempotency key)" };
          changed = true;
        }
      }
      next = reconcileTransitionResult(platforms);
    }

    if (!next) {
      if (changed) {
        writeDraft(rootDir, DraftRecordSchema.parse({ ...draft, platforms, updatedAt: nowIso }));
        result.updated.push(draft.draftId);
      }
      continue;
    }

    const failureReason = next === "published" ? null : summarizePublishFailures(platforms);
    const saved = DraftRecordSchema.parse({
      ...applyTransition(draft, { to: next, actor: "reconcile", note: `reconciled: ${next}`, at: now }),
      platforms, failureReason, updatedAt: nowIso,
      ...(next === "published" ? {} : { alertedAt: nowIso })
    });
    writeDraft(rootDir, saved);
    result.transitioned.push({ draftId: draft.draftId, from: draft.status, to: next });
    if (args.notifyOwner) {
      const headline = next === "published"
        ? `✅ Published ${draft.draftId}`
        : next === "partially_published" ? `⚠️ Partially published ${draft.draftId}` : `❌ Publish failed for ${draft.draftId}`;
      try {
        await args.notifyOwner(formatPublishOutcome(saved, platforms, headline));
        result.alertsSent.push(draft.draftId);
      } catch {
        result.alertsFailed.push(draft.draftId);
      }
    }
  }
  return result;
}
