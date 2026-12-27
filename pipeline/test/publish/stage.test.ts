import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import type { DraftScript } from "../../src/editorial/schemas";
import { PublishMetadataSchema, publishMetadataPath, runStage, type StageClient } from "../../src/publish/stage";
import { ZernioError, type PostDraftInput } from "../../src/publish/zernio";
import { DraftRecordSchema, type DraftRecord, type PlatformPublish } from "../../src/state/schemas";
import { readDraft, writeDraft } from "../../src/state/store";
import { readJson, writeJsonAtomic } from "../../src/util/files";

const DAY = "2026-12-27";
const AUTO = "2026-12-27-auto-001";
const APPROVAL = "2026-12-27-approval-001";
const NOW = new Date("2026-12-27T01:40:00.000Z"); // 07:10 IST, 80 minutes before the 08:30 IST slot
const fixtureScript = (draftId: string) => join(process.cwd(), "pipeline/test/fixtures/day-001/model", `${draftId}.script.json`);
const cfg = { ...loadConfig(process.cwd(), {}), accounts: { youtube: "yt-1", instagram: "ig-1" } };

function seedRendered(root: string, workDir: string, draftId: string, opts: { withThumb?: boolean } = {}) {
  const slot = draftId === AUTO ? "auto" as const : "approval" as const;
  const format = draftId === AUTO ? "single_explainer" as const : "roundup" as const;
  const script = readJson<DraftScript>(fixtureScript(draftId));
  writeJsonAtomic(join(root, "content", DAY, draftId, "script.json"), script);
  const outDir = join(workDir, draftId, "output");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "final.mp4"), Buffer.from(`final-${draftId}`));
  writeFileSync(join(outDir, "preview.mp4"), Buffer.from(`preview-${draftId}`));
  writeFileSync(join(outDir, "cover.jpg"), Buffer.from(`cover-${draftId}`));
  if (opts.withThumb !== false) writeFileSync(join(outDir, "thumb.jpg"), Buffer.from(`thumb-${draftId}`));
  writeJsonAtomic(join(workDir, draftId, "timeline.json"), { durationSec: draftId === AUTO ? 47.2 : 69 });
  const draft: DraftRecord = DraftRecordSchema.parse({
    draftId, day: DAY, slot, plannedSlot: slot, format, status: "rendered",
    title: draftId === AUTO ? "DeepSeek V4 open weights" : "Mistral drops open-weight coding model",
    company: draftId === AUTO ? "deepseek" : "mistral", candidateIds: ["c1"], primarySourceUrl: script.sources[0]!.url,
    sourceUrls: script.sources.map((s) => s.url), canonicalUrls: script.sources.map((s) => s.url), entities: ["company:deepseek"],
    autoEligible: slot === "auto", autoBlockReasons: [], confidence: slot === "auto" ? "high" : "medium", revisionCount: 0,
    createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), stagedAt: null, expiresAt: null, mediaUrl: null, coverUrl: null, scheduledFor: null,
    factCheckVerdict: "pass", telegramMessageId: null, remindedAt: null, platforms: { instagram: {}, youtube: {} }, failureReason: null,
    history: [{ at: NOW.toISOString(), actor: "test", from: "rendered", to: "rendered", note: "seed" }]
  });
  writeDraft(root, draft);
  return draft;
}

type PublishOutcome = { instagram: PlatformPublish; youtube: PlatformPublish };

function fakeZernio(opts: { failUploadFor?: string; publishResult?: (input: PostDraftInput) => PublishOutcome } = {}) {
  const uploads: Array<{ path: string; filename: string; contentType: string }> = [];
  const publishes: PostDraftInput[] = [];
  const client: StageClient = {
    async uploadFile(input) {
      if (opts.failUploadFor && input.filename.startsWith(opts.failUploadFor)) {
        throw new ZernioError(`Zernio upload ${input.filename} failed (503 upstream_unavailable): down`, 503, "upstream_unavailable", true);
      }
      uploads.push(input);
      return { uploadId: `up-${uploads.length}`, url: `https://cdn.example/${input.filename}` };
    },
    async publishDraft(input) {
      publishes.push(input);
      return opts.publishResult ? opts.publishResult(input) : {
        instagram: { status: "pending", postId: "post-ig", url: null, error: null, attempts: 1 },
        youtube: { status: "pending", postId: "post-yt", url: null, error: null, attempts: 1 }
      };
    }
  };
  return { client, uploads, publishes };
}

function freshRoot() {
  const root = mkdtempSync(join(tmpdir(), "stage-root-"));
  const workDir = join(root, "work");
  mkdirSync(workDir, { recursive: true });
  return { root, workDir };
}

