import type { CSSProperties, PropsWithChildren } from "react";
import { AbsoluteFill } from "remotion";

// Keeps content clear of the top brand bug and the bottom caption/reels UI zone.
export const SafeFrame: React.FC<PropsWithChildren<{ style?: CSSProperties }>> = ({ children, style }) => (
  <AbsoluteFill style={{ padding: "170px 64px 420px", display: "flex", flexDirection: "column", ...style }}>{children}</AbsoluteFill>
);
