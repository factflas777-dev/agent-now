import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import type { DnsLookup } from "../sources/safeFetch";
import type { CapturePage } from "./service";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf: Uint8Array): number { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
export function makeGradientPng(width: number, height: number): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height); let p = 0;
  for (let y = 0; y < height; y++) {
    raw[p++] = 0;
    for (let x = 0; x < width; x++) { raw[p++] = Math.floor((x * 255) / width); raw[p++] = Math.floor((y * 255) / height); raw[p++] = ((x + y) * 7) & 255; }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", new Uint8Array())]);
}
export const fixtureLookup: DnsLookup = async () => [{ address: "93.184.216.34", family: 4 }];
// Offline CapturePage for dry runs and tests: writes a valid 720x960 PNG (> 1024 bytes) without any network or browser.
export const fixtureCapture: CapturePage = async (url, outPath) => { writeFileSync(outPath, makeGradientPng(720, 960)); return { finalUrl: url, title: "Fixture capture" }; };
