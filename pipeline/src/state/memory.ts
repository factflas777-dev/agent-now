import { normalizeTitle } from "../sources/normalize";
import { CLUSTER_THRESHOLD, jaccard, titleTrigrams } from "../sources/cluster";
import { addDays, daysBetween } from "../util/time";
import type { DraftRecord, DraftSlot } from "./schemas";

const CANCELLED = new Set(["skipped", "expired", "failed", "held_fact_check", "publish_failed"]);

export interface MemoryEntry {
  draftId: string; day: string; slot: DraftSlot; status: string; company: string | null; entities: string[];
  canonicalUrls: string[]; normalizedTitle: string; grams: Set<string>;
}

export class StoryMemory {
  private readonly entries: MemoryEntry[];
  constructor(private readonly today: string, drafts: DraftRecord[]) {
    this.entries = drafts.filter((d) => !CANCELLED.has(d.status)).map((d) => ({
      draftId: d.draftId, day: d.day, slot: d.slot, status: d.status, company: d.company, entities: d.entities,
      canonicalUrls: d.canonicalUrls, normalizedTitle: normalizeTitle(d.title), grams: titleTrigrams(d.title)
    }));
  }
  recent(withinDays: number): MemoryEntry[] {
    return this.entries.filter((e) => { const delta = daysBetween(e.day, this.today); return delta >= 0 && delta <= withinDays; });
  }
  findDuplicate(input: { canonicalUrl?: string; entities?: string[]; title?: string }, withinDays = 30): MemoryEntry | null {
    const keys = (input.entities ?? []).filter((e) => !e.startsWith("company:"));
    const grams = input.title ? titleTrigrams(input.title) : null;
    const norm = input.title ? normalizeTitle(input.title) : null;
    for (const e of this.recent(withinDays)) {
      if (input.canonicalUrl && e.canonicalUrls.includes(input.canonicalUrl)) return e;
      if (keys.some((k) => e.entities.includes(k))) return e;
      if (norm && e.normalizedTitle && (e.normalizedTitle === norm || (grams && jaccard(e.grams, grams) >= CLUSTER_THRESHOLD))) return e;
    }
    return null;
  }
  companiesUsedWithin(withinDays: number, opts: { slot?: DraftSlot } = {}): Set<string> {
    return new Set(this.recent(withinDays).filter((e) => !opts.slot || e.slot === opts.slot).map((e) => e.company).filter((c): c is string => Boolean(c)));
  }
  yesterdayAutoCompany(): string | null {
    const yesterday = addDays(this.today, -1);
    return this.entries.find((e) => e.day === yesterday && e.slot === "auto" && e.company)?.company ?? null;
  }
}
