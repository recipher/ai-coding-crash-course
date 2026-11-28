import { describe, it, expect } from "vitest";
import { readPeriod } from "./analytics-period";

describe("readPeriod", () => {
  it.each(["7d", "30d", "90d", "12m", "all"])("accepts %s", (value) => {
    expect(readPeriod(value)).toBe(value);
  });

  it("defaults to 30d when the period is missing", () => {
    expect(readPeriod(null)).toBe("30d");
    expect(readPeriod(undefined)).toBe("30d");
  });

  it.each(["", "1y", "7D", "all-time", "30"])(
    "falls back to 30d for invalid value %j",
    (value) => {
      expect(readPeriod(value)).toBe("30d");
    }
  );
});
