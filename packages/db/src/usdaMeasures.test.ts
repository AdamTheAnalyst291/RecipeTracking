import { describe, expect, it } from "vitest";
import { parseCsv, readUsdaMeasures, volumeUnitOf } from "./usdaMeasures.js";

// Tiny made-up files in the shape of the USDA CSVs. The values are invented.
const foods = parseCsv(`fdc_id,data_type,description\n1,sr_legacy_food,"Spices, cumin seed"\n2,sr_legacy_food,"Onions, raw"\n3,sr_legacy_food,"Bread, white"\n4,sr_legacy_food,Water\n`);
const units = parseCsv(`id,name\n1000,cup\n1001,tablespoon\n1002,teaspoon\n9999,undetermined\n1003,slice\n`);
const portions = parseCsv(
  [
    "id,fdc_id,seq_num,amount,measure_unit_id,portion_description,modifier,gram_weight,data_points",
    "1,1,1,1,1002,,,2.1,8", // 1 teaspoon, named by measure_unit
    "2,2,1,1,9999,,\"medium (2-1/2\"\" dia)\",110,", // a named size, unit undetermined
    "3,2,2,1,1000,,\"chopped\",160,3", // 1 cup chopped
    "4,3,1,1,1003,,,28,5", // a slice: dropped
    "5,1,2,1,9999,\"tbsp, ground\",,6.3,2", // unit only in the description
    "6,4,1,0,1000,,,10,", // invalid amount
    "7,9,1,1,1000,,,10,", // unknown food
  ].join("\n"),
);

describe("parseCsv", () => {
  it("handles quotes, doubled quotes, commas and newlines inside quotes, and a BOM", () => {
    const rows = parseCsv('\ufeffa,b\n"x, y","say ""hi"""\r\n"line\nbreak",z\n');
    expect(rows).toEqual([
      { a: "x, y", b: 'say "hi"' },
      { a: "line\nbreak", b: "z" },
    ]);
  });
});

describe("volumeUnitOf", () => {
  it("names the volume units and nothing else", () => {
    expect(volumeUnitOf("cup, chopped")).toBe("cup");
    expect(volumeUnitOf("tbsp")).toBe("tbsp");
    expect(volumeUnitOf("Teaspoon")).toBe("tsp");
    expect(volumeUnitOf("fl oz")).toBe("fl oz");
    expect(volumeUnitOf("slice")).toBeUndefined();
    expect(volumeUnitOf("cupcake")).toBeUndefined();
  });
});

describe("readUsdaMeasures", () => {
  it("keeps volume and named-size measures, and drops the rest with a count of why", () => {
    const report = readUsdaMeasures(foods, portions, units);
    expect(report.portions).toEqual({ read: 7, volume: 3, size: 1, otherUnit: 1, weak: 0, invalid: 2 });
    expect(report.foods.map((f) => f.name)).toEqual(["Spices, cumin seed", "Onions, raw"]);
  });

  it("works out grams per millilitre from the unit named in measure_unit or in the description", () => {
    const cumin = readUsdaMeasures(foods, portions, units).foods[0];
    expect(cumin?.measures).toHaveLength(2);
    expect(cumin?.measures[0]?.gramsPerMl).toBeCloseTo(2.1 / 4.92892159, 5);
    expect(cumin?.measures[1]?.gramsPerMl).toBeCloseTo(6.3 / 14.78676478, 5);
  });

  it("keeps a named size as grams per each, never as a density", () => {
    const onion = readUsdaMeasures(foods, portions, units).foods[1];
    const size = onion?.measures.find((m) => m.gramsPerEach !== null);
    expect(size).toMatchObject({ gramsPerEach: 110, gramsPerMl: null });
    expect(onion?.measures.find((m) => m.gramsPerMl !== null)?.gramsPerMl).toBeCloseTo(160 / 236.5882365, 5);
  });

  it("drops weak rows by the cutoff it is given, and keeps rows that don't say how many", () => {
    const report = readUsdaMeasures(foods, portions, units, { minDataPoints: 5 });
    expect(report.portions.weak).toBe(2); // the 3-sample and 2-sample rows go; 8 and the blank ones stay
    expect(report.portions.volume).toBe(1); // only the 8-sample teaspoon row survives
    expect(report.portions.size).toBe(1); // the size row doesn't say how many, so it stays
  });

  it("fails loudly, naming the columns it found, when a file has changed shape", () => {
    expect(() => readUsdaMeasures(foods, parseCsv("fdc_id,amount\n1,1\n"), units)).toThrow(/food_portion\.csv has no column gram_weight \(it has: fdc_id, amount\)/);
  });
});

describe("a cutoff on a file with no data_points column", () => {
  it("fails instead of quietly dropping nothing", () => {
    const noCounts = parseCsv("fdc_id,amount,measure_unit_id,gram_weight\n1,1,1002,2.1\n");
    expect(() => readUsdaMeasures(foods, noCounts, units, { minDataPoints: 3 })).toThrow(/no column data_points/);
    expect(() => readUsdaMeasures(foods, noCounts, units)).not.toThrow();
  });
});
