import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "remotion", "public", "fonts");
mkdirSync(out, { recursive: true });
const fonts = [
  ["@fontsource/space-grotesk/files/space-grotesk-latin-600-normal.woff2", "SpaceGrotesk-SemiBold.woff2"],
  ["@fontsource/space-grotesk/files/space-grotesk-latin-700-normal.woff2", "SpaceGrotesk-Bold.woff2"],
  ["@fontsource/inter/files/inter-latin-400-normal.woff2", "Inter-Regular.woff2"],
  ["@fontsource/inter/files/inter-latin-600-normal.woff2", "Inter-SemiBold.woff2"]
];
for (const [src, dst] of fonts) {
  const from = join(root, "node_modules", src);
  if (!existsSync(from)) throw new Error(`Missing font source: ${src}`);
  copyFileSync(from, join(out, dst));
}
for (const [pkg, dst] of [["space-grotesk", "OFL-SpaceGrotesk.txt"], ["inter", "OFL-Inter.txt"]]) {
  const dir = join(root, "node_modules", "@fontsource", pkg);
  const license = readdirSync(dir).find((f) => /^LICENSE/i.test(f));
  if (license) copyFileSync(join(dir, license), join(out, dst));
}
console.log("Fonts copied to", out);
