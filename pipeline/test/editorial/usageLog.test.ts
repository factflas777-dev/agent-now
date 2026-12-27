import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ModelBudgetExceededError, readUsage, UsageBudget, writeUsage } from "../../src/editorial/usageLog";

const cfg = { dailyLogicalCallCap: 2, dailyProviderAttemptCap: 2 };

it("enforces logical and provider caps and persists across instances", () => {
  const root = mkdtempSync(join(tmpdir(), "usage-"));
  const a = new UsageBudget(root, "2026-12-27", cfg, () => new Date("2026-12-27T01:00:00Z"));
  a.consumeLogical("plan");
  a.consumeLogical("script");
  expect(() => a.consumeLogical("factcheck")).toThrow(ModelBudgetExceededError);
  const b = new UsageBudget(root, "2026-12-27", cfg);
  expect(b.logicalCalls).toBe(2);
  expect(b.canStartLogical()).toBe(false);
  b.consumeProviderAttempt("script", "opencode", "m", false, "429");
  b.consumeProviderAttempt("script", "opencode", "m", false, "429");
  expect(b.canAttemptProvider()).toBe(false);
  expect(() => b.consumeProviderAttempt("script", "opencode", "m", true)).toThrow(ModelBudgetExceededError);
  expect(readUsage(root, "2026-12-27")).toMatchObject({ logicalCalls: 2, providerAttempts: 2 });
  writeUsage(root, { day: "2026-12-28", logicalCalls: 0, providerAttempts: 0, entries: [] });
  expect(readUsage(root, "2026-12-28").logicalCalls).toBe(0);
});
