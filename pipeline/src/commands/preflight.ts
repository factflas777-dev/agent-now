import { loadConfig } from "../config";
import { runPreflight } from "../publish/preflight";

export async function run(_args: string[], _flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = process.cwd();
  const result = await runPreflight({ cfg: loadConfig(rootDir), rootDir, env: process.env, now: new Date() });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) {
    const failed = result.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`);
    throw new Error(`Preflight failed: ${failed.join("; ")}`);
  }
}
