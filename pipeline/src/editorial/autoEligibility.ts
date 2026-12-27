import type { PipelineConfig } from "../config";
import { canonicalizeUrl, type Candidate } from "../sources/normalize";
import type { StoryMemory } from "../state/memory";
import type { DraftScript, EditorialPlanDraft, FactCheckResult } from "./schemas";

const BANNED_TOPICS: Array<{ reason: string; re: RegExp }> = [
  { reason: "rumor_or_leak", re: /\b(rumou?rs?|leaks?|leaked|reportedly|unconfirmed|allegedly)\b/i },
  { reason: "funding_or_valuation", re: /\b(funding round|series [a-z]|valuation|valued at|raises? \$|funding)\b/i },
  { reason: "m_and_a", re: /\b(acquir(?:e|es|ed|ing)|acquisition|merger|merges?|buyout|takeover)\b/i },
  { reason: "legal_or_regulatory", re: /\b(lawsuit|sues?|sued|litigation|court|antitrust|regulators?|regulatory)\b/i },
  { reason: "safety_incident", re: /\b(safety incident|data breach|breach|vulnerabilit(?:y|ies)|outage)\b/i },
  { reason: "layoffs", re: /\b(layoffs?|lays? off|job cuts?)\b/i },
  { reason: "financial_or_medical_advice", re: /\b(invest(?:ing|ment)? advice|buy (?:the )?stock|price target|medical advice|dosage|prescription|diagnosis)\b/i }
];
const BENCHMARK_RE = /\b(benchmark|scores?|mmlu|gpqa|aime|swe-?bench|livecodebench|arena|elo|humaneval|tokens? per second|tokens\/s)\b/i;
const TWO_PART_TLDS = new Set(["co.uk", "org.uk", "com.au", "co.jp", "com.cn", "co.in", "co.kr", "com.br"]);

function siteOf(rawUrl: string): string {
  try {
    const parts = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "").split(".");
    const lastTwo = parts.slice(-2).join(".");
    return TWO_PART_TLDS.has(lastTwo) ? parts.slice(-3).join(".") : lastTwo;
  } catch { return ""; }
}

