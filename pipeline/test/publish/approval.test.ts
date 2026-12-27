import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import type { ModelRunner } from "../../src/editorial/engine";
import type { DraftScript, FactCheckResult } from "../../src/editorial/schemas";
import { applyApprovalAction, type ApprovalArgs, type PublishBackend, type RevisionMediaRunner } from "../../src/publish/approval";
import { PublishMetadataSchema } from "../../src/publish/stage";
import type { PostDraftInput, ZernioPlatform } from "../../src/publish/zernio";
import { DraftRecordSchema, type DraftRecord, type PlatformPublish } from "../../src/state/schemas";
import { readDraft, writeDraft } from "../../src/state/store";
import { applyTransition } from "../../src/state/transitions";
import { readJson, writeJsonAtomic } from "../../src/util/files";

const DAY = "2026-12-27";
const APPROVAL = "2026-12-27-approval-001";
const FIXTURES = join(process.cwd(), "pipeline/test/fixtures/day-001/model");
const SCRIPT = readJson<DraftScript>(join(FIXTURES, `${APPROVAL}.script.json`));
const FACTCHECK = readJson<FactCheckResult>(join(FIXTURES, `${APPROVAL}.factcheck.json`));
const PASS_FC: FactCheckResult = { ...FACTCHECK, verdict: "pass", claimChecks: FACTCHECK.claimChecks.map((c) => ({ ...c, supported: true })), unsupportedClaims: [], revisionInstructions: [] };
const NOW = new Date("2026-12-27T05:00:00.000Z");
const cfg = { ...loadConfig(process.cwd(), {}), accounts: { youtube: "yt-1", instagram: "ig-1" } };

function seed(rootDir: string, overrides: Partial<DraftRecord> = {}): DraftRecord {
  const t = "2026-12-27T04:00:00.000Z";
  writeJsonAtomic(join(rootDir, "content", DAY, APPROVAL, "script.json"), SCRIPT);
  writeJsonAtomic(join(rootDir, "content", DAY, APPROVAL, "factcheck.json"), FACTCHECK);
  writeJsonAtomic(join(rootDir, "content", DAY, APPROVAL, "publish.json"), PublishMetadataSchema.parse({
    draftId: APPROVAL, day: DAY, slot: "approval", format: "roundup", title: "Mistral drops open-weight coding model", hook: SCRIPT.loop.openingHookLine,
    videoPath: `work/${APPROVAL}/output/final.mp4`, previewPath: `work/${APPROVAL}/output/preview.mp4`,
    coverPath: `work/${APPROVAL}/output/cover.jpg`, thumbPath: `work/${APPROVAL}/output/thumb.jpg`,
    mediaUrl: "https://cdn.example/final.mp4", coverUrl: "https://cdn.example/cover.jpg", thumbUrl: "https://cdn.example/thumb.jpg",
    durationSec: 69, wordCount: 168, sources: SCRIPT.sources, hashtags: SCRIPT.metadata.hashtags,
    stagedAt: t, expiresAt: "2026-12-28T16:00:00.000Z", revisionCount: 0, autoEligible: false
  }));
  const draft = DraftRecordSchema.parse({
    draftId: APPROVAL, day: DAY, slot: "approval", plannedSlot: "approval", format: "roundup", status: "awaiting_approval",
    title: "Mistral drops open-weight coding model", company: "mistral", candidateIds: ["c3"],
    primarySourceUrl: SCRIPT.sources[0]!.url, sourceUrls: SCRIPT.sources.map((s) => s.url), canonicalUrls: SCRIPT.sources.map((s) => s.url),
    entities: ["company:mistral"], autoEligible: false, autoBlockReasons: ["planned_as_approval"], confidence: "medium", revisionCount: 0,
    createdAt: t, updatedAt: t, stagedAt: t, expiresAt: "2026-12-28T16:00:00.000Z", mediaUrl: "https://cdn.example/final.mp4", coverUrl: "https://cdn.example/cover.jpg",
    scheduledFor: null, factCheckVerdict: "pass", telegramMessageId: 501, remindedAt: null,
    platforms: { instagram: {}, youtube: {} }, failureReason: null,
    history: [{ at: t, actor: "test", from: "awaiting_approval", to: "awaiting_approval", note: "seed" }], ...overrides
  });
  writeDraft(rootDir, draft);
  return draft;
}

