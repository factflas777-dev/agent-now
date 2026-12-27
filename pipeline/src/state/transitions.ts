import { DraftRecordSchema, type DraftRecord, type DraftStatus } from "./schemas";

// partially_published / publish_failed -> publishing is only for the manual `retry_platform` action
// (failed platforms only, via Zernio's post retry endpoint). All other edges are automatic pipeline flows.
const ALLOWED: Record<DraftStatus, readonly DraftStatus[]> = {
  planned: ["scripted", "failed"],
  scripted: ["verified", "held_fact_check", "failed"],
  verified: ["rendered", "failed"],
  rendered: ["staged", "failed"],
  staged: ["scheduled", "awaiting_approval", "failed"],
  scheduled: ["published", "partially_published", "publish_failed", "failed"],
  awaiting_approval: ["approved", "revising", "skipped", "expired", "failed"],
  approved: ["publishing", "failed"],
  revising: ["verified", "held_fact_check", "failed"],
  publishing: ["published", "partially_published", "publish_failed", "failed"],
  partially_published: ["publishing"],
  publish_failed: ["publishing"],
  published: [],
  skipped: [],
  expired: [],
  held_fact_check: [],
  failed: []
};

export function canTransition(from: DraftStatus, to: DraftStatus): boolean { return ALLOWED[from].includes(to); }
export function assertTransition(from: DraftStatus, to: DraftStatus): void {
  if (!canTransition(from, to)) throw new Error(`Invalid draft transition: ${from} -> ${to}`);
}
export function applyTransition(draft: DraftRecord, t: { to: DraftStatus; actor: string; note: string; at?: Date }): DraftRecord {
  assertTransition(draft.status, t.to);
  const at = (t.at ?? new Date()).toISOString();
  return DraftRecordSchema.parse({ ...draft, status: t.to, updatedAt: at, history: [...draft.history, { at, actor: t.actor, from: draft.status, to: t.to, note: t.note }] });
}
