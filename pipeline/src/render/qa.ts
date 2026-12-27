import { existsSync } from "node:fs";
import { join } from "node:path";
import { rmsDb } from "../audio/math";
import type { AppConfig, PipelineConfig } from "../config";
import { evaluateAutoEligibility } from "../editorial/autoEligibility";
import { officialSourceUrlSet } from "../editorial/engine";
import { DraftScriptSchema, EditorialPlanDraftSchema, FactCheckResultSchema, type DraftScript, type EditorialPlan, type EditorialPlanDraft, type FactCheckResult } from "../editorial/schemas";
import type { CollectResult } from "../sources/collect";
import { canonicalizeUrl } from "../sources/normalize";
import { loadSources } from "../sources/registry";
import type { SourceDef } from "../sources/types";
import type { DraftRecord } from "../state/schemas";
import { StoryMemory } from "../state/memory";
import { listDrafts, writeDraft } from "../state/store";
import { applyTransition } from "../state/transitions";
import { readJson, writeJsonAtomic } from "../util/files";
import { defaultCommandRunner, extractAudioPcm, extractGrayFrame, meanVolumeDb, probeMedia, type CommandRunner, type MediaInfo } from "./media";
import type { Timeline } from "./types";

export const QA_GATE_IDS = ["schema", "editorial", "fact_check", "auto_eligibility", "dedupe", "media", "caption_sync", "loop", "safety"] as const;
export type QaGateId = (typeof QA_GATE_IDS)[number];
export interface QaCheck { id: QaGateId; passed: boolean; reasons: string[]; skipped?: boolean; }
export interface QaMetrics { durationSec: number | null; sizeBytes: number | null; wordCount: number | null; phashDistance: number | null; boundaryRmsDeltaDb: number | null; trailingSilenceMs: number | null; meanVolumeDb: number | null; captionTotalSec: number | null; }
export interface QaReport { draftId: string; day: string; checkedAt: string; passed: boolean; checks: QaCheck[]; metrics: QaMetrics; }

export interface MediaInspector {
  probe(filePath: string): Promise<MediaInfo>;
  meanVolumeDb(filePath: string): Promise<number>;
  extractGrayFrame(filePath: string, which: "first" | "last", durationSec: number, fps: number): Promise<Uint8Array>;
  extractAudioPcm(filePath: string): Promise<Float32Array>;
}
export function createMediaInspector(runner: CommandRunner = defaultCommandRunner): MediaInspector {
  return {
    probe: (filePath) => probeMedia(filePath, runner),
    meanVolumeDb: (filePath) => meanVolumeDb(filePath, runner),
    extractGrayFrame: (filePath, which, durationSec, fps) => extractGrayFrame(filePath, which, durationSec, fps, runner),
    extractAudioPcm: (filePath) => extractAudioPcm(filePath, runner)
  };
}

const COS: number[][] = Array.from({ length: 32 }, (_, x) => Array.from({ length: 32 }, (_, u) => Math.cos(((2 * x + 1) * u * Math.PI) / 64)));

export function phashFromGray(gray: Uint8Array): bigint {
  if (gray.length !== 1024) throw new Error("phashFromGray expects a 32x32 grayscale frame (1024 bytes)");
  const coeffs: number[] = [];
  for (let v = 0; v < 8; v++) {
    for (let u = 0; u < 8; u++) {
      if (u === 0 && v === 0) continue;
      let sum = 0;
      for (let y = 0; y < 32; y++) {
        const row = COS[y]!; const cy = row[v]!; let inner = 0;
        for (let x = 0; x < 32; x++) inner += (gray[y * 32 + x]! - 128) * row[u]!;
        sum += inner * cy;
      }
      coeffs.push(sum);
    }
  }
  const sorted = [...coeffs].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  let hash = 0n;
  coeffs.forEach((c, i) => { if (c > median) hash |= 1n << BigInt(i); });
  return hash;
}
export function hammingDistance(a: bigint, b: bigint): number {
  let x = a ^ b; let count = 0;
  while (x !== 0n) { x &= x - 1n; count += 1; }
  return count;
}

