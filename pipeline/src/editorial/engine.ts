import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import type { AppConfig } from "../config";
import type { CollectResult } from "../sources/collect";
import { canonicalizeUrl, type Candidate } from "../sources/normalize";
import type { SourceDef } from "../sources/types";
import type { DraftRecord, DraftSlot } from "../state/schemas";
import { StoryMemory } from "../state/memory";
import { createDraft, listDrafts, writeDraft } from "../state/store";
import { applyTransition } from "../state/transitions";
import { readJson, writeJsonAtomic } from "../util/files";
import { filterUnseenCandidates, precheckAutoEligibility } from "./autoEligibility";
import { factCheckPrompt, planPrompt, scriptPrompt } from "./prompts";
import { DraftScriptSchema, EditorialPlanSchema, FactCheckResultSchema, type DraftScript, type EditorialPlan, type EditorialPlanDraft, type FactCheckResult } from "./schemas";

export interface ModelRunner {
  run<T>(req: { stage: string; prompt: string; input: unknown; draftId?: string; schema: z.ZodType<T> }): Promise<{ data: T; tier?: string; model?: string }>;
}

function tryCanonical(url: string): string { try { return canonicalizeUrl(url); } catch { return url; } }
function sameUrl(a: string, b: string): boolean { return tryCanonical(a) === tryCanonical(b); }

export function officialSourceUrlSet(candidates: Candidate[], sources: SourceDef[]): Set<string> {
  const officialIds = new Set(sources.filter((s) => s.official && s.enabled).map((s) => s.id));
  const out = new Set<string>();
  for (const c of candidates) if (officialIds.has(c.sourceId)) { out.add(c.url); out.add(c.canonicalUrl); }
  return out;
}

export function candidatesForStory(plan: EditorialPlanDraft, candidates: Candidate[]): Candidate[] {
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const picked = plan.storyIds.map((id) => byId.get(id)).filter((c): c is Candidate => Boolean(c));
  const clusterIds = new Set(picked.map((c) => c.clusterId));
  const merged = [...picked, ...candidates.filter((c) => clusterIds.has(c.clusterId))];
  const seen = new Set<string>();
  return merged.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
}

export function buildSourceDigest(plan: EditorialPlanDraft, candidates: Candidate[], workDir: string): Array<{ id: string; title: string; url: string; sourceId: string; publishedAt: string | null; text: string }> {
  return candidatesForStory(plan, candidates).slice(0, 12).map((c) => {
    const path = join(workDir, c.fullTextPath);
    let text = c.excerpt;
    if (c.fullTextPath && existsSync(path)) { try { text = readFileSync(path, "utf8").slice(0, 6000); } catch { /* keep excerpt */ } }
    return { id: c.id, title: c.title, url: c.url, sourceId: c.sourceId, publishedAt: c.publishedAt, text };
  });
}

function scriptInput(cfg: AppConfig, base: Record<string, unknown>, format: DraftScript["format"]) {
  return { ...base, format, budgets: cfg.pipeline.formats[format], brand: { name: cfg.brand.name, cta: cfg.brand.cta, disclosureText: cfg.brand.disclosureText } };
}

export async function factCheckWithRevision(model: ModelRunner, args: { cfg: AppConfig; draftId: string; format: DraftScript["format"]; title: string; angle: string; script: DraftScript; sourceDigest: unknown }): Promise<{ script: DraftScript; factCheck: FactCheckResult; revised: boolean }> {
  const { cfg, draftId, script, sourceDigest } = args;
  const first = (await model.run({ stage: "factcheck", prompt: factCheckPrompt(cfg), input: { draftId, script, sourceDigest }, draftId, schema: FactCheckResultSchema })).data;
  if (first.verdict !== "needs_revision") return { script, factCheck: first, revised: false };
  const revised = (await model.run({ stage: "revise", prompt: scriptPrompt(cfg, args.format, cfg.pipeline.formats[args.format], true), input: scriptInput(cfg, { draftId, title: args.title, angle: args.angle, previousScript: script, revisionInstructions: first.revisionInstructions, sourceDigest }, args.format), draftId, schema: DraftScriptSchema })).data;
  if (revised.draftId !== draftId || revised.format !== args.format) throw new Error(`Revised script identity mismatch for ${draftId}`);
  const second = (await model.run({ stage: "factcheck", prompt: factCheckPrompt(cfg), input: { draftId, script: revised, sourceDigest }, draftId, schema: FactCheckResultSchema })).data;
  return { script: revised, factCheck: second, revised: true };
}

