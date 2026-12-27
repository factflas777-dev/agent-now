import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DraftScript } from "../../src/editorial/schemas";
import {
  autoSchedule, buildPlatformPostBody, capTags, createZernioClient, formatScheduledForIst, idempotencyKey,
  ZERNIO_BASE_URL, ZernioClient, ZernioError, type PostDraftInput, type ScheduleSpec, type ZernioClientOptions
} from "../../src/publish/zernio";
import { readJson } from "../../src/util/files";

const fixtureScript = readJson<DraftScript>(join(process.cwd(), "pipeline/test/fixtures/day-001/model/2026-12-27-auto-001.script.json"));
const ACCOUNTS = { youtube: "yt-1", instagram: "ig-1" };
const DRAFT_ID = "2026-12-27-auto-001";

interface Call { method: string; url: string; headers: Record<string, string>; body: unknown; }
interface FakeResponse { status?: number; body?: unknown; headers?: Record<string, string>; }
type Handler = (call: Call) => FakeResponse | undefined;

function fakeFetch(handler: Handler) {
  const calls: Call[] = [];
  const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => { headers[key.toLowerCase()] = value; });
    let body: unknown;
    if (typeof init?.body === "string") { try { body = JSON.parse(init.body); } catch { body = init.body; } }
    else if (init?.body) body = "bytes";
    const call: Call = { method: init?.method ?? "GET", url: String(input), headers, body };
    calls.push(call);
    const res = handler(call) ?? { status: 404, body: { error: { code: "not_found", message: "not mocked" } } };
    return new Response(res.body === undefined ? "" : JSON.stringify(res.body), { status: res.status ?? 200, headers: { "content-type": "application/json", ...(res.headers ?? {}) } });
  };
  return { fetchImpl: impl as unknown as typeof fetch, calls };
}

function makeClient(fetchImpl: typeof fetch, extra: Partial<ZernioClientOptions> = {}) {
  const sleeps: number[] = [];
  let clock = Date.parse("2026-12-27T02:30:00.000Z");
  const client = new ZernioClient({
    apiKey: "test-key", accounts: ACCOUNTS, fetchImpl,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    now: () => new Date(clock),
    pollInitialMs: 1000, pollMaxMs: 4000, pollTimeoutMs: 10_000,
    publishRetryDelaysMs: [30_000, 120_000], uploadRetryDelaysMs: [5_000, 15_000],
    ...extra
  });
  return { client, sleeps };
}

function draftInput(schedule: ScheduleSpec, overrides: Partial<PostDraftInput> = {}): PostDraftInput {
  return { draftId: DRAFT_ID, script: fixtureScript, mediaUrl: "https://cdn.example/final.mp4", coverUrl: "https://cdn.example/cover.jpg", thumbUrl: "https://cdn.example/thumb.jpg", accounts: ACCOUNTS, schedule, ...overrides };
}