function makeWork() {
  const rootDir = mkdtempSync(join(tmpdir(), "approval-root-"));
  const workDir = join(rootDir, "work");
  return { rootDir, workDir };
}

const published = (postId: string, url: string): PlatformPublish => ({ status: "published", postId, url, error: null, attempts: 1 });
const failed = (error: string): PlatformPublish => ({ status: "failed", postId: null, url: null, error, attempts: 3 });
const IG_URL = "https://www.instagram.com/reel/ig1/";
const YT_URL = "https://www.youtube.com/shorts/yt1";

function fakeZernio(opts: {
  draft?: (input: PostDraftInput) => { instagram: PlatformPublish; youtube: PlatformPublish };
  platform?: (input: PostDraftInput, platform: ZernioPlatform) => PlatformPublish;
} = {}) {
  const draftCalls: PostDraftInput[] = [];
  const platformCalls: Array<{ input: PostDraftInput; platform: ZernioPlatform }> = [];
  const backend: PublishBackend = {
    async publishDraft(input) {
      draftCalls.push(input);
      return opts.draft ? opts.draft(input) : { instagram: published("post-ig", IG_URL), youtube: published("post-yt", YT_URL) };
    },
    async publishPlatform(input, platform) {
      platformCalls.push({ input, platform });
      return opts.platform ? opts.platform(input, platform) : published(`post-${platform}-retry`, "https://www.youtube.com/shorts/yt-retry");
    }
  };
  return { backend, draftCalls, platformCalls };
}

function fakeModel(opts: { factCheck?: (call: number) => FactCheckResult } = {}) {
  const calls: Array<{ stage: string; prompt: string; input: Record<string, unknown>; draftId?: string }> = [];
  let fc = 0;
  const model: ModelRunner = {
    async run(req) {
      calls.push({ stage: req.stage, prompt: req.prompt, input: (req.input ?? {}) as Record<string, unknown>, draftId: req.draftId });
      if (req.stage === "revise") {
        return { data: req.schema.parse({ ...SCRIPT, loop: { ...SCRIPT.loop, openingHookLine: "Edited hook: Mistral ships a free coding model" } }) };
      }
      if (req.stage === "factcheck") {
        fc++;
        return { data: req.schema.parse(opts.factCheck ? opts.factCheck(fc) : PASS_FC) };
      }
      throw new Error(`unexpected stage ${req.stage}`);
    }
  };
  return { model, calls };
}

function simulateRerender(rootDir: string): RevisionMediaRunner {
  return async ({ draft, now }) => {
    let d = applyTransition(draft, { to: "rendered", actor: "test", note: "rendered", at: now });
    d = applyTransition(d, { to: "staged", actor: "test", note: "staged", at: now });
    d = applyTransition(d, { to: "awaiting_approval", actor: "test", note: "awaiting", at: now });
    writeDraft(rootDir, DraftRecordSchema.parse({ ...d, telegramMessageId: null }));
    return { ok: true };
  };
}

function collectNotices() {
  const notices: string[] = [];
  const notifyOwner = async (text: string) => { notices.push(text); };
  return { notices, notifyOwner };
}

function args(rootDir: string, workDir: string, overrides: Partial<ApprovalArgs> = {}): ApprovalArgs {
  return { cfg, rootDir, workDir, draftId: APPROVAL, action: "approve", now: NOW, ...overrides };
}