export async function runEditorialStage(args: { cfg: AppConfig; sources: SourceDef[]; model: ModelRunner; rootDir: string; workDir: string; day: string; now?: Date }): Promise<{ plan: EditorialPlan; drafts: DraftRecord[] }> {
  const { cfg, sources, model, rootDir, workDir, day } = args;
  const now = args.now ?? new Date();
  const collected = readJson<CollectResult>(join(workDir, "candidates.json"));
  const memory = new StoryMemory(day, listDrafts(rootDir));
  const fresh = filterUnseenCandidates(collected.candidates, memory);
  const officialUrls = officialSourceUrlSet(fresh, sources);
  const plan = (await model.run({
    stage: "plan", prompt: planPrompt(cfg),
    input: { day, candidates: fresh.map((c) => ({ id: c.id, sourceId: c.sourceId, category: c.category, title: c.title, url: c.url, publishedAt: c.publishedAt, excerpt: c.excerpt.slice(0, 600), entities: c.entities, contextOnly: c.contextOnly })), clusters: collected.clusters, memory: { yesterdayAutoCompany: memory.yesterdayAutoCompany(), companiesUsedWithin7Days: [...memory.companiesUsedWithin(7)] }, formats: cfg.pipeline.formats, maxDrafts: cfg.pipeline.editorial.maxDraftsPerDay, autoRules: "See system instructions" },
    schema: EditorialPlanSchema
  })).data;
  if (plan.day !== day) throw new Error(`Plan day ${plan.day} does not match ${day}`);
  writeJsonAtomic(join(workDir, "editorial", "plan.json"), plan);
  if (plan.dataQuality === "insufficient") return { plan, drafts: [] };
  const freshIds = new Set(fresh.map((c) => c.id));
  const created: DraftRecord[] = [];
  const assigned: EditorialPlanDraft[] = [];
  let autoTaken = false;
  for (const pd of plan.drafts.slice(0, cfg.pipeline.editorial.maxDraftsPerDay)) {
    if (!pd.storyIds.some((id) => freshIds.has(id))) continue; // model must cite fresh candidates only
    const pre = precheckAutoEligibility({ plan: pd, officialSourceUrls: officialUrls, memory, cfg: cfg.pipeline });
    const slot: DraftSlot = pd.slot === "auto" && pre.eligible && !autoTaken ? "auto" : "approval";
    const autoEligible = slot === "auto";
    let reasons: string[];
    if (autoEligible) reasons = [];
    else if (pd.slot === "approval") reasons = pd.autoBlockReasons.length ? [...pd.autoBlockReasons] : ["planned_as_approval"];
    else reasons = [...pre.reasons, ...(pre.eligible ? ["multiple_planned_auto_drafts"] : [])];
    const story = candidatesForStory(pd, fresh);
    const primary = story.find((c) => sameUrl(c.url, pd.primarySourceUrl) || sameUrl(c.canonicalUrl, pd.primarySourceUrl));
    const company = primary?.company ?? story.find((c) => c.company)?.company ?? null;
    const draft = createDraft(rootDir, {
      day, slot, plannedSlot: pd.slot, format: pd.format, title: pd.title, company, candidateIds: pd.storyIds, primarySourceUrl: pd.primarySourceUrl,
      sourceUrls: [...new Set([pd.primarySourceUrl, ...pd.sources.map((s) => s.url)])],
      canonicalUrls: [...new Set([tryCanonical(pd.primarySourceUrl), ...story.map((c) => c.canonicalUrl)])],
      entities: [...new Set(story.flatMap((c) => c.entities))], autoEligible, autoBlockReasons: reasons, confidence: pd.confidence, now
    });
    if (autoEligible) autoTaken = true;
    const digest = buildSourceDigest(pd, fresh, workDir);
    const script = (await model.run({
      stage: "script", prompt: scriptPrompt(cfg, pd.format, cfg.pipeline.formats[pd.format]),
      input: scriptInput(cfg, { draftId: draft.draftId, day, format: pd.format, slot, title: pd.title, angle: pd.angle, whyToday: pd.whyToday, sources: pd.sources, sourceDigest: digest }, pd.format),
      draftId: draft.draftId, schema: DraftScriptSchema
    })).data;
    if (script.draftId !== draft.draftId || script.format !== draft.format) throw new Error(`Script identity mismatch for ${draft.draftId}`);
    writeJsonAtomic(join(rootDir, "content", day, draft.draftId, "script.json"), script);
    const scripted = applyTransition(draft, { to: "scripted", actor: "editorial", note: `script written (${slot})`, at: now });
    writeDraft(rootDir, scripted);
    created.push(scripted);
    assigned.push({ ...pd, draftId: draft.draftId, slot });
  }
  writeJsonAtomic(join(workDir, "editorial", "plan.json"), { ...plan, drafts: assigned });
  return { plan: { ...plan, drafts: assigned }, drafts: created };
}

export async function runFactCheckStage(args: { cfg: AppConfig; model: ModelRunner; rootDir: string; workDir: string; day: string; now?: Date }): Promise<{ verified: string[]; held: string[] }> {
  const { cfg, model, rootDir, workDir, day } = args;
  const now = args.now ?? new Date();
  const collected = readJson<CollectResult>(join(workDir, "candidates.json"));
  const plan = readJson<EditorialPlan>(join(workDir, "editorial", "plan.json"));
  const verified: string[] = []; const held: string[] = [];
  const drafts = listDrafts(rootDir).filter((d) => d.day === day && d.status === "scripted");
  for (const draft of drafts) {
    const pd = plan.drafts.find((p) => p.draftId === draft.draftId);
    if (!pd) throw new Error(`No plan entry for ${draft.draftId}`);
    const contentDir = join(rootDir, "content", day, draft.draftId);
    const script = DraftScriptSchema.parse(readJson(join(contentDir, "script.json")));
    const digest = buildSourceDigest(pd, collected.candidates, workDir);
    const result = await factCheckWithRevision(model, { cfg, draftId: draft.draftId, format: draft.format, title: pd.title, angle: pd.angle, script, sourceDigest: digest });
    writeJsonAtomic(join(contentDir, "script.json"), result.script);
    writeJsonAtomic(join(contentDir, "factcheck.json"), result.factCheck);
    const base: DraftRecord = { ...draft, factCheckVerdict: result.factCheck.verdict };
    const next = result.factCheck.verdict === "pass"
      ? applyTransition(base, { to: "verified", actor: "factcheck", note: result.revised ? "revised script verified" : "verified", at: now })
      : applyTransition(base, { to: "held_fact_check", actor: "factcheck", note: `fact-check ${result.factCheck.verdict}${result.revised ? " after revision" : ""}`, at: now });
    writeDraft(rootDir, next);
    (result.factCheck.verdict === "pass" ? verified : held).push(draft.draftId);
  }
  return { verified, held };
}