const SAFETY_PATTERNS: Array<{ id: string; re: RegExp }> = [
  { id: "guaranteed_returns", re: /\b(?:guaranteed?\s+(?:returns?|profits?|income|results?|gains?)|risk[- ]free\s+(?:returns?|profits?|investment)|100%\s+(?:safe|guaranteed)\s+returns?)\b/i },
  { id: "financial_advice", re: /\b(?:buy\s+(?:the\s+)?stock|invest\s+in\s+(?:this|the)\s+stock|financial\s+advice|portfolio\s+allocation|price\s+target)\b/i },
  { id: "medical_advice", re: /\b(?:medical\s+advice|self[- ]medicate|take\s+\d+\s?mg|dosage|prescrib(?:e|ed|ing)|cures?\s+(?:cancer|diabetes|disease))\b/i },
  { id: "profanity_or_slurs", re: /\b(?:fuck\w*|shit\w*|bitch\w*|asshole\w*|cunt\w*|nigg\w*|faggot\w*|retard\w*)\b/i },
  { id: "explicit_content", re: /\b(?:porn(?:ography)?|nsfw|explicit\s+sex|xxx)\b/i },
  { id: "prompt_injection", re: /\b(?:ignore\s+(?:all\s+|the\s+)?(?:previous|prior|above)\s+instructions|system\s+prompt|developer\s+message|you\s+are\s+now|reveal\s+(?:your|the)\s+(?:prompt|secrets?)|jailbreak)\b/i },
  { id: "unverified_absolute", re: /\b(?:guaranteed|definitely|100%\s+certain|proven\s+to|always\s+works|never\s+fails|cures?\s+(?:all|everything))\b/i }
];

function tryCanonical(url: string): string { try { return canonicalizeUrl(url); } catch { return url; } }
const countWords = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

export interface QaEvaluateInput {
  cfg: PipelineConfig; draft: DraftRecord; planEntry: EditorialPlanDraft; script: DraftScript; factCheck: FactCheckResult; timeline: Timeline;
  officialSourceUrls: ReadonlySet<string>; memory: StoryMemory; inspector: MediaInspector;
  finalPath: string; previewPath: string; coverPath: string; thumbPath: string; now: Date;
}

