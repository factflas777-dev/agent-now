import type { BrandConfig } from "../../../pipeline/src/config";
import { fontFamily } from "../theme";

export const SourceTag: React.FC<{ brand: BrandConfig; url: string; capturedAt: string | null }> = ({ brand, url, capturedAt }) => {
  const shortUrl = url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 64);
  const date = capturedAt ? capturedAt.slice(0, 10) : "";
  return (
    <div style={{ position: "absolute", left: 16, bottom: 16, maxWidth: "92%", padding: "10px 18px", borderRadius: 12, background: `${brand.colors.background}D9`, color: brand.colors.text, fontFamily: fontFamily("body"), fontWeight: 600, fontSize: 26, display: "flex", gap: 14 }}>
      <span style={{ color: brand.colors.primary }}>Source</span>
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{shortUrl}</span>
      {date ? <span style={{ color: brand.colors.muted }}>{date}</span> : null}
    </div>
  );
};
