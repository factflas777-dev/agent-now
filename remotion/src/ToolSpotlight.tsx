import type { RenderProps } from "../../pipeline/src/render/types";
import { LoopBookend } from "./components/LoopBookend";
import { ReelShell } from "./components/ReelShell";
import { SafeFrame } from "./components/SafeFrame";
import { SceneVisual } from "./components/SceneVisual";
import { ensureFonts } from "./fonts";
import { fontFamily } from "./theme";

ensureFonts();
export const ToolSpotlight: React.FC<RenderProps> = (props) => (
  <ReelShell props={props}>
    {(scene, index) => {
      const bookend = props.loop.enabled ? index === 0 || index === props.scenes.length - 1 : index === 0;
      if (bookend) return <SafeFrame><LoopBookend brand={props.brand} headline={props.coverText} /></SafeFrame>;
      return (
        <SafeFrame>
          <div style={{ display: "flex", flexDirection: "column", height: "100%", gap: 24 }}>
            <div style={{ alignSelf: "flex-start", padding: "10px 22px", borderRadius: 12, background: `${props.brand.colors.primary}22`, border: `2px solid ${props.brand.colors.primary}66`, fontFamily: fontFamily("body"), fontWeight: 600, fontSize: 28, letterSpacing: 3, color: props.brand.colors.primary }}>TOOL SPOTLIGHT</div>
            <div style={{ flex: 1, minHeight: 0 }}><SceneVisual brand={props.brand} scene={scene} /></div>
          </div>
        </SafeFrame>
      );
    }}
  </ReelShell>
);
