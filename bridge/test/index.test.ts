import { describe, expect, it } from "vitest";
import {
  DEDUPE_TTL_SEC, EDIT_REPLY_TTL_SEC, RATE_DAY_LIMIT, RATE_MINUTE_LIMIT,
  handleWebhook, type KVNamespaceLike, type WorkerEnv
} from "../src/index";

const SECRET = "s3cret-token";
const NOW_MS = Date.parse("2026-12-27T05:00:30.000Z");
const DRAFT = "2026-12-27-approval-001";
const MIN_KEY = `rate:min:${Math.floor(NOW_MS / 60_000)}`;
const DAY_KEY = "rate:day:2026-12-27";

class FakeKv implements KVNamespaceLike {
  store = new Map<string, string>();
  puts: Array<{ key: string; value: string; ttl?: number }> = [];
  async get(key: string): Promise<string | null> { return this.store.get(key) ?? null; }
  async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
    this.store.set(key, value);
    this.puts.push({ key, value, ttl: options?.expirationTtl });
  }
  async delete(key: string): Promise<void> { this.store.delete(key); }
}

type TgCall = { method: string; body: Record<string, unknown> };
type DispatchCall = { eventType: string; payload: Record<string, unknown>; auth: string | null };

function harness(opts: { dispatchStatus?: number; tgFailSend?: boolean } = {}) {
  const kv = new FakeKv();
  const tgCalls: TgCall[] = [];
  const dispatches: DispatchCall[] = [];
  let nextId = 900;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (url.startsWith("https://api.telegram.org/bot123:test/")) {
      const method = url.slice(url.lastIndexOf("/") + 1);
      tgCalls.push({ method, body });
      if (method === "sendMessage" && opts.tgFailSend) {
        return new Response(JSON.stringify({ ok: false, description: "blocked" }), { status: 400, headers: { "Content-Type": "application/json" } });
      }
      const result = method === "sendMessage" || method === "editMessageText" ? { message_id: ++nextId, text: body.text } : true;
      return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url === "https://api.github.com/repos/owner/repo/dispatches") {
      dispatches.push({ eventType: body.event_type as string, payload: body.client_payload as Record<string, unknown>, auth: headers.get("Authorization") });
      const status = opts.dispatchStatus ?? 204;
      return status === 204 ? new Response(null, { status: 204 }) : new Response("dispatch failed", { status });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
  const env: WorkerEnv = {
    APPROVAL_KV: kv, TELEGRAM_BOT_TOKEN: "123:test", TELEGRAM_WEBHOOK_SECRET: SECRET,
    TELEGRAM_ALLOWED_USER_ID: "42", TELEGRAM_CHAT_ID: "-100123",
    GITHUB_REPO: "owner/repo", GITHUB_DISPATCH_TOKEN: "ghp_test"
  };
  const send = (update: unknown, init: { secret?: string | null; method?: string; rawBody?: string } = {}) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (init.secret !== null) headers["X-Telegram-Bot-Api-Secret-Token"] = init.secret ?? SECRET;
    const method = init.method ?? "POST";
    const requestInit: RequestInit = { method, headers };
    if (method !== "GET" && method !== "HEAD") requestInit.body = init.rawBody ?? JSON.stringify(update);
    return handleWebhook(new Request("https://bridge.example/telegram/webhook", requestInit), env, { fetchImpl, now: () => NOW_MS });
  };
  return { kv, tgCalls, dispatches, env, send };
}

const callbackUpdate = (updateId: number, data: string, overrides: { userId?: number; chatId?: number; messageId?: number } = {}) => ({
  update_id: updateId,
  callback_query: {
    id: `cbq-${updateId}`, from: { id: overrides.userId ?? 42 }, data,
    message: { message_id: overrides.messageId ?? 500, chat: { id: overrides.chatId ?? -100123 } }
  }
});
const messageUpdate = (updateId: number, text: string, replyTo?: number, overrides: { userId?: number; chatId?: number } = {}) => ({
  update_id: updateId,
  message: {
    message_id: 600 + updateId, from: { id: overrides.userId ?? 42 }, chat: { id: overrides.chatId ?? -100123 }, text,
    ...(replyTo !== undefined ? { reply_to_message: { message_id: replyTo } } : {})
  }
});

