import { execFile } from "node:child_process";
import { renameSync, statSync } from "node:fs";

export interface CommandResult { stdout: string | Buffer; stderr: string; }
export interface CommandRunner { run(cmd: string, args: string[], opts?: { binary?: boolean; maxBuffer?: number }): Promise<CommandResult>; }

export const defaultCommandRunner: CommandRunner = {
  run(cmd, args, opts) {
    return new Promise((resolve, reject) => {
      execFile(cmd, args, { encoding: opts?.binary ? "buffer" : "utf8", maxBuffer: opts?.maxBuffer ?? 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) reject(new Error(`${cmd} failed: ${err.message}`));
        else resolve({ stdout: stdout as string | Buffer, stderr: String(stderr ?? "") });
      });
    });
  }
};

export interface MediaInfo {
  width: number; height: number; fps: number; videoCodec: string; pixFmt: string; profile: string;
  durationSec: number; sizeBytes: number; hasAudio: boolean; audioCodec: string; audioSampleRate: number;
}

function parseRatio(value: string): number {
  const [a, b] = value.split("/").map(Number);
  return a && b ? a / b : 0;
}

export function parseFfprobe(json: string): MediaInfo {
  const data = JSON.parse(json) as { streams?: Array<Record<string, unknown>>; format?: Record<string, unknown> };
  const streams = data.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video");
  const audio = streams.find((s) => s.codec_type === "audio");
  if (!video) throw new Error("ffprobe: no video stream");
  const format = data.format ?? {};
  return {
    width: Number(video.width ?? 0), height: Number(video.height ?? 0),
    fps: parseRatio(String(video.avg_frame_rate ?? "")) || parseRatio(String(video.r_frame_rate ?? "")),
    videoCodec: String(video.codec_name ?? ""), pixFmt: String(video.pix_fmt ?? ""), profile: String(video.profile ?? ""),
    durationSec: Number(format.duration ?? video.duration ?? 0), sizeBytes: Number(format.size ?? 0),
    hasAudio: Boolean(audio), audioCodec: String(audio?.codec_name ?? ""), audioSampleRate: Number(audio?.sample_rate ?? 0)
  };
}

export async function probeMedia(filePath: string, runner: CommandRunner = defaultCommandRunner): Promise<MediaInfo> {
  const out = await runner.run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath]);
  const info = parseFfprobe(String(out.stdout));
  return info.sizeBytes > 0 ? info : { ...info, sizeBytes: statSync(filePath).size };
}

export function parseMeanVolumeDb(stderr: string): number {
  const m = /mean_volume:\s*(-?[\d.]+)\s*dB/.exec(stderr);
  if (!m) throw new Error("volumedetect: mean_volume not found");
  return Number(m[1]);
}

export async function meanVolumeDb(filePath: string, runner: CommandRunner = defaultCommandRunner): Promise<number> {
  const out = await runner.run("ffmpeg", ["-hide_banner", "-nostats", "-i", filePath, "-vn", "-af", "volumedetect", "-f", "null", "-"]);
  return parseMeanVolumeDb(String(out.stderr));
}

export function frameCountFor(durationSec: number, fps: number): number { return Math.max(1, Math.round(durationSec * fps)); }

export async function extractGrayFrame(filePath: string, which: "first" | "last", durationSec: number, fps: number, runner: CommandRunner = defaultCommandRunner): Promise<Uint8Array> {
  const index = which === "first" ? 0 : Math.max(0, frameCountFor(durationSec, fps) - 1);
  const out = await runner.run("ffmpeg", ["-v", "error", "-i", filePath, "-vf", `select=eq(n\\,${index}),scale=32:32:flags=bilinear,format=gray`, "-fps_mode", "passthrough", "-frames:v", "1", "-f", "rawvideo", "pipe:1"], { binary: true });
  const buf = out.stdout as Buffer;
  if (buf.length !== 1024) throw new Error(`extractGrayFrame: expected 1024 bytes, got ${buf.length}`);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export async function extractAudioPcm(filePath: string, runner: CommandRunner = defaultCommandRunner, sampleRate = 24000): Promise<Float32Array> {
  const out = await runner.run("ffmpeg", ["-v", "error", "-i", filePath, "-vn", "-ac", "1", "-ar", String(sampleRate), "-f", "s16le", "pipe:1"], { binary: true, maxBuffer: 256 * 1024 * 1024 });
  const buf = out.stdout as Buffer;
  const n = Math.floor(buf.length / 2);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(i * 2) / 32768;
  return samples;
}

export async function remuxFaststart(filePath: string, runner: CommandRunner = defaultCommandRunner): Promise<void> {
  const tmp = `${filePath}.faststart.mp4`;
  await runner.run("ffmpeg", ["-y", "-v", "error", "-i", filePath, "-c", "copy", "-movflags", "+faststart", tmp]);
  renameSync(tmp, filePath);
}
