import type { BrandConfig } from "../../../pipeline/src/config";
import { fontFamily } from "../theme";
import { PresenterTile } from "./PresenterTile";

// Used for both the opening hook scene and the closing bridge scene when loop.enabled: identical pixels on both ends.
export const LoopBookend: React.FC<{ brand: BrandConfig; headline: string; size?: number; fontSize?: number }> = ({ brand, headline, size = 320, fontSize = 84 }) => (
  <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 44 }}>
    <PresenterTile brand={brand} size={size} frameOverride={0} />
    <div style={{ fontFamily: fontFamily("headline"), fontWeight: 700, fontSize, lineHeight: 1.06, color: brand.colors.text, textAlign: "center", maxWidth: 920 }}>{headline}</div>
  </div>
);
