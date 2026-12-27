import type { RenderProps } from "../../pipeline/src/render/types";
import { LoopBookend } from "./components/LoopBookend";
import { ReelShell } from "./components/ReelShell";
import { SafeFrame } from "./components/SafeFrame";
import { SceneVisual } from "./components/SceneVisual";
import { ensureFonts } from "./fonts";

ensureFonts();
export const Explainer: React.FC<RenderProps> = (props) => (
  <ReelShell props={props}>
    {(scene, index) => {
      const bookend = props.loop.enabled ? index === 0 || index === props.scenes.length - 1 : index === 0;
      return <SafeFrame>{bookend ? <LoopBookend brand={props.brand} headline={props.coverText} /> : <SceneVisual brand={props.brand} scene={scene} />}</SafeFrame>;
    }}
  </ReelShell>
);