describe("Zernio payload builders", () => {
  it("builds an Instagram reel post body with shareToFeed", () => {
    const body = buildPlatformPostBody({ platform: "instagram", accountId: "ig-1", script: fixtureScript, mediaUrl: "https://cdn.example/final.mp4", coverUrl: "https://cdn.example/cover.jpg", thumbUrl: "https://cdn.example/thumb.jpg", schedule: { publishNow: true } });
    expect(body).toEqual({
      content: fixtureScript.metadata.instagramCaption,
      mediaItems: [{ type: "video", url: "https://cdn.example/final.mp4", thumbnail: "https://cdn.example/cover.jpg" }],
      platforms: [{ platform: "instagram", accountId: "ig-1", platformOptions: { shareToFeed: true } }],
      publishNow: true
    });
  });

  it("builds a YouTube Shorts post body with disclosure, category and capped tags", () => {
    const script: DraftScript = {
      ...fixtureScript,
      metadata: { ...fixtureScript.metadata, youtubeTitle: "T".repeat(140), youtubeTags: Array.from({ length: 25 }, (_, i) => `tag${i}-${"x".repeat(24)}`), aiDisclosureRequired: true }
    };
    const body = buildPlatformPostBody({ platform: "youtube", accountId: "yt-1", script, mediaUrl: "https://cdn.example/final.mp4", coverUrl: "https://cdn.example/cover.jpg", thumbUrl: "https://cdn.example/thumb.jpg", schedule: { scheduledFor: "2026-12-27T08:30:00+05:30", timezone: "Asia/Kolkata" } });
    expect(body.content).toBe(script.metadata.youtubeDescription);
    expect(body.scheduledFor).toBe("2026-12-27T08:30:00+05:30");
    expect(body.timezone).toBe("Asia/Kolkata");
    expect(body.publishNow).toBeUndefined();
    expect(body.tags).toEqual(capTags(script.metadata.youtubeTags));
    expect((body.tags ?? []).join(",").length).toBeLessThanOrEqual(500);
    const platform = body.platforms[0]!;
    expect(platform.platform).toBe("youtube");
    expect(platform.accountId).toBe("yt-1");
    expect(platform.platformOptions).toMatchObject({ title: "T".repeat(100), visibility: "public", categoryId: "28", madeForKids: false, containsSyntheticMedia: true, thumbnailUrl: "https://cdn.example/thumb.jpg", firstComment: script.metadata.firstComment });
    expect(body.mediaItems).toEqual([{ type: "video", url: "https://cdn.example/final.mp4", thumbnail: "https://cdn.example/cover.jpg" }]);
  });

  it("omits the YouTube thumbnailUrl when no 16:9 thumbnail exists", () => {
    const body = buildPlatformPostBody({ platform: "youtube", accountId: "yt-1", script: fixtureScript, mediaUrl: "https://cdn.example/final.mp4", coverUrl: "https://cdn.example/cover.jpg", thumbUrl: null, schedule: { publishNow: true } });
    const platformOptions = body.platforms[0]!.platformOptions;
    expect("thumbnailUrl" in platformOptions).toBe(false);
    expect(platformOptions.madeForKids).toBe(false);
  });

  it("caps tags to 500 characters at tag boundaries", () => {
    const tags = Array.from({ length: 20 }, (_, i) => `tag${i}-${"y".repeat(40)}`);
    const capped = capTags(tags);
    expect(capped.length).toBeGreaterThan(0);
    expect(capped.length).toBeLessThan(tags.length);
    expect(capped.join(",").length).toBeLessThanOrEqual(500);
    expect(capped).toEqual(tags.slice(0, capped.length));
  });

  it("chooses publishNow near or after the slot and schedules otherwise", () => {
    const slot = new Date("2026-12-27T03:00:00.000Z"); // 08:30 IST
    expect(formatScheduledForIst(slot)).toBe("2026-12-27T08:30:00+05:30");
    expect(autoSchedule(new Date("2026-12-27T02:00:00.000Z"), slot, 10)).toEqual({ scheduledFor: "2026-12-27T08:30:00+05:30", timezone: "Asia/Kolkata" });
    expect(autoSchedule(new Date("2026-12-27T02:50:00.000Z"), slot, 10)).toEqual({ publishNow: true });
    expect(autoSchedule(new Date("2026-12-27T03:00:00.000Z"), slot, 10)).toEqual({ publishNow: true });
    expect(autoSchedule(new Date("2026-12-27T03:20:00.000Z"), slot, 10)).toEqual({ publishNow: true });
  });

  it("uses stable per-platform idempotency keys", () => {
    expect(idempotencyKey(DRAFT_ID, "instagram")).toBe(`${DRAFT_ID}:instagram`);
    expect(idempotencyKey(DRAFT_ID, "youtube")).toBe(`${DRAFT_ID}:youtube`);
  });
});

