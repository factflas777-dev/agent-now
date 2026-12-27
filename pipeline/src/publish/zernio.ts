import { readFileSync } from "node:fs";
import { z } from "zod";
import type { AccountsConfig } from "../config";
import type { DraftScript } from "../editorial/schemas";
import type { PlatformPublish } from "../state/schemas";

export const ZERNIO_BASE_URL = "https://api.zernio.com/v2";
// Publish retries use the spec's 30 s / 120 s intervals; upload retries are shorter so a staging hiccup does not sit for minutes.
export const ZERNIO_RETRY_DELAYS_MS = [30_000, 120_000] as const;
export const ZERNIO_UPLOAD_RETRY_DELAYS_MS = [5_000, 15_000] as const;

export type ZernioPlatform = "instagram" | "youtube";
export interface UploadedMedia { uploadId: string; url: string; }
export interface ZernioAccount { id: string; platform: string; username: string | null; profileId: string | null; status: string; }
export interface AccountHealth { id: string; platform: string; status: "healthy" | "warning" | "error"; needsReconnect: boolean; canPost: boolean; }
export interface PostStateLeg { accountId: string | null; platform: string | null; status: string; url: string | null; platformPostId: string | null; error: string | null; }
export interface PostState { postId: string; status: string; legs: PostStateLeg[]; }
export type ScheduleSpec = { publishNow: true } | { scheduledFor: string; timezone: "Asia/Kolkata" };
export interface PostDraftInput {
  draftId: string; script: DraftScript; mediaUrl: string; coverUrl: string | null; thumbUrl?: string | null;
  accounts: AccountsConfig; schedule: ScheduleSpec;
}
export interface ZernioPostBody {
  content: string;
  mediaItems: Array<{ type: "video"; url: string; thumbnail?: string }>;
  platforms: Array<{ platform: ZernioPlatform; accountId: string; platformOptions: Record<string, unknown> }>;
  tags?: string[];
  publishNow?: true;
  scheduledFor?: string;
  timezone?: "Asia/Kolkata";
}
export interface ZernioClientOptions {
  apiKey: string; accounts: AccountsConfig; baseUrl?: string; fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>; now?: () => Date;
  pollTimeoutMs?: number; pollInitialMs?: number; pollMaxMs?: number;
  publishRetryDelaysMs?: readonly number[]; uploadRetryDelaysMs?: readonly number[];
}

