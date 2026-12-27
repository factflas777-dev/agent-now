import type { BrandConfig } from "../../../pipeline/src/config";

// Only the current middle scene is highlighted, so the hook frame and the closing bridge frame are pixel-identical (loop seam).
export const ProgressStrip: React.FC<{ brand: BrandConfig; total: number; current: number }> = ({ brand, total, current }) => {
  const middle = Array.from({ length: Math.max(0, total - 2) }, (_, i) => i + 1);
  if (middle.length === 0) return null;
  return (
    <div style={{ position: "absolute", top: 72, right: 64, display: "flex", gap: 10 }}>
      {middle.map((i) => (
        <span key={i} style={{ width: i === current ? 54 : 22, height: 10, borderRadius: 5, background: i === current ? brand.colors.accent : brand.colors.muted, opacity: i === current ? 1 : 0.45 }} />
      ))}
    </div>
  );
};
