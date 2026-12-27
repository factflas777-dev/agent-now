import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "../config";
import type { DraftScript } from "../editorial/schemas";
import { type CaptionChunk, TimelineSchema, type Timeline } from "../render/types";
import { type DraftRecord } from "../state/schemas";
import { listDrafts, writeDraft } from "../state/store";
import { applyTransition } from "../state/transitions";
import { readJson, writeJsonAtomic } from "../util/files";
import { apportionDurations, chunkWords } from "./captions";
import { matchBoundaryRms } from "./math";
import { KokoroTtsProvider, type TtsProvider } from "./tts";
import { decodeWav, encodeWavPcm16, GAP_SEC, SAMPLE_RATE } from "./wav";

export { matchBoundaryRms, rmsDb } from "./math";
export type { TtsProvider } from "./tts";

export class TtsFailureError extends Error {}

export interface TimelineInputSegment { sceneId: string; text: string; samples: Float32Array; sampleRate: number; }

export function resampleLinear(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return samples;
  const ratio = fromRate / toRate; const outLen = Math.max(1, Math.round(samples.length / ratio)); const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio; const i0 = Math.floor(pos); const i1 = Math.min(samples.length - 1, i0 + 1); const frac = pos - i0;
    out[i] = (samples[i0] ?? 0) * (1 - frac) + (samples[i1] ?? 0) * frac;
  }
  return out;
}

export function buildTimeline(input: { draftId: string; format: Timeline["format"]; script: DraftScript; segments: TimelineInputSegment[]; fps?: number }): { timeline: Timeline; pcm: Float32Array; sampleRate: number } {
  const fps = input.fps ?? 30; const sr = SAMPLE_RATE; const gapSamples = Math.round(GAP_SEC * sr);
  const parts: Float32Array[] = []; let cursor = 0; let speechSamples = 0;
  const chunksOut: CaptionChunk[] = [];
  const times = new Map<string, { audioStartSec: number; audioEndSec: number }>();
  for (const scene of input.script.scenes) {
    const sceneSegs = input.segments.filter((s) => s.sceneId === scene.id);
    if (sceneSegs.length === 0) throw new Error(`No TTS segments for scene ${scene.id}`);
    for (const seg of sceneSegs) {
      const audio = resampleLinear(seg.samples, seg.sampleRate, sr);
      if (cursor > 0) { parts.push(new Float32Array(gapSamples)); cursor += gapSamples; }
      const startSample = cursor; const startSec = startSample / sr; const durSec = audio.length / sr;
      const textChunks = chunkWords(seg.text); const durs = apportionDurations(textChunks, durSec);
      let offset = startSec;
      for (let i = 0; i < textChunks.length; i++) { const d = durs[i]!; chunksOut.push({ text: textChunks[i]!, startSec: offset, endSec: offset + d, sceneId: scene.id }); offset += d; }
      const prev = times.get(scene.id);
      times.set(scene.id, { audioStartSec: prev ? prev.audioStartSec : startSec, audioEndSec: startSec + durSec });
      parts.push(audio); cursor += audio.length; speechSamples += audio.length;
    }
  }
  const rawDurationSec = cursor / sr;
  const frames = Math.max(1, Math.ceil(rawDurationSec * fps - 1e-9)); const durationSec = frames / fps;
  const sceneStarts = input.script.scenes.map((s, i) => (i === 0 ? 0 : times.get(s.id)!.audioStartSec));
  const scenes = input.script.scenes.map((s, i) => {
    const t = times.get(s.id)!;
    const startSec = sceneStarts[i]!;
    const endSec = i + 1 < input.script.scenes.length ? sceneStarts[i + 1]! : durationSec;
    return { id: s.id, kind: s.kind, startSec, endSec, narration: s.narration, onScreenText: s.onScreenText, captionLines: s.captionLines, visual: s.visual, audioStartSec: t.audioStartSec, audioEndSec: t.audioEndSec };
  });
  const pcm = new Float32Array(cursor); let w = 0; for (const part of parts) { pcm.set(part, w); w += part.length; }
  const wordCount = input.script.scenes.reduce((n, s) => n + (s.narration.trim().split(/\s+/).filter(Boolean).length), 0);
  const timeline = TimelineSchema.parse({ draftId: input.draftId, format: input.format, fps, durationSec, narrationDurationSec: speechSamples / sr, wordCount, scenes, captionChunks: chunksOut });
  return { timeline, pcm, sampleRate: sr };
}

