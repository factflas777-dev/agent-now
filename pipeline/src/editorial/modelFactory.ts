import { join } from "node:path";
import type { AppConfig } from "../config";
import type { ModelRunner } from "./engine";
import { FixtureModelRunner } from "./fixtureModel";
import { OpenCodeClient } from "./opencodeClient";

export interface ModelFactoryOptions { cfg: AppConfig; rootDir: string; workDir: string; day: string; env?: NodeJS.ProcessEnv; dryRun?: boolean; fixtureDir?: string; }

export function createModelRunner(opts: ModelFactoryOptions): ModelRunner {
  const env = opts.env ?? process.env;
  if (opts.dryRun ?? env.DRY_RUN === "1") return new FixtureModelRunner(opts.fixtureDir ?? join(opts.rootDir, "pipeline", "test", "fixtures", "day-001", "model"));
  return new OpenCodeClient({ cwd: opts.rootDir, rootDir: opts.rootDir, workDir: opts.workDir, day: opts.day, config: opts.cfg.models, env });
}
