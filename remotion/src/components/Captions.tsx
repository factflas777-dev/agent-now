import { useCurrentFrame, useVideoConfig } from "remotion";
import type { BrandConfig } from "../../../pipeline/src/config";
import type { CaptionChunk } from "../../../pipeline/src/render/types";
import { fontFamily } from "../theme";

export const Captions: React.FC<{ brand: BrandConfig; chunks: CaptionChunk[]; hiddenUntilSec?: number; hiddenFromSec?: number }> = ({ brand, chunks, hiddenUntilSec, hiddenFromSec }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const chunk = chunks.find((c) => t >= c.startSec && t < c.endSec);
  if (!chunk || (hiddenUntilSec !== undefined && t < hiddenUntilSec) || (hiddenFromSec !== undefined && t >= hiddenFromSec)) return null;
  const localFrames = (t - chunk.startSec) * fps;
  const pop = 1 + Math.max(0, 1 - localFrames / 6) * 0.08;
  return (
    <div style={{ position: "absolute", left: 64, right: 64, bottom: 360, display: "flex", justifyContent: "center" }}>
      <div style={{ transform: `scale(${pop})`, background: `${brand.colors.background}E6`, border: `3px solid ${brand.colors.primary}66`, borderRadius: 28, padding: "22px 36px", fontFamily: fontFamily("headline"), fontWeight: 700, fontSize: 62, lineHeight: 1.15, color: brand.colors.text, textAlign: "center", maxWidth: 940 }}>
        {chunk.text}
      </div>
    </div>
  );
};
