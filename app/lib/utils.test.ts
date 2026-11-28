import { describe, it, expect } from "vitest";
import { formatCurrency } from "./utils";

describe("formatCurrency", () => {
  it("renders zero as $0.00 rather than Free", () => {
    expect(formatCurrency(0)).toBe("$0.00");
  });

  it("renders cents as dollars to two decimal places", () => {
    expect(formatCurrency(4999)).toBe("$49.99");
    expect(formatCurrency(500)).toBe("$5.00");
  });

  it("groups thousands", () => {
    expect(formatCurrency(123456789)).toBe("$1,234,567.89");
  });
});
