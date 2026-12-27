import { resolve } from "node:path";
import { loadConfig } from "../config";
import { runRenderStage } from "../render/service";
import { istDay } from "../util/time";

export async function run(_args: string[], flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = process.cwd();
  const workDir = resolve(typeof flags["work-dir"] === "string" ? flags["work-dir"] : "work");
  const day = typeof flags.date === "string" ? flags.date : istDay(new Date());
  const results = await runRenderStage({ cfg: loadConfig(rootDir), rootDir, workDir, day, repoRoot: rootDir });
  console.log(JSON.stringify(results));
}
