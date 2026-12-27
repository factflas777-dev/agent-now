import { expect, it } from "vitest";
import { loadSources } from "../../src/sources/registry";

it("loads exactly the 63 Appendix A sources", () => {
  const sources = loadSources(process.cwd());
  expect(sources).toHaveLength(63);
  expect(new Set(sources.map((s) => s.id)).size).toBe(63);
  expect(new Set(sources.map((s) => s.url)).size).toBe(63);
  expect(sources.filter((s) => s.contextOnly).length).toBe(11);
  expect(sources.find((s) => s.id === "openai_news")?.official).toBe(true);
});
