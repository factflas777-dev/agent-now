import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "../src/cli";

const ROOT = process.cwd();
const readDoc = (name: string) => readFileSync(join(ROOT, "docs", name), "utf8");

describe("docs", () => {
  it("provides setup, operations and style guides with the required go-live content", () => {
    for (const name of ["setup.md", "operations.md", "style-guide.md"]) {
      const text = readDoc(name);
      expect(text.length).toBeGreaterThan(2000);
      expect(text).not.toMatch(/TODO|TBD|FIXME/);
    }
    const setup = readDoc("setup.md");
    for (const marker of [
      "OPENCODE_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY", "ZERNIO_API_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID",
      "OPENCODE_MODEL", "OPENROUTER_MODEL", "GEMINI_MODEL",
      "TELEGRAM_WEBHOOK_SECRET", "TELEGRAM_ALLOWED_USER_ID", "GITHUB_REPO", "GITHUB_DISPATCH_TOKEN", "APPROVAL_KV",
      "setup.yml", "telegram/webhook", "wrangler kv namespace create APPROVAL_KV", "wrangler secret put",
      "npm run pipeline -- preflight", "KAGGLE_USERNAME", "KAGGLE_KEY"
    ]) {
      expect(setup).toContain(marker);
    }
  });

  it("documents every CLI command, workflow and schedule in the operations runbook", () => {
    const ops = readDoc("operations.md");
    for (const command of COMMANDS) expect(ops).toContain(`pipeline -- ${command}`);
    for (const workflow of ["checks.yml", "daily.yml", "publish.yml", "maintenance.yml", "setup.yml"]) expect(ops).toContain(workflow);
    for (const marker of ["06:30 IST", "08:30 IST", "09:15 IST", "20:00 IST", "36", "0 1 * * *", "45 3 * * *", "30 14 * * *", "Telegram", "retry_platform"]) {
      expect(ops).toContain(marker);
    }
  });

  it("pins the editorial formats, disclosure and loop rules in the style guide", () => {
    const style = readDoc("style-guide.md");
    for (const marker of [
      "single_explainer", "roundup", "tool_spotlight", "containsSyntheticMedia", "closingBridgeLine", "openingHookLine",
      "6/64", "±3 dB", "50 ms", "Vaibhav Sisinty", "Varun Mayya", "not financial"
    ]) {
      expect(style).toContain(marker);
    }
  });

  it("keeps every workflow named in the docs present in the repo", () => {
    for (const name of ["checks.yml", "daily.yml", "publish.yml", "maintenance.yml", "setup.yml"]) {
      expect(existsSync(join(ROOT, ".github", "workflows", name))).toBe(true);
    }
  });
});
