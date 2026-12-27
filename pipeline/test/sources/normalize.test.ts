import { expect, it } from "vitest";
import { canonicalizeUrl, extractEntities, normalizeTitle, sanitizeText } from "../../src/sources/normalize";

it("canonicalizes tracking, mobile hosts, trailing slashes and query order", () => {
  expect(canonicalizeUrl("https://m.Example.com/post/?utm_source=x&b=2&a=1#top")).toBe("https://example.com/post?a=1&b=2");
  expect(canonicalizeUrl("https://www.example.com/")).toBe("https://example.com/");
});

it("sanitizes text and extracts company/model/repo entities", () => {
  expect(sanitizeText("<p>Hello&nbsp; <b>world</b></p>", 100)).toBe("Hello world");
  expect(normalizeTitle("  DeepSeek's NEW Model: V4!! ")).toBe("deepseek s new model v4");
  const e = extractEntities("DeepSeek releases DeepSeek-V4 on GitHub", "https://github.com/deepseek-ai/DeepSeek-V4", "benchmark");
  expect(e.company).toBe("deepseek");
  expect(e.entities).toEqual(expect.arrayContaining(["company:deepseek", "gh:deepseek-ai/deepseek-v4", "model:deepseek-v4"]));
});
