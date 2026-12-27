import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readJson, writeJsonAtomic } from "../util/files";

export class ModelBudgetExceededError extends Error {
  constructor(public readonly limit: "logical_calls" | "provider_attempts") { super(`Daily model budget exceeded: ${limit}`); }
}
export const UsageEntrySchema = z.object({
  at: z.string(), stage: z.string(), draftId: z.string().nullable(), tier: z.string().nullable(), model: z.string().nullable(),
  kind: z.enum(["logical", "attempt"]), ok: z.boolean().nullable(), error: z.string().optional()
});
export const UsageLedgerSchema = z.object({ day: z.string(), logicalCalls: z.number().int().min(0), providerAttempts: z.number().int().min(0), entries: z.array(UsageEntrySchema) });
export type UsageLedger = z.infer<typeof UsageLedgerSchema>;

export function usagePath(rootDir: string, day: string): string { return join(rootDir, "state", "usage", `${day}.json`); }
export function readUsage(rootDir: string, day: string): UsageLedger {
  const path = usagePath(rootDir, day);
  return existsSync(path) ? UsageLedgerSchema.parse(readJson(path)) : { day, logicalCalls: 0, providerAttempts: 0, entries: [] };
}
export function writeUsage(rootDir: string, ledger: UsageLedger): void { writeJsonAtomic(usagePath(rootDir, ledger.day), ledger); }

export class UsageBudget {
  private ledger: UsageLedger;
  constructor(private readonly rootDir: string, day: string, private readonly cfg: { dailyLogicalCallCap: number; dailyProviderAttemptCap: number }, private readonly now: () => Date = () => new Date()) {
    this.ledger = readUsage(rootDir, day);
  }
  get logicalCalls(): number { return this.ledger.logicalCalls; }
  get providerAttempts(): number { return this.ledger.providerAttempts; }
  canStartLogical(): boolean { return this.ledger.logicalCalls < this.cfg.dailyLogicalCallCap; }
  canAttemptProvider(): boolean { return this.ledger.providerAttempts < this.cfg.dailyProviderAttemptCap; }
  consumeLogical(stage: string, draftId?: string): void {
    if (!this.canStartLogical()) throw new ModelBudgetExceededError("logical_calls");
    this.ledger.logicalCalls += 1;
    this.ledger.entries.push({ at: this.now().toISOString(), stage, draftId: draftId ?? null, tier: null, model: null, kind: "logical", ok: null });
    writeUsage(this.rootDir, this.ledger);
  }
  consumeProviderAttempt(stage: string, tier: string, model: string, ok: boolean, error?: string): void {
    if (!this.canAttemptProvider()) throw new ModelBudgetExceededError("provider_attempts");
    this.ledger.providerAttempts += 1;
    this.ledger.entries.push({ at: this.now().toISOString(), stage, draftId: null, tier, model, kind: "attempt", ok, ...(error ? { error: error.slice(0, 300) } : {}) });
    writeUsage(this.rootDir, this.ledger);
  }
}
