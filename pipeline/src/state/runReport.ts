import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJsonAtomic } from "../util/files";

export interface CommandRunEntry {
  command: string; args: Record<string, string | boolean>; startedAt: string; finishedAt: string; durationMs: number; ok: boolean; error: string | null;
}
export interface RunReport { runId: string; day: string; mode: "live"; updatedAt: string; commands: CommandRunEntry[]; }

export function runReportPath(rootDir: string, day: string): string { return join(rootDir, "state", "runs", `${day}.json`); }
const ALLOWED_ARG_KEYS = new Set(["date", "draft-id", "action", "mode", "scope", "force"]);
export function sanitizeArgs(flags: Record<string, string | boolean>): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const [key, value] of Object.entries(flags)) {
    if (!ALLOWED_ARG_KEYS.has(key)) continue;
    if (typeof value === "boolean" || value.length <= 120) out[key] = value;
  }
  return out;
}
export function recordCommandRun(rootDir: string, day: string, entry: CommandRunEntry): RunReport {
  const path = runReportPath(rootDir, day);
  const prev: RunReport = existsSync(path) ? readJson<RunReport>(path) : { runId: day, day, mode: "live", updatedAt: entry.finishedAt, commands: [] };
  const next: RunReport = { ...prev, updatedAt: entry.finishedAt, commands: [...prev.commands, entry].slice(-60) };
  writeJsonAtomic(path, next);
  return next;
}
