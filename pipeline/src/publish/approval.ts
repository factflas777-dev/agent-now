import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "../config";
import { runAssetsStage } from "../assets/service";
import { runAudioStage } from "../audio/service";
import { factCheckWithRevision, type ModelRunner } from "../editorial/engine";
import { createModelRunner } from "../editorial/modelFactory";
import { scriptPrompt } from "../editorial/prompts";
import { DraftScriptSchema, FactCheckResultSchema, type DraftScript, type FactCheckResult } from "../editorial/schemas";
import { runQaStage } from "../render/qa";
import { runRenderStage } from "../render/service";
import { DraftRecordSchema, type DraftRecord, type DraftStatus, type PlatformPublish } from "../state/schemas";
import { draftPath, readDraft, writeDraft } from "../state/store";
import { applyTransition, canTransition } from "../state/transitions";
import { readJson, writeJsonAtomic } from "../util/files";
import { formatAlertMessage } from "./notify";
import { publishMetadataPath, PublishMetadataSchema, runStage, type PublishMetadata } from "./stage";
import { formatIst } from "./telegram";
import { createZernioClient, type ZernioClient, type ZernioPlatform } from "./zernio";

export type ApprovalAction = "approve" | "edit" | "regenerate" | "skip" | "retry_platform";
export type PublishBackend = Pick<ZernioClient, "publishDraft" | "publishPlatform"> & { retryPost?: ZernioClient["retryPost"] };
const PLATFORMS: readonly ZernioPlatform[] = ["instagram", "youtube"];

export interface ApprovalArgs {
  cfg: AppConfig; rootDir: string; workDir: string; draftId: string; action: ApprovalAction;
  instructions?: string; env?: NodeJS.ProcessEnv; now?: Date;
  zernio?: PublishBackend; model?: ModelRunner; revisionMedia?: RevisionMediaRunner;
  notifyOwner?: (text: string) => Promise<void>;
}
export interface ApprovalResult {
  draftId: string; action: ApprovalAction; ok: boolean; rejected: boolean; status: DraftStatus | null; message: string;
}
export interface RevisionMediaArgs { cfg: AppConfig; rootDir: string; workDir: string; day: string; draft: DraftRecord; now: Date; }
export type RevisionMediaRunner = (args: RevisionMediaArgs) => Promise<{ ok: boolean; error?: string }>;

function readPublishMeta(rootDir: string, draft: DraftRecord): PublishMetadata | null {
  const path = publishMetadataPath(rootDir, draft.day, draft.draftId);
  return existsSync(path) ? PublishMetadataSchema.parse(readJson(path)) : null;
}

function resolveClient(args: ApprovalArgs): PublishBackend {
  if (args.zernio) return args.zernio;
  return createZernioClient(args.cfg.accounts, args.env ?? process.env);
}

export function formatPublishOutcome(draft: DraftRecord, platforms: { instagram: PlatformPublish; youtube: PlatformPublish }, headline: string): string {
  const lines = [headline, `${draft.title} (${draft.draftId})`];
  const labels: Record<ZernioPlatform, string> = { youtube: "YouTube Shorts", instagram: "Instagram Reels" };
  for (const platform of ["youtube", "instagram"] as const) {
    const leg = platforms[platform];
    if (leg.status === "published") lines.push(`✅ ${labels[platform]}: ${leg.url ?? "(link pending)"}`);
    else lines.push(`❌ ${labels[platform]}: ${leg.error ?? leg.status}`);
  }
  if (PLATFORMS.some((p) => platforms[p].status !== "published")) {
    lines.push("Retry only the failed platform from GitHub Actions → Publish workflow (action: retry_platform).");
  }
  return lines.join("\n").slice(0, 4096);
}

export function summarizePublishFailures(platforms: { instagram: PlatformPublish; youtube: PlatformPublish }): string | null {
  const parts = PLATFORMS.filter((p) => platforms[p].status !== "published").map((p) => `${p}: ${platforms[p].error ?? platforms[p].status}`);
  return parts.length > 0 ? parts.join("; ").slice(0, 500) : null;
}

