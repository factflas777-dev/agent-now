import { resolve } from "node:path";
import { loadConfig } from "../config";
import { runNotify } from "../publish/notify";
import { istDay } from "../util/time";

export async function run(_args: string[], flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = process.cwd();
  const workDir = resolve(typeof flags["work-dir"] === "string" ? flags["work-dir"] : "work");
  const day = typeof flags.date === "string" ? flags.date : istDay(new Date());
  const result = await runNotify({ cfg: loadConfig(rootDir), rootDir, workDir, day });
  console.log(JSON.stringify(result));
  if (result.previewsFailed.length > 0 || result.alertsFailed.length > 0) {
    throw new Error(`Telegram delivery failed for: ${[...result.previewsFailed, ...result.alertsFailed].join(", ")}`);
  }
}
