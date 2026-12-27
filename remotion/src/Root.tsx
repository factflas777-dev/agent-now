import { Composition } from "remotion";
import { Cover } from "./Cover";
import { DEFAULT_BRAND } from "./defaultBrand";
import { Explainer } from "./Explainer";
import { ensureFonts } from "./fonts";
import { Roundup } from "./Roundup";
import { SAMPLE_PROPS } from "./sampleProps";
import { Smoke } from "./Smoke";
import { Thumb } from "./Thumb";
import { ToolSpotlight } from "./ToolSpotlight";

ensureFonts();
const reelMetadata = ({ props }: { props: { durationSec: number; fps: number; width: number; height: number } }) => ({
  durationInFrames: Math.max(1, Math.round(props.durationSec * props.fps)), fps: props.fps, width: props.width, height: props.height
});

export const RemotionRoot: React.FC = () => (
  <>
    <Composition id="Smoke" component={Smoke} width={1080} height={1920} fps={30} durationInFrames={150} defaultProps={{ brand: DEFAULT_BRAND }} />
    <Composition id="Explainer" component={Explainer} defaultProps={SAMPLE_PROPS} calculateMetadata={reelMetadata} width={1080} height={1920} fps={30} durationInFrames={360} />
    <Composition id="Roundup" component={Roundup} defaultProps={SAMPLE_PROPS} calculateMetadata={reelMetadata} width={1080} height={1920} fps={30} durationInFrames={360} />
    <Composition id="ToolSpotlight" component={ToolSpotlight} defaultProps={SAMPLE_PROPS} calculateMetadata={reelMetadata} width={1080} height={1920} fps={30} durationInFrames={360} />
    <Composition id="Cover" component={Cover} defaultProps={SAMPLE_PROPS} width={1080} height={1920} fps={30} durationInFrames={1} />
    <Composition id="Thumb" component={Thumb} defaultProps={SAMPLE_PROPS} width={1280} height={720} fps={30} durationInFrames={1} />
  </>
);
