import { resolve } from "node:path";
import { loadConfig } from "../config";
import { runStage } from "../publish/stage";
import { istDay } from "../util/time";

export async function run(_args: string[], flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = process.cwd();
  const cfg = loadConfig(rootDir);
  const workDir = resolve(typeof flags["work-dir"] === "string" ? flags["work-dir"] : "work");
  const day = typeof flags.date === "string" ? flags.date : istDay(new Date());
  const draftId = typeof flags["draft-id"] === "string" ? flags["draft-id"] : undefined;
  const results = await runStage({ cfg, rootDir, workDir, day, ...(draftId ? { draftId } : {}) });
  console.log(JSON.stringify(results));
  // Partial failures stay visible in stdout; the workflow continues to notify so alerts still go out.
  if (results.some((r) => !r.ok)) throw new Error(`stage failed for: ${results.filter((r) => !r.ok).map((r) => r.draftId).join(", ")}`);
}
