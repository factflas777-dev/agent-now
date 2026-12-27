import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import type { ModelRunner } from "./engine";

export class FixtureModelRunner implements ModelRunner {
  private readonly counters = new Map<string, number>();
  constructor(private readonly dir: string) {}
  async run<T>(req: { stage: string; prompt: string; input: unknown; draftId?: string; schema: z.ZodType<T> }): Promise<{ data: T; tier: string; model: string }> {
    const input = (req.input ?? {}) as Record<string, unknown>;
    const draftId = req.draftId ?? (typeof input.draftId === "string" ? input.draftId : "plan");
    const key = `${req.stage}:${draftId}`;
    const index = (this.counters.get(key) ?? 0) + 1; this.counters.set(key, index);
    const files = [`${draftId}.${req.stage}.${index}.json`, `${draftId}.${req.stage}.json`, `${req.stage}.${index}.json`, `${req.stage}.json`].map((f) => join(this.dir, f));
    const file = files.find((f) => existsSync(f));
    if (!file) throw new Error(`No fixture response for stage=${req.stage} draft=${draftId} attempt=${index} in ${this.dir}`);
    return { data: req.schema.parse(JSON.parse(readFileSync(file, "utf8"))), tier: "fixture", model: "fixture" };
  }
}
