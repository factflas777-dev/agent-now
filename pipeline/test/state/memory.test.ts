import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { StoryMemory } from "../../src/state/memory";
import { applyTransition } from "../../src/state/transitions";
import type { DraftRecord, DraftStatus } from "../../src/state/schemas";
import { createDraft, listDrafts, writeDraft } from "../../src/state/store";

function walk(draft: DraftRecord, path: DraftStatus[]): DraftRecord {
  return path.reduce((d, to) => applyTransition(d, { to, actor: "test", note: "test", at: new Date("2026-12-27T00:00:00Z") }), draft);
}

it("derives dedupe and company-repeat signals from draft files, ignoring cancelled drafts", () => {
  const root = mkdtempSync(join(tmpdir(), "memory-"));
  const base = { slot: "auto" as const, format: "roundup" as const, candidateIds: ["c"], sourceUrls: ["https://example.com/a"], autoEligible: false, autoBlockReasons: [], confidence: "medium" as const };
  createDraft(root, { ...base, day: "2026-12-10", title: "DeepSeek V4 released", company: "deepseek", primarySourceUrl: "https://deepseek.com/v4", canonicalUrls: ["https://deepseek.com/v4"], entities: ["company:deepseek", "model:deepseek-v4"] });
  const skipped = createDraft(root, { ...base, day: "2026-12-26", slot: "approval", title: "OpenAI GPT-9 preview", company: "openai", primarySourceUrl: "https://openai.com/gpt9", canonicalUrls: ["https://openai.com/gpt9"], entities: ["company:openai", "model:gpt-9"] });
  writeDraft(root, walk(skipped, ["scripted", "verified", "rendered", "staged", "awaiting_approval", "skipped"]));
  createDraft(root, { ...base, day: "2026-12-26", title: "Qwen 4 open weights", company: "qwen", primarySourceUrl: "https://qwen.ai/4", canonicalUrls: ["https://qwen.ai/4"], entities: ["company:qwen", "model:qwen4"] });

  const memory = new StoryMemory("2026-12-27", listDrafts(root));
  expect(memory.findDuplicate({ canonicalUrl: "https://deepseek.com/v4" })?.day).toBe("2026-12-10");
  expect(memory.findDuplicate({ entities: ["model:gpt-9"] })).toBeNull();
  expect(memory.findDuplicate({ entities: ["company:deepseek", "model:deepseek-v4"] })?.day).toBe("2026-12-10");
  expect(memory.findDuplicate({ title: "DeepSeek V4 released" })?.day).toBe("2026-12-10");
  expect(memory.findDuplicate({ entities: ["model:deepseek-v4"] }, 7)).toBeNull();
  expect(memory.yesterdayAutoCompany()).toBe("qwen");
  expect([...memory.companiesUsedWithin(7)]).toEqual(["qwen"]);
  expect(memory.recent(30).map((e) => e.day).sort()).toEqual(["2026-12-10", "2026-12-26"]);
});