// Revisions run in the publish workflow, where work/candidates.json and source snapshots are not available.
// Build the fact-check source digest from committed content instead: script sources, claim quotes and prior evidence quotes.
export function scriptSourceDigest(script: DraftScript, factCheck: FactCheckResult | null): Array<{ title: string; url: string; text: string }> {
  const byUrl = new Map<string, string[]>();
  const push = (url: string, line: string) => { const list = byUrl.get(url) ?? []; list.push(line); byUrl.set(url, list); };
  for (const claim of script.claims) push(claim.sourceUrl, `Claim: ${claim.text}\nQuote: "${claim.quote}"`);
  for (const check of factCheck?.claimChecks ?? []) {
    if (check.evidenceQuote) push(check.sourceUrl, `Evidence (${check.supported ? "supported" : "unsupported"}): "${check.evidenceQuote}"`);
  }
  const urls = [...new Set([...script.sources.map((s) => s.url), ...byUrl.keys()])];
  return urls.map((url) => ({ title: script.sources.find((s) => s.url === url)?.title ?? url, url, text: (byUrl.get(url) ?? []).join("\n").slice(0, 6000) }));
}

export async function reviseScript(input: {
  cfg: AppConfig; model: ModelRunner; draft: DraftRecord; previousScript: DraftScript; previousFactCheck: FactCheckResult | null;
  mode: "edit" | "regenerate"; instructions?: string;
}): Promise<{ script: DraftScript; factCheck: FactCheckResult; revisedByFactCheck: boolean }> {
  const { cfg, draft } = input;
  const budget = cfg.pipeline.formats[draft.format];
  const sourceDigest = scriptSourceDigest(input.previousScript, input.previousFactCheck);
  const modeNote = input.mode === "edit"
    ? "Apply the owner's instructions in ownerInstructions while keeping every factual claim supported by sourceDigest."
    : "Write a fresh, independent take on the same story using only the provided sourceDigest; do not reuse the previous wording.";
  const prompt = `${scriptPrompt(cfg, draft.format, budget, true)}\n\nRevision mode: ${input.mode}. ${modeNote}`;
  const rewritten = (await input.model.run({
    stage: "revise", prompt, draftId: draft.draftId, schema: DraftScriptSchema,
    input: {
      draftId: draft.draftId, title: draft.title, format: draft.format, previousScript: input.previousScript, sourceDigest,
      ownerInstructions: input.mode === "edit" ? (input.instructions ?? "") : undefined,
      revisionMode: input.mode, budgets: budget, brand: { name: cfg.brand.name, cta: cfg.brand.cta, disclosureText: cfg.brand.disclosureText }
    }
  })).data;
  if (rewritten.draftId !== draft.draftId || rewritten.format !== draft.format) throw new Error(`Revised script identity mismatch for ${draft.draftId}`);
  const checked = await factCheckWithRevision(input.model, { cfg, draftId: draft.draftId, format: draft.format, title: draft.title, angle: draft.title, script: rewritten, sourceDigest });
  return { script: checked.script, factCheck: checked.factCheck, revisedByFactCheck: checked.revised };
}

