// Minimal structural types for Workers KV so this folder compiles with the repo's root tsconfig (no Cloudflare ambient types).
export interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}
export interface WorkerEnv {
  APPROVAL_KV: KVNamespaceLike;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  TELEGRAM_ALLOWED_USER_ID: string;
  TELEGRAM_CHAT_ID: string;
  GITHUB_REPO: string;
  GITHUB_DISPATCH_TOKEN: string;
}
export interface WorkerDeps { fetchImpl?: typeof fetch; now?: () => number; }

export const DEDUPE_TTL_SEC = 600;
export const EDIT_REPLY_TTL_SEC = 86_400;
export const RATE_MINUTE_LIMIT = 20;
export const RATE_DAY_LIMIT = 200;
const MAX_EDIT_CHARS = 1000;

type CallbackAction = "approve" | "edit" | "regenerate" | "skip";
const CALLBACK_CODES: Record<string, CallbackAction> = { approve: "approve", edit: "edit", regen: "regenerate", skip: "skip" };
const ACTION_LABEL: Record<CallbackAction, string> = { approve: "Approve", edit: "Edit", regenerate: "Regenerate", skip: "Skip" };
const RATE_NOTICE = {
  minute: "⏳ Too many actions in the last minute — please wait a minute and try again.",
  day: "⏳ Daily action limit reached — try again tomorrow or use GitHub Actions workflow_dispatch."
} as const;
const DRAFT_ID_RE = /^\d{4}-\d{2}-\d{2}-(auto|approval)-\d{3}$/;

interface TgUser { id?: number; }
interface TgChat { id?: number; }
interface TgMessage {
  message_id?: number; from?: TgUser; chat?: TgChat; text?: string;
  reply_to_message?: { message_id?: number };
}
interface TgCallbackQuery { id?: string; from?: TgUser; message?: TgMessage; data?: string; }
interface TgUpdate { update_id?: number; message?: TgMessage; callback_query?: TgCallbackQuery; }
interface TgCallResult { ok: boolean; result?: { message_id?: number }; }

export function parseCallbackData(data: string): { action: CallbackAction; draftId: string } | null {
  const sep = data.indexOf(":");
  if (sep <= 0) return null;
  const action = CALLBACK_CODES[data.slice(0, sep)];
  const draftId = data.slice(sep + 1);
  if (!action || !DRAFT_ID_RE.test(draftId)) return null;
  return { action, draftId };
}

export function editReplyKey(promptMessageId: number): string {
  return `edit:reply:${promptMessageId}`;
}

async function callTelegram(fetchImpl: typeof fetch, env: WorkerEnv, method: string, payload: Record<string, unknown>): Promise<TgCallResult> {
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
    });
    if (!res.ok) return { ok: false };
    const json = (await res.json()) as { ok?: boolean; result?: { message_id?: number } };
    return { ok: json.ok === true, ...(json.result !== undefined ? { result: json.result } : {}) };
  } catch {
    return { ok: false };
  }
}

async function dispatchGithub(fetchImpl: typeof fetch, env: WorkerEnv, eventType: string, clientPayload: Record<string, unknown>): Promise<boolean> {
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${env.GITHUB_REPO}/dispatches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "ai-reels-telegram-bridge",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ event_type: eventType, client_payload: clientPayload })
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function takeRateToken(env: WorkerEnv, nowMs: number): Promise<{ ok: true } | { ok: false; scope: "minute" | "day" }> {
  const minuteKey = `rate:min:${Math.floor(nowMs / 60_000)}`;
  const dayKey = `rate:day:${new Date(nowMs).toISOString().slice(0, 10)}`;
  const [minRaw, dayRaw] = await Promise.all([env.APPROVAL_KV.get(minuteKey), env.APPROVAL_KV.get(dayKey)]);
  const minute = Number(minRaw ?? "0");
  const day = Number(dayRaw ?? "0");
  if (day >= RATE_DAY_LIMIT) return { ok: false, scope: "day" };
  if (minute >= RATE_MINUTE_LIMIT) return { ok: false, scope: "minute" };
  await Promise.all([
    env.APPROVAL_KV.put(minuteKey, String(minute + 1), { expirationTtl: 120 }),
    env.APPROVAL_KV.put(dayKey, String(day + 1), { expirationTtl: 172_800 })
  ]);
  return { ok: true };
}

function replyParameters(messageId: number | undefined): Record<string, unknown> {
  return messageId === undefined ? {} : { reply_parameters: { message_id: messageId, allow_sending_without_reply: true } };
}

