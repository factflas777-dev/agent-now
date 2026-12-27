import { resolve } from "node:path";
import { runAudioStage } from "../audio/service";
import { loadConfig } from "../config";
import { istDay } from "../util/time";

export async function run(_args: string[], flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = process.cwd();
  const workDir = resolve(typeof flags["work-dir"] === "string" ? flags["work-dir"] : "work");
  const day = typeof flags.date === "string" ? flags.date : istDay(new Date());
  const results = await runAudioStage({ cfg: loadConfig(rootDir), rootDir, workDir, day });
  console.log(JSON.stringify(results));
}