function publishHandler() {
  const gets: Record<string, number> = {};
  const handler: Handler = (call) => {
    if (call.method === "POST" && call.url === `${ZERNIO_BASE_URL}/posts`) {
      const platform = (call.body as { platforms: Array<{ platform: string }> }).platforms[0]!.platform;
      return { status: 202, body: { id: platform === "instagram" ? "post-ig" : "post-yt", status: "processing" } };
    }
    if (call.method === "GET" && call.url === `${ZERNIO_BASE_URL}/posts/post-ig`) {
      gets.ig = (gets.ig ?? 0) + 1;
      return { status: 200, body: gets.ig === 1
        ? { id: "post-ig", status: "processing", platforms: [{ accountId: "ig-1", platform: "instagram", status: "processing" }] }
        : { id: "post-ig", status: "published", platforms: [{ accountId: "ig-1", platform: "instagram", status: "published", platformPostId: "1789", platformPostUrl: "https://www.instagram.com/reel/abc/" }] } };
    }
    if (call.method === "GET" && call.url === `${ZERNIO_BASE_URL}/posts/post-yt`) {
      return { status: 200, body: { id: "post-yt", status: "published", platforms: [{ accountId: "yt-1", platform: "youtube", status: "published", platformPostId: "yt123", platformPostUrl: "https://www.youtube.com/shorts/xyz" }] } };
    }
    return undefined;
  };
  return handler;
}

