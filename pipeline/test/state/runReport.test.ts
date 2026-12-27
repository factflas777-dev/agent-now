import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readJson } from "../../src/util/files";
import { recordCommandRun, runReportPath, sanitizeArgs } from "../../src/state/runReport";

it("records redacted command runs per IST day", () => {
  const root = mkdtempSync(join(tmpdir(), "runs-"));
  expect(sanitizeArgs({ date: "2026-12-27", "draft-id": "d1", instructions: "secret edit text", "api-key": "nope", force: true })).toEqual({ date: "2026-12-27", "draft-id": "d1", force: true });
  recordCommandRun(root, "2026-12-27", { command: "collect", args: { date: "2026-12-27" }, startedAt: "2026-12-27T01:00:00.000Z", finishedAt: "2026-12-27T01:00:05.000Z", durationMs: 5000, ok: true, error: null });
  recordCommandRun(root, "2026-12-27", { command: "stage", args: {}, startedAt: "2026-12-27T01:01:00.000Z", finishedAt: "2026-12-27T01:01:02.000Z", durationMs: 2000, ok: false, error: "boom" });
  const report = readJson<{ runId: string; mode: string; commands: Array<{ command: string; ok: boolean }> }>(runReportPath(root, "2026-12-27"));
  expect(report.runId).toBe("2026-12-27");
  expect(report.mode).toBe("live");
  expect(report.commands.map((c) => [c.command, c.ok])).toEqual([["collect", true], ["stage", false]]);
});