describe("applyApprovalAction — approve and skip", () => {
  it("approves and publishes to both platforms immediately, recording links and sending a confirmation", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir);
    const { backend, draftCalls, platformCalls } = fakeZernio();
    const { notices, notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, { action: "approve", zernio: backend, notifyOwner }));
    expect(result).toMatchObject({ draftId: APPROVAL, action: "approve", ok: true, rejected: false, status: "published" });
    expect(draftCalls).toHaveLength(1);
    expect(platformCalls).toEqual([]);
    expect(draftCalls[0]).toMatchObject({
      draftId: APPROVAL, mediaUrl: "https://cdn.example/final.mp4", coverUrl: "https://cdn.example/cover.jpg", thumbUrl: "https://cdn.example/thumb.jpg",
      accounts: { youtube: "yt-1", instagram: "ig-1" }, schedule: { publishNow: true }
    });
    expect(draftCalls[0]!.script.format).toBe("roundup");
    const draft = readDraft(rootDir, APPROVAL);
    expect(draft.status).toBe("published");
    expect(draft.failureReason).toBeNull();
    expect(draft.platforms.instagram).toMatchObject({ status: "published", postId: "post-ig", url: IG_URL });
    expect(draft.platforms.youtube).toMatchObject({ status: "published", postId: "post-yt", url: YT_URL });
    expect(draft.history.slice(-3).map((h) => `${h.from}>${h.to}`)).toEqual(["awaiting_approval>approved", "approved>publishing", "publishing>published"]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(YT_URL);
    expect(notices[0]).toContain(IG_URL);
  });

  it("records partial success with the live link and failed platform error, and flags the draft as alerted", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir);
    const { backend } = fakeZernio({ draft: () => ({ instagram: failed("Zernio POST /posts failed (401 invalid_credentials): bad key"), youtube: published("post-yt", YT_URL) }) });
    const { notices, notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, { zernio: backend, notifyOwner }));
    expect(result).toMatchObject({ ok: false, rejected: false, status: "partially_published" });
    const draft = readDraft(rootDir, APPROVAL);
    expect(draft.status).toBe("partially_published");
    expect(draft.platforms.instagram).toMatchObject({ status: "failed" });
    expect(draft.platforms.youtube).toMatchObject({ status: "published", url: YT_URL });
    expect(draft.failureReason).toContain("invalid_credentials");
    expect(draft.alertedAt).toBe(NOW.toISOString());
    expect(draft.history.at(-1)).toMatchObject({ from: "publishing", to: "partially_published" });
    expect(notices[0]).toContain("invalid_credentials");
    expect(notices[0]).toContain(YT_URL);
    expect(notices[0]).toContain("retry_platform");
  });

  it("marks the draft publish_failed when both platforms fail", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir);
    const { backend } = fakeZernio({ draft: () => ({ instagram: failed("ig boom"), youtube: failed("yt boom") }) });
    const { notices, notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, { zernio: backend, notifyOwner }));
    expect(result).toMatchObject({ ok: false, rejected: false, status: "publish_failed" });
    const draft = readDraft(rootDir, APPROVAL);
    expect(draft.status).toBe("publish_failed");
    expect(draft.failureReason).toContain("ig boom");
    expect(draft.failureReason).toContain("yt boom");
    expect(draft.alertedAt).toBe(NOW.toISOString());
    expect(notices[0]).toContain("ig boom");
    expect(notices[0]).toContain("yt boom");
  });

  it("rejects approve and skip for drafts that are not awaiting approval", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir, { status: "scheduled", history: [{ at: "2026-12-27T04:00:00.000Z", actor: "test", from: "scheduled", to: "scheduled", note: "seed" }] });
    const { backend, draftCalls } = fakeZernio();
    const { notices, notifyOwner } = collectNotices();
    const approve = await applyApprovalAction(args(rootDir, workDir, { action: "approve", zernio: backend, notifyOwner }));
    expect(approve).toMatchObject({ ok: false, rejected: true, status: "scheduled" });
    expect(notices[0]).toContain("not awaiting_approval");
    const skip = await applyApprovalAction(args(rootDir, workDir, { action: "skip", notifyOwner }));
    expect(skip).toMatchObject({ ok: false, rejected: true, status: "scheduled" });
    expect(draftCalls).toEqual([]);
    expect(readDraft(rootDir, APPROVAL).status).toBe("scheduled");
  });

  it("expires a draft on a late button press and rejects the action", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir, { expiresAt: "2026-12-27T04:59:59.000Z" });
    const { backend, draftCalls } = fakeZernio();
    const { notices, notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, { action: "approve", zernio: backend, notifyOwner }));
    expect(result).toMatchObject({ ok: false, rejected: true, status: "expired" });
    expect(draftCalls).toEqual([]);
    const draft = readDraft(rootDir, APPROVAL);
    expect(draft.status).toBe("expired");
    expect(draft.history.at(-1)).toMatchObject({ from: "awaiting_approval", to: "expired" });
    expect(notices[0]).toContain("expired");
  });

  it("skips an awaiting draft and rejects a follow-up approve", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir);
    const { notices, notifyOwner } = collectNotices();
    const skip = await applyApprovalAction(args(rootDir, workDir, { action: "skip", notifyOwner }));
    expect(skip).toMatchObject({ ok: true, rejected: false, status: "skipped" });
    expect(readDraft(rootDir, APPROVAL).status).toBe("skipped");
    expect(notices[0]).toContain("Skipped");
    const { backend, draftCalls } = fakeZernio();
    const second = await applyApprovalAction(args(rootDir, workDir, { action: "approve", zernio: backend, notifyOwner }));
    expect(second).toMatchObject({ ok: false, rejected: true, status: "skipped" });
    expect(draftCalls).toEqual([]);
    expect(readDraft(rootDir, APPROVAL).status).toBe("skipped");
  });

  it("surfaces a missing Zernio key before changing any state", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir);
    await expect(applyApprovalAction(args(rootDir, workDir, { action: "approve", env: {} }))).rejects.toThrow("Missing ZERNIO_API_KEY");
    expect(readDraft(rootDir, APPROVAL).status).toBe("awaiting_approval");
  });

  it("still publishes when the owner notification fails", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir);
    const { backend } = fakeZernio();
    const result = await applyApprovalAction(args(rootDir, workDir, { zernio: backend, notifyOwner: async () => { throw new Error("telegram down"); } }));
    expect(result).toMatchObject({ ok: true, status: "published" });
    expect(readDraft(rootDir, APPROVAL).status).toBe("published");
  });
});

