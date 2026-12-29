import { describe, expect, it } from "vitest";
import { COUNT_UNIT, errorAgainstReference, gramsPerMlFrom, makeMeasureConvert, pendingChoices, resolveFoodMeasures, type FoodMeasures, type UnitInfo } from "./measures.js";

// Made-up foods and measures.
const units: UnitInfo[] = [
  { id: "g", kind: "mass", toBase: 1 },
  { id: "oz", kind: "mass", toBase: 28.35 },
  { id: "ml", kind: "volume", toBase: 1 },
  { id: "tsp", kind: "volume", toBase: 4.929 },
  { id: "ea", kind: "count", toBase: 1 },
];
const none = { gramsPerMl: null, gramsPerMlEstimate: false, gramsPerEach: null, gramsPerEachEstimate: false };
const cumin: FoodMeasures = { ...none, foodId: "cumin", gramsPerMl: 0.4 };
const onion: FoodMeasures = { ...none, foodId: "onion", gramsPerEach: 110, gramsPerEachEstimate: true };

describe("makeMeasureConvert", () => {
  it("turns a weight into a volume with the food's measure", () => {
    const convert = makeMeasureConvert(units, [cumin]);
    // 1 oz = 28.35 g = 70.875 ml = 14.38 tsp
    const f = convert("cumin", "oz", "tsp");
    expect(f?.factor).toBeCloseTo(28.35 / 0.4 / 4.929, 6);
    expect(f?.estimate).toBe(false);
  });

  it("goes the other way too", () => {
    const convert = makeMeasureConvert(units, [cumin]);
    expect(convert("cumin", "tsp", "g")?.factor).toBeCloseTo(4.929 * 0.4, 6);
  });

  it("has no conversion for a food with no measure, and never borrows another food's", () => {
    const convert = makeMeasureConvert(units, [cumin]);
    expect(convert("coriander", "oz", "tsp")).toBeUndefined();
    expect(convert("onion", "oz", "tsp")).toBeUndefined();
  });

  it("flags a factor that rests on an estimate", () => {
    const convert = makeMeasureConvert(units, [onion]);
    const f = convert("onion", "g", COUNT_UNIT);
    expect(f?.factor).toBeCloseTo(1 / 110, 8);
    expect(f?.estimate).toBe(true);
  });

  it("does not turn a count into a volume without both measures", () => {
    const convert = makeMeasureConvert(units, [onion]);
    expect(convert("onion", "ea", "tsp")).toBeUndefined();
  });

  it("ignores case in ids", () => {
    const convert = makeMeasureConvert(units, [{ ...cumin, foodId: "CUMIN" }]);
    expect(convert("cumin", "G", "ML")?.factor).toBeCloseTo(1 / 0.4, 8);
  });
});

describe("gramsPerMlFrom", () => {
  it("works out grams per millilitre from '1 tsp = 2 g'", () => {
    expect(gramsPerMlFrom(1, 4.929, 2)).toBeCloseTo(0.4058, 4);
  });
});

describe("errorAgainstReference", () => {
  it("is the difference as a percentage of the reference", () => {
    expect(errorAgainstReference(0.44, 0.4)).toBe(10);
    expect(errorAgainstReference(0.36, 0.4)).toBe(-10);
  });
});

describe("resolveFoodMeasures", () => {
  const flour = (chosen: string | null) => ({
    referenceFoodId: "r1",
    chosenDensityId: chosen,
    chosenEachId: null,
    measures: [
      { id: "m1", description: "cup, sifted", gramsPerMl: 0.42, gramsPerEach: null },
      { id: "m2", description: "cup, spooned", gramsPerMl: 0.5, gramsPerEach: null },
    ],
  });

  it("uses a reference measure only when it is the only one or is chosen", () => {
    expect(resolveFoodMeasures("flour", undefined, flour(null)).gramsPerMl).toBeNull();
    expect(resolveFoodMeasures("flour", undefined, flour("m2")).gramsPerMl).toBe(0.5);
    const single = { ...flour(null), measures: flour(null).measures.slice(0, 1) };
    expect(resolveFoodMeasures("flour", undefined, single).gramsPerMl).toBe(0.42);
  });

  it("lets a household value beat the reference value", () => {
    const typed = { density: { value: 0.55, estimate: false }, each: null };
    expect(resolveFoodMeasures("flour", typed, flour("m2")).gramsPerMl).toBe(0.55);
  });

  it("marks a size measure as an estimate", () => {
    const link = { referenceFoodId: "r2", chosenDensityId: null, chosenEachId: null, measures: [{ id: "e1", description: "medium", gramsPerMl: null, gramsPerEach: 110 }] };
    const m = resolveFoodMeasures("onion", undefined, link);
    expect(m.gramsPerEach).toBe(110);
    expect(m.gramsPerEachEstimate).toBe(true);
  });

  it("is empty for a food with nothing recorded", () => {
    const m = resolveFoodMeasures("x", undefined, undefined);
    expect(m.gramsPerMl).toBeNull();
    expect(m.gramsPerEach).toBeNull();
  });
});

describe("pendingChoices", () => {
  const link = {
    referenceFoodId: "r1",
    chosenDensityId: null,
    chosenEachId: null,
    measures: [
      { id: "m1", description: "cup, sifted", gramsPerMl: 0.42, gramsPerEach: null },
      { id: "m2", description: "cup, spooned", gramsPerMl: 0.5, gramsPerEach: null },
    ],
  };
  it("asks for a choice when several measures are on offer", () => {
    expect(pendingChoices(undefined, link)).toEqual(["density"]);
  });
  it("does not ask once one is chosen or a value is typed", () => {
    expect(pendingChoices(undefined, { ...link, chosenDensityId: "m1" })).toEqual([]);
    expect(pendingChoices({ density: { value: 0.4, estimate: false }, each: null }, link)).toEqual([]);
  });
});
