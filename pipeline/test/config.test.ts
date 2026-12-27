import { describe, expect, it } from "vitest";
import { applyModelEnvOverrides, BrandSchema, loadConfig } from "../src/config";

describe("config", () => {
  it("loads repository defaults", () => {
    const cfg = loadConfig(process.cwd(), {});
    expect(cfg.brand.name).toBe("AI Brief");
    expect(cfg.models.dailyLogicalCallCap).toBe(14);
    expect(cfg.models.dailyProviderAttemptCap).toBe(30);
    expect(cfg.pipeline.loop.maxPHashDistance).toBe(6);
    expect(cfg.pipeline.formats.roundup.maxWords).toBe(190);
    expect(cfg.schedule.timezone).toBe("Asia/Kolkata");
    expect(cfg.accounts).toEqual({ youtube: "", instagram: "" });
  });

  it("applies env model overrides without mutating input", () => {
    const base = loadConfig(process.cwd(), {}).models;
    const next = applyModelEnvOverrides(base, { OPENCODE_MODEL: "opencode/big-pickle", GEMINI_MODEL: "google/gemini-3.5-flash" });
    expect(next.tiers.opencode.model).toBe("opencode/big-pickle");
    expect(base.tiers.opencode.model).toBe("opencode/deepseek-v4.1-flash-free");
  });

  it("rejects malformed brand colors", () => {
    expect(() => BrandSchema.parse({ name: "X", handle: null, tagline: "t", cta: "c", disclosureText: "d", colors: { background: "navy", primary: "#22D3EE", accent: "#F59E0B", text: "#F8FAFC", muted: "#94A3B8", success: "#22C55E", danger: "#EF4444" }, fonts: { headline: "A", body: "B" } })).toThrow();
  });
});
