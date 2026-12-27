export class JsonExtractionError extends Error {}

const ESC = String.fromCharCode(27);
const ANSI_RE = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");

function stripAnsi(text: string): string { return text.replace(ANSI_RE, ""); }

function tryParse(candidate: string): unknown | undefined {
  try { return JSON.parse(candidate) as unknown; } catch { return undefined; }
}

export function extractJson(text: string): unknown {
  const cleaned = stripAnsi(text).trim();
  const fenced = [...cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1]!.trim());
  for (const candidate of [...fenced, cleaned]) {
    const direct = tryParse(candidate);
    if (direct !== undefined) return direct;
  }
  for (const candidate of [cleaned, ...fenced]) {
    for (const [open, close] of [["{", "}"], ["[", "]"]] as const) {
      const start = candidate.indexOf(open); const end = candidate.lastIndexOf(close);
      if (start >= 0 && end > start) {
        const parsed = tryParse(candidate.slice(start, end + 1));
        if (parsed !== undefined) return parsed;
      }
    }
  }
  throw new JsonExtractionError("No valid JSON value found in model output");
}