describe("handleWebhook — request validation and dedupe", () => {
  it("rejects non-POST methods, bad or missing secrets and malformed JSON without side effects", async () => {
    const h = harness();
    expect((await h.send({}, { method: "GET" })).status).toBe(405);
    expect((await h.send({ update_id: 1 }, { secret: "wrong" })).status).toBe(403);
    expect((await h.send({ update_id: 1 }, { secret: null })).status).toBe(403);
    expect((await h.send({}, { rawBody: "{not json" })).status).toBe(400);
    expect(h.tgCalls).toEqual([]);
    expect(h.dispatches).toEqual([]);
    expect([...h.kv.store.keys()]).toEqual([]);
  });

  it("dedupes a repeated update_id so the action is dispatched once", async () => {
    const h = harness();
    const update = callbackUpdate(1004, `approve:${DRAFT}`);
    await h.send(update);
    const callsBefore = h.tgCalls.length;
    const second = await h.send(update);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ ok: true, duplicate: true });
    expect(h.dispatches).toHaveLength(1);
    expect(h.tgCalls).toHaveLength(callsBefore);
    expect(h.kv.puts.find((p) => p.key === "upd:1004")?.ttl).toBe(DEDUPE_TTL_SEC);
  });

  it("silently drops updates from other users or chats", async () => {
    const h = harness();
    const r1 = await h.send(callbackUpdate(1005, `approve:${DRAFT}`, { userId: 7 }));
    const r2 = await h.send(callbackUpdate(1006, `approve:${DRAFT}`, { chatId: -999 }));
    const r3 = await h.send(messageUpdate(1007, "hello", 123, { userId: 7 }));
    expect([r1.status, r2.status, r3.status]).toEqual([200, 200, 200]);
    expect(h.dispatches).toEqual([]);
    expect(h.tgCalls).toEqual([]);
    expect(h.kv.store.has(MIN_KEY)).toBe(false);
  });
});

describe("handleWebhook — callbacks", () => {
  it("answers an approve callback, dispatches telegram_approve and edits the message to queued", async () => {
    const h = harness();
    const res = await h.send(callbackUpdate(1001, `approve:${DRAFT}`));
    expect(res.status).toBe(200);
    expect(h.dispatches).toEqual([{ eventType: "telegram_approve", payload: { draftId: DRAFT, userId: 42, action: "approve" }, auth: "Bearer ghp_test" }]);
    expect(h.tgCalls.map((c) => c.method).sort()).toEqual(["answerCallbackQuery", "editMessageText"]);
    const edit = h.tgCalls.find((c) => c.method === "editMessageText")!;
    expect(edit.body.text).toBe("⏳ Approve queued — GitHub Actions is working on it.");
    expect(edit.body.chat_id).toBe("-100123");
    expect(edit.body.message_id).toBe(500);
    expect(edit.body.reply_markup).toEqual({ inline_keyboard: [] });
    const answer = h.tgCalls.find((c) => c.method === "answerCallbackQuery")!;
    expect(answer.body.callback_query_id).toBe("cbq-1001");
    expect(h.kv.store.get(MIN_KEY)).toBe("1");
    expect(h.kv.store.get(DAY_KEY)).toBe("1");
  });

  it("maps regen to telegram_regenerate and skip to telegram_skip", async () => {
    const h = harness();
    await h.send(callbackUpdate(1002, `regen:${DRAFT}`));
    await h.send(callbackUpdate(1003, `skip:${DRAFT}`));
    expect(h.dispatches.map((d) => [d.eventType, d.payload.action])).toEqual([["telegram_regenerate", "regenerate"], ["telegram_skip", "skip"]]);
    const edits = h.tgCalls.filter((c) => c.method === "editMessageText").map((c) => c.body.text);
    expect(edits).toEqual([
      "⏳ Regenerate queued — GitHub Actions is working on it.",
      "⏳ Skip queued — GitHub Actions is working on it."
    ]);
  });

  it("answers with a failure notice and does not mark the message queued when GitHub dispatch fails", async () => {
    const h = harness({ dispatchStatus: 500 });
    const res = await h.send(callbackUpdate(1017, `approve:${DRAFT}`));
    expect(res.status).toBe(200);
    expect(h.dispatches).toHaveLength(1);
    const answer = h.tgCalls.find((c) => c.method === "answerCallbackQuery")!;
    expect(answer.body.text).toContain("Could not queue");
    expect(h.tgCalls.some((c) => c.method === "editMessageText")).toBe(false);
  });

  it("answers invalid callback data without dispatching", async () => {
    const h = harness();
    await h.send(callbackUpdate(1019, "approve:not-a-draft"));
    await h.send(callbackUpdate(1020, "bogus:2026-12-27-approval-001"));
    expect(h.dispatches).toEqual([]);
    expect(h.tgCalls.filter((c) => c.method === "answerCallbackQuery").map((c) => c.body.text)).toEqual(["Unknown action.", "Unknown action."]);
  });
});

