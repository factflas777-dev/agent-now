import { resolve } from "node:path";
import { loadConfig } from "../config";
import { runFactCheckStage } from "../editorial/engine";
import { createModelRunner } from "../editorial/modelFactory";
import { istDay } from "../util/time";

export async function run(_args: string[], flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = process.cwd();
  const cfg = loadConfig(rootDir);
  const workDir = resolve(typeof flags["work-dir"] === "string" ? flags["work-dir"] : "work");
  const day = typeof flags.date === "string" ? flags.date : istDay(new Date());
  const model = createModelRunner({ cfg, rootDir, workDir, day, env: process.env });
  const result = await runFactCheckStage({ cfg, model, rootDir, workDir, day });
  console.log(JSON.stringify(result));
}