describe("applyApprovalAction — retry_platform", () => {
  it("reposts only the failed platform and completes the publish", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir, {
      status: "partially_published",
      platforms: { instagram: published("post-ig", IG_URL), youtube: { ...failed("yt boom"), postId: "post-yt" } },
      failureReason: "youtube: yt boom",
      alertedAt: "2026-12-27T05:00:00.000Z",
      history: [{ at: "2026-12-27T04:30:00.000Z", actor: "test", from: "partially_published", to: "partially_published", note: "seed" }]
    });
    const { backend, draftCalls, platformCalls } = fakeZernio();
    const { notices, notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, { action: "retry_platform", zernio: backend, notifyOwner }));
    expect(result).toMatchObject({ ok: true, rejected: false, status: "published" });
    expect(draftCalls).toEqual([]);
    expect(platformCalls).toHaveLength(1);
    expect(platformCalls[0]!.platform).toBe("youtube");
    expect(platformCalls[0]!.input.schedule).toEqual({ publishNow: true });
    expect(platformCalls[0]!.input.draftId).toBe(APPROVAL);
    const draft = readDraft(rootDir, APPROVAL);
    expect(draft.status).toBe("published");
    expect(draft.platforms.instagram.url).toBe(IG_URL);
    expect(draft.platforms.youtube).toMatchObject({ status: "published", url: "https://www.youtube.com/shorts/yt-retry" });
    expect(draft.failureReason).toBeNull();
    expect(draft.history.slice(-2).map((h) => `${h.from}>${h.to}`)).toEqual(["partially_published>publishing", "publishing>published"]);
    expect(notices[0]).toContain("https://www.youtube.com/shorts/yt-retry");
    expect(notices[0]).toContain(IG_URL);
  });

  it("retries both failed platforms after publish_failed and reports partial success when one still fails", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir, {
      status: "publish_failed",
      platforms: { instagram: failed("ig boom"), youtube: failed("yt boom") },
      history: [{ at: "2026-12-27T04:30:00.000Z", actor: "test", from: "publish_failed", to: "publish_failed", note: "seed" }]
    });
    const { backend, platformCalls } = fakeZernio({
      platform: (_input, platform) => platform === "youtube" ? published("post-yt-retry", "https://www.youtube.com/shorts/yt-retry") : failed("ig still failing")
    });
    const { notices, notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, { action: "retry_platform", zernio: backend, notifyOwner }));
    expect(result).toMatchObject({ ok: false, rejected: false, status: "partially_published" });
    expect(platformCalls.map((c) => c.platform)).toEqual(["instagram", "youtube"]);
    const draft = readDraft(rootDir, APPROVAL);
    expect(draft.platforms.instagram.error).toBe("ig still failing");
    expect(draft.platforms.youtube.url).toBe("https://www.youtube.com/shorts/yt-retry");
    expect(notices[0]).toContain("Retry partially succeeded");
  });

  it("rejects retry_platform for drafts that are not in a retryable state", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir);
    const { backend, platformCalls } = fakeZernio();
    const { notices, notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, { action: "retry_platform", zernio: backend, notifyOwner }));
    expect(result).toMatchObject({ ok: false, rejected: true, status: "awaiting_approval" });
    expect(platformCalls).toEqual([]);
    expect(notices[0]).toContain("only partially_published or publish_failed");
  });

  it("prefers retryPost on the stored postId over creating a new post", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir, {
      status: "partially_published",
      platforms: { instagram: published("post-ig", IG_URL), youtube: { ...failed("yt boom"), postId: "post-yt" } },
      failureReason: "youtube: yt boom",
      alertedAt: "2026-12-27T05:00:00.000Z",
      history: [{ at: "2026-12-27T04:30:00.000Z", actor: "test", from: "partially_published", to: "partially_published", note: "seed" }]
    });
    const { backend, platformCalls } = fakeZernio();
    const retryCalls: Array<{ postId: string; platform: string }> = [];
    const backendWithRetry: PublishBackend = {
      ...backend,
      retryPost: async (postId, platform) => { retryCalls.push({ postId, platform }); return published(postId, YT_URL); }
    };
    const { notices, notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, { action: "retry_platform", zernio: backendWithRetry, notifyOwner }));
    expect(result).toMatchObject({ ok: true, rejected: false, status: "published" });
    expect(retryCalls).toEqual([{ postId: "post-yt", platform: "youtube" }]);
    expect(platformCalls).toEqual([]);
    const draft = readDraft(rootDir, APPROVAL);
    expect(draft.platforms.youtube).toMatchObject({ status: "published", postId: "post-yt", url: YT_URL });
    expect(notices[0]).toContain("fully published");
  });
});

