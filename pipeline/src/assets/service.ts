import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import type { AppConfig } from "../config";
import type { DraftScript } from "../editorial/schemas";
import { type AssetShot, AssetsManifestSchema, type AssetsManifest } from "../render/types";
import { assertPublicHttpUrl, type DnsLookup } from "../sources/safeFetch";
import type { DraftRecord } from "../state/schemas";
import { listDrafts } from "../state/store";
import { readJson, writeJsonAtomic } from "../util/files";

export type CapturePage = (url: string, outPath: string) => Promise<{ finalUrl: string; title: string }>;

export async function captureWithPlaywright(url: string, outPath: string): Promise<{ finalUrl: string; title: string }> {
  const isRepo = new URL(url).hostname.toLowerCase() === "github.com";
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext(isRepo ? { viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    await page.goto(url, { timeout: 15_000, waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1200);
    try { await page.evaluate(() => { document.querySelectorAll('[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i]').forEach((el) => (el instanceof HTMLElement ? (el.style.display = "none") : undefined)); }); } catch { /* best effort */ }
    await page.screenshot({ path: outPath, type: "png", fullPage: false });
    return { finalUrl: page.url(), title: await page.title() };
  } finally {
    await browser.close();
  }
}

export async function captureAssets(input: { draft: DraftRecord; script: DraftScript; workDir: string; maxScreenshots: number; capture?: CapturePage; lookup?: DnsLookup; now?: Date }): Promise<{ manifest: AssetsManifest; warnings: string[]; manifestPath: string }> {
  const { draft, script, workDir, maxScreenshots } = input;
  const capture = input.capture ?? captureWithPlaywright;
  const now = (input.now ?? new Date()).toISOString();
  const assetsDir = join(workDir, draft.draftId, "assets"); mkdirSync(assetsDir, { recursive: true });
  const shots: AssetShot[] = []; const warnings: string[] = []; let count = 0;
  for (const scene of script.scenes) {
    if (scene.visual.type !== "source_screenshot") continue;
    const url = scene.visual.sourceUrl ?? draft.primarySourceUrl;
    const entry: AssetShot = { sceneId: scene.id, file: "", fallback: true, sourceUrl: url, capturedAt: now };
    if (count >= maxScreenshots) { warnings.push(`screenshot cap reached, skipping ${scene.id}`); shots.push(entry); continue; }
    try {
      const safeUrl = (await assertPublicHttpUrl(url, input.lookup)).toString();
      const rel = `assets/shot-${scene.id}.png`; const outPath = join(workDir, draft.draftId, rel);
      count += 1;
      await capture(safeUrl, outPath);
      if (!existsSync(outPath) || statSync(outPath).size < 1024) throw new Error("empty screenshot");
      shots.push({ sceneId: scene.id, file: rel, fallback: false, sourceUrl: url, capturedAt: now });
    } catch (err) {
      warnings.push(`screenshot failed for ${scene.id}: ${err instanceof Error ? err.message : String(err)}`);
      shots.push(entry);
    }
  }
  const manifest = AssetsManifestSchema.parse({ draftId: draft.draftId, shots });
  const manifestPath = join(assetsDir, "manifest.json");
  writeJsonAtomic(manifestPath, manifest);
  return { manifest, warnings, manifestPath };
}

export async function runAssetsStage(args: { cfg: AppConfig; rootDir: string; workDir: string; day: string; draftId?: string; capture?: CapturePage; lookup?: DnsLookup }): Promise<Array<{ draftId: string; shots: number; fallbacks: number; warnings: string[] }>> {
  const drafts = listDrafts(args.rootDir).filter((d) => d.day === args.day && d.status === "verified" && (!args.draftId || d.draftId === args.draftId));
  const summaries: Array<{ draftId: string; shots: number; fallbacks: number; warnings: string[] }> = [];
  for (const draft of drafts) {
    const script = readJson<DraftScript>(join(args.rootDir, "content", args.day, draft.draftId, "script.json"));
    const result = await captureAssets({ draft, script, workDir: args.workDir, maxScreenshots: args.cfg.pipeline.editorial.maxScreenshotsPerDraft, capture: args.capture, lookup: args.lookup });
    summaries.push({ draftId: draft.draftId, shots: result.manifest.shots.length, fallbacks: result.manifest.shots.filter((s) => s.fallback).length, warnings: result.warnings });
  }
  return summaries;
}
