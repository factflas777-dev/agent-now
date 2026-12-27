import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import { runMaintenance } from "../../src/publish/maintenance";
import type { ReconcileClient } from "../../src/publish/reconcile";
import type { PostState } from "../../src/publish/zernio";
import { DraftRecordSchema, type DraftRecord, type PlatformPublish } from "../../src/state/schemas";
import { readDraft, writeDraft } from "../../src/state/store";

const DAY = "2026-12-27";
const APPROVAL = "2026-12-27-approval-001";
const APPROVAL_2 = "2026-12-27-approval-002";
const AUTO = "2026-12-27-auto-001";
const NOW = new Date("2026-12-27T14:30:00.000Z");
const cfg = { ...loadConfig(process.cwd(), {}), accounts: { youtube: "yt-1", instagram: "ig-1" } };
const pending = (postId: string): PlatformPublish => ({ status: "pending", postId, url: null, error: null, attempts: 1 });

function root(): string { return mkdtempSync(join(tmpdir(), "maintenance-root-")); }

function seed(rootDir: string, draftId: string, overrides: Partial<DraftRecord> = {}): DraftRecord {
  const isAuto = draftId.includes("-auto-");
  const t = "2026-12-27T04:00:00.000Z";
  const draft = DraftRecordSchema.parse({
    draftId, day: DAY, slot: isAuto ? "auto" : "approval", plannedSlot: isAuto ? "auto" : "approval", format: "roundup",
    status: "awaiting_approval", title: "Mistral drops open-weight coding model", company: "mistral", candidateIds: ["c3"],
    primarySourceUrl: "https://github.com/mistralai/mistral-coder", sourceUrls: ["https://github.com/mistralai/mistral-coder"],
    canonicalUrls: ["https://github.com/mistralai/mistral-coder"], entities: ["company:mistral"], autoEligible: false,
    autoBlockReasons: ["planned_as_approval"], confidence: "medium", revisionCount: 0, createdAt: t, updatedAt: t, stagedAt: t,
    expiresAt: "2026-12-28T16:00:00.000Z", mediaUrl: "https://cdn.example/final.mp4", coverUrl: "https://cdn.example/cover.jpg",
    scheduledFor: null, factCheckVerdict: "pass", telegramMessageId: 501, remindedAt: null,
    platforms: { instagram: {}, youtube: {} }, failureReason: null,
    history: [{ at: t, actor: "test", from: "awaiting_approval", to: "awaiting_approval", note: "seed" }], ...overrides
  });
  writeDraft(rootDir, draft);
  return draft;
}

describe("runMaintenance", () => {
  it("sends one reminder at 20:00 IST, records remindedAt, and never reminds again", async () => {
    const rootDir = root();
    seed(rootDir, APPROVAL);
    const notices: string[] = [];
    const notifyOwner = async (text: string) => { notices.push(text); };
    const r1 = await runMaintenance({ cfg, rootDir, remind: true, notifyOwner, now: NOW });
    expect(r1.reconcile.transitioned).toEqual([]);
    expect(r1.expired).toEqual([]);
    expect(r1.remindersSent).toEqual([APPROVAL]);
    expect(r1.remindersFailed).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(APPROVAL);
    expect(notices[0]).toContain("still waiting for approval");
    expect(readDraft(rootDir, APPROVAL).remindedAt).toBe(NOW.toISOString());

    const again = await runMaintenance({ cfg, rootDir, remind: true, notifyOwner, now: new Date("2026-12-27T14:31:00.000Z") });
    expect(again.remindersSent).toEqual([]);
    expect(notices).toHaveLength(1);
  });

  it("does not send reminders when remind is off (09:15 IST run)", async () => {
    const rootDir = root();
    seed(rootDir, APPROVAL);
    const notices: string[] = [];
    const r = await runMaintenance({ cfg, rootDir, remind: false, notifyOwner: async (t) => { notices.push(t); }, now: new Date("2026-12-27T03:45:00.000Z") });
    expect(r.remindersSent).toEqual([]);
    expect(notices).toEqual([]);
    expect(readDraft(rootDir, APPROVAL).remindedAt).toBeNull();
  });

  it("expires awaiting drafts past their TTL without reminding them", async () => {
    const rootDir = root();
    seed(rootDir, APPROVAL, { remindedAt: "2026-12-27T05:00:00.000Z" });
    seed(rootDir, APPROVAL_2, { expiresAt: "2026-12-27T14:00:00.000Z" });
    const notices: string[] = [];
    const r = await runMaintenance({ cfg, rootDir, remind: true, notifyOwner: async (t) => { notices.push(t); }, now: NOW });
    expect(r.expired).toEqual([APPROVAL_2]);
    expect(r.remindersSent).toEqual([]);
    expect(notices).toEqual([]);
    const expired = readDraft(rootDir, APPROVAL_2);
    expect(expired.status).toBe("expired");
    expect(expired.history.at(-1)).toMatchObject({ actor: "maintenance", from: "awaiting_approval", to: "expired" });
    expect(readDraft(rootDir, APPROVAL).status).toBe("awaiting_approval");
    expect(readDraft(rootDir, APPROVAL).remindedAt).toBe("2026-12-27T05:00:00.000Z");
  });

  it("keeps remindedAt empty when the reminder fails and sends it on the next run", async () => {
    const rootDir = root();
    seed(rootDir, APPROVAL);
    const failed = await runMaintenance({ cfg, rootDir, remind: true, notifyOwner: async () => { throw new Error("telegram down"); }, now: NOW });
    expect(failed.remindersFailed).toEqual([APPROVAL]);
    expect(failed.remindersSent).toEqual([]);
    expect(readDraft(rootDir, APPROVAL).remindedAt).toBeNull();
    const notices: string[] = [];
    const retried = await runMaintenance({ cfg, rootDir, remind: true, notifyOwner: async (t) => { notices.push(t); }, now: new Date("2026-12-27T14:31:00.000Z") });
    expect(retried.remindersSent).toEqual([APPROVAL]);
    expect(notices).toHaveLength(1);
    expect(readDraft(rootDir, APPROVAL).remindedAt).toBe("2026-12-27T14:31:00.000Z");
  });

  it("reconciles scheduled auto posts during maintenance", async () => {
    const rootDir = root();
    seed(rootDir, AUTO, {
      status: "scheduled", autoEligible: true, autoBlockReasons: [], scheduledFor: "2026-12-27T03:00:00+05:30",
      platforms: { instagram: pending("post-ig"), youtube: pending("post-yt") },
      history: [{ at: "2026-12-27T03:00:00.000Z", actor: "stage", from: "scheduled", to: "scheduled", note: "seed" }]
    });
    seed(rootDir, APPROVAL);
    const client: ReconcileClient = {
      async getPost(postId): Promise<PostState> {
        const platform = postId === "post-ig" ? "instagram" : "youtube";
        return {
          postId, status: "published",
          legs: [{
            accountId: platform === "instagram" ? "ig-1" : "yt-1", platform, status: "published",
            url: platform === "instagram" ? "https://www.instagram.com/reel/ig1/" : "https://www.youtube.com/shorts/yt1", platformPostId: `${platform}-1`, error: null
          }]
        };
      }
    };
    const notices: string[] = [];
    const r = await runMaintenance({ cfg, rootDir, client, notifyOwner: async (t) => { notices.push(t); }, remind: false, now: NOW });
    expect(r.reconcile.transitioned).toEqual([{ draftId: AUTO, from: "scheduled", to: "published" }]);
    expect(readDraft(rootDir, AUTO).status).toBe("published");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("https://www.youtube.com/shorts/yt1");
  });
});
