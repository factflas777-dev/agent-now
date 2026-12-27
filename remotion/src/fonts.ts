import { continueRender, delayRender, staticFile } from "remotion";

let started = false;
export function ensureFonts(): void {
  if (started || typeof document === "undefined") return;
  started = true;
  const handle = delayRender("Loading bundled fonts");
  const defs: Array<[string, string, string]> = [
    ["Space Grotesk", "fonts/SpaceGrotesk-Bold.woff2", "700"],
    ["Space Grotesk", "fonts/SpaceGrotesk-SemiBold.woff2", "600"],
    ["Inter", "fonts/Inter-Regular.woff2", "400"],
    ["Inter", "fonts/Inter-SemiBold.woff2", "600"]
  ];
  Promise.all(defs.map(async ([family, file, weight]) => {
    const face = new FontFace(family, `url(${staticFile(file)}) format("woff2")`, { weight });
    await face.load();
    document.fonts.add(face);
  })).then(() => continueRender(handle)).catch((err) => { console.error("Font load failed", err); continueRender(handle); });
}
