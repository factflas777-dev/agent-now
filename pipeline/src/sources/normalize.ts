import { createHash } from "node:crypto";
import * as cheerio from "cheerio";
import type { RawItem, SourceDef } from "./types";

export interface Candidate {
  id: string; sourceId: string; category: string; title: string; url: string; canonicalUrl: string;
  publishedAt: string | null; author: string | null; excerpt: string; fullTextPath: string;
  clusterId: string; clusterSources: string[]; entities: string[]; company: string | null; contextOnly: boolean;
  scoreSignals: { sourceWeight: number; clusterSize: number; recencyHours: number; officialPrimary: boolean };
}

const TRACKING = [/^utm_/, /^fbclid$/, /^gclid$/, /^mc_cid$/, /^mc_eid$/, /^igshid$/, /^ref$/, /^ref_src$/, /^ref_url$/, /^source$/];

export function canonicalizeUrl(raw: string): string {
  const u = new URL(raw);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`Unsupported URL protocol: ${u.protocol}`);
  let host = u.hostname.toLowerCase();
  for (const prefix of ["www.", "m.", "mobile.", "amp."]) { if (host.startsWith(prefix) && host.slice(prefix.length).includes(".")) { host = host.slice(prefix.length); break; } }
  u.hostname = host;
  if ((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443")) u.port = "";
  u.hash = "";
  u.pathname = u.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING.some((re) => re.test(k.toLowerCase()))).sort(([a], [b]) => a.localeCompare(b));
  u.search = ""; for (const [k, v] of params) u.searchParams.append(k, v);
  return u.toString();
}

function stripControlChars(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += (code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31)) ? " " : ch;
  }
  return out;
}

export function sanitizeText(input: string, maxLen: number): string {
  const text = input.includes("<") ? cheerio.load(input).text() : input;
  return stripControlChars(text).replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function normalizeTitle(title: string): string {
  return title.toLowerCase().normalize("NFKD").replace(/['’]/g, " ").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

const COMPANIES: Array<[string, RegExp]> = [
  ["openai", /\b(openai|chatgpt|gpt-[0-9]|sora|codex)\b/i], ["anthropic", /\b(anthropic|claude)\b/i], ["google", /\b(google|deepmind|gemini|gemma|notebooklm)\b/i],
  ["meta", /\b(meta ai|meta|llama)\b/i], ["xai", /\b(xai|x\.ai|grok)\b/i], ["nvidia", /\b(nvidia|nemotron|cuda)\b/i], ["deepseek", /\b(deepseek)\b/i],
  ["qwen", /\b(qwen|qwenlm|alibaba)\b/i], ["moonshot", /\b(moonshot|kimi)\b/i], ["mistral", /\b(mistral|mixtral)\b/i], ["microsoft", /\b(microsoft|copilot|phi-[0-9])\b/i]
];
const MODEL_RE = /\b(gpt-[0-9][\w.-]*|claude-[\w.-]+|gemini-[0-9][\w.-]*|gemma-[0-9][\w.-]*|llama-[0-9][\w.-]*|grok-[0-9][\w.-]*|deepseek-[\w.-]+|qwen[0-9]?[\w.-]*|kimi-[\w.-]+|mistral-[\w.-]+|mixtral-[\w.-]+|nemotron-[\w.-]+|phi-[0-9][\w.-]*)\b/gi;

export function extractEntities(title: string, url: string, text: string): { entities: string[]; company: string | null } {
  const entities = new Set<string>();
  const company = COMPANIES.find(([, re]) => re.test(title))?.[0] ?? COMPANIES.find(([, re]) => re.test(text))?.[0] ?? null;
  if (company) entities.add(`company:${company}`);
  try {
    const u = new URL(url);
    const parts = u.pathname.split("/").filter(Boolean);
    if (u.hostname.replace(/^www\./, "") === "github.com" && parts.length >= 2) entities.add(`gh:${parts[0]}/${parts[1]}`.toLowerCase());
    if (u.hostname.replace(/^www\./, "") === "huggingface.co" && parts[0] && !["blog", "papers", "docs", "datasets"].includes(parts[0])) {
      const owner = parts[0] === "spaces" ? parts[1] : parts[0]; const repo = parts[0] === "spaces" ? parts[2] : parts[1];
      if (owner && repo) entities.add(`hf:${owner}/${repo}`.toLowerCase());
    }
  } catch { /* invalid URLs are dropped earlier */ }
  for (const m of `${title} ${text}`.matchAll(MODEL_RE)) entities.add(`model:${m[1]!.toLowerCase()}`);
  return { entities: [...entities], company };
}

export function toCandidate(raw: RawItem, source: SourceDef, opts: { now: Date; fullTextPath: string }): Candidate {
  const canonicalUrl = canonicalizeUrl(raw.url);
  const title = sanitizeText(raw.title, 240) || source.name;
  const excerpt = sanitizeText(raw.excerpt, 2000);
  const { entities, company } = extractEntities(title, canonicalUrl, excerpt);
  const publishedAt = raw.publishedAt && !Number.isNaN(Date.parse(raw.publishedAt)) ? new Date(raw.publishedAt).toISOString() : null;
  const recencyHours = publishedAt ? Math.max(0, (opts.now.getTime() - Date.parse(publishedAt)) / 3_600_000) : 999;
  const id = createHash("sha256").update(canonicalUrl).digest("hex").slice(0, 16);
  return { id, sourceId: source.id, category: source.category, title, url: raw.url, canonicalUrl, publishedAt, author: raw.author, excerpt, fullTextPath: opts.fullTextPath, clusterId: id, clusterSources: [source.id], entities, company, contextOnly: source.contextOnly, scoreSignals: { sourceWeight: source.weight, clusterSize: 1, recencyHours, officialPrimary: source.official && !source.contextOnly } };
}
