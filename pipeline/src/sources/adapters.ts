import { XMLParser, XMLValidator } from "fast-xml-parser";
import * as cheerio from "cheerio";
import { FetchBlockedError, FetchTooLargeError, safeFetchText } from "./safeFetch";
import type { AdapterContext, RawItem, SourceDef } from "./types";

const AI_KEYWORD_RE = /\b(ai|llm|agent|model|transformer|inference|reasoning|diffusion|vision|multimodal|reinforcement)\b/i;
const xmlParser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_" });

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value == null ? [] : [value];
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function textOf(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map((v) => textOf(v)).filter(Boolean).join(" ");
  if (typeof value === "object") {
    const rec = value as JsonRecord;
    if ("#text" in rec) return textOf(rec["#text"]);
    if ("__cdata" in rec) return textOf(rec["__cdata"]);
  }
  return "";
}

export function stripHtml(html: string): string {
  if (!html) return "";
  return collapseWhitespace(cheerio.load(html).text());
}

export function isoOrNull(value: unknown): string | null {
  const raw = textOf(value).trim();
  if (!raw) return null;
  const time = Date.parse(raw);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

export function limitNewest(items: RawItem[], max: number): RawItem[] {
  return items
    .map((item, index) => ({ item, index, time: item.publishedAt ? Date.parse(item.publishedAt) : Number.NaN }))
    .sort((a, b) => {
      const aNull = Number.isNaN(a.time);
      const bNull = Number.isNaN(b.time);
      if (aNull && bNull) return a.index - b.index;
      if (aNull) return 1;
      if (bNull) return -1;
      if (b.time !== a.time) return b.time - a.time;
      return a.index - b.index;
    })
    .slice(0, max)
    .map((entry) => entry.item);
}

function parseXml(xml: string): JsonRecord {
  const valid = XMLValidator.validate(xml);
  if (valid !== true) throw new Error("Malformed XML");
  const parsed = xmlParser.parse(xml) as unknown;
  return asRecord(parsed);
}

function makeItem(fields: { title: string; url: string; body: string; publishedAt: string | null; author: string | null }): RawItem {
  const fullText = stripHtml(fields.body).slice(0, 20_000);
  return {
    title: collapseWhitespace(stripHtml(fields.title)),
    url: fields.url,
    excerpt: fullText.slice(0, 2_000),
    fullText,
    publishedAt: fields.publishedAt,
    author: fields.author
  };
}

function parseRss(source: SourceDef, xml: string): RawItem[] {
  const doc = parseXml(xml);
  const rss = asRecord(doc.rss);
  const channel = asRecord(rss.channel);
  if (!doc.rss || !rss.channel) throw new Error("Malformed RSS feed");
  const items: RawItem[] = [];
  for (const rawEntry of asArray(channel.item)) {
    const entry = asRecord(rawEntry);
    const title = textOf(entry.title);
    const link = textOf(entry.link).trim() || textOf(entry.guid).trim();
    if (!title || !link) continue;
    const body = textOf(entry["content:encoded"]) || textOf(entry.description) || textOf(entry.content);
    if (source.arxiv && !AI_KEYWORD_RE.test(`${title} ${body}`)) continue;
    items.push(makeItem({
      title,
      url: link,
      body,
      publishedAt: isoOrNull(entry.pubDate ?? entry.isoDate ?? entry["dc:date"]),
      author: textOf(entry["dc:creator"] ?? entry.author) || null
    }));
  }
  return limitNewest(items, source.arxiv ? 25 : 30);
}

function atomLink(entry: JsonRecord): string {
  const links = asArray(entry.link);
  const objects = links.filter((l): l is JsonRecord => typeof l === "object" && l !== null).map((l) => l as JsonRecord);
  const alternate = objects.find((l) => l["@_rel"] === "alternate" && typeof l["@_href"] === "string");
  if (alternate) return String(alternate["@_href"]).trim();
  const firstHref = objects.find((l) => typeof l["@_href"] === "string");
  if (firstHref) return String(firstHref["@_href"]).trim();
  return links.map((l) => textOf(l)).find(Boolean)?.trim() ?? "";
}

function atomAuthor(entry: JsonRecord): string | null {
  const rawAuthor = Array.isArray(entry.author) ? entry.author[0] : entry.author;
  if (typeof rawAuthor === "string") return rawAuthor.trim() || null;
  const rec = asRecord(rawAuthor);
  const name = textOf(rec.name ?? rec["#text"]);
  return name.trim() || null;
}

function parseAtom(xml: string): RawItem[] {
  const doc = parseXml(xml);
  const feed = asRecord(doc.feed);
  if (!doc.feed) throw new Error("Malformed Atom feed");
  const items: RawItem[] = [];
  for (const rawEntry of asArray(feed.entry)) {
    const entry = asRecord(rawEntry);
    const title = textOf(entry.title);
    const url = atomLink(entry);
    if (!title || !url) continue;
    const body = textOf(entry.content) || textOf(entry.summary);
    items.push(makeItem({
      title,
      url,
      body,
      publishedAt: isoOrNull(entry.published ?? entry.updated),
      author: atomAuthor(entry)
    }));
  }
  return limitNewest(items, 30);
}

function parseHfDailyPapers(data: unknown): RawItem[] {
  if (!Array.isArray(data)) throw new Error("Malformed hf_daily_papers payload");
  const items: RawItem[] = [];
  for (const rawEntry of data) {
    const entry = asRecord(rawEntry);
    const paper = asRecord(entry.paper ?? entry);
    const id = textOf(paper.id ?? entry.id);
    const title = textOf(paper.title ?? entry.title);
    if (!id || !title) continue;
    const summary = textOf(paper.summary ?? entry.summary);
    const fullText = stripHtml(summary).slice(0, 20_000);
    const authors = asArray(paper.authors ?? entry.authors);
    const author = textOf(asRecord(authors[0]).name) || null;
    items.push({
      title: collapseWhitespace(stripHtml(title)),
      url: `https://huggingface.co/papers/${id}`,
      excerpt: fullText.slice(0, 2_000),
      fullText,
      publishedAt: isoOrNull(paper.publishedAt ?? entry.publishedAt ?? paper.createdAt ?? entry.createdAt),
      author
    });
  }
  return limitNewest(items, 30);
}

function parseHfList(data: unknown, kind: "models" | "spaces"): RawItem[] {
  if (!Array.isArray(data)) throw new Error(`Malformed hf_${kind} payload`);
  const items: RawItem[] = [];
  for (const rawEntry of data) {
    const entry = asRecord(rawEntry);
    const id = textOf(entry.id);
    if (!id) continue;
    const tags = asArray(entry.tags).map((tag) => textOf(tag)).filter(Boolean);
    const tagText = tags.slice(0, 8).join(", ");
    const likes = entry.likes ?? 0;
    const downloads = entry.downloads ?? 0;
    const excerpt = kind === "models"
      ? `pipeline: ${textOf(entry.pipeline_tag) || "unknown"}; likes: ${String(likes)}; downloads: ${String(downloads)}; tags: ${tagText}`
      : `likes: ${String(likes)}; downloads: ${String(downloads)}; tags: ${tagText}`;
    const url = kind === "models" ? `https://huggingface.co/${id}` : `https://huggingface.co/spaces/${id}`;
    items.push({
      title: id,
      url,
      excerpt,
      fullText: excerpt,
      publishedAt: isoOrNull(entry.lastModified ?? entry.createdAt),
      author: id.split("/")[0] || null
    });
  }
  return items;
}

function parseJsonSource(source: SourceDef, data: unknown): RawItem[] {
  switch (source.parser) {
    case "hf_daily_papers": return parseHfDailyPapers(data);
    case "hf_models": return parseHfList(data, "models");
    case "hf_spaces": return parseHfList(data, "spaces");
    default: throw new Error(`Unknown JSON parser for source ${source.id}: ${String(source.parser)}`);
  }
}

async function collectHackerNews(source: SourceDef, ctx: AdapterContext): Promise<RawItem[]> {
  const rawIds = await ctx.getJson<unknown>(source.url);
  if (!Array.isArray(rawIds)) throw new Error("Malformed HN story ID list");
  const ids = rawIds.filter((id): id is number => typeof id === "number" && Number.isFinite(id)).slice(0, 50);
  const entries = await Promise.all(ids.map(async (id) => {
    try {
      return { id, item: await ctx.getJson<unknown>(`https://hacker-news.firebaseio.com/v0/item/${id}.json`) };
    } catch {
      return { id, item: null };
    }
  }));
  const items: RawItem[] = [];
  for (const { id, item } of entries) {
    if (item == null) continue;
    const rec = asRecord(item);
    if (rec.deleted || rec.dead) continue;
    const title = stripHtml(textOf(rec.title));
    if (!title || !AI_KEYWORD_RE.test(title)) continue;
    const url = textOf(rec.url).trim() || `https://news.ycombinator.com/item?id=${id}`;
    const text = stripHtml(textOf(rec.text)).slice(0, 20_000);
    const fallback = `${String(rec.score ?? 0)} points, ${String(rec.descendants ?? 0)} comments`;
    const time = typeof rec.time === "number" && Number.isFinite(rec.time) ? new Date(rec.time * 1000).toISOString() : null;
    items.push({
      title,
      url,
      excerpt: (text || fallback).slice(0, 2_000),
      fullText: text || fallback,
      publishedAt: time,
      author: textOf(rec.by).trim() || null
    });
    if (items.length >= 30) break;
  }
  return items;
}

function parseGithubTrending(html: string): RawItem[] {
  const $ = cheerio.load(html);
  const items: RawItem[] = [];
  $("article h2 a").slice(0, 25).each((_, element) => {
    const href = $(element).attr("href")?.trim();
    const title = collapseWhitespace($(element).text());
    if (!href || !title) return;
    const article = $(element).closest("article");
    const $clone = article.clone();
    $clone.find("h2").remove();
    const excerpt = collapseWhitespace($clone.text()).slice(0, 500);
    const fullText = collapseWhitespace(article.text()).slice(0, 20_000);
    let url: string;
    try {
      url = new URL(href, "https://github.com").toString();
    } catch {
      return;
    }
    items.push({ title, url, excerpt, fullText, publishedAt: null, author: null });
  });
  return items;
}

async function collectPageContext(source: SourceDef, ctx: AdapterContext): Promise<RawItem[]> {
  let finalUrl = source.url;
  let html: string;
  if (source.adapter === "playwright") {
    const page = await ctx.renderPage(source.url);
    finalUrl = page.finalUrl || source.url;
    html = page.html;
  } else {
    html = await ctx.getText(source.url);
  }
  const $ = cheerio.load(html);
  const title = collapseWhitespace($("title").first().text()) || source.name;
  const description = collapseWhitespace($('meta[name="description"]').attr("content") ?? "");
  const body = $("body");
  body.find("script, style, noscript, nav, svg").remove();
  const bodyText = collapseWhitespace(body.text()).slice(0, 2_000);
  const text = [title, description, bodyText].filter(Boolean).join("\n");
  return [{ title, url: finalUrl, excerpt: text.slice(0, 2_000), fullText: text.slice(0, 20_000), publishedAt: null, author: null }];
}

function isTransientFetchError(err: unknown): boolean {
  if (err instanceof FetchBlockedError || err instanceof FetchTooLargeError) return false;
  if (err instanceof Error) {
    const statusMatch = /^HTTP (\d{3})\b/.exec(err.message);
    if (statusMatch) {
      const status = Number(statusMatch[1]);
      return status === 429 || status >= 500;
    }
    return true;
  }
  return false;
}

async function fetchTextWithRetry(url: string): Promise<string> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return (await safeFetchText(url, { timeoutMs: 20_000, maxBytes: 5 * 1024 * 1024 })).text;
    } catch (err) {
      lastError = err;
      if (attempt === 1 || !isTransientFetchError(err)) throw err;
    }
  }
  throw lastError;
}

