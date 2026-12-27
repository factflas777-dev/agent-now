import { expect, it } from "vitest";
import { compositionIdFor } from "../../src/render/compositions";
import { RenderPropsSchema } from "../../src/render/types";
import { SAMPLE_PROPS } from "../../../remotion/src/sampleProps";

it("maps formats to Remotion composition ids and ships valid sample props", () => {
  expect(compositionIdFor("single_explainer")).toBe("Explainer");
  expect(compositionIdFor("roundup")).toBe("Roundup");
  expect(compositionIdFor("tool_spotlight")).toBe("ToolSpotlight");
  expect(RenderPropsSchema.parse(SAMPLE_PROPS)).toEqual(SAMPLE_PROPS);
});