const HttpUrl = z.string().regex(/^https?:\/\//);
const TERMINAL_LEG_STATUSES = new Set(["published", "failed", "cancelled"]);
const IST_OFFSET_MS = 330 * 60_000;

export class ZernioError extends Error {
  constructor(message: string, readonly status: number | null = null, readonly code: string | null = null, readonly retryable = false) {
    super(message);
    this.name = "ZernioError";
  }
}

function errorFromResponse(status: number, text: string, label: string, headers?: Headers): ZernioError {
  let code: string | null = null;
  let message = text.slice(0, 300) || "empty response";
  try {
    const body = JSON.parse(text) as { error?: { code?: string; message?: string } };
    code = body.error?.code ?? null;
    message = body.error?.message ?? message;
  } catch { /* keep raw text */ }
  const retryable = status === 408 || status === 409 || status === 429 || status >= 500 || Boolean(headers?.get("retry-after"));
  return new ZernioError(`${label} failed (${status}${code ? ` ${code}` : ""}): ${message}`, status, code, retryable);
}

export function formatScheduledForIst(date: Date): string {
  return `${new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 19)}+05:30`;
}

export function autoSchedule(now: Date, slot: Date, bufferMinutes: number): ScheduleSpec {
  // Spec 4.10.3: inside the buffer around the slot (or after it) publish immediately and record the actual time instead.
  if (now.getTime() >= slot.getTime() - bufferMinutes * 60_000) return { publishNow: true };
  return { scheduledFor: formatScheduledForIst(slot), timezone: "Asia/Kolkata" };
}

export function idempotencyKey(draftId: string, platform: ZernioPlatform): string { return `${draftId}:${platform}`; }

export function capTags(tags: string[], maxChars = 500): string[] {
  const out: string[] = [];
  let length = 0;
  for (const raw of tags) {
    const tag = raw.trim();
    if (!tag) continue;
    const next = length === 0 ? tag.length : length + 1 + tag.length;
    if (next > maxChars) break;
    out.push(tag);
    length = next;
  }
  return out;
}

export function youtubeTitle(title: string): string { return title.trim().slice(0, 100); }

export function buildPlatformPostBody(input: {
  platform: ZernioPlatform; accountId: string; script: DraftScript; mediaUrl: string; coverUrl: string | null; thumbUrl?: string | null; schedule: ScheduleSpec;
}): ZernioPostBody {
  const mediaItems: ZernioPostBody["mediaItems"] = [
    input.coverUrl ? { type: "video", url: input.mediaUrl, thumbnail: input.coverUrl } : { type: "video", url: input.mediaUrl }
  ];
  const scheduleFields = "publishNow" in input.schedule
    ? { publishNow: true as const }
    : { scheduledFor: input.schedule.scheduledFor, timezone: input.schedule.timezone };
  if (input.platform === "instagram") {
    return {
      content: input.script.metadata.instagramCaption,
      mediaItems,
      platforms: [{ platform: "instagram", accountId: input.accountId, platformOptions: { shareToFeed: true } }],
      ...scheduleFields
    };
  }
  const platformOptions: Record<string, unknown> = {
    title: youtubeTitle(input.script.metadata.youtubeTitle),
    visibility: "public",
    categoryId: "28",
    madeForKids: false,
    containsSyntheticMedia: input.script.metadata.aiDisclosureRequired,
    firstComment: input.script.metadata.firstComment
  };
  // Only the 1280x720 render thumb is a valid 16:9 YouTube thumbnail; omit the field otherwise and rely on the first-frame cover.
  if (input.thumbUrl) platformOptions.thumbnailUrl = input.thumbUrl;
  return {
    content: input.script.metadata.youtubeDescription,
    mediaItems,
    tags: capTags(input.script.metadata.youtubeTags),
    platforms: [{ platform: "youtube", accountId: input.accountId, platformOptions }],
    ...scheduleFields
  };
}

const CreateUploadSchema = z.object({ id: z.string().min(1), uploadUrl: HttpUrl, url: HttpUrl, expiresIn: z.number().optional() });
const CompleteUploadSchema = z.object({ id: z.string().optional(), url: HttpUrl });
const CreatedPostSchema = z.object({ id: z.string().min(1), status: z.string().optional() });
const RetryJobSchema = z.object({ id: z.string().min(1), status: z.string().optional() }).passthrough();
const PostLegSchema = z.object({
  accountId: z.string().nullable().optional(), platform: z.string().nullable().optional(), status: z.string(),
  platformPostId: z.string().nullable().optional(), platformPostUrl: z.string().nullable().optional(), error: z.unknown().optional()
}).passthrough();
const PostResponseSchema = z.object({ id: z.string().min(1), status: z.string(), platforms: z.array(PostLegSchema).optional().default([]) }).passthrough();
const ListAccountsSchema = z.object({
  data: z.array(z.object({ id: z.string(), platform: z.string(), username: z.string().nullable().optional(), profileId: z.string().nullable().optional(), status: z.string().optional() })),
  pagination: z.object({ nextCursor: z.string().nullable().optional(), hasMore: z.boolean().optional() }).optional()
});
const AccountHealthSchema = z.object({ id: z.string(), platform: z.string(), status: z.enum(["healthy", "warning", "error"]), needsReconnect: z.boolean(), canPost: z.boolean() });

function legError(err: unknown): string | null {
  if (err == null) return null;
  if (typeof err === "string") return err;
  if (typeof err === "object") {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) return message.slice(0, 300);
    try { return JSON.stringify(err).slice(0, 300); } catch { return "platform error"; }
  }
  return String(err);
}

export class ZernioClient {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => Date;
  private readonly pollTimeoutMs: number;
  private readonly pollInitialMs: number;
  private readonly pollMaxMs: number;
  private readonly publishRetryDelaysMs: readonly number[];
  private readonly uploadRetryDelaysMs: readonly number[];

