import { Composition } from "remotion";
import { DEFAULT_BRAND } from "./defaultBrand";
import { Smoke } from "./Smoke";

export const RemotionRoot: React.FC = () => (
  <>
    <Composition id="Smoke" component={Smoke} width={1080} height={1920} fps={30} durationInFrames={150} defaultProps={{ brand: DEFAULT_BRAND }} />
  </>
);
