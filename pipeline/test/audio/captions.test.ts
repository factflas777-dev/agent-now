import { describe, expect, it } from "vitest";
import { apportionDurations, chunkWords } from "../../src/audio/captions";

describe("caption chunking", () => {
  it("splits segments into balanced 2-4 word chunks preserving order", () => {
    const text = "DeepSeek just dropped V4 with three open sizes today";
    const chunks = chunkWords(text);
    expect(chunks).toEqual(["DeepSeek just dropped", "V4 with three", "open sizes today"]);
    expect(chunkWords(text).join(" ")).toBe(text);
    expect(chunkWords("Short line here").length).toBe(1);
    expect(chunkWords("One two three four five").map((c) => c.split(" ").length)).toEqual([3, 2]);
    for (const n of [5, 6, 7, 8, 9, 10, 11, 12]) {
      const words = Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
      const parts = chunkWords(words);
      expect(parts.length).toBeLessThanOrEqual(3);
      expect(parts.join(" ")).toBe(words);
      expect(parts.every((p) => { const c = p.split(" ").length; return c >= 2 && c <= 4; })).toBe(true);
    }
  });

  it("apportions durations by character count with a 0.35s minimum and exact total", () => {
    expect(apportionDurations(["aa bb", "cc dd", "ee ff"], 3)).toEqual([1, 1, 1]);
    const uneven = apportionDurations(["aaaa bbbb", "cc dd"], 1);
    expect(uneven[0]! + uneven[1]!).toBeCloseTo(1, 9);
    expect(uneven[1]!).toBeCloseTo(0.35, 9);
    expect(uneven[0]!).toBeCloseTo(0.65, 9);
    const tiny = apportionDurations(["aa", "bb", "cc"], 0.6);
    expect(tiny.every((d) => Math.abs(d - 0.2) < 1e-9)).toBe(true);
  });
});