  constructor(private readonly opts: ZernioClientOptions) {
    if (!opts.apiKey) throw new Error("Missing ZERNIO_API_KEY");
    this.base = (opts.baseUrl ?? ZERNIO_BASE_URL).replace(/\/$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = opts.now ?? (() => new Date());
    this.pollTimeoutMs = opts.pollTimeoutMs ?? 600_000;
    this.pollInitialMs = opts.pollInitialMs ?? 2_000;
    this.pollMaxMs = opts.pollMaxMs ?? 15_000;
    this.publishRetryDelaysMs = opts.publishRetryDelaysMs ?? ZERNIO_RETRY_DELAYS_MS;
    this.uploadRetryDelaysMs = opts.uploadRetryDelaysMs ?? ZERNIO_UPLOAD_RETRY_DELAYS_MS;
  }

  private async request<T>(method: "GET" | "POST", path: string, schema: z.ZodType<T>, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
    const label = `Zernio ${method} ${path.split("?")[0]}`;
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.opts.apiKey}`,
          Accept: "application/json",
          ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(opts.headers ?? {})
        },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {})
      });
    } catch (err) {
      throw new ZernioError(`${label} network error: ${err instanceof Error ? err.message : String(err)}`, null, null, true);
    }
    const text = await res.text();
    if (!res.ok) throw errorFromResponse(res.status, text, label, res.headers);
    let json: unknown;
    try { json = text ? JSON.parse(text) : {}; } catch { throw new ZernioError(`${label}: invalid JSON response`, res.status, "invalid_json", true); }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new ZernioError(`${label}: unexpected response shape (${parsed.error.issues[0]?.path.join(".") ?? "root"})`, res.status, "bad_response", false);
    return parsed.data;
  }

  private async withRetry<T>(label: string, delays: readonly number[], fn: () => Promise<T>): Promise<T> {
    let attempt = 0;
    for (;;) {
      try {
        return await fn();
      } catch (err) {
        const retryable = err instanceof ZernioError ? err.retryable : true;
        if (!retryable || attempt >= delays.length) throw err;
        await this.sleep(delays[attempt]!);
        attempt++;
      }
    }
  }

  async uploadFile(input: { path: string; filename: string; contentType: "video/mp4" | "image/jpeg" }): Promise<UploadedMedia> {
    const bytes = new Uint8Array(readFileSync(input.path));
    return this.withRetry(`Zernio upload ${input.filename}`, this.uploadRetryDelaysMs, async () => {
      const init = await this.request("POST", "/media/uploads", CreateUploadSchema, {
        body: { filename: input.filename, contentType: input.contentType },
        headers: { "Idempotency-Key": `upload:${input.filename}` }
      });
      let put: Response;
      try {
        // Presigned URL: intentionally no Authorization header, per Zernio's upload contract.
        put = await this.fetchImpl(init.uploadUrl, { method: "PUT", headers: { "Content-Type": input.contentType }, body: bytes });
      } catch (err) {
        throw new ZernioError(`Zernio upload ${input.filename} PUT network error: ${err instanceof Error ? err.message : String(err)}`, null, null, true);
      }
      if (!put.ok) throw errorFromResponse(put.status, await put.text(), `Zernio upload ${input.filename} PUT`, put.headers);
      const done = await this.request("POST", `/media/uploads/${encodeURIComponent(init.id)}/complete`, CompleteUploadSchema);
      return { uploadId: init.id, url: done.url };
    });
  }

  async createPost(body: unknown, key: string): Promise<{ postId: string; status: string }> {
    const res = await this.request("POST", "/posts", CreatedPostSchema, { body, headers: { "Idempotency-Key": key } });
    return { postId: res.id, status: res.status ?? "pending" };
  }

  async retryPost(postId: string, platform: ZernioPlatform): Promise<PlatformPublish> {
    // Terminal leg failures are retried on the original post via POST /posts/{postId}/retries.
    // Re-creating the post with the same Idempotency-Key would return the original failed
    // post for 24 hours instead of retrying, and a fresh key risks a duplicate_content refusal.
    await this.request("POST", `/posts/${encodeURIComponent(postId)}/retries`, RetryJobSchema, { body: { platforms: [{ platform }] } });
    const state = await this.waitForPost(postId);
    const leg = state.legs.find((l) => l.platform === platform) ?? state.legs[0];
    if (!leg) return { status: "failed", postId, url: null, error: `post ${postId} returned no destination leg`, attempts: 1 };
    if (leg.status === "published") return { status: "published", postId, url: leg.url, error: null, attempts: 1 };
    if (TERMINAL_LEG_STATUSES.has(leg.status)) return { status: "failed", postId, url: leg.url, error: leg.error ?? `destination status ${leg.status}`, attempts: 1 };
    return { status: "failed", postId, url: leg.url, error: `timed out waiting for post ${postId} (last status ${leg.status})`, attempts: 1 };
  }

  async getPost(postId: string): Promise<PostState> {
    const res = await this.request("GET", `/posts/${encodeURIComponent(postId)}`, PostResponseSchema);
    return {
      postId: res.id,
      status: res.status,
      legs: res.platforms.map((leg) => ({
        accountId: leg.accountId ?? null, platform: leg.platform ?? null, status: leg.status,
        url: leg.platformPostUrl ?? null, platformPostId: leg.platformPostId ?? null, error: legError(leg.error)
      }))
    };
  }

  async waitForPost(postId: string, accountId?: string): Promise<PostState> {
    const deadline = this.now().getTime() + this.pollTimeoutMs;
    let delay = this.pollInitialMs;
    for (;;) {
      const state = await this.getPost(postId);
      const matching = accountId ? state.legs.filter((leg) => leg.accountId === accountId) : [];
      const relevant = matching.length > 0 ? matching : state.legs;
      if (relevant.length > 0 && relevant.every((leg) => TERMINAL_LEG_STATUSES.has(leg.status))) return state;
      if (this.now().getTime() >= deadline) return state;
      await this.sleep(delay);
      delay = Math.min(this.pollMaxMs, delay * 2);
    }
  }

  async listAccounts(): Promise<ZernioAccount[]> {
    const out: ZernioAccount[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20; page++) {
      const query: string = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : "?limit=100";
      const res: z.infer<typeof ListAccountsSchema> = await this.request("GET", `/accounts${query}`, ListAccountsSchema);
      for (const account of res.data) {
        out.push({ id: account.id, platform: account.platform, username: account.username ?? null, profileId: account.profileId ?? null, status: account.status ?? "unknown" });
      }
      if (!res.pagination?.hasMore || !res.pagination.nextCursor) break;
      cursor = res.pagination.nextCursor;
    }
    return out;
  }

  async getAccountHealth(accountId: string): Promise<AccountHealth> {
    return this.request("GET", `/accounts/${encodeURIComponent(accountId)}/health`, AccountHealthSchema);
  }

  private async publishPlatformOnce(input: { accountId: string; body: ZernioPostBody; key: string; poll: boolean }): Promise<{ status: "published" | "pending" | "failed"; postId: string; url: string | null; error: string | null }> {
    const created = await this.createPost(input.body, input.key);
    if (!input.poll) return { status: "pending", postId: created.postId, url: null, error: null };
    const state = await this.waitForPost(created.postId, input.accountId);
    const leg = state.legs.find((l) => l.accountId === input.accountId) ?? state.legs[0];
    if (!leg) return { status: "failed", postId: created.postId, url: null, error: `post ${created.postId} returned no destination leg` };
    if (leg.status === "published") return { status: "published", postId: created.postId, url: leg.url, error: null };
    if (TERMINAL_LEG_STATUSES.has(leg.status)) return { status: "failed", postId: created.postId, url: leg.url, error: leg.error ?? `destination status ${leg.status}` };
    return { status: "failed", postId: created.postId, url: leg.url, error: `timed out waiting for post ${created.postId} (last status ${leg.status})` };
  }

  private async publishOneWithRetries(input: PostDraftInput & { platform: ZernioPlatform; accountId: string }): Promise<PlatformPublish> {
    if (!input.accountId) return { status: "failed", postId: null, url: null, error: `missing ${input.platform} account id (run setup to fill config/accounts.json)`, attempts: 0 };
    const key = idempotencyKey(input.draftId, input.platform);
    const body = buildPlatformPostBody({ platform: input.platform, accountId: input.accountId, script: input.script, mediaUrl: input.mediaUrl, coverUrl: input.coverUrl, thumbUrl: input.thumbUrl ?? null, schedule: input.schedule });
    const poll = "publishNow" in input.schedule;
    let lastError: string | null = null;
    let postId: string | null = null;
    let url: string | null = null;
    let attempts = 0;
    for (let attempt = 0; attempt <= this.publishRetryDelaysMs.length; attempt++) {
      attempts = attempt + 1;
      try {
        const res = await this.publishPlatformOnce({ accountId: input.accountId, body, key, poll });
        postId = res.postId;
        url = res.url;
        if (res.status === "published" || res.status === "pending") return { status: res.status, postId, url, error: null, attempts };
        lastError = res.error ?? "publish failed";
      } catch (err) {
        if (err instanceof ZernioError) {
          lastError = err.message;
          if (!err.retryable) return { status: "failed", postId, url, error: lastError, attempts };
        } else {
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
      if (attempt < this.publishRetryDelaysMs.length) await this.sleep(this.publishRetryDelaysMs[attempt]!);
    }
    return { status: "failed", postId, url, error: lastError ?? "publish failed", attempts };
  }

  async publishPlatform(input: PostDraftInput, platform: ZernioPlatform): Promise<PlatformPublish> {
    return this.publishOneWithRetries({ ...input, platform, accountId: input.accounts[platform] });
  }

  async publishDraft(input: PostDraftInput): Promise<{ instagram: PlatformPublish; youtube: PlatformPublish }> {
    // Sequential on purpose: two independent posts, each retried with its own idempotency key.
    const instagram = await this.publishPlatform(input, "instagram");
    const youtube = await this.publishPlatform(input, "youtube");
    return { instagram, youtube };
  }
}

export function createZernioClient(accounts: AccountsConfig, env: NodeJS.ProcessEnv = process.env, opts: Omit<ZernioClientOptions, "apiKey" | "accounts"> = {}): ZernioClient {
  const apiKey = env.ZERNIO_API_KEY ?? "";
  if (!apiKey) throw new Error("Missing ZERNIO_API_KEY");
  return new ZernioClient({ ...opts, apiKey, accounts });
}
