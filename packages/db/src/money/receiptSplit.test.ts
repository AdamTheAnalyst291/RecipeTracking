import { describe, expect, it } from "vitest";
import { proposeSplit } from "./receiptSplit.js";

const G = "groceries";
const H = "household";

describe("proposing a split from a receipt's lines", () => {
  it("groups lines by category and shares the tax in proportion, adding up exactly to the charge", () => {
    // Lines 30.00 groceries + 10.00 household = 40.00; total 42.10, so 2.10 is tax.
    const result = proposeSplit(-4210, 4210, [
      { line: 1, priceCents: 1000, categoryId: G },
      { line: 2, priceCents: 1000, categoryId: H },
      { line: 3, priceCents: 2000, categoryId: G },
    ]);
    expect(result.problem).toBeNull();
    expect(result.extraCents).toBe(210);
    expect(result.parts).toEqual([
      { categoryId: G, lines: [1, 3], linesCents: 3000, extraCents: 158, amountCents: -3158 },
      { categoryId: H, lines: [2], linesCents: 1000, extraCents: 52, amountCents: -1052 },
    ]);
  });

  it("gives leftover cents of rounding to the largest remainders, so nothing is lost", () => {
    // 1.00 of tax over three equal thirds: 33 + 33 + 33 leaves one cent, which goes to the first.
    const result = proposeSplit(-400, 400, [
      { line: 1, priceCents: 100, categoryId: "a" },
      { line: 2, priceCents: 100, categoryId: "b" },
      { line: 3, priceCents: 100, categoryId: "c" },
    ]);
    expect(result.parts.map((p) => p.extraCents)).toEqual([34, 33, 33]);
    expect(result.parts.reduce((sum, p) => sum + p.amountCents, 0)).toBe(-400);
  });

  it("takes a discount off its own category, and shares a total below the lines as a negative extra", () => {
    // Lines 20.00 - 2.00 + 10.00 = 28.00, but the total is 27.00 (a coupon not on its own line).
    const result = proposeSplit(-2700, 2700, [
      { line: 1, priceCents: 2000, categoryId: G },
      { line: 2, priceCents: -200, categoryId: G },
      { line: 3, priceCents: 1000, categoryId: H },
    ]);
    expect(result.problem).toBeNull();
    expect(result.parts).toEqual([
      { categoryId: G, lines: [1, 2], linesCents: 1800, extraCents: -64, amountCents: -1736 },
      { categoryId: H, lines: [3], linesCents: 1000, extraCents: -36, amountCents: -964 },
    ]);
  });

  it("proposes one part when every line is in one category", () => {
    const result = proposeSplit(-1080, 1080, [
      { line: 1, priceCents: 600, categoryId: G },
      { line: 2, priceCents: 400, categoryId: G },
    ]);
    expect(result.parts).toEqual([{ categoryId: G, lines: [1, 2], linesCents: 1000, extraCents: 80, amountCents: -1080 }]);
  });

  it("says what's wrong instead of proposing when a line has no category", () => {
    const result = proposeSplit(-1000, 1000, [
      { line: 1, priceCents: 600, categoryId: G },
      { line: 2, priceCents: 400, categoryId: null },
    ]);
    expect(result.parts).toEqual([]);
    expect(result.problem).toBe("Choose a category for line 2.");
  });

  it("refuses a category whose lines come to nothing or less", () => {
    const result = proposeSplit(-1000, 1000, [
      { line: 1, priceCents: 1200, categoryId: G },
      { line: 2, priceCents: -200, categoryId: H },
    ]);
    expect(result.parts).toEqual([]);
    expect(result.problem).toBe("Line 2 comes to nothing or less in its category; move it to a category with other lines.");
    const two = proposeSplit(-1000, 1000, [
      { line: 1, priceCents: 1300, categoryId: G },
      { line: 2, priceCents: -200, categoryId: H },
      { line: 3, priceCents: -100, categoryId: H },
    ]);
    expect(two.problem).toBe("Lines 2 and 3 come to nothing or less in their category; move them to a category with other lines.");
  });

  it("refuses a charge that isn't the receipt's total, or a receipt with no lines", () => {
    expect(proposeSplit(-999, 1000, [{ line: 1, priceCents: 1000, categoryId: G }]).problem).toBe("The charge isn't the receipt's total.");
    expect(proposeSplit(-1000, 1000, []).problem).toBe("The receipt has no lines to split.");
  });
});
