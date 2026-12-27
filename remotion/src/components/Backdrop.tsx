import type { CSSProperties } from "react";
import { AbsoluteFill } from "remotion";
import type { BrandConfig } from "../../../pipeline/src/config";

// Deliberately frame-independent: the first and last frame must share the same backdrop for the loop seam.
export const Backdrop: React.FC<{ brand: BrandConfig }> = ({ brand }) => {
  const style: CSSProperties = { backgroundColor: brand.colors.background };
  return (
    <AbsoluteFill style={style}>
      <AbsoluteFill style={{ background: `radial-gradient(circle at 28% 18%, ${brand.colors.primary}33, transparent 55%), radial-gradient(circle at 80% 72%, ${brand.colors.accent}26, transparent 50%)` }} />
      <AbsoluteFill style={{ opacity: 0.08, backgroundImage: `linear-gradient(${brand.colors.primary} 1px, transparent 1px), linear-gradient(90deg, ${brand.colors.primary} 1px, transparent 1px)`, backgroundSize: "90px 90px" }} />
    </AbsoluteFill>
  );
};