export function isOfficialSourceUrl(rawUrl: string, officialSourceUrls: ReadonlySet<string>, cfg: PipelineConfig): boolean {
  let u: URL;
  try { u = new URL(rawUrl); } catch { return false; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  if (["127.0.0.1", "localhost", "::1"].includes(u.hostname)) return false;
  if (officialSourceUrls.has(rawUrl)) return true;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (cfg.editorial.officialDomains.some((d) => host === d || host.endsWith(`.${d}`))) return true;
  const segs = u.pathname.split("/").filter(Boolean).map((s) => s.toLowerCase());
  if (host === "github.com" && segs[0] && cfg.editorial.officialGitHubOwners.some((o) => o.toLowerCase() === segs[0])) return true;
  if (host === "huggingface.co" && segs[0] && cfg.editorial.officialHuggingFaceOrgs.some((o) => o.toLowerCase() === segs[0])) return true;
  return false;
}

export function filterUnseenCandidates(candidates: Candidate[], memory: StoryMemory, withinDays = 30): Candidate[] {
  return candidates.filter((c) => !memory.findDuplicate({ canonicalUrl: c.canonicalUrl, entities: c.entities, title: c.title }, withinDays));
}

function bannedTopicsIn(text: string): string[] {
  return BANNED_TOPICS.filter(({ re }) => re.test(text)).map(({ reason }) => `banned_topic:${reason}`);
}

export function precheckAutoEligibility(input: { plan: EditorialPlanDraft; officialSourceUrls: ReadonlySet<string>; memory: StoryMemory; cfg: PipelineConfig }): { eligible: boolean; reasons: string[] } {
  const { plan, cfg } = input;
  const reasons: string[] = [];
  if (plan.slot !== "auto") return { eligible: false, reasons: ["planned_slot_not_auto"] };
  if (!plan.autoEligible) reasons.push(...(plan.autoBlockReasons.length ? plan.autoBlockReasons : ["model_flagged_auto_ineligible"]));
  if (plan.confidence !== "high") reasons.push("plan_confidence_not_high");
  if (!isOfficialSourceUrl(plan.primarySourceUrl, input.officialSourceUrls, cfg)) reasons.push("primary_source_not_official");
  reasons.push(...bannedTopicsIn(`${plan.title} ${plan.angle} ${plan.whyToday}`));
  return { eligible: reasons.length === 0, reasons: [...new Set(reasons)] };
}

export interface AutoEligibilityInput {
  plan: EditorialPlanDraft; script: DraftScript; factCheck: FactCheckResult; company: string | null;
  officialSourceUrls: ReadonlySet<string>; memory: StoryMemory; cfg: PipelineConfig; qaPassed: boolean;
}

export function evaluateAutoEligibility(input: AutoEligibilityInput): { eligible: boolean; reasons: string[] } {
  const { plan, script, factCheck, cfg } = input;
  const reasons: string[] = [];
  // Rule 1 + 6: official primary, model flag, confidence.
  if (!plan.autoEligible) reasons.push(...(plan.autoBlockReasons.length ? plan.autoBlockReasons : ["model_flagged_auto_ineligible"]));
  if (plan.confidence !== "high") reasons.push("plan_confidence_not_high");
  const primary = isOfficialSourceUrl(plan.primarySourceUrl, input.officialSourceUrls, cfg);
  if (!primary) reasons.push("primary_source_not_official");
  // Rule 2: every number in narration must be backed by a claim; benchmark claims need primary + independent source.
  const narration = script.scenes.map((s) => s.narration).join(" ");
  const numbers = [...new Set(narration.match(/\b\d+(?:[.,]\d+)*\b/g) ?? [])];
  const claimText = script.claims.map((c) => `${c.text} ${c.quote}`).join(" ");
  const uncited = numbers.filter((n) => !claimText.includes(n));
  if (uncited.length) reasons.push(`uncited_numbers:${uncited.join(",")}`);
  const primaryUrl = (() => { try { return canonicalizeUrl(plan.primarySourceUrl); } catch { return plan.primarySourceUrl; } })();
  for (const claim of script.claims.filter((c) => BENCHMARK_RE.test(`${c.text} ${c.quote}`))) {
    let claimUrl = claim.sourceUrl; try { claimUrl = canonicalizeUrl(claim.sourceUrl); } catch { /* keep raw */ }
    if (claimUrl !== primaryUrl) reasons.push("benchmark_claim_not_backed_by_primary_source");
    if (!script.sources.some((s) => siteOf(s.url) !== siteOf(plan.primarySourceUrl))) { reasons.push("benchmark_claim_missing_independent_source"); break; }
  }
  // Rule 3: fact-check.
  if (factCheck.verdict !== "pass") reasons.push("fact_check_not_passed");
  if (factCheck.claimChecks.some((c) => !c.supported && c.severity === "critical")) reasons.push("critical_unsupported_claim");
  // Rule 4: banned topics anywhere in the script.
  const autoText = [plan.title, plan.angle, script.metadata.youtubeTitle, script.metadata.coverText, ...script.scenes.map((s) => `${s.narration} ${s.onScreenText}`)].join(" ");
  reasons.push(...bannedTopicsIn(autoText));
  // Rule 5: no duplicate in the last 7 days and no repeat of yesterday's auto company.
  const dup = input.memory.findDuplicate({ canonicalUrl: primaryUrl, title: plan.title }, 7) ?? input.memory.findDuplicate({ title: script.metadata.youtubeTitle }, 7);
  if (dup) reasons.push(`duplicate_within_7_days:${dup.draftId}`);
  const yesterday = input.memory.yesterdayAutoCompany();
  if (input.company && yesterday && yesterday === input.company) reasons.push(`same_company_as_yesterday_auto:${yesterday}`);
  // Rule 7: all QA gates passed.
  if (!input.qaPassed) reasons.push("qa_gates_failed");
  const unique = [...new Set(reasons)];
  return { eligible: unique.length === 0, reasons: unique };
}
