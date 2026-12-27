import { z } from "zod";

const HttpUrl = z.string().regex(/^https?:\/\//);
const DraftId = z.string().regex(/^\d{4}-\d{2}-\d{2}-(auto|approval)-\d{3}$/);
export const FORMATS = ["single_explainer", "roundup", "tool_spotlight"] as const;
export const FormatSchema = z.enum(FORMATS);
export const SCENE_KINDS = ["hook", "presenter", "screenshot", "stat_card", "compare_card", "quote_card", "source", "cta"] as const;
export const VISUAL_TYPES = ["placeholder_presenter", "source_screenshot", "card", "cover"] as const;

export const SourceRefSchema = z.object({ title: z.string().min(1), url: HttpUrl });
export type SourceRef = z.infer<typeof SourceRefSchema>;

export const EditorialPlanDraftSchema = z.object({
  draftId: DraftId, slot: z.enum(["auto", "approval"]), format: FormatSchema, title: z.string().min(1).max(120), category: z.string().min(1),
  storyIds: z.array(z.string().min(1)).min(1), primarySourceUrl: HttpUrl,
  sources: z.array(z.object({ title: z.string().min(1), url: HttpUrl, role: z.enum(["primary", "corroborating"]) })).min(1),
  angle: z.string().min(1), whyToday: z.string().min(1), autoEligible: z.boolean(), autoBlockReasons: z.array(z.string()), confidence: z.enum(["high", "medium", "low"])
});
export const EditorialPlanSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), dataQuality: z.enum(["normal", "quiet", "insufficient"]),
  drafts: z.array(EditorialPlanDraftSchema).max(2), skippedNotes: z.string().optional()
});
export type EditorialPlan = z.infer<typeof EditorialPlanSchema>;
export type EditorialPlanDraft = z.infer<typeof EditorialPlanDraftSchema>;

export const DraftSceneSchema = z.object({
  id: z.string().min(1), kind: z.enum(SCENE_KINDS), narration: z.string().min(1), onScreenText: z.string().min(1),
  captionLines: z.array(z.string().min(1)).min(1),
  visual: z.object({ type: z.enum(VISUAL_TYPES), sourceUrl: HttpUrl.optional(), screenshotHint: z.string().optional(), cardData: z.record(z.string(), z.union([z.string(), z.number()])).optional() }),
  durationSecEstimate: z.number().positive()
});
export const ClaimSchema = z.object({ text: z.string().min(1), sourceUrl: HttpUrl, quote: z.string().min(1) });
export type Claim = z.infer<typeof ClaimSchema>;
export const DraftScriptSchema = z.object({
  draftId: DraftId, format: FormatSchema, language: z.literal("en-IN"),
  loop: z.object({ enabled: z.boolean(), openingHookLine: z.string().min(1), closingBridgeLine: z.string().min(1), visualLoopMotif: z.string().min(1) }),
  targetDurationSec: z.number().positive(),
  scenes: z.array(DraftSceneSchema).min(3),
  metadata: z.object({
    youtubeTitle: z.string().min(1).max(100), youtubeDescription: z.string().min(1).max(5000),
    youtubeTags: z.array(z.string()).refine((t) => t.join(",").length <= 500, "youtubeTags total must be <= 500 chars"),
    instagramCaption: z.string().min(1).max(2200), hashtags: z.array(z.string().regex(/^#\w+$/)).min(3).max(5),
    coverText: z.string().min(1), firstComment: z.string().min(1), aiDisclosureRequired: z.boolean()
  }),
  sources: z.array(SourceRefSchema).min(1),
  claims: z.array(ClaimSchema)
});
export type DraftScript = z.infer<typeof DraftScriptSchema>;
export type DraftScene = z.infer<typeof DraftSceneSchema>;

export const FactCheckResultSchema = z.object({
  draftId: DraftId, verdict: z.enum(["pass", "needs_revision", "fail"]),
  claimChecks: z.array(z.object({ claim: z.string(), supported: z.boolean(), evidenceQuote: z.string(), sourceUrl: z.string(), severity: z.enum(["critical", "minor"]) })),
  unsupportedClaims: z.array(z.string()), revisionInstructions: z.array(z.string())
});
export type FactCheckResult = z.infer<typeof FactCheckResultSchema>;
