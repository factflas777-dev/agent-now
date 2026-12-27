import { Img, staticFile } from "remotion";
import type { BrandConfig } from "../../../pipeline/src/config";
import type { RenderScene } from "../../../pipeline/src/render/types";
import { fontFamily } from "../theme";
import { PresenterTile } from "./PresenterTile";
import { SourceTag } from "./SourceTag";

export const SceneVisual: React.FC<{ brand: BrandConfig; scene: RenderScene; compact?: boolean }> = ({ brand, scene, compact }) => {
  const { visual } = scene;
  if (visual.type === "source_screenshot" && scene.asset?.src) {
    return (
      <div style={{ position: "relative", width: "100%", height: "100%", borderRadius: 28, overflow: "hidden", border: `4px solid ${brand.colors.primary}66`, background: brand.colors.background, boxShadow: "0 20px 60px #00000066" }}>
        <Img src={staticFile(scene.asset.src)} style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "top center" }} />
        <SourceTag brand={brand} url={scene.asset.sourceUrl ?? visual.sourceUrl ?? ""} capturedAt={scene.asset.capturedAt} />
      </div>
    );
  }
  if (visual.type === "card" || visual.type === "source_screenshot" || ["stat_card", "compare_card", "quote_card", "source"].includes(scene.kind)) {
    const rows = Object.entries(visual.cardData ?? {});
    return (
      <div style={{ width: "100%", height: "100%", borderRadius: 32, padding: compact ? "44px 40px" : "54px 50px", background: `linear-gradient(145deg, ${brand.colors.background}F2, ${brand.colors.background}CC)`, border: `4px solid ${brand.colors.primary}55`, display: "flex", flexDirection: "column", justifyContent: "center", gap: 30 }}>
        <div style={{ fontFamily: fontFamily("headline"), fontWeight: 700, fontSize: compact ? 66 : 78, lineHeight: 1.05, color: brand.colors.text }}>{scene.onScreenText}</div>
        {rows.slice(0, 4).map(([k, v]) => (
          <div key={k} style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 20, borderTop: `2px solid ${brand.colors.muted}33`, paddingTop: 18 }}>
            <span style={{ fontFamily: fontFamily("body"), fontWeight: 600, fontSize: 36, color: brand.colors.muted }}>{k}</span>
            <span style={{ fontFamily: fontFamily("headline"), fontWeight: 700, fontSize: 52, color: brand.colors.accent, textAlign: "right" }}>{String(v)}</span>
          </div>
        ))}
        {visual.type === "source_screenshot" ? <div style={{ fontFamily: fontFamily("body"), fontWeight: 600, fontSize: 30, color: brand.colors.muted }}>Screenshot unavailable — showing the key point</div> : null}
      </div>
    );
  }
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 44 }}>
      <PresenterTile brand={brand} size={compact ? 260 : 330} />
      <div style={{ fontFamily: fontFamily("headline"), fontWeight: 700, fontSize: 76, lineHeight: 1.08, color: brand.colors.text, textAlign: "center", maxWidth: 900 }}>{scene.onScreenText}</div>
    </div>
  );
};
