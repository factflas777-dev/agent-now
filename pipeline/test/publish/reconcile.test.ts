import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import { runReconcile, type ReconcileClient } from "../../src/publish/reconcile";
import type { PostState, PostStateLeg } from "../../src/publish/zernio";
import { DraftRecordSchema, type DraftRecord, type PlatformPublish } from "../../src/state/schemas";
import { readDraft, writeDraft } from "../../src/state/store";

const DAY = "2026-12-27";
const AUTO = "2026-12-27-auto-001";
const NOW = new Date("2026-12-27T04:00:00.000Z");
const cfg = { ...loadConfig(process.cwd(), {}), accounts: { youtube: "yt-1", instagram: "ig-1" } };
const IG_URL = "https://www.instagram.com/reel/ig1/";
const YT_URL = "https://www.youtube.com/shorts/yt1";

function root(): string { return mkdtempSync(join(tmpdir(), "reconcile-root-")); }
const pending = (postId: string): PlatformPublish => ({ status: "pending", postId, url: null, error: null, attempts: 1 });
const leg = (platform: "instagram" | "youtube", status: string, extra: Partial<PostStateLeg> = {}): PostStateLeg => ({
  accountId: platform === "instagram" ? "ig-1" : "yt-1", platform, status, url: null, platformPostId: null, error: null, ...extra
});
const post = (...legs: PostStateLeg[]): PostState => ({ postId: "post", status: "pending", legs });

function seed(rootDir: string, overrides: Partial<DraftRecord> = {}, platforms = { instagram: pending("post-ig"), youtube: pending("post-yt") }): DraftRecord {
  const t = "2026-12-27T03:00:00.000Z";
  const draft = DraftRecordSchema.parse({
    draftId: AUTO, day: DAY, slot: "auto", plannedSlot: "auto", format: "single_explainer", status: "scheduled",
    title: "DeepSeek V4 open weights", company: "deepseek", candidateIds: ["c1"], primarySourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4",
    sourceUrls: ["https://github.com/deepseek-ai/DeepSeek-V4"], canonicalUrls: ["https://github.com/deepseek-ai/DeepSeek-V4"], entities: ["company:deepseek"],
    autoEligible: true, autoBlockReasons: [], confidence: "high", revisionCount: 0, createdAt: t, updatedAt: t, stagedAt: t,
    expiresAt: "2026-12-28T15:00:00.000Z", mediaUrl: "https://cdn.example/final.mp4", coverUrl: "https://cdn.example/cover.jpg",
    scheduledFor: "2026-12-27T03:00:00+05:30", factCheckVerdict: "pass", telegramMessageId: null, remindedAt: null,
    platforms, failureReason: null, history: [{ at: t, actor: "stage", from: "scheduled", to: "scheduled", note: "seed" }], ...overrides
  });
  writeDraft(rootDir, draft);
  return draft;
}

function fakeClient(responses: Record<string, PostState | Error>) {
  const calls: string[] = [];
  const client: ReconcileClient = {
    async getPost(postId) {
      calls.push(postId);
      const r = responses[postId];
      if (!r) throw new Error(`unexpected post ${postId}`);
      if (r instanceof Error) throw r;
      return r;
    }
  };
  return { client, calls };
}

function collectNotices() {
  const notices: string[] = [];
  return { notices, notifyOwner: async (text: string) => { notices.push(text); } };
}

