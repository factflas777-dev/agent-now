import type { BrandConfig } from "../../../pipeline/src/config";
import { fontFamily } from "../theme";

export const BrandBug: React.FC<{ brand: BrandConfig }> = ({ brand }) => (
  <div style={{ position: "absolute", top: 64, left: 64, display: "flex", alignItems: "center", gap: 14, fontFamily: fontFamily("headline"), fontWeight: 700, fontSize: 34, color: brand.colors.text }}>
    <span style={{ width: 18, height: 18, borderRadius: 9, background: brand.colors.primary, boxShadow: `0 0 24px ${brand.colors.primary}` }} />
    {brand.name}
  </div>
);