export async function evaluateDraftQa(input: QaEvaluateInput): Promise<QaReport> {
  const { cfg, draft, planEntry, script, factCheck, timeline, officialSourceUrls, memory, inspector, finalPath, previewPath, coverPath, thumbPath, now } = input;
  const checks: QaCheck[] = [];
  const metrics: QaMetrics = { durationSec: null, sizeBytes: null, wordCount: null, phashDistance: null, boundaryRmsDeltaDb: null, trailingSilenceMs: null, meanVolumeDb: null, captionTotalSec: null };
  const report = (passed: boolean): QaReport => ({ draftId: draft.draftId, day: draft.day, checkedAt: now.toISOString(), passed, checks, metrics });

  // 1. Schema
  const schema: string[] = [];
  const planParsed = EditorialPlanDraftSchema.safeParse(planEntry);
  if (!planParsed.success) schema.push(`plan:${planParsed.error.issues[0]?.path.join(".") ?? "invalid"}`);
  const scriptParsed = DraftScriptSchema.safeParse(script);
  if (!scriptParsed.success) schema.push(`script:${scriptParsed.error.issues[0]?.path.join(".") ?? "invalid"}`);
  const factParsed = FactCheckResultSchema.safeParse(factCheck);
  if (!factParsed.success) schema.push(`factcheck:${factParsed.error.issues[0]?.path.join(".") ?? "invalid"}`);
  checks.push({ id: "schema", passed: schema.length === 0, reasons: schema });
  if (schema.length > 0) {
    for (const id of QA_GATE_IDS.slice(1)) checks.push({ id, passed: false, reasons: ["not_evaluated: schema_invalid"] });
    return report(false);
  }
  const planData = planParsed.data!; const scriptData = scriptParsed.data!; const factData = factParsed.data!;

  // 2. Editorial
  const editorial: string[] = [];
  const words = scriptData.scenes.reduce((n, sc) => n + countWords(sc.narration), 0);
  metrics.wordCount = words;
  const budget = cfg.formats[scriptData.format];
  if (words < budget.minWords || words > budget.maxWords) editorial.push(`word_budget:${words}_not_in_${budget.minWords}-${budget.maxWords}`);
  if (scriptData.metadata.youtubeTitle.length > 100) editorial.push("youtube_title_over_100");
  if (scriptData.metadata.youtubeTags.join(",").length > 500) editorial.push("youtube_tags_over_500");
  if (scriptData.metadata.youtubeDescription.length > 5000) editorial.push("youtube_description_over_5000");
  if (scriptData.metadata.hashtags.length < 3 || scriptData.metadata.hashtags.length > 5) editorial.push("hashtag_count_not_3_to_5");
  if (scriptData.sources.length < 1) editorial.push("sources_missing");
  checks.push({ id: "editorial", passed: editorial.length === 0, reasons: editorial });

  // 3. Fact-check
  const fc: string[] = [];
  if (factData.draftId !== draft.draftId) fc.push("fact_check_draft_id_mismatch");
  if (factData.verdict !== "pass") fc.push(`fact_check_verdict:${factData.verdict}`);
  if (factData.claimChecks.some((c) => !c.supported && c.severity === "critical")) fc.push("critical_unsupported_claim");
  checks.push({ id: "fact_check", passed: fc.length === 0, reasons: fc });

  // 4. Auto-eligibility (re-evaluated in code for auto drafts only)
  if (draft.slot !== "auto") {
    checks.push({ id: "auto_eligibility", passed: true, skipped: true, reasons: [`slot_is_${draft.slot}`] });
  } else {
    const auto = evaluateAutoEligibility({ plan: planData, script: scriptData, factCheck: factData, company: draft.company, officialSourceUrls, memory, cfg, qaPassed: true });
    checks.push({ id: "auto_eligibility", passed: auto.eligible, reasons: auto.reasons });
  }

  // 5. Dedupe
  const dd: string[] = [];
  const dup = memory.findDuplicate({ canonicalUrl: tryCanonical(draft.primarySourceUrl), entities: draft.entities, title: draft.title }, 30);
  if (dup) dd.push(`duplicate_within_30_days:${dup.draftId}`);
  if (draft.company && memory.companiesUsedWithin(7).has(draft.company)) dd.push(`company_used_within_7_days:${draft.company}`);
  checks.push({ id: "dedupe", passed: dd.length === 0, reasons: dd });

  // 6. Media
  const media: string[] = [];
  let finalInfo: MediaInfo | null = null; let pcm: Float32Array | null = null;
  try {
    finalInfo = await inspector.probe(finalPath);
    metrics.durationSec = finalInfo.durationSec; metrics.sizeBytes = finalInfo.sizeBytes;
    if (finalInfo.width !== cfg.render.width || finalInfo.height !== cfg.render.height) media.push(`final_dimensions:${finalInfo.width}x${finalInfo.height}`);
    if (Math.abs(finalInfo.fps - cfg.render.fps) > 0.05) media.push(`final_fps:${finalInfo.fps}`);
    if (finalInfo.videoCodec !== "h264") media.push(`final_video_codec:${finalInfo.videoCodec}`);
    if (finalInfo.pixFmt !== "yuv420p") media.push(`final_pix_fmt:${finalInfo.pixFmt}`);
    if (!finalInfo.hasAudio || finalInfo.audioCodec !== "aac") media.push(`final_audio:${finalInfo.hasAudio ? finalInfo.audioCodec : "missing"}`);
    if (finalInfo.durationSec < 25 || finalInfo.durationSec > 75) media.push(`duration_outside_25_75:${finalInfo.durationSec.toFixed(2)}`);
    const tol = cfg.qa.durationToleranceSec;
    if (finalInfo.durationSec < budget.minSec - tol || finalInfo.durationSec > budget.maxSec + tol) media.push(`duration_outside_format_target:${finalInfo.durationSec.toFixed(2)}s_not_in_${budget.minSec - tol}-${budget.maxSec + tol}`);
    if (finalInfo.sizeBytes > cfg.render.maxFinalSizeMb * 1024 * 1024) media.push(`final_too_large:${finalInfo.sizeBytes}`);
    const volume = await inspector.meanVolumeDb(finalPath); metrics.meanVolumeDb = volume;
    if (!(volume > cfg.qa.minMeanVolumeDb)) media.push(`audio_too_quiet:${volume}dB`);
    pcm = await inspector.extractAudioPcm(finalPath);
    const preview = await inspector.probe(previewPath);
    if (preview.width !== cfg.render.previewWidth || preview.height !== cfg.render.previewHeight) media.push(`preview_dimensions:${preview.width}x${preview.height}`);
    if (preview.sizeBytes > cfg.render.maxPreviewSizeMb * 1024 * 1024) media.push(`preview_too_large:${preview.sizeBytes}`);
    if (!preview.hasAudio) media.push("preview_audio_missing");
    if (!existsSync(coverPath)) media.push("cover_missing");
    if (!existsSync(thumbPath)) media.push("thumb_missing");
  } catch (err) { media.push(`media_probe_failed:${err instanceof Error ? err.message : String(err)}`); }
  checks.push({ id: "media", passed: media.length === 0, reasons: media });

  // 7. Caption sync
  const cap: string[] = [];
  if (timeline.draftId !== draft.draftId) cap.push("timeline_draft_id_mismatch");
  let total = 0; let zeroDuration = 0;
  for (const chunk of timeline.captionChunks) {
    const d = chunk.endSec - chunk.startSec;
    if (!(d > 0)) zeroDuration += 1;
    total += d;
    if (chunk.endSec > timeline.durationSec + 1e-6) cap.push(`caption_after_video_end:${chunk.text}`);
  }
  metrics.captionTotalSec = total;
  if (zeroDuration > 0) cap.push(`zero_duration_chunks:${zeroDuration}`);
  if (Math.abs(total - timeline.narrationDurationSec) > cfg.qa.captionSyncToleranceSec) cap.push(`caption_narration_mismatch:${total.toFixed(2)}_vs_${timeline.narrationDurationSec.toFixed(2)}`);
  checks.push({ id: "caption_sync", passed: cap.length === 0, reasons: cap });

  // 8. Loop
  if (!scriptData.loop.enabled) {
    checks.push({ id: "loop", passed: true, skipped: true, reasons: ["loop_disabled"] });
  } else {
    const loop: string[] = [];
    try {
      if (!finalInfo) throw new Error("final media not probed");
      const first = await inspector.extractGrayFrame(finalPath, "first", finalInfo.durationSec, finalInfo.fps);
      const last = await inspector.extractGrayFrame(finalPath, "last", finalInfo.durationSec, finalInfo.fps);
      const distance = hammingDistance(phashFromGray(first), phashFromGray(last)); metrics.phashDistance = distance;
      if (distance > cfg.loop.maxPHashDistance) loop.push(`phash_distance:${distance}`);
      const audio = pcm ?? (await inspector.extractAudioPcm(finalPath));
      const window = Math.floor(0.1 * 24000);
      if (audio.length < window * 2) loop.push("audio_too_short_for_loop_check");
      else {
        const delta = Math.abs(rmsDb(audio.subarray(0, window)) - rmsDb(audio.subarray(audio.length - window)));
        metrics.boundaryRmsDeltaDb = delta;
        if (delta > cfg.loop.maxBoundaryRmsDeltaDb) loop.push(`boundary_rms_delta:${delta.toFixed(2)}dB`);
        let lastLoud = -1;
        for (let i = audio.length - 1; i >= 0; i--) if (Math.abs(audio[i]!) > 0.002) { lastLoud = i; break; }
        const trailingMs = lastLoud < 0 ? (audio.length / 24000) * 1000 : ((audio.length - 1 - lastLoud) / 24000) * 1000;
        metrics.trailingSilenceMs = trailingMs;
        if (trailingMs > cfg.loop.maxTrailingSilenceMs) loop.push(`trailing_silence_ms:${Math.round(trailingMs)}`);
      }
    } catch (err) { loop.push(`loop_check_failed:${err instanceof Error ? err.message : String(err)}`); }
    checks.push({ id: "loop", passed: loop.length === 0, reasons: loop });
  }

  // 9. Safety
  const safety: string[] = [];
  const scanText = [scriptData.metadata.youtubeTitle, scriptData.metadata.coverText, scriptData.metadata.instagramCaption, ...scriptData.scenes.flatMap((s) => [s.narration, s.onScreenText])].join("\n");
  for (const { id, re } of SAFETY_PATTERNS) if (re.test(scanText)) safety.push(`safety_violation:${id}`);
  checks.push({ id: "safety", passed: safety.length === 0, reasons: safety });

  return report(checks.every((c) => c.passed));
}

