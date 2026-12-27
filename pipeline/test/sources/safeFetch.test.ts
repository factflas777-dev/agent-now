import { describe, expect, it, vi } from "vitest";
import { FetchBlockedError, FetchTooLargeError, isPrivateAddress, safeFetchText } from "../../src/sources/safeFetch";

const publicLookup = vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]);

describe("safeFetchText", () => {
  it("blocks private targets before fetching", async () => {
    for (const u of ["http://127.0.0.1/", "http://localhost/", "http://[::1]/", "http://169.254.169.254/latest/meta-data", "file:///etc/passwd"]) {
      await expect(safeFetchText(u, { lookupImpl: publicLookup, fetchImpl: vi.fn() as never })).rejects.toBeInstanceOf(FetchBlockedError);
    }
    expect(isPrivateAddress("10.0.0.2")).toBe(true);
    expect(isPrivateAddress("172.20.1.1")).toBe(true);
    expect(isPrivateAddress("93.184.216.34")).toBe(false);
  });

  it("blocks DNS names resolving to private addresses", async () => {
    const lookup = vi.fn(async () => [{ address: "10.0.0.5", family: 4 }]);
    await expect(safeFetchText("https://internal.example/feed", { lookupImpl: lookup, fetchImpl: vi.fn() as never })).rejects.toBeInstanceOf(FetchBlockedError);
  });

  it("validates redirects and enforces the byte cap", async () => {
    const redirect = vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } }));
    await expect(safeFetchText("https://example.com/", { lookupImpl: publicLookup, fetchImpl: redirect as never })).rejects.toBeInstanceOf(FetchBlockedError);
    const big = vi.fn(async () => new Response("x".repeat(2048), { status: 200 }));
    await expect(safeFetchText("https://example.com/", { lookupImpl: publicLookup, fetchImpl: big as never, maxBytes: 1024 })).rejects.toBeInstanceOf(FetchTooLargeError);
  });

  it("returns decoded text for a public 200", async () => {
    const ok = vi.fn(async () => new Response("<rss>ok</rss>", { status: 200, headers: { "content-type": "application/rss+xml" } }));
    const result = await safeFetchText("https://example.com/feed", { lookupImpl: publicLookup, fetchImpl: ok as never });
    expect(result.text).toContain("<rss>ok</rss>");
  });
});