describe("runReconcile", () => {
  it("marks a scheduled draft published when both legs are published and sends the links", async () => {
    const rootDir = root();
    seed(rootDir);
    const { client, calls } = fakeClient({
      "post-ig": post(leg("instagram", "published", { url: IG_URL, platformPostId: "ig1" })),
      "post-yt": post(leg("youtube", "published", { url: YT_URL, platformPostId: "yt1" }))
    });
    const { notices, notifyOwner } = collectNotices();
    const result = await runReconcile({ cfg, rootDir, client, notifyOwner, now: NOW });
    expect(result.checked).toEqual([AUTO]);
    expect(result.transitioned).toEqual([{ draftId: AUTO, from: "scheduled", to: "published" }]);
    expect(result.updated).toEqual([]);
    expect(result.alertsSent).toEqual([AUTO]);
    expect(result.alertsFailed).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(calls).toEqual(["post-ig", "post-yt"]);
    const draft = readDraft(rootDir, AUTO);
    expect(draft.status).toBe("published");
    expect(draft.platforms.instagram).toEqual({ status: "published", postId: "post-ig", url: IG_URL, error: null, attempts: 1 });
    expect(draft.platforms.youtube).toMatchObject({ status: "published", postId: "post-yt", url: YT_URL });
    expect(draft.failureReason).toBeNull();
    expect(draft.history.at(-1)).toMatchObject({ actor: "reconcile", from: "scheduled", to: "published" });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(IG_URL);
    expect(notices[0]).toContain(YT_URL);
  });

  it("marks partially_published with the failed platform error and an alert when one leg fails", async () => {
    const rootDir = root();
    seed(rootDir);
    const { client } = fakeClient({
      "post-ig": post(leg("instagram", "published", { url: IG_URL })),
      "post-yt": post(leg("youtube", "failed", { error: "quota exceeded" }))
    });
    const { notices, notifyOwner } = collectNotices();
    const result = await runReconcile({ cfg, rootDir, client, notifyOwner, now: NOW });
    expect(result.transitioned).toEqual([{ draftId: AUTO, from: "scheduled", to: "partially_published" }]);
    const draft = readDraft(rootDir, AUTO);
    expect(draft.status).toBe("partially_published");
    expect(draft.platforms.instagram).toMatchObject({ status: "published", url: IG_URL });
    expect(draft.platforms.youtube).toMatchObject({ status: "failed", error: "quota exceeded" });
    expect(draft.failureReason).toBe("youtube: quota exceeded");
    expect(draft.alertedAt).toBe(NOW.toISOString());
    expect(notices[0]).toContain(IG_URL);
    expect(notices[0]).toContain("quota exceeded");
    expect(notices[0]).toContain("retry_platform");
  });

  it("marks publish_failed when both legs fail", async () => {
    const rootDir = root();
    seed(rootDir);
    const { client } = fakeClient({
      "post-ig": post(leg("instagram", "failed", { error: "ig denied" })),
      "post-yt": post(leg("youtube", "cancelled", { error: null }))
    });
    const { notices, notifyOwner } = collectNotices();
    const result = await runReconcile({ cfg, rootDir, client, notifyOwner, now: NOW });
    expect(result.transitioned).toEqual([{ draftId: AUTO, from: "scheduled", to: "publish_failed" }]);
    const draft = readDraft(rootDir, AUTO);
    expect(draft.status).toBe("publish_failed");
    expect(draft.platforms.youtube.error).toBe("destination status cancelled");
    expect(draft.failureReason).toContain("instagram: ig denied");
    expect(draft.failureReason).toContain("youtube: destination status cancelled");
    expect(notices[0]).toContain("ig denied");
    expect(notices[0]).toContain("destination status cancelled");
  });

  it("keeps the draft scheduled while a leg is still processing and publishes on a later run", async () => {
    const rootDir = root();
    seed(rootDir);
    const first = fakeClient({
      "post-ig": post(leg("instagram", "published", { url: IG_URL })),
      "post-yt": post(leg("youtube", "processing"))
    });
    const { notices, notifyOwner } = collectNotices();
    const r1 = await runReconcile({ cfg, rootDir, client: first.client, notifyOwner, now: NOW });
    expect(r1.transitioned).toEqual([]);
    expect(r1.updated).toEqual([AUTO]);
    expect(r1.alertsSent).toEqual([]);
    expect(first.calls).toEqual(["post-ig", "post-yt"]);
    const mid = readDraft(rootDir, AUTO);
    expect(mid.status).toBe("scheduled");
    expect(mid.platforms.instagram).toMatchObject({ status: "published", url: IG_URL });
    expect(mid.platforms.youtube).toMatchObject({ status: "pending", postId: "post-yt", url: null });
    expect(notices).toEqual([]);

    const second = fakeClient({ "post-yt": post(leg("youtube", "published", { url: YT_URL })) });
    const r2 = await runReconcile({ cfg, rootDir, client: second.client, notifyOwner, now: new Date("2026-12-27T04:15:00.000Z") });
    expect(second.calls).toEqual(["post-yt"]);
    expect(r2.transitioned).toEqual([{ draftId: AUTO, from: "scheduled", to: "published" }]);
    expect(r2.alertsSent).toEqual([AUTO]);
    expect(readDraft(rootDir, AUTO).platforms.youtube).toMatchObject({ status: "published", url: YT_URL });
    expect(notices).toHaveLength(1);
  });

  it("leaves a fresh publishing draft alone and fails a stale interrupted publish so retry_platform can run", async () => {
    const rootDir = root();
    seed(rootDir, {
      status: "publishing", updatedAt: "2026-12-27T03:50:00.000Z", platforms: { instagram: { status: "not_attempted", postId: null, url: null, error: null, attempts: 0 }, youtube: { status: "not_attempted", postId: null, url: null, error: null, attempts: 0 } },
      history: [{ at: "2026-12-27T03:50:00.000Z", actor: "approval", from: "publishing", to: "publishing", note: "seed" }]
    });
    const { client, calls } = fakeClient({});
    const { notices, notifyOwner } = collectNotices();
    const fresh = await runReconcile({ cfg, rootDir, client, notifyOwner, now: NOW });
    expect(fresh.checked).toEqual([AUTO]);
    expect(fresh.transitioned).toEqual([]);
    expect(fresh.updated).toEqual([]);
    expect(fresh.alertsSent).toEqual([]);
    expect(calls).toEqual([]);
    expect(readDraft(rootDir, AUTO).status).toBe("publishing");

    const stale = await runReconcile({ cfg, rootDir, client, notifyOwner, now: new Date("2026-12-27T04:06:00.000Z") });
    expect(stale.transitioned).toEqual([{ draftId: AUTO, from: "publishing", to: "publish_failed" }]);
    expect(stale.alertsSent).toEqual([AUTO]);
    const draft = readDraft(rootDir, AUTO);
    expect(draft.status).toBe("publish_failed");
    expect(draft.platforms.instagram.status).toBe("failed");
    expect(draft.platforms.youtube.status).toBe("failed");
    expect(draft.platforms.instagram.error).toContain("publishing interrupted");
    expect(draft.failureReason).toContain("publishing interrupted");
    expect(notices[0]).toContain("retry_platform");
  });

  it("records getPost errors, keeps the leg pending, and still applies progress on the other leg", async () => {
    const rootDir = root();
    seed(rootDir);
    const { client } = fakeClient({
      "post-ig": new Error("network down"),
      "post-yt": post(leg("youtube", "published", { url: YT_URL }))
    });
    const result = await runReconcile({ cfg, rootDir, client, now: NOW });
    expect(result.errors).toEqual([`${AUTO}:instagram: network down`]);
    expect(result.updated).toEqual([AUTO]);
    expect(result.transitioned).toEqual([]);
    const draft = readDraft(rootDir, AUTO);
    expect(draft.status).toBe("scheduled");
    expect(draft.platforms.instagram).toMatchObject({ status: "pending", postId: "post-ig" });
    expect(draft.platforms.youtube).toMatchObject({ status: "published", url: YT_URL });
  });

  it("records a failed alert without undoing the reconciled status", async () => {
    const rootDir = root();
    seed(rootDir);
    const { client } = fakeClient({
      "post-ig": post(leg("instagram", "failed", { error: "ig boom" })),
      "post-yt": post(leg("youtube", "published", { url: YT_URL }))
    });
    const result = await runReconcile({ cfg, rootDir, client, notifyOwner: async () => { throw new Error("telegram down"); }, now: NOW });
    expect(result.transitioned).toEqual([{ draftId: AUTO, from: "scheduled", to: "partially_published" }]);
    expect(result.alertsSent).toEqual([]);
    expect(result.alertsFailed).toEqual([AUTO]);
    expect(readDraft(rootDir, AUTO).status).toBe("partially_published");
  });

  it("returns an empty result without a client when nothing needs reconciling, and requires ZERNIO_API_KEY otherwise", async () => {
    const emptyRoot = root();
    const empty = await runReconcile({ cfg, rootDir: emptyRoot, env: {}, now: NOW });
    expect(empty).toEqual({ checked: [], updated: [], transitioned: [], alertsSent: [], alertsFailed: [], errors: [] });
    const seededRoot = root();
    seed(seededRoot);
    await expect(runReconcile({ cfg, rootDir: seededRoot, env: {}, now: NOW })).rejects.toThrow("Missing ZERNIO_API_KEY");
  });
});
