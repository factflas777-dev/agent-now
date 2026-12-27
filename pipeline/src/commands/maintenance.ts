import { loadConfig } from "../config";
import { runMaintenance } from "../publish/maintenance";
import { createTelegramClient } from "../publish/telegram";

export async function run(_args: string[], flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = process.cwd();
  const env = process.env;
  const chatId = env.TELEGRAM_CHAT_ID ?? "";
  const notifyOwner = env.TELEGRAM_BOT_TOKEN && chatId
    ? async (text: string) => { await createTelegramClient(env).sendMessage({ chatId, text }); }
    : undefined;
  const result = await runMaintenance({
    cfg: loadConfig(rootDir), rootDir, env, remind: flags.remind === true || flags.remind === "true",
    ...(notifyOwner ? { notifyOwner } : {})
  });
  console.log(JSON.stringify(result));
  const failed = [...result.reconcile.alertsFailed, ...result.remindersFailed];
  if (failed.length > 0) throw new Error(`Telegram delivery failed for: ${failed.join(", ")}`);
}
