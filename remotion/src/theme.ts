export const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
export function fontFamily(kind: "headline" | "body"): string {
  return kind === "headline" ? "'Space Grotesk', 'Inter', system-ui, sans-serif" : "'Inter', system-ui, sans-serif";
}
