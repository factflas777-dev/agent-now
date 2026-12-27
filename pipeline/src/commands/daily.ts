import { resolve } from "node:path";
import { FIXTURE_DAY, runDryDay } from "../daily";

export async function run(_args: string[], flags: Record<string, string | boolean>): Promise<void> {
  const dryRun = flags["dry-run"] === true || flags["dry-run"] === "true" || process.env.DRY_RUN === "1";
  if (!dryRun) throw new Error("daily runs offline only in dry-run mode here (--dry-run or DRY_RUN=1). Live runs execute each stage as a separate step in .github/workflows/daily.yml so secrets stay isolated.");
  const workRoot = resolve(typeof flags["work-dir"] === "string" ? flags["work-dir"] : "work");
  const day = typeof flags.date === "string" ? flags.date : FIXTURE_DAY;
  const summary = await runDryDay({ repoRoot: process.cwd(), workRoot, day });
  console.log(JSON.stringify({
    summaryPath: summary.summaryPath, runReportPath: summary.runReportPath, dataQuality: summary.dataQuality,
    drafts: summary.drafts.map((d) => ({ draftId: d.draftId, slot: d.slot, format: d.format, status: d.status, durationSec: d.durationSec, qaPassed: d.qaPassed, finalPath: d.finalPath }))
  }, null, 2));
  const failedQa = summary.drafts.filter((d) => d.qaPassed !== true);
  if (summary.errors.length > 0 || summary.drafts.length === 0 || failedQa.length > 0) {
    throw new Error(`dry run failed: ${summary.errors.length} stage error(s), ${summary.drafts.length} draft(s), ${failedQa.length} without passing QA`);
  }
}