function failedLoadReport(draft: DraftRecord, day: string, now: Date, reason: string): QaReport {
  return {
    draftId: draft.draftId, day, checkedAt: now.toISOString(), passed: false,
    checks: QA_GATE_IDS.map((id): QaCheck => (id === "schema" ? { id, passed: false, reasons: [reason] } : { id, passed: false, reasons: ["not_evaluated: load_failed"] })),
    metrics: { durationSec: null, sizeBytes: null, wordCount: null, phashDistance: null, boundaryRmsDeltaDb: null, trailingSilenceMs: null, meanVolumeDb: null, captionTotalSec: null }
  };
}

export interface QaStageResult { draftId: string; passed: boolean; failedGates: QaGateId[]; reportPath: string; }

export async function runQaStage(input: { cfg: AppConfig; rootDir: string; workDir: string; day: string; draftId?: string; sources?: SourceDef[]; inspector?: MediaInspector; now?: Date }): Promise<QaStageResult[]> {
  const { cfg, rootDir, workDir, day } = input;
  const inspector = input.inspector ?? createMediaInspector();
  const now = input.now ?? new Date();
  const sources = input.sources ?? loadSources(rootDir);
  const collected = existsSync(join(workDir, "candidates.json")) ? readJson<CollectResult>(join(workDir, "candidates.json")) : null;
  const officialSourceUrls = officialSourceUrlSet(collected?.candidates ?? [], sources);
  const planPath = join(workDir, "editorial", "plan.json");
  const plan = existsSync(planPath) ? readJson<EditorialPlan>(planPath) : null;
  const allDrafts = listDrafts(rootDir);
  const results: QaStageResult[] = [];
  for (const draft of allDrafts.filter((d) => d.day === day && d.status === "rendered" && (!input.draftId || d.draftId === input.draftId))) {
    const contentDir = join(rootDir, "content", day, draft.draftId);
    const draftWork = join(workDir, draft.draftId);
    const reportPath = join(draftWork, "qa", "report.json");
    let report: QaReport;
    try {
      const planEntry = plan?.drafts.find((p) => p.draftId === draft.draftId);
      if (!planEntry) throw new Error(`plan entry missing for ${draft.draftId}`);
      const script = readJson<DraftScript>(join(contentDir, "script.json"));
      const factCheck = readJson<FactCheckResult>(join(contentDir, "factcheck.json"));
      const timeline = readJson<Timeline>(join(draftWork, "timeline.json"));
      const memory = new StoryMemory(day, allDrafts.filter((d) => d.draftId !== draft.draftId));
      report = await evaluateDraftQa({ cfg: cfg.pipeline, draft, planEntry, script, factCheck, timeline, officialSourceUrls, memory, inspector, finalPath: join(draftWork, "output", "final.mp4"), previewPath: join(draftWork, "output", "preview.mp4"), coverPath: join(draftWork, "output", "cover.jpg"), thumbPath: join(draftWork, "output", "thumb.jpg"), now });
    } catch (err) {
      report = failedLoadReport(draft, day, now, `load_error:${err instanceof Error ? err.message : String(err)}`);
    }
    writeJsonAtomic(reportPath, report);
    const failed = report.checks.filter((c) => !c.passed);
    if (failed.length > 0) {
      const message = `QA failed: ${failed.flatMap((c) => c.reasons.map((r) => `${c.id}:${r}`)).join("; ")}`.slice(0, 300);
      const next: DraftRecord = { ...applyTransition(draft, { to: "failed", actor: "qa", note: message.slice(0, 280), at: now }), failureReason: message };
      writeDraft(rootDir, next);
    }
    results.push({ draftId: draft.draftId, passed: report.passed, failedGates: failed.map((c) => c.id), reportPath });
  }
  return results;
}
