import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { encodeWavPcm16 } from "../audio/wav";
import { loadConfig } from "../config";
import { createRemotionBackend, type RemotionBackend } from "./backend";
import { probeMedia } from "./media";

export async function runSmokeRender(opts: { repoRoot?: string; workDir?: string; backend?: RemotionBackend } = {}): Promise<{ output: string; info: Awaited<ReturnType<typeof probeMedia>> }> {
  const repoRoot = opts.repoRoot ?? process.cwd();
  const workDir = opts.workDir ?? join(repoRoot, "work", "smoke");
  const publicDir = join(workDir, "public");
  mkdirSync(join(publicDir, "work", "smoke"), { recursive: true });
  const sr = 48000;
  const tone = new Float32Array(sr * 5);
  for (let i = 0; i < tone.length; i++) tone[i] = 0.12 * Math.sin((2 * Math.PI * 330 * i) / sr);
  writeFileSync(join(publicDir, "work", "smoke", "tone.wav"), encodeWavPcm16(tone, sr));
  const backend = opts.backend ?? createRemotionBackend({ repoRoot, publicDir });
  const output = join(workDir, "smoke.mp4");
  const brand = loadConfig(repoRoot, {}).brand;
  await backend.renderVideo({ compositionId: "Smoke", inputProps: { brand, audioSrc: "work/smoke/tone.wav" }, outputLocation: output, width: 1080, height: 1920, scale: 1, crf: 28, audioBitrate: "128k", concurrency: 2 });
  const info = await probeMedia(output);
  if (info.width !== 1080 || info.height !== 1920 || Math.abs(info.fps - 30) > 0.01 || info.videoCodec !== "h264" || !info.hasAudio) throw new Error(`Smoke render failed contract: ${JSON.stringify(info)}`);
  return { output, info };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSmokeRender().then(({ output, info }) => console.log(`Smoke render OK: ${output}`, JSON.stringify(info))).catch((err) => { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); });
}