export function renderSrt(chunks: CaptionChunk[]): string {
  const ts = (sec: number): string => { const ms = Math.max(0, Math.round(sec * 1000)); const h = Math.floor(ms / 3_600_000); const m = Math.floor((ms % 3_600_000) / 60_000); const s = Math.floor((ms % 60_000) / 1000); const r = ms % 1000; return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(r).padStart(3, "0")}`; };
  return chunks.map((c, i) => `${i + 1}\n${ts(c.startSec)} --> ${ts(c.endSec)}\n${c.text}\n`).join("\n");
}

export function renderTranscript(script: DraftScript): string {
  const lines = [script.metadata.youtubeTitle, "", ...script.scenes.map((s) => `[${s.kind}] ${s.narration}`), "", "Sources:", ...script.sources.map((s) => `- ${s.title}: ${s.url}`)];
  return `${lines.join("\n")}\n`;
}

function runCommand(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024 }, (err, _stdout, stderr) => (err ? reject(new Error(`${cmd} failed: ${err.message} ${String(stderr).slice(0, 300)}`)) : resolve()));
  });
}

export async function runAudioStage(args: { cfg: AppConfig; rootDir: string; workDir: string; day: string; draftId?: string; tts?: TtsProvider; normalize?: (rawWavPath: string, outWavPath: string) => Promise<void>; now?: Date }): Promise<Array<{ draftId: string; ok: boolean; durationSec?: number; error?: string }>> {
  const { cfg, rootDir, workDir, day } = args;
  const tts = args.tts ?? new KokoroTtsProvider(cfg.pipeline.voice);
  const normalize = args.normalize ?? (async (raw: string, out: string) => {
    await runCommand("ffmpeg", ["-y", "-i", raw, "-af", `loudnorm=I=${cfg.pipeline.voice.loudnessLufs}:TP=${cfg.pipeline.voice.truePeakDbtp}:LRA=11`, "-ar", String(cfg.pipeline.voice.sampleRateHz), "-ac", "1", "-c:a", "pcm_s16le", out]);
  });
  const results: Array<{ draftId: string; ok: boolean; durationSec?: number; error?: string }> = [];
  for (const draft of listDrafts(rootDir).filter((d) => d.day === day && d.status === "verified" && (!args.draftId || d.draftId === args.draftId))) {
    try {
      const contentDir = join(rootDir, "content", day, draft.draftId);
      const script = readJson<DraftScript>(join(contentDir, "script.json"));
      const segments: TimelineInputSegment[] = [];
      for (const scene of script.scenes) for (const line of scene.captionLines) {
        let audio: { samples: Float32Array; sampleRate: number };
        try { audio = await tts.synthesize(line); } catch (err) { throw new TtsFailureError(`TTS failed for scene ${scene.id}: ${err instanceof Error ? err.message : String(err)}`); }
        if (!audio.samples.length) throw new TtsFailureError(`TTS returned empty audio for scene ${scene.id}`);
        segments.push({ sceneId: scene.id, text: line, samples: audio.samples, sampleRate: audio.sampleRate });
      }
      const built = buildTimeline({ draftId: draft.draftId, format: draft.format, script, segments, fps: cfg.pipeline.render.fps });
      const draftWork = join(workDir, draft.draftId); const audioDir = join(draftWork, "audio"); mkdirSync(audioDir, { recursive: true });
      const rawPath = join(audioDir, "raw.wav"); const outPath = join(audioDir, "narration.wav");
      writeFileSync(rawPath, encodeWavPcm16(built.pcm, built.sampleRate));
      await normalize(rawPath, outPath);
      if (script.loop.enabled) {
        const decoded = decodeWav(readFileSync(outPath));
        matchBoundaryRms(decoded.samples, decoded.sampleRate, 0.1, Math.max(0.1, cfg.pipeline.loop.maxBoundaryRmsDeltaDb - 0.5));
        writeFileSync(outPath, encodeWavPcm16(decoded.samples, decoded.sampleRate));
      }
      writeJsonAtomic(join(draftWork, "timeline.json"), built.timeline);
      writeFileSync(join(contentDir, "captions.srt"), renderSrt(built.timeline.captionChunks), "utf8");
      writeFileSync(join(contentDir, "transcript.txt"), renderTranscript(script), "utf8");
      results.push({ draftId: draft.draftId, ok: true, durationSec: built.timeline.durationSec });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const failed: DraftRecord = { ...applyTransition(draft, { to: "failed", actor: "audio", note: message.slice(0, 280), at: args.now ?? new Date() }), failureReason: message.slice(0, 300) };
      writeDraft(rootDir, failed);
      results.push({ draftId: draft.draftId, ok: false, error: message });
    }
  }
  return results;
}
