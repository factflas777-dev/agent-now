import type { RenderProps } from "../../pipeline/src/render/types";
import { LoopBookend } from "./components/LoopBookend";
import { ReelShell } from "./components/ReelShell";
import { SafeFrame } from "./components/SafeFrame";
import { SceneVisual } from "./components/SceneVisual";
import { ensureFonts } from "./fonts";
import { fontFamily } from "./theme";

ensureFonts();
export const Roundup: React.FC<RenderProps> = (props) => {
  const storyScenes = props.scenes.slice(1, Math.max(1, props.scenes.length - 1));
  return (
    <ReelShell props={props}>
      {(scene, index) => {
        const bookend = props.loop.enabled ? index === 0 || index === props.scenes.length - 1 : index === 0;
        if (bookend) return <SafeFrame><LoopBookend brand={props.brand} headline={props.coverText} /></SafeFrame>;
        const storyIdx = Math.min(storyScenes.length - 1, Math.max(0, index - 1));
        return (
          <SafeFrame>
            <div style={{ display: "flex", flexDirection: "column", height: "100%", gap: 28 }}>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                {storyScenes.map((s, i) => (
                  <span key={s.id} style={{ padding: "10px 20px", borderRadius: 999, fontFamily: fontFamily("headline"), fontWeight: 700, fontSize: 28, color: i === storyIdx ? props.brand.colors.background : props.brand.colors.text, background: i === storyIdx ? props.brand.colors.accent : `${props.brand.colors.muted}33` }}>
                    {i + 1}. {s.onScreenText.slice(0, 22)}
                  </span>
                ))}
              </div>
              <div style={{ flex: 1, minHeight: 0 }}><SceneVisual brand={props.brand} scene={scene} compact /></div>
            </div>
          </SafeFrame>
        );
      }}
    </ReelShell>
  );
};