export const defaultAdapterContext: AdapterContext = {
  async getText(url: string): Promise<string> {
    return fetchTextWithRetry(url);
  },
  async getJson<T = unknown>(url: string): Promise<T> {
    return JSON.parse(await fetchTextWithRetry(url)) as T;
  },
  async renderPage(url: string): Promise<{ finalUrl: string; html: string }> {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        await page.goto(url, { timeout: 15_000, waitUntil: "domcontentloaded" });
        return { finalUrl: page.url(), html: await page.content() };
      } finally {
        await page.close();
      }
    } finally {
      await browser.close();
    }
  }
};

export async function collectSource(source: SourceDef, ctx: AdapterContext): Promise<RawItem[]> {
  switch (source.adapter) {
    case "rss":
      return parseRss(source, await ctx.getText(source.url));
    case "atom":
    case "github_atom":
      return parseAtom(await ctx.getText(source.url));
    case "json":
      return parseJsonSource(source, await ctx.getJson<unknown>(source.url));
    case "hn_json":
      return collectHackerNews(source, ctx);
    case "html":
      if (source.parser === "github_trending") return parseGithubTrending(await ctx.getText(source.url));
      if (source.parser === "page_context") return collectPageContext(source, ctx);
      throw new Error(`Unknown HTML parser for source ${source.id}: ${String(source.parser)}`);
    case "playwright":
      if (source.parser === "page_context") return collectPageContext(source, ctx);
      throw new Error(`Unknown Playwright parser for source ${source.id}: ${String(source.parser)}`);
    default: {
      const exhaustive: never = source.adapter;
      throw new Error(`Unknown adapter ${String(exhaustive)}`);
    }
  }
}
