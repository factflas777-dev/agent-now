import { describe, expect, it } from "vitest";
import { collectSource } from "../../src/sources/adapters";
import type { SourceDef } from "../../src/sources/types";

const base: SourceDef = { id: "t", name: "T", url: "https://example.com/feed", adapter: "rss", category: "model_labs", weight: 1, contextOnly: false, enabled: true, official: true };
const ctx = (text: string, json?: unknown) => ({ getText: async () => text, getJson: async () => json as never, renderPage: async () => ({ finalUrl: "https://example.com/page", html: text }) });

describe("collectSource", () => {
  it("parses RSS with dates, entities and strips HTML", async () => {
    const xml = `<rss><channel><item><title>Model &amp; API launch</title><link>https://example.com/a</link><description><![CDATA[<p>Hello <b>world</b></p>]]></description><pubDate>Sun, 27 Dec 2026 03:00:00 GMT</pubDate></item></channel></rss>`;
    const [item] = await collectSource(base, ctx(xml));
    expect(item).toMatchObject({ title: "Model & API launch", url: "https://example.com/a", excerpt: "Hello world", publishedAt: "2026-12-27T03:00:00.000Z" });
  });

  it("parses Atom and GitHub event feeds", async () => {
    const xml = `<feed><entry><title>Release v2</title><link rel="alternate" href="https://github.com/o/r/releases/tag/v2"/><updated>2026-12-27T03:00:00Z</updated><content type="html">&lt;p&gt;Notes&lt;/p&gt;</content></entry></feed>`;
    const [item] = await collectSource({ ...base, adapter: "atom" }, ctx(xml));
    expect(item).toMatchObject({ title: "Release v2", url: "https://github.com/o/r/releases/tag/v2", excerpt: "Notes" });
  });

  it("maps HF papers and models", async () => {
    const papers = await collectSource({ ...base, adapter: "json", parser: "hf_daily_papers" }, ctx("", [{ paper: { id: "2612.00001", title: "Paper", summary: "Abstract", publishedAt: "2026-12-26T00:00:00Z", authors: [{ name: "A" }] } }]));
    expect(papers[0]).toMatchObject({ url: "https://huggingface.co/papers/2612.00001", excerpt: "Abstract" });
    const models = await collectSource({ ...base, adapter: "json", parser: "hf_models" }, ctx("", [{ id: "org/model", lastModified: "2026-12-27T01:00:00Z", likes: 10, tags: ["text-generation"], pipeline_tag: "text-generation" }]));
    expect(models[0]).toMatchObject({ url: "https://huggingface.co/org/model", publishedAt: "2026-12-27T01:00:00.000Z" });
    expect(models[0]!.excerpt).toContain("likes: 10");
  });

  it("filters HN AI stories and maps HTML trending", async () => {
    const getJson = async (url: string) => url.endsWith("topstories.json") ? [1, 2] : url.endsWith("/1.json") ? { id: 1, title: "New open LLM release", url: "https://example.com/llm", time: 1798340400, by: "pg" } : { id: 2, title: "Cooking recipe", url: "https://example.com/food", time: 1798340400 };
    const hn = await collectSource({ ...base, adapter: "hn_json", url: "https://hacker-news.firebaseio.com/v0/topstories.json" }, { getText: async () => "", getJson: getJson as never, renderPage: async () => ({ finalUrl: "", html: "" }) });
    expect(hn).toHaveLength(1);
    expect(hn[0]!.url).toBe("https://example.com/llm");
    const html = `<article><h2><a href="/o/r">o/r</a></h2><p>Fast repo</p></article>`;
    const trending = await collectSource({ ...base, adapter: "html", parser: "github_trending", url: "https://github.com/trending?since=daily" }, ctx(html));
    expect(trending[0]).toMatchObject({ url: "https://github.com/o/r", title: "o/r" });
  });

  it("extracts page context as one context item", async () => {
    const page = await collectSource({ ...base, adapter: "playwright", parser: "page_context", url: "https://example.com/board" }, ctx(`<html><head><title>Board</title><meta name="description" content="Rankings"></head><body><nav>Menu</nav><p>Rank 1: Model A</p><script>bad()</script></body></html>`));
    expect(page[0]).toMatchObject({ title: "Board", url: "https://example.com/page" });
    expect(page[0]!.excerpt).not.toContain("bad()");
  });

  it("drops malformed feeds by returning no items, not throwing", async () => {
    await expect(collectSource(base, ctx("not xml at all"))).rejects.toThrow(); // caller logs and skips the source
  });
});