export async function handleWebhook(request: Request, env: WorkerEnv, deps: WorkerDeps = {}): Promise<Response> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowMs = (deps.now ?? Date.now)();
  const ok = () => Response.json({ ok: true });

  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
  const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
  // Fail closed when the secret is not configured.
  if (!env.TELEGRAM_WEBHOOK_SECRET || secret !== env.TELEGRAM_WEBHOOK_SECRET) return new Response("forbidden", { status: 403 });

  let update: TgUpdate;
  try {
    update = (await request.json()) as TgUpdate;
  } catch {
    return new Response("bad request", { status: 400 });
  }
  if (typeof update.update_id !== "number") return new Response("bad request", { status: 400 });

  const dedupeKey = `upd:${update.update_id}`;
  if ((await env.APPROVAL_KV.get(dedupeKey)) !== null) return Response.json({ ok: true, duplicate: true });
  await env.APPROVAL_KV.put(dedupeKey, "1", { expirationTtl: DEDUPE_TTL_SEC });

  const allowedUser = env.TELEGRAM_ALLOWED_USER_ID;
  const allowedChat = env.TELEGRAM_CHAT_ID;

  if (update.callback_query) {
    const cb = update.callback_query;
    // Drop every other user or chat silently: no Telegram call, no GitHub dispatch, no rate token.
    if (String(cb.from?.id ?? "") !== allowedUser || String(cb.message?.chat?.id ?? "") !== allowedChat) return ok();
    const rate = await takeRateToken(env, nowMs);
    if (!rate.ok) {
      await callTelegram(fetchImpl, env, "answerCallbackQuery", { callback_query_id: cb.id ?? "", text: RATE_NOTICE[rate.scope], show_alert: true });
      return ok();
    }
    const parsed = cb.data ? parseCallbackData(cb.data) : null;
    if (!parsed) {
      await callTelegram(fetchImpl, env, "answerCallbackQuery", { callback_query_id: cb.id ?? "", text: "Unknown action." });
      return ok();
    }
    const userId = cb.from!.id!;

    if (parsed.action === "edit") {
      const sent = await callTelegram(fetchImpl, env, "sendMessage", {
        chat_id: allowedChat,
        text: `✏️ Reply with the changes you want for ${parsed.draftId} (up to 1,000 characters).`,
        reply_markup: { force_reply: true, selective: true },
        ...replyParameters(cb.message?.message_id)
      });
      const promptId = sent.ok ? sent.result?.message_id : undefined;
      if (promptId !== undefined) {
        await env.APPROVAL_KV.put(editReplyKey(promptId), parsed.draftId, { expirationTtl: EDIT_REPLY_TTL_SEC });
        await callTelegram(fetchImpl, env, "answerCallbackQuery", { callback_query_id: cb.id ?? "", text: "Reply to the prompt with your changes." });
      } else {
        await callTelegram(fetchImpl, env, "answerCallbackQuery", { callback_query_id: cb.id ?? "", text: "⚠️ Could not send the edit prompt — please try again.", show_alert: true });
      }
      return ok();
    }

    const dispatched = await dispatchGithub(fetchImpl, env, `telegram_${parsed.action}`, { draftId: parsed.draftId, userId, action: parsed.action });
    if (!dispatched) {
      await callTelegram(fetchImpl, env, "answerCallbackQuery", { callback_query_id: cb.id ?? "", text: "⚠️ Could not queue this action — please try again or use GitHub Actions.", show_alert: true });
      return ok();
    }
    await callTelegram(fetchImpl, env, "answerCallbackQuery", { callback_query_id: cb.id ?? "", text: "Queued." });
    if (cb.message?.message_id !== undefined) {
      await callTelegram(fetchImpl, env, "editMessageText", {
        chat_id: allowedChat, message_id: cb.message.message_id,
        text: `⏳ ${ACTION_LABEL[parsed.action]} queued — GitHub Actions is working on it.`,
        reply_markup: { inline_keyboard: [] }
      });
    }
    return ok();
  }

  if (update.message) {
    const message = update.message;
    if (String(message.from?.id ?? "") !== allowedUser || String(message.chat?.id ?? "") !== allowedChat) return ok();
    const rate = await takeRateToken(env, nowMs);
    if (!rate.ok) {
      await callTelegram(fetchImpl, env, "sendMessage", { chat_id: allowedChat, text: RATE_NOTICE[rate.scope], ...replyParameters(message.message_id) });
      return ok();
    }
    const replyTo = message.reply_to_message?.message_id;
    if (replyTo === undefined) return ok();
    const key = editReplyKey(replyTo);
    const draftId = await env.APPROVAL_KV.get(key);
    if (!draftId || !DRAFT_ID_RE.test(draftId)) return ok();

    const text = (message.text ?? "").trim();
    if (!text) {
      await callTelegram(fetchImpl, env, "sendMessage", {
        chat_id: allowedChat, text: `Please reply with text instructions for ${draftId} (up to 1,000 characters).`, ...replyParameters(message.message_id)
      });
      return ok();
    }
    if (text.length > MAX_EDIT_CHARS) {
      // Keep the mapping so the owner can reply again with a shorter note.
      await callTelegram(fetchImpl, env, "sendMessage", {
        chat_id: allowedChat, text: `That edit note is too long (${text.length}/${MAX_EDIT_CHARS} characters). Please reply again with a shorter version for ${draftId}.`, ...replyParameters(message.message_id)
      });
      return ok();
    }
    const dispatched = await dispatchGithub(fetchImpl, env, "telegram_edit", { draftId, instructions: text, userId: message.from!.id!, action: "edit" });
    if (!dispatched) {
      // Keep the mapping on failure so the owner can simply reply again.
      await callTelegram(fetchImpl, env, "sendMessage", {
        chat_id: allowedChat, text: `⚠️ Could not queue the edit for ${draftId} — please reply again.`, ...replyParameters(message.message_id)
      });
      return ok();
    }
    await env.APPROVAL_KV.delete(key);
    await callTelegram(fetchImpl, env, "sendMessage", {
      chat_id: allowedChat, text: `✅ Edit queued for ${draftId} — GitHub Actions is working on it.`, ...replyParameters(message.message_id)
    });
    return ok();
  }

  return ok();
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleWebhook(request, env);
  }
};
