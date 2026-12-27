import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export class FetchBlockedError extends Error {}
export class FetchTooLargeError extends Error {}
export type DnsLookup = (host: string, opts: { all: true }) => Promise<Array<{ address: string; family: number }>>;
export interface SafeFetchOptions { timeoutMs?: number; maxBytes?: number; maxRedirects?: number; headers?: Record<string, string>; fetchImpl?: typeof fetch; lookupImpl?: DnsLookup; }
export interface SafeFetchResult { url: string; contentType: string; text: string; bytes: number; }

export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return /^(10\.|127\.|169\.254\.|192\.168\.|0\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
  if (v === 6) {
    const n = ip.toLowerCase();
    if (n === "::" || n === "::1" || n.startsWith("fc") || n.startsWith("fd") || n.startsWith("fe80:")) return true;
    const mapped = n.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? isPrivateAddress(mapped[1]!) : false;
  }
  return true;
}

export async function assertPublicHttpUrl(raw: string, lookupImpl: DnsLookup = dnsLookup as unknown as DnsLookup): Promise<URL> {
  const u = new URL(raw);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new FetchBlockedError(`Blocked protocol ${u.protocol}`);
  if (u.username || u.password) throw new FetchBlockedError("Credentials in URL are not allowed");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) throw new FetchBlockedError(`Blocked host ${host}`);
  const addrs = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookupImpl(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new FetchBlockedError(`Blocked private address for ${host}`);
  return u;
}

export async function safeFetchText(rawUrl: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const { timeoutMs = 20_000, maxBytes = 5 * 1024 * 1024, maxRedirects = 5, headers = {}, fetchImpl = fetch, lookupImpl = dnsLookup as unknown as DnsLookup } = opts;
  const deadline = Date.now() + timeoutMs;
  let current = await assertPublicHttpUrl(rawUrl, lookupImpl);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
    try {
      const res = await fetchImpl(current, { redirect: "manual", signal: controller.signal, headers: { "user-agent": "AIReelsBot/1.0 (public feeds only)", accept: "application/rss+xml, application/atom+xml, application/json, text/html;q=0.9, */*;q=0.5", ...headers } });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get("location");
        if (!loc || hop === maxRedirects) throw new FetchBlockedError("Too many redirects");
        current = await assertPublicHttpUrl(new URL(loc, current).toString(), lookupImpl);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${current.hostname}${current.pathname}`);
      const declared = Number(res.headers.get("content-length") ?? "0");
      if (declared > maxBytes) throw new FetchTooLargeError(`Content-Length exceeds ${maxBytes}`);
      const reader = res.body?.getReader();
      if (!reader) return { url: current.toString(), contentType: res.headers.get("content-type") ?? "", text: "", bytes: 0 };
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) { await reader.cancel(); throw new FetchTooLargeError(`Body exceeds ${maxBytes}`); }
        chunks.push(value);
      }
      return { url: current.toString(), contentType: res.headers.get("content-type") ?? "", text: Buffer.concat(chunks).toString("utf8"), bytes: total };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new FetchBlockedError("Too many redirects");
}
