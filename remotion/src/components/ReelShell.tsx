import type { ReactNode } from "react";
import { AbsoluteFill, Audio, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import type { RenderProps, RenderScene } from "../../../pipeline/src/render/types";
import { Backdrop } from "./Backdrop";
import { BrandBug } from "./BrandBug";
import { Captions } from "./Captions";
import { ProgressStrip } from "./ProgressStrip";

export function sceneIndexAt(scenes: Array<{ startSec: number; endSec: number }>, t: number): number {
  const idx = scenes.findIndex((s) => t >= s.startSec && t < s.endSec);
  if (idx !== -1) return idx;
  return t < (scenes[0]?.startSec ?? 0) ? 0 : scenes.length - 1;
}

export const ReelShell: React.FC<{ props: RenderProps; children: (scene: RenderScene, index: number, localFrame: number) => ReactNode }> = ({ props, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const index = sceneIndexAt(props.scenes, t);
  const scene = props.scenes[index]!;
  const localFrame = Math.max(0, Math.round((t - scene.startSec) * fps));
  return (
    <AbsoluteFill style={{ width: "100%", height: "100%" }}>
      <Audio src={staticFile(props.audioSrc)} />
      <Backdrop brand={props.brand} />
      <BrandBug brand={props.brand} />
      <ProgressStrip brand={props.brand} total={props.scenes.length} current={index} />
      {children(scene, index, localFrame)}
      <Captions brand={props.brand} chunks={props.captionChunks} hiddenUntilSec={props.loop.enabled ? 1.2 : undefined} hiddenFromSec={props.loop.enabled ? props.durationSec - 1.2 : undefined} />
    </AbsoluteFill>
  );
};
