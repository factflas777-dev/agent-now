import { expect, it } from "vitest";
import { parseFfprobe, parseMeanVolumeDb } from "../../src/render/media";

it("parses ffprobe streams and volumedetect mean volume", () => {
  const info = parseFfprobe(JSON.stringify({
    streams: [
      { codec_type: "video", codec_name: "h264", pix_fmt: "yuv420p", width: 1080, height: 1920, avg_frame_rate: "30/1", r_frame_rate: "30/1", profile: "High" },
      { codec_type: "audio", codec_name: "aac", sample_rate: "48000" }
    ],
    format: { duration: "42.5", size: "12345678" }
  }));
  expect(info).toMatchObject({ width: 1080, height: 1920, fps: 30, videoCodec: "h264", pixFmt: "yuv420p", profile: "High", hasAudio: true, audioCodec: "aac", audioSampleRate: 48000, durationSec: 42.5, sizeBytes: 12345678 });
  expect(parseMeanVolumeDb("[Parsed_volumedetect_0 @ 0x1] mean_volume: -16.2 dB")).toBe(-16.2);
  expect(() => parseFfprobe(JSON.stringify({ streams: [], format: {} }))).toThrow("no video stream");
});
