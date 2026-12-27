import type { BrandConfig } from "../../pipeline/src/config";

export const DEFAULT_BRAND: BrandConfig = {
  name: "AI Brief", handle: null, tagline: "Daily AI updates in under a minute", cta: "Follow for daily AI updates.",
  disclosureText: "Narrated with an AI voice. Sources shown in the video.",
  colors: { background: "#0B1220", primary: "#22D3EE", accent: "#F59E0B", text: "#F8FAFC", muted: "#94A3B8", success: "#22C55E", danger: "#EF4444" },
  fonts: { headline: "Space Grotesk", body: "Inter" }
};
