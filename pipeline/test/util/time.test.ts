import { expect, it } from "vitest";
import { addDays, daysBetween, istDay, istInstant } from "../../src/util/time";

it("handles IST day boundaries and date math", () => {
  expect(istDay(new Date("2026-12-26T18:29:59Z"))).toBe("2026-12-26");
  expect(istDay(new Date("2026-12-26T18:30:00Z"))).toBe("2026-12-27");
  expect(istInstant("2026-12-27", "08:30").toISOString()).toBe("2026-12-27T03:00:00.000Z");
  expect(addDays("2026-12-27", -1)).toBe("2026-12-26");
  expect(daysBetween("2026-12-20", "2026-12-27")).toBe(7);
});
