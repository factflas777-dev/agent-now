import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import type { DraftScript, FactCheckResult } from "../../src/editorial/schemas";
import { formatAlertMessage, runNotify, type NotifyTelegram } from "../../src/publish/notify";
import { PublishMetadataSchema } from "../../src/publish/stage";
import { TelegramError } from "../../src/publish/telegram";
import { DraftRecordSchema, type DraftRecord } from "../../src/state/schemas";
import { readDraft, writeDraft } from "../../src/state/store";
import { readJson, writeJsonAtomic } from "../../src/util/files";

const DAY = "2026-12-27";
const APPROVAL = "2026-12-27-approval-001";
const AUTO = "2026-12-27-auto-001";
const FIXTURES = join(process.cwd(), "pipeline/test/fixtures/day-001/model");
const SCRIPT = readJson<DraftScript>(join(FIXTURES, `${APPROVAL}.script.json`));
const FACTCHECK = readJson<FactCheckResult>(join(FIXTURES, `${APPROVAL}.factcheck.json`));
const cfg = { ...loadConfig(process.cwd(), {}), accounts: { youtube: "yt-1", instagram: "ig-1" } };
const NOW = new Date("2026-12-27T04:05:00.000Z");

function freshRoot() {
  const root = mkdtempSync(join(tmpdir(), "notify-root-"));
  const workDir = join(root, "work");
  mkdirSync(workDir, { recursive: true });
  return { root, workDir };
}

function seedDraft(root: string, overrides: Partial<DraftRecord> = {}): DraftRecord {
  const t = "2026-12-27T04:00:00.000Z";
  const draft = DraftRecordSchema.parse({
    draftId: APPROVAL, day: DAY, slot: "approval", plannedSlot: "approval", format: "roundup", status: "awaiting_approval",
    title: "Mistral drops open-weight coding model", company: "mistral", candidateIds: ["c3"],
    primarySourceUrl: "https://github.com/mistralai/mistral-coder", sourceUrls: ["https://github.com/mistralai/mistral-coder"],
    canonicalUrls: ["https://github.com/mistralai/mistral-coder"], entities: ["company:mistral"], autoEligible: false,
    autoBlockReasons: ["planned_as_approval"], confidence: "medium", revisionCount: 0, createdAt: t, updatedAt: t,
    stagedAt: t, expiresAt: "2026-12-28T16:00:00.000Z", mediaUrl: "https://cdn.example/final.mp4", coverUrl: "https://cdn.example/cover.jpg",
    scheduledFor: null, factCheckVerdict: "pass", telegramMessageId: null, remindedAt: null,
    platforms: { instagram: {}, youtube: {} }, failureReason: null,
    history: [{ at: t, actor: "test", from: "awaiting_approval", to: "awaiting_approval", note: "seed" }],
    ...overrides
  });
  writeDraft(root, draft);
  return draft;
}

function writePublishInputs(root: string, workDir: string) {
  writeJsonAtomic(join(root, "content", DAY, APPROVAL, "script.json"), SCRIPT);
  writeJsonAtomic(join(root, "content", DAY, APPROVAL, "factcheck.json"), FACTCHECK);
  const outDir = join(workDir, APPROVAL, "output");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "preview.mp4"), Buffer.from("preview-bytes"));
  const rel = (p: string) => relative(root, p).split(sep).join("/");
  writeJsonAtomic(join(root, "content", DAY, APPROVAL, "publish.json"), PublishMetadataSchema.parse({
    draftId: APPROVAL, day: DAY, slot: "approval", format: "roundup", title: "Mistral drops open-weight coding model",
    hook: SCRIPT.loop.openingHookLine, videoPath: rel(join(workDir, APPROVAL, "output", "final.mp4")),
    previewPath: rel(join(outDir, "preview.mp4")), coverPath: rel(join(workDir, APPROVAL, "output", "cover.jpg")), thumbPath: null,
    mediaUrl: "https://cdn.example/final.mp4", coverUrl: "https://cdn.example/cover.jpg", thumbUrl: null,
    durationSec: 69, wordCount: 168, sources: SCRIPT.sources, hashtags: SCRIPT.metadata.hashtags,
    stagedAt: "2026-12-27T04:00:00.000Z", expiresAt: "2026-12-28T16:00:00.000Z", revisionCount: 0, autoEligible: false
  }));
}

