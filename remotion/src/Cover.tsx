import { AbsoluteFill } from "remotion";
import type { RenderProps } from "../../pipeline/src/render/types";
import { Backdrop } from "./components/Backdrop";
import { PresenterTile } from "./components/PresenterTile";
import { SafeFrame } from "./components/SafeFrame";
import { ensureFonts } from "./fonts";
import { fontFamily } from "./theme";

ensureFonts();
export const Cover: React.FC<RenderProps> = (props) => (
  <AbsoluteFill>
    <Backdrop brand={props.brand} />
    <SafeFrame style={{ justifyContent: "center", alignItems: "center", gap: 44 }}>
      <div style={{ fontFamily: fontFamily("body"), fontWeight: 600, fontSize: 34, letterSpacing: 6, textTransform: "uppercase", color: props.brand.colors.accent }}>{props.format.replace(/_/g, " ")}</div>
      <div style={{ fontFamily: fontFamily("headline"), fontWeight: 700, fontSize: 116, lineHeight: 1.02, textAlign: "center", color: props.brand.colors.text }}>{props.coverText}</div>
      <PresenterTile brand={props.brand} size={260} frameOverride={0} />
      <div style={{ fontFamily: fontFamily("headline"), fontWeight: 700, fontSize: 44, color: props.brand.colors.primary }}>{props.brand.name}</div>
    </SafeFrame>
  </AbsoluteFill>
);
