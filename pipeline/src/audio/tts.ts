import { KokoroTTS } from "kokoro-js";
import type { PipelineConfig } from "../config";

export interface TtsProvider {
  synthesize(text: string): Promise<{ samples: Float32Array; sampleRate: number }>;
}

export class KokoroTtsProvider implements TtsProvider {
  private model: Promise<KokoroTTS> | null = null;
  constructor(private readonly voice: PipelineConfig["voice"]) {}
  private getModel(): Promise<KokoroTTS> {
    this.model ??= KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: "q8", device: "cpu" });
    return this.model;
  }
  async synthesize(text: string): Promise<{ samples: Float32Array; sampleRate: number }> {
    const tts = await this.getModel();
    const audio = await tts.generate(text, { voice: this.voice.voice as never, speed: this.voice.speed });
    return { samples: audio.audio as Float32Array, sampleRate: audio.sampling_rate };
  }
}
