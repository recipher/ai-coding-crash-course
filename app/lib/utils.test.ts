import { describe, it, expect } from "vitest";
import { formatCurrency, formatPrice } from "./utils";

describe("formatCurrency", () => {
  it("renders zero as $0.00", () => {
    expect(formatCurrency(0)).toBe("$0.00");
  });

  it("renders dollars to two decimal places", () => {
    expect(formatCurrency(4999)).toBe("$49.99");
    expect(formatCurrency(5000)).toBe("$50.00");
    expect(formatCurrency(5)).toBe("$0.05");
  });

  it("groups thousands", () => {
    expect(formatCurrency(123456789)).toBe("$1,234,567.89");
  });

  it("leaves formatPrice rendering Free", () => {
    expect(formatPrice(0)).toBe("Free");
  });
});
