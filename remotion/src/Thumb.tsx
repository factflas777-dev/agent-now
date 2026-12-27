import { AbsoluteFill } from "remotion";
import type { RenderProps } from "../../pipeline/src/render/types";
import { Backdrop } from "./components/Backdrop";
import { PresenterTile } from "./components/PresenterTile";
import { ensureFonts } from "./fonts";
import { fontFamily } from "./theme";

ensureFonts();
// Optional 1280x720 YouTube thumbnail (16:9); rendered with the same RenderProps as the reel.
export const Thumb: React.FC<RenderProps> = (props) => (
  <AbsoluteFill>
    <Backdrop brand={props.brand} />
    <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "70px 80px", gap: 50 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 28, flex: 1 }}>
        <div style={{ fontFamily: fontFamily("headline"), fontWeight: 700, fontSize: 92, lineHeight: 1.02, color: props.brand.colors.text }}>{props.coverText}</div>
        <div style={{ fontFamily: fontFamily("headline"), fontWeight: 700, fontSize: 40, color: props.brand.colors.primary }}>{props.brand.name}</div>
      </div>
      <PresenterTile brand={props.brand} size={320} frameOverride={0} />
    </div>
  </AbsoluteFill>
);
