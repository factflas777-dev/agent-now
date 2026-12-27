import type { DraftFormat } from "../state/schemas";

export const COMPOSITION_IDS = { single_explainer: "Explainer", roundup: "Roundup", tool_spotlight: "ToolSpotlight", cover: "Cover", thumb: "Thumb", smoke: "Smoke" } as const;
export function compositionIdFor(format: DraftFormat): (typeof COMPOSITION_IDS)[DraftFormat] { return COMPOSITION_IDS[format]; }