describe("runStage", () => {
  it("stages an approval draft, writes publish.json and queues it for Telegram approval without posting", async () => {
    const { root, workDir } = freshRoot();
    seedRendered(root, workDir, APPROVAL);
    const { client, uploads, publishes } = fakeZernio();
    const results = await runStage({ cfg, rootDir: root, workDir, day: DAY, client, now: NOW });
    expect(results).toEqual([{ draftId: APPROVAL, slot: "approval", ok: true, status: "awaiting_approval", mediaUrl: `https://cdn.example/${APPROVAL}-final.mp4`, coverUrl: `https://cdn.example/${APPROVAL}-cover.jpg`, scheduledFor: null, error: null }]);
    expect(uploads.map((u) => [u.filename, u.contentType])).toEqual([
      [`${APPROVAL}-final.mp4`, "video/mp4"],
      [`${APPROVAL}-cover.jpg`, "image/jpeg"],
      [`${APPROVAL}-thumb.jpg`, "image/jpeg"]
    ]);
    expect(new Set(uploads.map((u) => u.path))).toEqual(new Set([
      join(workDir, APPROVAL, "output", "final.mp4"), join(workDir, APPROVAL, "output", "cover.jpg"), join(workDir, APPROVAL, "output", "thumb.jpg")
    ]));
    expect(publishes).toEqual([]);
    const draft = readDraft(root, APPROVAL);
    expect(draft).toMatchObject({
      status: "awaiting_approval", mediaUrl: results[0]!.mediaUrl, coverUrl: results[0]!.coverUrl,
      stagedAt: NOW.toISOString(), expiresAt: "2026-12-28T13:40:00.000Z", scheduledFor: null, telegramMessageId: null
    });
    expect(draft.history.slice(-2).map((h) => `${h.from}>${h.to}`)).toEqual(["rendered>staged", "staged>awaiting_approval"]);
    const meta = PublishMetadataSchema.parse(readJson(publishMetadataPath(root, DAY, APPROVAL)));
    expect(meta).toMatchObject({
      draftId: APPROVAL, day: DAY, slot: "approval", format: "roundup", mediaUrl: results[0]!.mediaUrl, coverUrl: results[0]!.coverUrl,
      thumbUrl: `https://cdn.example/${APPROVAL}-thumb.jpg`, previewPath: `work/${APPROVAL}/output/preview.mp4`,
      videoPath: `work/${APPROVAL}/output/final.mp4`, coverPath: `work/${APPROVAL}/output/cover.jpg`, thumbPath: `work/${APPROVAL}/output/thumb.jpg`,
      durationSec: 69, stagedAt: NOW.toISOString(), expiresAt: "2026-12-28T13:40:00.000Z", revisionCount: 0, autoEligible: false
    });
    expect(meta.sources.length).toBeGreaterThan(0);
    expect(meta.hashtags.length).toBeGreaterThanOrEqual(3);
  });

  it("omits thumb upload and thumbUrl when no 16:9 thumbnail was rendered", async () => {
    const { root, workDir } = freshRoot();
    seedRendered(root, workDir, APPROVAL, { withThumb: false });
    const { client, uploads } = fakeZernio();
    await runStage({ cfg, rootDir: root, workDir, day: DAY, client, now: NOW });
    expect(uploads.map((u) => u.filename)).toEqual([`${APPROVAL}-final.mp4`, `${APPROVAL}-cover.jpg`]);
    const meta = PublishMetadataSchema.parse(readJson(publishMetadataPath(root, DAY, APPROVAL)));
    expect(meta.thumbUrl).toBeNull();
    expect(meta.thumbPath).toBeNull();
  });

  it("schedules an auto draft for 08:30 IST and keeps platform posts pending", async () => {
    const { root, workDir } = freshRoot();
    seedRendered(root, workDir, AUTO);
    const { client, publishes } = fakeZernio();
    const results = await runStage({ cfg, rootDir: root, workDir, day: DAY, client, now: NOW });
    expect(results).toEqual([{ draftId: AUTO, slot: "auto", ok: true, status: "scheduled", mediaUrl: `https://cdn.example/${AUTO}-final.mp4`, coverUrl: `https://cdn.example/${AUTO}-cover.jpg`, scheduledFor: "2026-12-27T08:30:00+05:30", error: null }]);
    expect(publishes).toHaveLength(1);
    expect(publishes[0]).toMatchObject({
      draftId: AUTO, mediaUrl: `https://cdn.example/${AUTO}-final.mp4`, coverUrl: `https://cdn.example/${AUTO}-cover.jpg`,
      thumbUrl: `https://cdn.example/${AUTO}-thumb.jpg`, accounts: { youtube: "yt-1", instagram: "ig-1" },
      schedule: { scheduledFor: "2026-12-27T08:30:00+05:30", timezone: "Asia/Kolkata" }
    });
    const draft = readDraft(root, AUTO);
    expect(draft).toMatchObject({
      status: "scheduled", scheduledFor: "2026-12-27T08:30:00+05:30",
      platforms: { instagram: { status: "pending", postId: "post-ig" }, youtube: { status: "pending", postId: "post-yt" } }
    });
    expect(draft.history.slice(-2).map((h) => `${h.from}>${h.to}`)).toEqual(["rendered>staged", "staged>scheduled"]);
  });

  it("publishes an auto draft immediately inside the slot buffer and records the actual publish time", async () => {
    const { root, workDir } = freshRoot();
    seedRendered(root, workDir, AUTO);
    const now = new Date("2026-12-27T02:55:00.000Z"); // 08:25 IST, 5 minutes before the slot
    const { client, publishes } = fakeZernio({ publishResult: () => ({
      instagram: { status: "published", postId: "post-ig", url: "https://www.instagram.com/reel/x/", error: null, attempts: 1 },
      youtube: { status: "published", postId: "post-yt", url: "https://www.youtube.com/shorts/y", error: null, attempts: 1 }
    }) });
    const results = await runStage({ cfg, rootDir: root, workDir, day: DAY, client, now });
    expect(publishes[0]!.schedule).toEqual({ publishNow: true });
    expect(results[0]).toMatchObject({ ok: true, status: "published", scheduledFor: now.toISOString() });
    const draft = readDraft(root, AUTO);
    expect(draft.status).toBe("published");
    expect(draft.platforms.instagram.url).toBe("https://www.instagram.com/reel/x/");
    expect(draft.platforms.youtube.url).toBe("https://www.youtube.com/shorts/y");
    expect(draft.history.slice(-3).map((h) => `${h.from}>${h.to}`)).toEqual(["rendered>staged", "staged>scheduled", "scheduled>published"]);
  });

  it("keeps the draft scheduled when one platform fails at creation and marks both-failed as failed", async () => {
    const one = freshRoot();
    seedRendered(one.root, one.workDir, AUTO);
    const partial = fakeZernio({ publishResult: () => ({
      instagram: { status: "pending", postId: "post-ig", url: null, error: null, attempts: 1 },
      youtube: { status: "failed", postId: null, url: null, error: "503 upstream_unavailable", attempts: 3 }
    }) });
    const partialResults = await runStage({ cfg, rootDir: one.root, workDir: one.workDir, day: DAY, client: partial.client, now: NOW });
    expect(partialResults[0]).toMatchObject({ ok: true, status: "scheduled" });
    expect(readDraft(one.root, AUTO).platforms.youtube).toMatchObject({ status: "failed", attempts: 3 });

    const both = freshRoot();
    seedRendered(both.root, both.workDir, AUTO);
    const failed = fakeZernio({ publishResult: () => ({
      instagram: { status: "failed", postId: null, url: null, error: "401 invalid_credentials", attempts: 1 },
      youtube: { status: "failed", postId: null, url: null, error: "401 invalid_credentials", attempts: 1 }
    }) });
    const failedResults = await runStage({ cfg, rootDir: both.root, workDir: both.workDir, day: DAY, client: failed.client, now: NOW });
    expect(failedResults[0]).toMatchObject({ ok: false, status: "failed", scheduledFor: null });
    expect(failedResults[0]!.error).toContain("401 invalid_credentials");
    const draft = readDraft(both.root, AUTO);
    expect(draft.status).toBe("failed");
    expect(draft.failureReason).toContain("instagram");
    expect(draft.failureReason).toContain("youtube");
    expect(draft.history.at(-1)).toMatchObject({ from: "staged", to: "failed", actor: "stage" });
  });

  it("marks a draft failed when upload exhausts retries, keeps going, and honours the draft filter", async () => {
    const { root, workDir } = freshRoot();
    seedRendered(root, workDir, APPROVAL);
    seedRendered(root, workDir, AUTO);
    const { client, publishes } = fakeZernio({ failUploadFor: AUTO });
    const results = await runStage({ cfg, rootDir: root, workDir, day: DAY, client, now: NOW });
    expect(results.map((r) => [r.draftId, r.ok, r.status])).toEqual([[APPROVAL, true, "awaiting_approval"], [AUTO, false, "failed"]]);
    const failed = readDraft(root, AUTO);
    expect(failed.status).toBe("failed");
    expect(failed.failureReason).toContain("stage failed");
    expect(failed.history.at(-1)).toMatchObject({ from: "rendered", to: "failed", actor: "stage" });
    expect(publishes).toEqual([]);

    const filteredRoot = freshRoot();
    seedRendered(filteredRoot.root, filteredRoot.workDir, APPROVAL);
    seedRendered(filteredRoot.root, filteredRoot.workDir, AUTO);
    const ok = fakeZernio();
    const filtered = await runStage({ cfg, rootDir: filteredRoot.root, workDir: filteredRoot.workDir, day: DAY, draftId: AUTO, client: ok.client, now: NOW });
    expect(filtered.map((r) => r.draftId)).toEqual([AUTO]);
    expect(readDraft(filteredRoot.root, APPROVAL).status).toBe("rendered");
  });

  it("fails fast when YouTube or Instagram account ids are missing from config", async () => {
    const { root, workDir } = freshRoot();
    seedRendered(root, workDir, AUTO);
    const { client } = fakeZernio();
    await expect(runStage({ cfg: { ...cfg, accounts: { youtube: "", instagram: "ig-1" } }, rootDir: root, workDir, day: DAY, client, now: NOW })).rejects.toThrow(/Missing Zernio account ids/);
    expect(readDraft(root, AUTO).status).toBe("rendered");
  });

  it("returns an empty list and does not need a client when nothing is rendered", async () => {
    const { root, workDir } = freshRoot();
    expect(await runStage({ cfg, rootDir: root, workDir, day: DAY })).toEqual([]);
  });
});
