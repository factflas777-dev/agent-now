import { expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import { buildRenderProps } from "../../src/render/props";
import { RenderPropsSchema, type AssetsManifest, type Timeline } from "../../src/render/types";
import type { DraftScript } from "../../src/editorial/schemas";

const DRAFT = "2026-12-27-auto-001";

const script: DraftScript = {
  draftId: DRAFT, format: "single_explainer", language: "en-IN",
  loop: { enabled: true, openingHookLine: "Hook.", closingBridgeLine: "Bridge.", visualLoopMotif: "neon grid pulse" },
  targetDurationSec: 40,
  scenes: [
    { id: "s1", kind: "hook", narration: "DeepSeek dropped V4.", onScreenText: "DeepSeek V4", captionLines: ["DeepSeek dropped V4."], visual: { type: "placeholder_presenter" }, durationSecEstimate: 3 },
    { id: "s2", kind: "screenshot", narration: "Look at the repo.", onScreenText: "Repo", captionLines: ["Look at the repo."], visual: { type: "source_screenshot", sourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4" }, durationSecEstimate: 5 }
  ],
  metadata: { youtubeTitle: "DeepSeek V4", youtubeDescription: "d", youtubeTags: ["ai"], instagramCaption: "c #ai #llm #deepseek", hashtags: ["#ai", "#llm", "#deepseek"], coverText: "DeepSeek V4 drops now", firstComment: "Try it?", aiDisclosureRequired: true },
  sources: [{ title: "DeepSeek GitHub", url: "https://github.com/deepseek-ai/DeepSeek-V4" }],
  claims: [{ text: "DeepSeek dropped V4.", sourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4", quote: "V4" }]
};
const timeline: Timeline = {
  draftId: DRAFT, format: "single_explainer", fps: 30, durationSec: 12.5, narrationDurationSec: 9.2, wordCount: 120,
  scenes: [
    { ...script.scenes[0]!, startSec: 0, endSec: 5, audioStartSec: 0.3, audioEndSec: 3.1 },
    { ...script.scenes[1]!, startSec: 5, endSec: 12.5, audioStartSec: 3.22, audioEndSec: 9.2 }
  ],
  captionChunks: [{ text: "DeepSeek dropped", startSec: 0.3, endSec: 1.5, sceneId: "s1" }, { text: "dropped V4", startSec: 1.5, endSec: 3.1, sceneId: "s1" }, { text: "Look at the repo", startSec: 3.22, endSec: 6, sceneId: "s2" }]
};
const assets: AssetsManifest = { draftId: DRAFT, shots: [{ sceneId: "s2", file: "assets/shot-s2.png", fallback: false, sourceUrl: "https://github.com/deepseek-ai/DeepSeek-V4", capturedAt: "2026-12-27T02:00:00.000Z" }] };

it("builds validated render props with public work paths for audio and screenshot assets", () => {
  const cfg = loadConfig(process.cwd(), {});
  const props = buildRenderProps({ cfg, day: "2026-12-27", draftId: DRAFT, script, timeline, assets, audioRelPath: "audio/narration.wav" });
  expect(props.audioSrc).toBe(`work/${DRAFT}/audio/narration.wav`);
  expect(props.scenes[0]!.asset).toBeNull();
  expect(props.scenes[1]!.asset).toMatchObject({ src: `work/${DRAFT}/assets/shot-s2.png`, fallback: false });
  expect(props.brand.name).toBe("AI Brief");
  expect(props.targetDurationSec).toBe(40);
  expect(RenderPropsSchema.parse(props)).toEqual(props);
  expect(() => RenderPropsSchema.parse({ ...props, audioSrc: "" })).toThrow();
});