describe("applyApprovalAction — edit and regenerate", () => {
  it("edit rewrites the script, fact-checks, reruns media and returns to awaiting approval with an incremented revision count", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir);
    const { model, calls } = fakeModel();
    const statusAtMedia: string[] = [];
    const inner = simulateRerender(rootDir);
    const revisionMedia: RevisionMediaRunner = async (ctx) => { statusAtMedia.push(`${ctx.draft.status}:${ctx.draft.revisionCount}`); return inner(ctx); };
    const { notices, notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, {
      action: "edit", instructions: "Make the hook punchier", model, revisionMedia, zernio: fakeZernio().backend, notifyOwner
    }));
    expect(result).toMatchObject({ ok: true, rejected: false, status: "awaiting_approval" });
    expect(statusAtMedia).toEqual(["verified:1"]);
    expect(calls.map((c) => c.stage)).toEqual(["revise", "factcheck"]);
    expect(calls[0]!.draftId).toBe(APPROVAL);
    expect(calls[0]!.prompt).toContain("Revision mode: edit");
    expect(calls[0]!.input.ownerInstructions).toBe("Make the hook punchier");
    expect(calls[0]!.input.previousScript).toMatchObject({ draftId: APPROVAL });
    const savedScript = readJson<DraftScript>(join(rootDir, "content", DAY, APPROVAL, "script.json"));
    expect(savedScript.loop.openingHookLine).toBe("Edited hook: Mistral ships a free coding model");
    const savedFc = readJson<FactCheckResult>(join(rootDir, "content", DAY, APPROVAL, "factcheck.json"));
    expect(savedFc.verdict).toBe("pass");
    const draft = readDraft(rootDir, APPROVAL);
    expect(draft).toMatchObject({ status: "awaiting_approval", revisionCount: 1, factCheckVerdict: "pass", telegramMessageId: null });
    expect(draft.history.map((h) => `${h.from}>${h.to}`).slice(-5)).toEqual([
      "awaiting_approval>revising", "revising>verified", "verified>rendered", "rendered>staged", "staged>awaiting_approval"
    ]);
    expect(notices.at(-1)).toContain("Revision 1/3 applied");
  });

  it("regenerate writes a fresh rewrite without owner instructions and increments the revision counter", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir, { revisionCount: 1 });
    const { model, calls } = fakeModel();
    const { notices, notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, {
      action: "regenerate", model, revisionMedia: simulateRerender(rootDir), zernio: fakeZernio().backend, notifyOwner
    }));
    expect(result).toMatchObject({ ok: true, rejected: false, status: "awaiting_approval" });
    expect(calls[0]!.prompt).toContain("Revision mode: regenerate");
    expect(calls[0]!.input.ownerInstructions).toBeUndefined();
    const draft = readDraft(rootDir, APPROVAL);
    expect(draft.revisionCount).toBe(2);
    expect(draft.status).toBe("awaiting_approval");
    expect(notices.at(-1)).toContain("Revision 2/3 applied");
  });

  it("rejects empty or overlong edit instructions and drafts at the revision limit without calling the model", async () => {
    const empty = makeWork();
    seed(empty.rootDir);
    const { model, calls } = fakeModel();
    const { notices, notifyOwner } = collectNotices();
    const blank = await applyApprovalAction(args(empty.rootDir, empty.workDir, { action: "edit", instructions: "   ", model, revisionMedia: simulateRerender(empty.rootDir), notifyOwner }));
    expect(blank).toMatchObject({ ok: false, rejected: true, status: "awaiting_approval" });
    expect(notices[0]).toContain("needs instructions");
    const long = await applyApprovalAction(args(empty.rootDir, empty.workDir, { action: "edit", instructions: "x".repeat(1001), model, revisionMedia: simulateRerender(empty.rootDir), notifyOwner }));
    expect(long).toMatchObject({ ok: false, rejected: true });
    expect(notices[1]).toContain("too long");
    expect(calls).toEqual([]);
    expect(readDraft(empty.rootDir, APPROVAL)).toMatchObject({ status: "awaiting_approval", revisionCount: 0 });

    const limited = makeWork();
    seed(limited.rootDir, { revisionCount: 3 });
    const limitRun = await applyApprovalAction(args(limited.rootDir, limited.workDir, { action: "regenerate", model, revisionMedia: simulateRerender(limited.rootDir), notifyOwner }));
    expect(limitRun).toMatchObject({ ok: false, rejected: true, status: "awaiting_approval" });
    expect(notices[2]).toContain("Revision limit reached");
    expect(calls).toEqual([]);
    expect(readDraft(limited.rootDir, APPROVAL).revisionCount).toBe(3);
  });

  it("holds the draft and alerts when the revised script fails fact-check", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir);
    const { model, calls } = fakeModel({
      factCheck: (n) => n === 1
        ? { ...PASS_FC, verdict: "needs_revision", claimChecks: [], revisionInstructions: ["Soften the benchmark claim"] }
        : { ...PASS_FC, verdict: "fail", claimChecks: [], revisionInstructions: ["Replace the story with a sourced one"] }
    });
    const mediaCalls: string[] = [];
    const revisionMedia: RevisionMediaRunner = async () => { mediaCalls.push("called"); return { ok: true }; };
    const { notices, notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, { action: "edit", instructions: "Shorter", model, revisionMedia, notifyOwner }));
    expect(result).toMatchObject({ ok: false, rejected: false, status: "held_fact_check" });
    expect(mediaCalls).toEqual([]);
    expect(calls.map((c) => c.stage)).toEqual(["revise", "factcheck", "revise", "factcheck"]);
    const draft = readDraft(rootDir, APPROVAL);
    expect(draft).toMatchObject({ status: "held_fact_check", revisionCount: 1, factCheckVerdict: "fail" });
    expect(draft.alertedAt).toBe(NOW.toISOString());
    expect(draft.history.slice(-2).map((h) => `${h.from}>${h.to}`)).toEqual(["awaiting_approval>revising", "revising>held_fact_check"]);
    expect(notices.at(-1)).toContain("Replace the story with a sourced one");
  });

  it("marks the draft failed and alerts when the revision media pipeline fails", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir);
    const { model } = fakeModel();
    const revisionMedia: RevisionMediaRunner = async ({ draft, now }) => {
      writeDraft(rootDir, applyTransition(draft, { to: "failed", actor: "test", note: "qa failed", at: now }));
      return { ok: false, error: "QA failed: loop" };
    };
    const { notices, notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, { action: "regenerate", model, revisionMedia, notifyOwner }));
    expect(result).toMatchObject({ ok: false, rejected: false, status: "failed" });
    const draft = readDraft(rootDir, APPROVAL);
    expect(draft.status).toBe("failed");
    expect(draft.revisionCount).toBe(1);
    expect(draft.failureReason).toContain("QA failed: loop");
    expect(draft.alertedAt).toBe(NOW.toISOString());
    expect(notices.at(-1)).toContain("QA failed: loop");
  });

  it("marks a draft still verified or rendered failed when the media pipeline reports failure without updating state", async () => {
    const { rootDir, workDir } = makeWork();
    seed(rootDir);
    const { model } = fakeModel();
    const revisionMedia: RevisionMediaRunner = async () => ({ ok: false, error: "render crashed" });
    const { notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, { action: "regenerate", model, revisionMedia, notifyOwner }));
    expect(result).toMatchObject({ ok: false, rejected: false, status: "failed" });
    const draft = readDraft(rootDir, APPROVAL);
    expect(draft.status).toBe("failed");
    expect(draft.history.at(-1)).toMatchObject({ from: "verified", to: "failed", actor: "revise" });
    expect(draft.failureReason).toContain("render crashed");
  });

  it("reports an unknown draft as rejected", async () => {
    const { rootDir, workDir } = makeWork();
    const { notices, notifyOwner } = collectNotices();
    const result = await applyApprovalAction(args(rootDir, workDir, { draftId: "2026-12-27-approval-999", action: "skip", notifyOwner }));
    expect(result).toMatchObject({ ok: false, rejected: true, status: null });
    expect(notices[0]).toContain("Unknown draft");
  });
});
