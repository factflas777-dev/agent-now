import { AbsoluteFill, Audio, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import type { BrandConfig } from "../../pipeline/src/config";
import { Backdrop } from "./components/Backdrop";
import { ensureFonts } from "./fonts";
import { fontFamily } from "./theme";

ensureFonts();
export const Smoke: React.FC<{ brand: BrandConfig; audioSrc?: string }> = ({ brand, audioSrc }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const progress = frame / (fps * 5);
  return (
    <AbsoluteFill>
      {audioSrc ? <Audio src={staticFile(audioSrc)} /> : null}
      <Backdrop brand={brand} />
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", gap: 30, color: brand.colors.text }}>
        <div style={{ fontFamily: fontFamily("headline"), fontWeight: 700, fontSize: 110 }}>{brand.name}</div>
        <div style={{ fontFamily: fontFamily("body"), fontWeight: 600, fontSize: 46, color: brand.colors.primary }}>Render smoke test</div>
        <div style={{ width: 600, height: 14, borderRadius: 7, background: brand.colors.muted + "44" }}>
          <div style={{ width: `${Math.round(progress * 100)}%`, height: "100%", borderRadius: 7, background: brand.colors.accent }} />
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
