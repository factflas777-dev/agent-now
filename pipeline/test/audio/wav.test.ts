import { expect, it } from "vitest";
import { decodeWav, encodeWavPcm16 } from "../../src/audio/wav";

it("round-trips 16-bit mono PCM WAV", () => {
  const input = new Float32Array([0, 0.5, -0.25, 0.999]);
  const buf = encodeWavPcm16(input, 24000);
  expect(buf.toString("ascii", 0, 4)).toBe("RIFF");
  expect(buf.toString("ascii", 8, 12)).toBe("WAVE");
  const out = decodeWav(buf);
  expect(out.sampleRate).toBe(24000);
  expect(out.channels).toBe(1);
  expect(out.samples.length).toBe(4);
  expect(out.samples[1]).toBeCloseTo(0.5, 3);
  expect(out.samples[2]).toBeCloseTo(-0.25, 3);
});