type Sent =
  | { kind: "video"; videoPath: string; caption: string; replyMarkup: unknown }
  | { kind: "message"; text: string };

function fakeClient(opts: { videoFailures?: number; messageFailures?: number } = {}) {
  const calls: Sent[] = [];
  let nextId = 500;
  let videoFailures = opts.videoFailures ?? 0;
  let messageFailures = opts.messageFailures ?? 0;
  const client: NotifyTelegram = {
    async sendVideo(input) {
      calls.push({ kind: "video", videoPath: input.videoPath, caption: input.caption, replyMarkup: input.replyMarkup });
      if (videoFailures > 0) { videoFailures--; throw new TelegramError("sendVideo", 500, 500, "Telegram sendVideo failed (500): boom"); }
      return { message_id: ++nextId };
    },
    async sendMessage(input) {
      calls.push({ kind: "message", text: input.text });
      if (messageFailures > 0) { messageFailures--; throw new TelegramError("sendMessage", 500, 500, "Telegram sendMessage failed (500): boom"); }
      return { message_id: ++nextId };
    }
  };
  return { client, calls };
}

const planDraft = {
  draftId: AUTO, slot: "auto" as const, format: "single_explainer" as const, title: "DeepSeek V4 open weights", category: "open_source",
  storyIds: ["c1"], primarySourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4",
  sources: [{ title: "GitHub", url: "https://github.com/deepseek-ai/DeepSeek-V4", role: "primary" as const }],
  angle: "open weights", whyToday: "released today", autoEligible: true, autoBlockReasons: [], confidence: "high" as const
};

