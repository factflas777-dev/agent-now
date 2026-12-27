import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { SourceDef } from "./types";

const AdapterKindSchema = z.enum(["rss", "atom", "github_atom", "json", "hn_json", "html", "playwright"]);
const CategorySchema = z.enum(["model_labs", "big_tech_hardware", "open_weight", "inference_engines", "platform", "research", "community", "newsletters", "product_launches", "benchmarks", "tech_press", "coding_agents"]);
const ParserSchema = z.enum(["hf_daily_papers", "hf_models", "hf_spaces", "page_context", "github_trending"]);

const SourceRowSchema = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  name: z.string().min(1),
  url: z.string().refine((value) => {
    try {
      const u = new URL(value);
      return u.protocol === "http:" || u.protocol === "https:";
    } catch {
      return false;
    }
  }, "Invalid http(s) URL"),
  adapter: AdapterKindSchema,
  category: CategorySchema,
  weight: z.number().min(0).max(2),
  context_only: z.boolean(),
  enabled: z.boolean(),
  official: z.boolean(),
  parser: ParserSchema.optional(),
  arxiv: z.boolean().optional()
}).superRefine((row, ctx) => {
  if (row.adapter === "json" && !row.parser) {
    ctx.addIssue({ code: "custom", path: ["parser"], message: "parser is required for json adapter" });
  }
});

export function loadSourceDefsFromYaml(yaml: string): SourceDef[] {
  const rows = z.array(SourceRowSchema).parse(parseYaml(yaml));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    url: row.url,
    adapter: row.adapter,
    category: row.category,
    weight: row.weight,
    contextOnly: row.context_only,
    enabled: row.enabled,
    official: row.official,
    ...(row.parser ? { parser: row.parser } : {}),
    ...(row.arxiv !== undefined ? { arxiv: row.arxiv } : {})
  }));
}

export function loadSources(rootDir = process.cwd()): SourceDef[] {
  return loadSourceDefsFromYaml(readFileSync(resolve(rootDir, "config", "sources.yaml"), "utf8"));
}
