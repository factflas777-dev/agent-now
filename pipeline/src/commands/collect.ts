import { resolve } from "node:path";
import { loadSources } from "../sources/registry";
import { collectAll } from "../sources/collect";
import { defaultAdapterContext } from "../sources/adapters";

export async function run(_args: string[], flags: Record<string, string | boolean>): Promise<void> {
  const workDir = resolve(typeof flags["work-dir"] === "string" ? flags["work-dir"] : "work");
  const result = await collectAll({ sources: loadSources(process.cwd()), workDir, ctx: defaultAdapterContext });
  console.log(JSON.stringify({ candidates: result.candidates.length, clusters: result.clusters.length, sources: result.sourceRuns.length }));
}
