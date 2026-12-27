import type { TtsProvider } from "./tts";
import { SAMPLE_RATE } from "./wav";

export const FIXTURE_SEC_PER_WORD = 0.4;

// Deterministic offline TTS for dry runs and CI: 0.4 s per word, constant-amplitude 220 Hz sine at 24 kHz mono.
// Constant amplitude keeps the loop boundary-RMS delta ~0 dB and the final sample loud (0 ms trailing silence).
export const FixtureTtsProvider: TtsProvider = {
  async synthesize(text: string): Promise<{ samples: Float32Array; sampleRate: number }> {
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    const n = Math.max(1, Math.round(words * FIXTURE_SEC_PER_WORD * SAMPLE_RATE));
    const samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / SAMPLE_RATE);
    return { samples, sampleRate: SAMPLE_RATE };
  }
};