describe("handleWebhook — edit flow", () => {
  it("edit callback sends a force-reply prompt and stores the reply mapping; the owner's reply dispatches telegram_edit once", async () => {
    const h = harness();
    const res = await h.send(callbackUpdate(1008, `edit:${DRAFT}`));
    expect(res.status).toBe(200);
    expect(h.dispatches).toEqual([]);
    const prompt = h.tgCalls.find((c) => c.method === "sendMessage")!;
    expect(prompt.body.text).toContain(`Reply with the changes you want for ${DRAFT}`);
    expect(prompt.body.reply_markup).toEqual({ force_reply: true, selective: true });
    const promptId = 901;
    expect(h.kv.store.get(`edit:reply:${promptId}`)).toBe(DRAFT);
    expect(h.kv.puts.find((p) => p.key === `edit:reply:${promptId}`)?.ttl).toBe(EDIT_REPLY_TTL_SEC);
    expect(h.tgCalls.some((c) => c.method === "answerCallbackQuery")).toBe(true);

    await h.send(messageUpdate(1009, "  Make the hook punchier  ", promptId));
    expect(h.dispatches).toEqual([{
      eventType: "telegram_edit", auth: "Bearer ghp_test",
      payload: { draftId: DRAFT, instructions: "Make the hook punchier", userId: 42, action: "edit" }
    }]);
    expect(h.kv.store.has(`edit:reply:${promptId}`)).toBe(false);
    const ack = h.tgCalls.filter((c) => c.method === "sendMessage").at(-1)!;
    expect(ack.body.text).toContain(`Edit queued for ${DRAFT}`);

    await h.send(messageUpdate(1010, "second reply is ignored", promptId));
    expect(h.dispatches).toHaveLength(1);
  });

  it("rejects an overlong edit reply, keeps the mapping, and accepts a shorter retry", async () => {
    const h = harness();
    await h.kv.put("edit:reply:777", DRAFT);
    await h.send(messageUpdate(1011, "x".repeat(1001), 777));
    expect(h.dispatches).toEqual([]);
    expect(h.kv.store.get("edit:reply:777")).toBe(DRAFT);
    const notice = h.tgCalls.at(-1)!;
    expect(notice.method).toBe("sendMessage");
    expect(notice.body.text).toContain("too long");
    expect(notice.body.text).toContain("1001/1000");
    await h.send(messageUpdate(1012, "Shorter hook please", 777));
    expect(h.dispatches).toHaveLength(1);
    expect(h.kv.store.has("edit:reply:777")).toBe(false);
  });

  it("keeps the edit mapping when the edit dispatch fails so the owner can reply again", async () => {
    const h = harness({ dispatchStatus: 500 });
    await h.kv.put("edit:reply:888", DRAFT);
    await h.send(messageUpdate(1018, "Tighten the hook", 888));
    expect(h.dispatches).toHaveLength(1);
    expect(h.kv.store.get("edit:reply:888")).toBe(DRAFT);
    expect(h.tgCalls.at(-1)?.body.text).toContain("Could not queue the edit");
  });

  it("answers with a failure notice and stores no mapping when the force-reply prompt cannot be sent", async () => {
    const h = harness({ tgFailSend: true });
    await h.send(callbackUpdate(1021, `edit:${DRAFT}`));
    expect(h.dispatches).toEqual([]);
    expect([...h.kv.store.keys()].filter((k) => k.startsWith("edit:reply:"))).toEqual([]);
    const answer = h.tgCalls.find((c) => c.method === "answerCallbackQuery")!;
    expect(answer.body.text).toContain("Could not send the edit prompt");
  });

  it("ignores plain messages that are not replies to an edit prompt", async () => {
    const h = harness();
    await h.send(messageUpdate(1013, "hello"));
    await h.send(messageUpdate(1014, "reply to something else", 555));
    expect(h.dispatches).toEqual([]);
    expect(h.tgCalls).toEqual([]);
  });
});

describe("handleWebhook — rate guard", () => {
  it("enforces the per-minute and per-day limits with friendly notices and no dispatch", async () => {
    const minute = harness();
    await minute.kv.put(MIN_KEY, String(RATE_MINUTE_LIMIT));
    await minute.send(callbackUpdate(1015, `approve:${DRAFT}`));
    expect(minute.dispatches).toEqual([]);
    const answer = minute.tgCalls.find((c) => c.method === "answerCallbackQuery")!;
    expect(answer.body.text).toContain("Too many actions");
    expect(minute.tgCalls.some((c) => c.method === "editMessageText")).toBe(false);

    const day = harness();
    await day.kv.put(DAY_KEY, String(RATE_DAY_LIMIT));
    await day.send(messageUpdate(1016, "Make the hook punchier", 777));
    expect(day.dispatches).toEqual([]);
    expect(day.tgCalls.at(-1)?.body.text).toContain("Daily action limit reached");
  });
});