describe("ZernioClient", () => {
  it("uploads media via presigned PUT without forwarding the API key, then completes", async () => {
    const { fetchImpl, calls } = fakeFetch((call) => {
      if (call.method === "POST" && call.url === `${ZERNIO_BASE_URL}/media/uploads`) return { status: 201, body: { id: "up1", uploadUrl: "https://upload.example/put/up1?sig=1", url: "https://cdn.example/final.mp4", expiresIn: 3600 } };
      if (call.method === "PUT" && call.url === "https://upload.example/put/up1?sig=1") return { status: 200 };
      if (call.method === "POST" && call.url === `${ZERNIO_BASE_URL}/media/uploads/up1/complete`) return { status: 200, body: { id: "up1", url: "https://cdn.example/final.mp4" } };
      return undefined;
    });
    const { client } = makeClient(fetchImpl);
    const dir = mkdtempSync(join(tmpdir(), "zernio-up-"));
    const file = join(dir, "final.mp4");
    writeFileSync(file, Buffer.from("fake-mp4-bytes"));
    const uploaded = await client.uploadFile({ path: file, filename: `${DRAFT_ID}.mp4`, contentType: "video/mp4" });
    expect(uploaded).toEqual({ uploadId: "up1", url: "https://cdn.example/final.mp4" });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `POST ${ZERNIO_BASE_URL}/media/uploads`,
      "PUT https://upload.example/put/up1?sig=1",
      `POST ${ZERNIO_BASE_URL}/media/uploads/up1/complete`
    ]);
    expect(calls[0]!.headers.authorization).toBe("Bearer test-key");
    expect(calls[0]!.body).toEqual({ filename: `${DRAFT_ID}.mp4`, contentType: "video/mp4" });
    expect(calls[1]!.headers.authorization).toBeUndefined();
    expect(calls[1]!.headers["content-type"]).toBe("video/mp4");
    expect(calls[2]!.headers.authorization).toBe("Bearer test-key");
  });

  it("retries a failing upload twice and then surfaces the error", async () => {
    let posts = 0;
    const { fetchImpl } = fakeFetch((call) => {
      if (call.method === "POST" && call.url.endsWith("/media/uploads")) {
        posts++;
        return { status: 503, body: { error: { code: "upstream_unavailable", message: "try again" } } };
      }
      return undefined;
    });
    const { client, sleeps } = makeClient(fetchImpl);
    const dir = mkdtempSync(join(tmpdir(), "zernio-fail-"));
    const file = join(dir, "x.mp4");
    writeFileSync(file, "x");
    const attempt = client.uploadFile({ path: file, filename: "x.mp4", contentType: "video/mp4" });
    await expect(attempt).rejects.toBeInstanceOf(ZernioError);
    await expect(client.uploadFile({ path: file, filename: "x.mp4", contentType: "video/mp4" })).rejects.toMatchObject({ status: 503, code: "upstream_unavailable" });
    expect(posts).toBe(6);
    expect(sleeps).toEqual([5_000, 15_000, 5_000, 15_000]);
  });

  it("publishes both platforms immediately, polls to completion and sends idempotency keys", async () => {
    const { fetchImpl, calls } = fakeFetch(publishHandler());
    const { client, sleeps } = makeClient(fetchImpl);
    const result = await client.publishDraft(draftInput({ publishNow: true }));
    expect(result).toEqual({
      instagram: { status: "published", postId: "post-ig", url: "https://www.instagram.com/reel/abc/", error: null, attempts: 1 },
      youtube: { status: "published", postId: "post-yt", url: "https://www.youtube.com/shorts/xyz", error: null, attempts: 1 }
    });
    const postCalls = calls.filter((c) => c.method === "POST" && c.url.endsWith("/posts"));
    expect(postCalls.map((c) => c.headers["idempotency-key"])).toEqual([`${DRAFT_ID}:instagram`, `${DRAFT_ID}:youtube`]);
    expect(postCalls.every((c) => c.headers.authorization === "Bearer test-key")).toBe(true);
    const igBody = postCalls[0]!.body as { publishNow?: boolean; platforms: Array<{ platformOptions: Record<string, unknown> }> };
    expect(igBody.publishNow).toBe(true);
    expect(igBody.platforms[0]!.platformOptions).toEqual({ shareToFeed: true });
    const ytBody = postCalls[1]!.body as { tags: string[]; platforms: Array<{ platformOptions: Record<string, unknown> }> };
    expect(ytBody.tags).toEqual(fixtureScript.metadata.youtubeTags);
    expect(ytBody.platforms[0]!.platformOptions).toMatchObject({ title: fixtureScript.metadata.youtubeTitle, visibility: "public", categoryId: "28", madeForKids: false, containsSyntheticMedia: fixtureScript.metadata.aiDisclosureRequired, thumbnailUrl: "https://cdn.example/thumb.jpg" });
    expect(sleeps).toEqual([1000]);
  });

  it("retries only the failed platform with the same idempotency key and 30s/120s backoff", async () => {
    let ytPosts = 0;
    const base = publishHandler();
    const { fetchImpl, calls } = fakeFetch((call) => {
      if (call.method === "POST" && call.url === `${ZERNIO_BASE_URL}/posts`) {
        const platform = (call.body as { platforms: Array<{ platform: string }> }).platforms[0]!.platform;
        if (platform === "youtube") {
          ytPosts++;
          if (ytPosts === 1) return { status: 503, body: { error: { code: "upstream_unavailable", message: "temporary" } } };
        }
      }
      return base(call);
    });
    const { client, sleeps } = makeClient(fetchImpl);
    const result = await client.publishDraft(draftInput({ publishNow: true }));
    expect(result.instagram).toMatchObject({ status: "published", attempts: 1 });
    expect(result.youtube).toMatchObject({ status: "published", attempts: 2 });
    const platformOf = (c: Call) => (c.body as { platforms: Array<{ platform: string }> }).platforms[0]!.platform;
    const posts = calls.filter((c) => c.method === "POST" && c.url.endsWith("/posts"));
    expect(posts.filter((c) => platformOf(c) === "instagram")).toHaveLength(1);
    expect(posts.filter((c) => platformOf(c) === "youtube").map((c) => c.headers["idempotency-key"])).toEqual([`${DRAFT_ID}:youtube`, `${DRAFT_ID}:youtube`]);
    expect(sleeps).toEqual([1000, 30_000]);
  });

  it("marks a platform failed after two retries while the other stays published", async () => {
    const base = publishHandler();
    const { fetchImpl } = fakeFetch((call) => {
      if (call.method === "POST" && call.url === `${ZERNIO_BASE_URL}/posts` && (call.body as { platforms: Array<{ platform: string }> }).platforms[0]!.platform === "youtube") {
        return { status: 503, body: { error: { code: "upstream_unavailable", message: "still down" } } };
      }
      return base(call);
    });
    const { client, sleeps } = makeClient(fetchImpl);
    const result = await client.publishDraft(draftInput({ publishNow: true }));
    expect(result.instagram).toMatchObject({ status: "published", attempts: 1 });
    expect(result.youtube).toEqual({ status: "failed", postId: null, url: null, error: expect.stringContaining("503 upstream_unavailable"), attempts: 3 });
    expect(sleeps).toEqual([1000, 30_000, 120_000]);
  });

  it("does not retry non-retryable API errors", async () => {
    const { fetchImpl, calls } = fakeFetch((call) => call.url === `${ZERNIO_BASE_URL}/posts` ? { status: 401, body: { error: { code: "invalid_credentials", message: "bad key" } } } : undefined);
    const { client, sleeps } = makeClient(fetchImpl);
    const result = await client.publishDraft(draftInput({ publishNow: true }));
    expect(result.instagram).toEqual({ status: "failed", postId: null, url: null, error: expect.stringContaining("401 invalid_credentials"), attempts: 1 });
    expect(result.youtube).toEqual(result.instagram);
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([]);
  });

  it("creates scheduled auto posts without polling", async () => {
    const { fetchImpl, calls } = fakeFetch((call) => call.method === "POST" && call.url === `${ZERNIO_BASE_URL}/posts`
      ? { status: 201, body: { id: `post-${(call.body as { platforms: Array<{ platform: string }> }).platforms[0]!.platform}`, status: "scheduled" } }
      : undefined);
    const { client, sleeps } = makeClient(fetchImpl);
    const result = await client.publishDraft(draftInput({ scheduledFor: "2026-12-27T08:30:00+05:30", timezone: "Asia/Kolkata" }));
    expect(result).toEqual({
      instagram: { status: "pending", postId: "post-instagram", url: null, error: null, attempts: 1 },
      youtube: { status: "pending", postId: "post-youtube", url: null, error: null, attempts: 1 }
    });
    expect(calls.map((c) => c.method)).toEqual(["POST", "POST"]);
    expect(sleeps).toEqual([]);
    const body = calls[0]!.body as { scheduledFor?: string; timezone?: string; publishNow?: boolean };
    expect(body.scheduledFor).toBe("2026-12-27T08:30:00+05:30");
    expect(body.timezone).toBe("Asia/Kolkata");
    expect(body.publishNow).toBeUndefined();
  });

  it("fails the platform when polling exceeds the 10-minute budget", async () => {
    const { fetchImpl } = fakeFetch((call) => {
      if (call.method === "POST" && call.url === `${ZERNIO_BASE_URL}/posts`) return { status: 202, body: { id: "post-x", status: "processing" } };
      if (call.method === "GET" && call.url === `${ZERNIO_BASE_URL}/posts/post-x`) return { status: 200, body: { id: "post-x", status: "processing", platforms: [{ accountId: "ig-1", status: "processing" }, { accountId: "yt-1", status: "processing" }] } };
      return undefined;
    });
    const { client, sleeps } = makeClient(fetchImpl, { publishRetryDelaysMs: [30_000], pollInitialMs: 1000, pollMaxMs: 2000, pollTimeoutMs: 3000 });
    const result = await client.publishDraft(draftInput({ publishNow: true }));
    expect(result.instagram.status).toBe("failed");
    expect(result.instagram.error).toContain("timed out");
    expect(result.instagram.attempts).toBe(2);
    expect(result.youtube.status).toBe("failed");
    expect(sleeps).toEqual([1000, 2000, 30_000, 1000, 2000, 1000, 2000, 30_000, 1000, 2000]);
  });

  it("fails fast when an account id is missing instead of posting to a blank destination", async () => {
    const { fetchImpl, calls } = fakeFetch(() => undefined);
    const { client } = makeClient(fetchImpl);
    const result = await client.publishDraft(draftInput({ publishNow: true }, { accounts: { instagram: "", youtube: "" } }));
    expect(result.instagram).toEqual({ status: "failed", postId: null, url: null, error: expect.stringContaining("missing instagram account id"), attempts: 0 });
    expect(calls).toHaveLength(0);
  });

  it("retries a failed post via POST /posts/{id}/retries and polls the leg to publication", async () => {
    const { fetchImpl, calls } = fakeFetch((call) => {
      if (call.method === "POST" && call.url === `${ZERNIO_BASE_URL}/posts/post-yt/retries`) return { status: 202, body: { id: "job_post_post-yt", status: "running", progress: { done: 0, total: 1 }, type: "post_publish", result: null, errors: [], heldUntil: [] } };
      if (call.method === "GET" && call.url === `${ZERNIO_BASE_URL}/posts/post-yt`) return { status: 200, body: { id: "post-yt", status: "published", platforms: [{ accountId: "yt-1", platform: "youtube", status: "published", platformPostId: "yt123", platformPostUrl: "https://www.youtube.com/shorts/xyz" }] } };
      return undefined;
    });
    const { client } = makeClient(fetchImpl);
    const result = await client.retryPost("post-yt", "youtube");
    expect(result).toEqual({ status: "published", postId: "post-yt", url: "https://www.youtube.com/shorts/xyz", error: null, attempts: 1 });
    const retryCall = calls.find((c) => c.method === "POST" && c.url === `${ZERNIO_BASE_URL}/posts/post-yt/retries`);
    expect(retryCall?.body).toEqual({ platforms: [{ platform: "youtube" }] });
    expect(calls.filter((c) => c.method === "POST" && c.url === `${ZERNIO_BASE_URL}/posts`)).toHaveLength(0);
  });

  it("lists accounts across pages and reads account health", async () => {
    const { fetchImpl, calls } = fakeFetch((call) => {
      if (call.method === "GET" && call.url === `${ZERNIO_BASE_URL}/accounts?limit=100`) return { status: 200, body: { data: [{ id: "ig-1", platform: "instagram", username: "aibrief", profileId: "p1", status: "connected" }], pagination: { nextCursor: "cur2", hasMore: true } } };
      if (call.method === "GET" && call.url === `${ZERNIO_BASE_URL}/accounts?limit=100&cursor=cur2`) return { status: 200, body: { data: [{ id: "yt-1", platform: "youtube", username: "AI Brief", profileId: "p1", status: "connected" }], pagination: { nextCursor: null, hasMore: false } } };
      if (call.method === "GET" && call.url === `${ZERNIO_BASE_URL}/accounts/yt-1/health`) return { status: 200, body: { id: "yt-1", platform: "youtube", status: "healthy", needsReconnect: false, canPost: true } };
      return undefined;
    });
    const { client } = makeClient(fetchImpl);
    expect(await client.listAccounts()).toEqual([
      { id: "ig-1", platform: "instagram", username: "aibrief", profileId: "p1", status: "connected" },
      { id: "yt-1", platform: "youtube", username: "AI Brief", profileId: "p1", status: "connected" }
    ]);
    expect(await client.getAccountHealth("yt-1")).toEqual({ id: "yt-1", platform: "youtube", status: "healthy", needsReconnect: false, canPost: true });
    expect(calls.every((c) => c.headers.authorization === "Bearer test-key")).toBe(true);
  });

  it("refuses to construct a client without ZERNIO_API_KEY", () => {
    expect(() => createZernioClient(ACCOUNTS, {})).toThrow("Missing ZERNIO_API_KEY");
    expect(createZernioClient(ACCOUNTS, { ZERNIO_API_KEY: "k" })).toBeInstanceOf(ZernioClient);
  });
});
