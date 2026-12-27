import { resolve } from "node:path";
import { loadConfig } from "../config";
import { applyApprovalAction, type ApprovalAction, type ApprovalArgs } from "../publish/approval";
import { createTelegramClient } from "../publish/telegram";

const ACTIONS: readonly ApprovalAction[] = ["approve", "edit", "regenerate", "skip", "retry_platform"];

export async function run(_args: string[], flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = process.cwd();
  const cfg = loadConfig(rootDir);
  const workDir = resolve(typeof flags["work-dir"] === "string" ? flags["work-dir"] : "work");
  const draftId = typeof flags["draft-id"] === "string" ? flags["draft-id"] : "";
  const action = typeof flags.action === "string" ? flags.action : "";
  if (!draftId || !(ACTIONS as readonly string[]).includes(action)) {
    throw new Error(`Usage: pipeline publish --draft-id <draftId> --action <${ACTIONS.join("|")}> [--instructions "changes to apply"]`);
  }
  const env = process.env;
  const chatId = env.TELEGRAM_CHAT_ID ?? "";
  const notifyOwner = env.TELEGRAM_BOT_TOKEN && chatId
    ? async (text: string) => { await createTelegramClient(env).sendMessage({ chatId, text }); }
    : undefined;
  const input: ApprovalArgs = {
    cfg, rootDir, workDir, draftId, action: action as ApprovalAction, env,
    ...(typeof flags.instructions === "string" ? { instructions: flags.instructions } : {}),
    ...(notifyOwner ? { notifyOwner } : {})
  };
  const result = await applyApprovalAction(input);
  console.log(JSON.stringify(result));
  if (!result.ok && !result.rejected) throw new Error(result.message);
}
