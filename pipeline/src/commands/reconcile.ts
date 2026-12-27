import { loadConfig } from "../config";
import { runReconcile } from "../publish/reconcile";
import { createTelegramClient } from "../publish/telegram";

export async function run(_args: string[], _flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = process.cwd();
  const env = process.env;
  const chatId = env.TELEGRAM_CHAT_ID ?? "";
  const notifyOwner = env.TELEGRAM_BOT_TOKEN && chatId
    ? async (text: string) => { await createTelegramClient(env).sendMessage({ chatId, text }); }
    : undefined;
  const result = await runReconcile({ cfg: loadConfig(rootDir), rootDir, env, ...(notifyOwner ? { notifyOwner } : {}) });
  console.log(JSON.stringify(result));
  if (result.alertsFailed.length > 0) throw new Error(`Telegram alerts failed for: ${result.alertsFailed.join(", ")}`);
}