describe("runNotify", () => {
  it("sends an approval preview video with keyboard, follows with the script, and stores telegramMessageId", async () => {
    const { root, workDir } = freshRoot();
    seedDraft(root);
    writePublishInputs(root, workDir);
    const { client, calls } = fakeClient();
    const result = await runNotify({ cfg, rootDir: root, workDir, day: DAY, chatId: "-100123", client, now: NOW });
    expect(result).toEqual({ previewsSent: [APPROVAL], previewsFailed: [], alertsSent: [], alertsFailed: [], notesSent: [] });
    expect(calls.map((c) => c.kind)).toEqual(["video", "message"]);
    const video = calls[0]!;
    if (video.kind !== "video") throw new Error("expected video call");
    expect(video.videoPath).toBe(join(workDir, APPROVAL, "output", "preview.mp4"));
    expect(video.caption).toContain("ROUNDUP • Approval • manual publish");
    expect(video.caption).toContain("Hook:");
    expect(video.caption).toContain("Verified:");
    expect(JSON.stringify(video.replyMarkup)).toContain(`approve:${APPROVAL}`);
    const scriptCall = calls[1]!;
    if (scriptCall.kind !== "message") throw new Error("expected message call");
    expect(scriptCall.text).toContain("Script (roundup)");
    expect(scriptCall.text).toContain(SCRIPT.scenes[0]!.narration);
    expect(scriptCall.text).toContain(SCRIPT.metadata.instagramCaption);
    const draft = readDraft(root, APPROVAL);
    expect(draft.telegramMessageId).toBe(501);
    expect(draft.status).toBe("awaiting_approval");
  });

  it("does not resend a preview that already has a telegramMessageId", async () => {
    const { root, workDir } = freshRoot();
    seedDraft(root, { telegramMessageId: 42 });
    const { client, calls } = fakeClient();
    const result = await runNotify({ cfg, rootDir: root, workDir, day: DAY, chatId: "-100123", client, now: NOW });
    expect(result.previewsSent).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("retries a failed preview once, leaves the draft un-messaged when both attempts fail, and skips the script message", async () => {
    const { root, workDir } = freshRoot();
    seedDraft(root);
    writePublishInputs(root, workDir);
    const { client, calls } = fakeClient({ videoFailures: 2 });
    const result = await runNotify({ cfg, rootDir: root, workDir, day: DAY, chatId: "-100123", client, now: NOW });
    expect(result.previewsFailed).toEqual([APPROVAL]);
    expect(result.previewsSent).toEqual([]);
    expect(calls.map((c) => c.kind)).toEqual(["video", "video"]);
    const draft = readDraft(root, APPROVAL);
    expect(draft.telegramMessageId).toBeNull();
    expect(draft.status).toBe("awaiting_approval");
  });

  it("succeeds when the preview goes through on the retry", async () => {
    const { root, workDir } = freshRoot();
    seedDraft(root);
    writePublishInputs(root, workDir);
    const { client, calls } = fakeClient({ videoFailures: 1 });
    const result = await runNotify({ cfg, rootDir: root, workDir, day: DAY, chatId: "-100123", client, now: NOW });
    expect(result.previewsSent).toEqual([APPROVAL]);
    expect(result.previewsFailed).toEqual([]);
    expect(calls.map((c) => c.kind)).toEqual(["video", "video", "message"]);
    expect(readDraft(root, APPROVAL).telegramMessageId).toBe(501);
  });

  it("sends one alert per failed or held draft, records alertedAt, and never repeats it", async () => {
    const { root, workDir } = freshRoot();
    seedDraft(root, { draftId: AUTO, slot: "auto", plannedSlot: "auto", format: "single_explainer", status: "failed", failureReason: "stage failed: boom" });
    seedDraft(root, { status: "held_fact_check", factCheckVerdict: "fail" });
    writeJsonAtomic(join(root, "content", DAY, APPROVAL, "factcheck.json"), { ...FACTCHECK, verdict: "fail", revisionInstructions: ["Fix the benchmark claim"] });
    const { client, calls } = fakeClient();
    const result = await runNotify({ cfg, rootDir: root, workDir, day: DAY, chatId: "-100123", client, now: NOW });
    expect(result.alertsSent.slice().sort()).toEqual([APPROVAL, AUTO]);
    expect(result.previewsFailed).toEqual([]);
    expect(calls).toHaveLength(2);
    const texts = calls.map((c) => (c.kind === "message" ? c.text : ""));
    const heldText = texts.find((t) => t.includes(APPROVAL)) ?? "";
    expect(heldText).toContain("Fix the benchmark claim");
    expect(heldText).toContain("status: held_fact_check");
    const failedText = texts.find((t) => t.includes(AUTO)) ?? "";
    expect(failedText).toContain("stage failed: boom");
    expect(readDraft(root, APPROVAL).alertedAt).toBe(NOW.toISOString());
    expect(readDraft(root, AUTO).alertedAt).toBe(NOW.toISOString());

    const second = fakeClient();
    const rerun = await runNotify({ cfg, rootDir: root, workDir, day: DAY, chatId: "-100123", client: second.client, now: NOW });
    expect(rerun.alertsSent).toEqual([]);
    expect(second.calls).toEqual([]);
  });

  it("records an alert as failed and leaves alertedAt empty when Telegram rejects it twice", async () => {
    const { root, workDir } = freshRoot();
    seedDraft(root, { draftId: AUTO, slot: "auto", plannedSlot: "auto", format: "single_explainer", status: "failed", failureReason: "qa failed" });
    const { client, calls } = fakeClient({ messageFailures: 2 });
    const result = await runNotify({ cfg, rootDir: root, workDir, day: DAY, chatId: "-100123", client, now: NOW });
    expect(result.alertsFailed).toEqual([AUTO]);
    expect(calls).toHaveLength(2);
    expect(readDraft(root, AUTO).alertedAt).toBeNull();
  });

  it("sends at most one no-news or one-reel note per day from the editorial plan", async () => {
    const noNews = freshRoot();
    writeJsonAtomic(join(noNews.workDir, "editorial", "plan.json"), { day: DAY, dataQuality: "insufficient", drafts: [] });
    const first = fakeClient();
    const r1 = await runNotify({ cfg, rootDir: noNews.root, workDir: noNews.workDir, day: DAY, chatId: "-100123", client: first.client, now: NOW });
    expect(r1.notesSent).toEqual(["no_news"]);
    expect(first.calls).toHaveLength(1);
    const firstText = first.calls[0]!.kind === "message" ? first.calls[0]!.text : "";
    expect(firstText).toContain("No publish-worthy AI news");
    const again = fakeClient();
    const r2 = await runNotify({ cfg, rootDir: noNews.root, workDir: noNews.workDir, day: DAY, chatId: "-100123", client: again.client, now: NOW });
    expect(r2.notesSent).toEqual([]);
    expect(again.calls).toEqual([]);

    const oneReel = freshRoot();
    writeJsonAtomic(join(oneReel.workDir, "editorial", "plan.json"), { day: DAY, dataQuality: "quiet", drafts: [planDraft] });
    const one = fakeClient();
    const r3 = await runNotify({ cfg, rootDir: oneReel.root, workDir: oneReel.workDir, day: DAY, chatId: "-100123", client: one.client, now: NOW });
    expect(r3.notesSent).toEqual(["one_reel"]);
    const oneText = one.calls[0]!.kind === "message" ? one.calls[0]!.text : "";
    expect(oneText).toContain("Only 1 publish-worthy story");
    const repeat = fakeClient();
    const r4 = await runNotify({ cfg, rootDir: oneReel.root, workDir: oneReel.workDir, day: DAY, chatId: "-100123", client: repeat.client, now: NOW });
    expect(r4.notesSent).toEqual([]);
  });

  it("requires a chat id and a bot token unless a client is injected", async () => {
    const { root, workDir } = freshRoot();
    await expect(runNotify({ cfg, rootDir: root, workDir, day: DAY, env: {}, now: NOW })).rejects.toThrow("Missing TELEGRAM_CHAT_ID");
    await expect(runNotify({ cfg, rootDir: root, workDir, day: DAY, env: { TELEGRAM_CHAT_ID: "-100" }, now: NOW })).rejects.toThrow("Missing TELEGRAM_BOT_TOKEN");
  });
});

describe("formatAlertMessage", () => {
  it("lists the draft status, failure reason and held fact-check instructions", () => {
    const draft = DraftRecordSchema.parse({
      draftId: APPROVAL, day: DAY, slot: "approval", plannedSlot: "approval", format: "roundup", status: "held_fact_check",
      title: "Mistral drops open-weight coding model", company: "mistral", candidateIds: ["c3"], primarySourceUrl: "https://github.com/mistralai/mistral-coder",
      sourceUrls: ["https://github.com/mistralai/mistral-coder"], canonicalUrls: ["https://github.com/mistralai/mistral-coder"], entities: ["company:mistral"],
      autoEligible: false, autoBlockReasons: [], confidence: "medium", revisionCount: 0, createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
      stagedAt: null, expiresAt: null, mediaUrl: null, coverUrl: null, scheduledFor: null, factCheckVerdict: "fail", telegramMessageId: null,
      remindedAt: null, platforms: { instagram: {}, youtube: {} }, failureReason: null,
      history: [{ at: NOW.toISOString(), actor: "test", from: "held_fact_check", to: "held_fact_check", note: "seed" }]
    });
    const text = formatAlertMessage(draft, { ...FACTCHECK, verdict: "fail", revisionInstructions: ["Fix the benchmark claim", "Add a source"] });
    expect(text).toContain("Mistral drops open-weight coding model");
    expect(text).toContain("status: held_fact_check");
    expect(text).toContain("• Fix the benchmark claim");
    expect(text).toContain("• Add a source");
  });
});