export const defaultRevisionMedia = async (args: RevisionMediaArgs): Promise<{ ok: boolean; error?: string }> => {
  const { cfg, rootDir, workDir, day, draft, now } = args;
  try {
    // The publish workflow restores the daily work/ artifact so assets, plan, candidates and sources are present.
    await runAssetsStage({ cfg, rootDir, workDir, day, draftId: draft.draftId });
    const audio = await runAudioStage({ cfg, rootDir, workDir, day, draftId: draft.draftId, now });
    const audioFailed = audio.find((r) => r.draftId === draft.draftId && !r.ok);
    if (audioFailed) return { ok: false, error: audioFailed.error ?? "audio synthesis failed" };
    // Audio leaves the draft verified; render moves verified → rendered, then QA evaluates rendered drafts.
    const rendered = await runRenderStage({ cfg, rootDir, workDir, day, draftId: draft.draftId, now });
    const renderFailed = rendered.find((r) => r.draftId === draft.draftId && !r.ok);
    if (renderFailed) return { ok: false, error: renderFailed.error ?? "render failed" };
    const qa = await runQaStage({ cfg, rootDir, workDir, day, draftId: draft.draftId, now });
    const qaResult = qa.find((r) => r.draftId === draft.draftId);
    if (!qaResult || !qaResult.passed) return { ok: false, error: `QA failed: ${qaResult?.failedGates.join(", ") ?? "draft not evaluated"}` };
    // No client passed: runStage creates the Zernio client from ZERNIO_API_KEY in the environment.
    const staged = await runStage({ cfg, rootDir, workDir, day, draftId: draft.draftId, now });
    const stageResult = staged.find((r) => r.draftId === draft.draftId);
    if (!stageResult || !stageResult.ok) return { ok: false, error: stageResult?.error ?? "staging failed" };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
};

export async function applyApprovalAction(args: ApprovalArgs): Promise<ApprovalResult> {
  const { cfg, rootDir, workDir, draftId, action } = args;
  const now = args.now ?? new Date();
  const nowIso = now.toISOString();
  const notify = async (text: string) => {
    if (!args.notifyOwner) return;
    try { await args.notifyOwner(text.slice(0, 4096)); } catch { /* owner notification must never block publishing */ }
  };
  const result = (ok: boolean, rejected: boolean, status: DraftStatus | null, message: string): ApprovalResult => ({ draftId, action, ok, rejected, status, message });
  const finish = async (outcome: ApprovalResult): Promise<ApprovalResult> => { await notify(outcome.message); return outcome; };

  if (!existsSync(draftPath(rootDir, draftId))) {
    return finish(result(false, true, null, `Unknown draft ${draftId}; nothing to do.`));
  }
  let draft = readDraft(rootDir, draftId);
  const save = (next: DraftRecord): DraftRecord => { draft = next; writeDraft(rootDir, draft); return draft; };

  if (draft.status === "awaiting_approval" && draft.expiresAt !== null && now.getTime() >= Date.parse(draft.expiresAt)) {
    const expiredAt = draft.expiresAt;
    save(applyTransition(draft, { to: "expired", actor: "approval", note: `expired before ${action} action`, at: now }));
    return finish(result(false, true, "expired", `⌛ ${draftId} expired on ${formatIst(expiredAt)} — ${action} was not applied.`));
  }
  const needsAwaiting = action === "approve" || action === "edit" || action === "regenerate" || action === "skip";
  if (needsAwaiting && draft.status !== "awaiting_approval") {
    return finish(result(false, true, draft.status, `⚠️ ${action} ignored: ${draftId} is ${draft.status}, not awaiting_approval.`));
  }

  if (action === "skip") {
    save(applyTransition(draft, { to: "skipped", actor: "approval", note: "skipped by owner", at: now }));
    return finish(result(true, false, "skipped", `⏭️ Skipped ${draftId}.`));
  }

  if (action === "approve") {
    const script = DraftScriptSchema.parse(readJson(join(rootDir, "content", draft.day, draft.draftId, "script.json")));
    const publishMeta = readPublishMeta(rootDir, draft);
    const client = resolveClient(args);
    if (!draft.mediaUrl) {
      save(DraftRecordSchema.parse({ ...applyTransition(draft, { to: "failed", actor: "approval", note: "publish failed: missing mediaUrl", at: now }), failureReason: "publish failed: missing mediaUrl", alertedAt: nowIso }));
      return finish(result(false, false, "failed", `❌ Publish failed for ${draftId}: missing mediaUrl. Regenerate or edit the draft to stage it again.`));
    }
    save(applyTransition(draft, { to: "approved", actor: "approval", note: "approved by owner", at: now }));
    save(applyTransition(draft, { to: "publishing", actor: "approval", note: "publishing immediately", at: now }));
    let outcomes: { instagram: PlatformPublish; youtube: PlatformPublish };
    try {
      outcomes = await client.publishDraft({
        draftId: draft.draftId, script, mediaUrl: draft.mediaUrl, coverUrl: draft.coverUrl, thumbUrl: publishMeta?.thumbUrl ?? null,
        accounts: cfg.accounts, schedule: { publishNow: true }
      });
    } catch (err) {
      const reason = `publish failed: ${err instanceof Error ? err.message : String(err)}`;
      save(DraftRecordSchema.parse({ ...applyTransition(draft, { to: "publish_failed", actor: "approval", note: reason.slice(0, 280), at: now }), failureReason: reason.slice(0, 500), alertedAt: nowIso }));
      return finish(result(false, false, "publish_failed", `❌ Publish failed for ${draftId}: ${reason}`));
    }
    const platforms = { instagram: outcomes.instagram, youtube: outcomes.youtube };
    const igOk = platforms.instagram.status === "published";
    const ytOk = platforms.youtube.status === "published";
    const next: DraftStatus = igOk && ytOk ? "published" : igOk || ytOk ? "partially_published" : "publish_failed";
    save(DraftRecordSchema.parse({
      ...applyTransition(draft, { to: next, actor: "approval", note: `publish result: ${next}`, at: now }),
      platforms, failureReason: next === "published" ? null : summarizePublishFailures(platforms), alertedAt: next === "published" ? draft.alertedAt : nowIso
    }));
    const headline = next === "published" ? `✅ Published ${draftId}` : next === "partially_published" ? `⚠️ Partially published ${draftId}` : `❌ Publish failed for ${draftId}`;
    return finish(result(next === "published", false, next, formatPublishOutcome(draft, platforms, headline)));
  }

  if (action === "retry_platform") {
    if (draft.status !== "partially_published" && draft.status !== "publish_failed") {
      return finish(result(false, true, draft.status, `⚠️ retry_platform ignored: ${draftId} is ${draft.status}; only partially_published or publish_failed drafts can retry.`));
    }
    const failedPlatforms = PLATFORMS.filter((p) => draft.platforms[p].status === "failed");
    if (failedPlatforms.length === 0) return finish(result(false, true, draft.status, `⚠️ Nothing to retry for ${draftId}: no failed platform is recorded.`));
    if (!draft.mediaUrl) return finish(result(false, true, draft.status, `⚠️ Cannot retry ${draftId}: mediaUrl is missing; regenerate the draft instead.`));
    const script = DraftScriptSchema.parse(readJson(join(rootDir, "content", draft.day, draft.draftId, "script.json")));
    const publishMeta = readPublishMeta(rootDir, draft);
    const client = resolveClient(args);
    save(applyTransition(draft, { to: "publishing", actor: "approval", note: `retrying failed platform(s): ${failedPlatforms.join(", ")}`, at: now }));
    const platforms: { instagram: PlatformPublish; youtube: PlatformPublish } = { instagram: draft.platforms.instagram, youtube: draft.platforms.youtube };
    for (const platform of failedPlatforms) {
      try {
        // Prefer Zernio's post retry on the stored postId: re-creating the post with the
        // same Idempotency-Key returns the original failed post for 24 hours instead of retrying.
        const existingPostId = draft.platforms[platform].postId;
        platforms[platform] = existingPostId && client.retryPost
          ? await client.retryPost(existingPostId, platform)
          : await client.publishPlatform({
              draftId: draft.draftId, script, mediaUrl: draft.mediaUrl, coverUrl: draft.coverUrl, thumbUrl: publishMeta?.thumbUrl ?? null,
              accounts: cfg.accounts, schedule: { publishNow: true }
            }, platform);
      } catch (err) {
        platforms[platform] = { ...platforms[platform], status: "failed", error: err instanceof Error ? err.message : String(err) };
      }
    }
    const igOk = platforms.instagram.status === "published";
    const ytOk = platforms.youtube.status === "published";
    const next: DraftStatus = igOk && ytOk ? "published" : igOk || ytOk ? "partially_published" : "publish_failed";
    save(DraftRecordSchema.parse({
      ...applyTransition(draft, { to: next, actor: "approval", note: `retry result: ${next}`, at: now }),
      platforms, failureReason: next === "published" ? null : summarizePublishFailures(platforms), alertedAt: next === "published" ? draft.alertedAt : nowIso
    }));
    const headline = next === "published" ? `✅ Retry succeeded — fully published ${draftId}` : next === "partially_published" ? `⚠️ Retry partially succeeded for ${draftId}` : `❌ Retry failed for ${draftId}`;
    return finish(result(next === "published", false, next, formatPublishOutcome(draft, platforms, headline)));
  }

  // edit / regenerate: rewrite the script, re-verify facts, then run assets → audio → render → QA → stage for this draft only.
  const instructions = (args.instructions ?? "").trim();
  if (action === "edit") {
    if (!instructions) return finish(result(false, true, draft.status, "✏️ Edit needs instructions: reply with the changes you want (1–1000 characters)."));
    if (instructions.length > 1000) return finish(result(false, true, draft.status, `✏️ Edit instructions are too long (${instructions.length}/1000 characters).`));
  }
  const max = cfg.pipeline.editorial.maxRevisionsPerDraft;
  if (draft.revisionCount >= max) {
    return finish(result(false, true, draft.status, `🚫 Revision limit reached for ${draftId} (${draft.revisionCount}/${max}). Approve, Skip, or edit the draft manually in the repository.`));
  }
  const model = args.model ?? createModelRunner({ cfg, rootDir, workDir, day: draft.day, env: args.env ?? process.env });
  const contentDir = join(rootDir, "content", draft.day, draft.draftId);
  const scriptPath = join(contentDir, "script.json");
  const factCheckPath = join(contentDir, "factcheck.json");
  const previousScript = DraftScriptSchema.parse(readJson(scriptPath));
  const previousFactCheck = existsSync(factCheckPath) ? FactCheckResultSchema.parse(readJson(factCheckPath)) : null;
  save(applyTransition(draft, { to: "revising", actor: "approval", note: action === "edit" ? `edit requested: ${instructions.slice(0, 160)}` : "regenerate requested", at: now }));
  let revised: { script: DraftScript; factCheck: FactCheckResult };
  try {
    revised = await reviseScript({ cfg, model, draft, previousScript, previousFactCheck, mode: action, ...(action === "edit" ? { instructions } : {}) });
  } catch (err) {
    const reason = `revision failed: ${err instanceof Error ? err.message : String(err)}`;
    save(DraftRecordSchema.parse({ ...applyTransition(draft, { to: "failed", actor: "approval", note: reason.slice(0, 280), at: now }), failureReason: reason.slice(0, 500), alertedAt: nowIso }));
    return finish(result(false, false, "failed", `❌ Revision failed for ${draftId}: ${reason}`));
  }
  writeJsonAtomic(scriptPath, revised.script);
  writeJsonAtomic(factCheckPath, revised.factCheck);
  draft = DraftRecordSchema.parse({ ...draft, factCheckVerdict: revised.factCheck.verdict, revisionCount: draft.revisionCount + 1 });
  if (revised.factCheck.verdict !== "pass") {
    save(DraftRecordSchema.parse({
      ...applyTransition(draft, { to: "held_fact_check", actor: "revise", note: `revision fact-check ${revised.factCheck.verdict}`, at: now }),
      alertedAt: nowIso, failureReason: `revision fact-check ${revised.factCheck.verdict}`
    }));
    return finish(result(false, false, "held_fact_check", formatAlertMessage(draft, revised.factCheck)));
  }
  save(applyTransition(draft, { to: "verified", actor: "revise", note: `${action} rewrite passed fact-check (revision ${draft.revisionCount}/${max})`, at: now }));
  const mediaResult = args.revisionMedia
    ? await args.revisionMedia({ cfg, rootDir, workDir, day: draft.day, draft, now })
    : await defaultRevisionMedia({ cfg, rootDir, workDir, day: draft.day, draft, now });
  draft = readDraft(rootDir, draftId);
  if (!mediaResult.ok) {
    const errorText = mediaResult.error ?? "unknown error";
    if (canTransition(draft.status, "failed")) {
      save(DraftRecordSchema.parse({ ...applyTransition(draft, { to: "failed", actor: "revise", note: `revision media failed: ${errorText}`.slice(0, 280), at: now }), failureReason: `revision media failed: ${errorText}`.slice(0, 500), alertedAt: nowIso }));
    } else if (draft.status === "failed" || draft.status === "held_fact_check") {
      save(DraftRecordSchema.parse({ ...draft, failureReason: draft.failureReason ?? `revision media failed: ${errorText}`.slice(0, 500), alertedAt: nowIso }));
    }
    return finish(result(false, false, draft.status, `❌ Revision media failed for ${draftId}: ${errorText}`));
  }
  if (draft.status === "awaiting_approval") {
    return finish(result(true, false, "awaiting_approval", `✅ Revision ${draft.revisionCount}/${max} applied to ${draftId}. A new preview is on its way — approve it or request more changes.`));
  }
  return finish(result(false, false, draft.status, `⚠️ Revision ${draft.revisionCount}/${max} for ${draftId} ended in status ${draft.status}; check the workflow logs.`));
}
