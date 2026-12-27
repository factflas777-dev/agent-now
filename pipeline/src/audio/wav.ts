export const SAMPLE_RATE = 24_000;
export const GAP_SEC = 0.12;

export function encodeWavPcm16(samples: Float32Array, sampleRate: number): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    data.writeInt16LE(Math.round(s < 0 ? s * 32768 : s * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + data.length, 4); header.write("WAVE", 8); header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write("data", 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export function decodeWav(buf: Buffer): { sampleRate: number; channels: number; samples: Float32Array } {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") throw new Error("Not a WAV file");
  let offset = 12; let sampleRate = 0; let channels = 0; let bits = 0; let dataStart = -1; let dataLen = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4); const size = buf.readUInt32LE(offset + 4); const body = offset + 8;
    if (id === "fmt ") { if (buf.readUInt16LE(body) !== 1) throw new Error("Only PCM WAV supported"); channels = buf.readUInt16LE(body + 2); sampleRate = buf.readUInt32LE(body + 4); bits = buf.readUInt16LE(body + 14); }
    else if (id === "data") { dataStart = body; dataLen = Math.min(size, buf.length - body); }
    offset = body + size + (size % 2);
  }
  if (dataStart < 0 || bits !== 16 || channels < 1) throw new Error("WAV must be 16-bit PCM with a data chunk");
  const frames = Math.floor(dataLen / (2 * channels)); const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i++) { let sum = 0; for (let c = 0; c < channels; c++) sum += buf.readInt16LE(dataStart + (i * channels + c) * 2) / 32768; samples[i] = sum / channels; }
  return { sampleRate, channels, samples };
}
