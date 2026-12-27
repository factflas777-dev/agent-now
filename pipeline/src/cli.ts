import { pathToFileURL } from "node:url";
import { recordCommandRun, sanitizeArgs } from "./state/runReport";
import { parseArgs } from "./util/args";
import { istDay } from "./util/time";

export const COMMANDS = ["reconcile", "collect", "editorial", "factcheck", "assets", "audio", "render", "qa", "stage", "publish", "maintenance", "preflight", "setup", "notify", "daily"] as const;
// Local-only commands: dry-run/setup helpers never write live run diagnostics into the repo state.
const LOCAL_ONLY = new Set(["preflight", "setup", "daily"]);

export async function runCli(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || !(COMMANDS as readonly string[]).includes(command)) {
    console.error(`Usage: pipeline <${COMMANDS.join("|")}> [options]`);
    return 2;
  }
  const parsed = parseArgs(rest);
  const started = new Date();
  const track = !LOCAL_ONLY.has(command);
  const day = typeof parsed.flags.date === "string" ? parsed.flags.date : istDay(started);
  const mod = (await import(`./commands/${command}.ts`)) as { run: (args: string[], flags: Record<string, string | boolean>) => Promise<void> };
  try {
    await mod.run(parsed.positionals, parsed.flags);
  } catch (err) {
    if (track) {
      const finished = new Date();
      recordCommandRun(process.cwd(), day, { command, args: sanitizeArgs(parsed.flags), startedAt: started.toISOString(), finishedAt: finished.toISOString(), durationMs: finished.getTime() - started.getTime(), ok: false, error: (err instanceof Error ? err.message : String(err)).slice(0, 300) });
    }
    throw err;
  }
  if (track) {
    const finished = new Date();
    recordCommandRun(process.cwd(), day, { command, args: sanitizeArgs(parsed.flags), startedAt: started.toISOString(), finishedAt: finished.toISOString(), durationMs: finished.getTime() - started.getTime(), ok: true, error: null });
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2)).then((code) => process.exit(code)).catch((err) => { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); });
}
