import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyTransition, canTransition } from "../../src/state/transitions";
import { createDraft, listDrafts, readDraft } from "../../src/state/store";

const input = (over: Partial<Parameters<typeof createDraft>[1]> = {}) => ({
  day: "2026-12-27", slot: "auto" as const, format: "single_explainer" as const, title: "DeepSeek V4 is here",
  company: "deepseek", candidateIds: ["c1"], primarySourceUrl: "https://deepseek.com/v4", sourceUrls: ["https://deepseek.com/v4"],
  canonicalUrls: ["https://deepseek.com/v4"], entities: ["company:deepseek", "model:deepseek-v4"], autoEligible: true,
  autoBlockReasons: [], confidence: "high" as const, ...over
});

describe("draft state machine", () => {
  it("allows only documented transitions", () => {
    expect(canTransition("planned", "scripted")).toBe(true);
    expect(canTransition("planned", "staged")).toBe(false);
    expect(canTransition("staged", "scheduled")).toBe(true);
    expect(canTransition("staged", "awaiting_approval")).toBe(true);
    expect(canTransition("scheduled", "partially_published")).toBe(true);
    expect(canTransition("awaiting_approval", "awaiting_approval")).toBe(false);
    expect(canTransition("awaiting_approval", "revising")).toBe(true);
    expect(canTransition("revising", "verified")).toBe(true);
    expect(canTransition("approved", "published")).toBe(false);
    expect(canTransition("publishing", "partially_published")).toBe(true);
    expect(canTransition("partially_published", "publishing")).toBe(true);
    expect(canTransition("publish_failed", "publishing")).toBe(true);
    expect(canTransition("scheduled", "publish_failed")).toBe(true);
    expect(canTransition("scripted", "held_fact_check")).toBe(true);
    expect(canTransition("published", "publishing")).toBe(false);
    expect(canTransition("skipped", "publishing")).toBe(false);
    expect(canTransition("expired", "approved")).toBe(false);
    expect(canTransition("verified", "failed")).toBe(true);
  });

  it("applies transitions with history, preserves input and rejects invalid jumps", () => {
    const root = mkdtempSync(join(tmpdir(), "state-"));
    const draft = createDraft(root, input());
    const next = applyTransition(draft, { to: "scripted", actor: "editorial", note: "script written", at: new Date("2026-12-27T02:00:00Z") });
    expect(next.status).toBe("scripted");
    expect(next.updatedAt).toBe("2026-12-27T02:00:00.000Z");
    expect(next.history.at(-1)).toEqual({ at: "2026-12-27T02:00:00.000Z", actor: "editorial", from: "planned", to: "scripted", note: "script written" });
    expect(draft.status).toBe("planned");
    expect(() => applyTransition(draft, { to: "published", actor: "x", note: "skip stages" })).toThrow(/Invalid draft transition/);
  });

  it("creates sequential draft ids per day and slot and round-trips JSON", () => {
    const root = mkdtempSync(join(tmpdir(), "state-"));
    const a = createDraft(root, input({ slot: "auto" }));
    const b = createDraft(root, input({ slot: "approval", plannedSlot: "auto" }));
    const c = createDraft(root, input({ slot: "auto" }));
    expect([a.draftId, b.draftId, c.draftId]).toEqual(["2026-12-27-auto-001", "2026-12-27-approval-001", "2026-12-27-auto-002"]);
    expect(a.platforms).toEqual({
      instagram: { status: "not_attempted", postId: null, url: null, error: null, attempts: 0 },
      youtube: { status: "not_attempted", postId: null, url: null, error: null, attempts: 0 }
    });
    expect(readDraft(root, a.draftId)).toEqual(a);
    expect(listDrafts(root)).toHaveLength(3);
  });
});
