import { describe, expect, it } from "vitest";
import { calculateNeeds, type PlannedLine, type StockLine } from "./shoppingNeeds.js";

// Made-up units and foods; ids are short strings.
const G = { unitId: "g", unit: "g", kind: "mass" };
const KG = { unitId: "kg", unit: "kg", kind: "mass" };
const TBSP = { unitId: "tbsp", unit: "tbsp", kind: "volume" };
const TSP = { unitId: "tsp", unit: "tsp", kind: "volume" };
const EA = { unitId: "ea", unit: "ea", kind: "count" };
const CLOVE = { unitId: "clove", unit: "clove", kind: "clove" };
const HEAD = { unitId: "head", unit: "head", kind: "head" };

const OZ = { unitId: "oz", unit: "oz", kind: "mass" };
const factors: Record<string, number> = { "kg>g": 1000, "g>kg": 0.001, "oz>g": 28.35, "g>oz": 1 / 28.35, "tbsp>tsp": 3, "tsp>tbsp": 1 / 3 };
const convert = (from: string, to: string): number | undefined => (from === to ? 1 : factors[`${from}>${to}`]);

const line = (food: string, quantity: number | null, unit: typeof G | null, recipeServings: number | null, plannedServings: number): PlannedLine => ({
  foodId: food.toLowerCase(),
  food,
  quantity,
  unitId: unit?.unitId ?? null,
  unit: unit?.unit ?? null,
  unitKind: unit?.kind ?? null,
  recipeServings,
  plannedServings,
});
const stock = (food: string, quantity: number, unit: typeof G): StockLine => ({
  foodId: food.toLowerCase(),
  quantity,
  unitId: unit.unitId,
  unit: unit.unit,
  unitKind: unit.kind,
});
const summary = (needs: ReturnType<typeof calculateNeeds>) => needs.map((n) => `${n.food}: ${n.quantity ?? "-"} ${n.unit ?? ""}`.trim());

