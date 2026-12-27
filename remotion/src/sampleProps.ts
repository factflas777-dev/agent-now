import type { RenderProps } from "../../pipeline/src/render/types";
import { DEFAULT_BRAND } from "./defaultBrand";

const scene = (id: string, startSec: number, endSec: number, type: "placeholder_presenter" | "card", onScreenText: string) => ({
  id, kind: type === "card" ? "stat_card" : "presenter", startSec, endSec, narration: onScreenText, onScreenText, captionLines: [onScreenText],
  visual: type === "card" ? { type, cardData: { score: "82%" } } : { type }, audioStartSec: startSec + 0.2, audioEndSec: endSec - 0.2, asset: null
});

export const SAMPLE_PROPS: RenderProps = {
  draftId: "2026-12-27-auto-001", day: "2026-12-27", format: "single_explainer", brand: DEFAULT_BRAND,
  loop: { enabled: true, openingHookLine: "DeepSeek V4 is here.", closingBridgeLine: "And that is why open weights win.", visualLoopMotif: "neon grid pulse" },
  cta: DEFAULT_BRAND.cta, disclosureText: DEFAULT_BRAND.disclosureText, coverText: "DeepSeek V4 open weights arrive",
  width: 1080, height: 1920, fps: 30, durationSec: 12, audioSrc: "work/sample/narration.wav",
  scenes: [scene("s1", 0, 4, "placeholder_presenter", "DeepSeek V4 is here"), scene("s2", 4, 8, "card", "82 percent on the benchmark"), scene("s3", 8, 12, "placeholder_presenter", "Follow for daily AI updates")],
  captionChunks: [{ text: "DeepSeek V4", startSec: 0.2, endSec: 2, sceneId: "s1" }, { text: "is here", startSec: 2, endSec: 3.8, sceneId: "s1" }],
  wordCount: 120, targetDurationSec: 40
};
