import { expect, it } from "vitest";
import { extractJson, JsonExtractionError } from "../../src/editorial/extractJson";

it("extracts plain, fenced and prose-wrapped JSON", () => {
  expect(extractJson('{"a":1}')).toEqual({ a: 1 });
  expect(extractJson('```json\n{"a":2}\n```')).toEqual({ a: 2 });
  expect(extractJson('Here is the plan:\n{"a":3}\nDone.')).toEqual({ a: 3 });
  expect(extractJson('\u001b[32m{"a":4}\u001b[0m')).toEqual({ a: 4 });
  expect(extractJson('prefix [1,2,3] suffix')).toEqual([1, 2, 3]);
});

it("throws JsonExtractionError when no JSON value is present", () => {
  expect(() => extractJson("no json here")).toThrow(JsonExtractionError);
  expect(() => extractJson('{"broken": ')).toThrow(JsonExtractionError);
});