describe("calculateNeeds", () => {
  it("scales each recipe line by planned servings over recipe servings", () => {
    const needs = calculateNeeds([line("Lentils", 400, G, 4, 8), line("Flour", 300, G, null, 3)], [], convert);
    expect(summary(needs)).toEqual(["Flour: 300 g", "Lentils: 800 g"]);
  });

  it("sums a food across recipes, converting to the first unit seen", () => {
    const needs = calculateNeeds([line("Oil", 1, TBSP, 2, 2), line("Oil", 3, TSP, 2, 2), line("Rice", 1, KG, 1, 1), line("Rice", 500, G, 1, 1)], [], convert);
    expect(summary(needs)).toEqual(["Oil: 2 tbsp", "Rice: 1.5 kg"]);
  });

  it("lists unit kinds that can't be added together as separate lines", () => {
    const needs = calculateNeeds([line("Onion", 2, EA, 2, 2), line("Onion", 150, G, 2, 2)], [], convert);
    expect(summary(needs)).toEqual(["Onion: 2 ea", "Onion: 150 g"]);
  });

  it("leaves off a staple that is in stock, converting stock to the needed unit", () => {
    const needs = calculateNeeds([line("Lentils", 800, G, 1, 1)], [stock("Lentils", 1, KG)], convert);
    expect(needs).toEqual([]);
  });

  it("subtracts partial stock and only needs the rest", () => {
    const needs = calculateNeeds([line("Flour", 300, G, 1, 1)], [stock("Flour", 100, G)], convert);
    expect(summary(needs)).toEqual(["Flour: 200 g"]);
  });

  it("keeps a food with no stock record and a staple that has run out", () => {
    const needs = calculateNeeds([line("Honey", 2, TBSP, 1, 1), line("Flour", 100, G, 1, 1)], [stock("Flour", 0, G)], convert);
    expect(summary(needs)).toEqual(["Flour: 100 g", "Honey: 2 tbsp"]);
  });

  it("doesn't take stock counted in another kind of unit off the need", () => {
    const needs = calculateNeeds([line("Onion", 2, EA, 1, 1)], [stock("Onion", 500, G)], convert);
    expect(summary(needs)).toEqual(["Onion: 2 ea"]);
  });

  it("never adds cloves to heads, or takes either off the other or off a bare count", () => {
    const lines = [line("Garlic", 3, CLOVE, 1, 1), line("Garlic", 1, HEAD, 1, 1), line("Garlic", 2, null, 1, 1), line("Garlic", 1, EA, 1, 1)];
    const needs = calculateNeeds(lines, [stock("Garlic", 2, CLOVE)], convert);
    expect(summary(needs).sort()).toEqual(["Garlic: 1 clove", "Garlic: 1 ea", "Garlic: 1 head", "Garlic: 2"]);
  });

  it("takes stock counted in each off a line written with no unit", () => {
    const needs = calculateNeeds([line("Onion", 2, null, 1, 1), line("Egg", 6, null, 1, 1)], [stock("Onion", 3, EA), stock("Egg", 4, EA)], convert);
    expect(summary(needs)).toEqual(["Egg: 2"]);
    expect(calculateNeeds([line("Onion", 2, null, 1, 1)], [stock("Onion", 500, G)], convert)).toHaveLength(1);
  });

  it("uses stock once across lines of one food, not once per recipe", () => {
    const needs = calculateNeeds([line("Flour", 300, G, 1, 1), line("Flour", 300, G, 1, 1)], [stock("Flour", 500, G)], convert);
    expect(summary(needs)).toEqual(["Flour: 100 g"]);
  });

  it("keeps 'to taste' foods without an amount, unless the food already has one", () => {
    const needs = calculateNeeds(
      [line("Salt", null, null, 1, 1), line("Pepper", null, null, 1, 1), line("Pepper", 2, G, 1, 1)],
      [],
      convert,
    );
    expect(summary(needs)).toEqual(["Pepper: 2 g", "Salt: -"]);
  });

  it("leaves a no-amount food off while its staple is in stock", () => {
    const needs = calculateNeeds([line("Salt", null, null, 1, 1)], [stock("Salt", 500, G)], convert);
    expect(needs).toEqual([]);
  });

  it("rounds away floating-point noise", () => {
    const needs = calculateNeeds([line("Milk", 0.1, KG, 1, 1), line("Milk", 0.2, KG, 1, 1)], [], convert);
    expect(needs[0]?.quantity).toBe(0.3);
  });

  describe("stock in another kind of unit", () => {
    it("says on the line how much stock was left out, and why it can't count", () => {
      const needs = calculateNeeds([line("Cumin", 2, TSP, 1, 1)], [stock("Cumin", 12, OZ)], convert);
      expect(needs).toHaveLength(1);
      expect(needs[0]).toMatchObject({ food: "Cumin", quantity: 2, unit: "tsp", uncounted: { quantity: 12, unitId: "oz", unit: "oz" } });
    });

    it("still leaves the line off when stock in the right kind covers it, even with other-kind stock too", () => {
      const needs = calculateNeeds([line("Cumin", 2, TSP, 1, 1)], [stock("Cumin", 12, OZ), stock("Cumin", 1, TBSP)], convert);
      expect(needs).toEqual([]);
    });

    it("reduces the line by right-kind stock and still notes the other kind", () => {
      const needs = calculateNeeds([line("Cumin", 2, TBSP, 1, 1)], [stock("Cumin", 3, TSP), stock("Cumin", 12, OZ)], convert);
      expect(summary(needs)).toEqual(["Cumin: 1 tbsp"]);
      expect(needs[0]?.uncounted).toMatchObject({ quantity: 12, unit: "oz" });
    });

    it("adds up other-kind stock held in more than one product of one unit", () => {
      const needs = calculateNeeds([line("Cumin", 2, TSP, 1, 1)], [stock("Cumin", 12, OZ), stock("Cumin", 100, G)], convert);
      expect(needs[0]?.uncounted).toMatchObject({ unit: "oz" });
      expect(needs[0]?.uncounted?.quantity).toBeCloseTo(12 + 100 / 28.35, 3);
    });

    it("doesn't note stock that has run out, or stock of the right kind, or leave a note on a line with no stock", () => {
      expect(calculateNeeds([line("Cumin", 2, TSP, 1, 1)], [stock("Cumin", 0, OZ)], convert)[0]?.uncounted).toBeNull();
      expect(calculateNeeds([line("Flour", 300, G, 1, 1)], [stock("Flour", 100, G)], convert)[0]?.uncounted).toBeNull();
      expect(calculateNeeds([line("Honey", 2, TBSP, 1, 1)], [], convert)[0]?.uncounted).toBeNull();
    });

    it("notes counted stock against a line in a weight, and weight stock against a bare count", () => {
      expect(calculateNeeds([line("Onion", 300, G, 1, 1)], [stock("Onion", 3, EA)], convert)[0]?.uncounted).toMatchObject({ quantity: 3, unit: "ea" });
      expect(calculateNeeds([line("Onion", 2, null, 1, 1)], [stock("Onion", 500, G)], convert)[0]?.uncounted).toMatchObject({ quantity: 500, unit: "g" });
    });

    it("never notes a 'to taste' line", () => {
      expect(calculateNeeds([line("Salt", null, null, 1, 1)], [], convert)[0]?.uncounted).toBeNull();
    });
  });
});
