import type sql from "mssql";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCooking, type Cooking } from "./cooking.js";
import { FoodMeasureError, createFoodMeasures, type FoodMeasuresStore } from "./foodMeasures.js";
import { runMigrations } from "./migrate.js";
import { createPantry, type Pantry } from "./pantry.js";
import { createShoppingLists, type ShoppingLists } from "./shoppingList.js";
import { createEmptyDatabase, testServer } from "./test-database.js";

// Made-up foods and made-up reference values: nothing here is real data.
describe.skipIf(!testServer)("measures across unit kinds", () => {
  let pool: sql.ConnectionPool;
  let drop: () => Promise<void>;
  let pantry: Pantry;
  let lists: ShoppingLists;
  let cooking: Cooking;
  let store: FoodMeasuresStore;
  const unit: Record<string, string> = {};

  beforeAll(async () => {
    ({ pool, drop } = await createEmptyDatabase());
    await runMigrations(pool);
    pantry = createPantry(pool);
    lists = createShoppingLists(pool);
    cooking = createCooking(pool);
    store = createFoodMeasures(pool);
    for (const u of (await pool.request().query("SELECT id, abbreviation FROM unit")).recordset) unit[u.abbreviation] = u.id;
  });
  afterAll(async () => {
    await drop();
  });

  async function newHousehold(): Promise<string> {
    return (await pool.request().query("INSERT household (name) OUTPUT inserted.id VALUES ('Test household')")).recordset[0].id;
  }
  async function newFood(household: string, name: string): Promise<string> {
    return (await pool.request().input("h", household).input("n", name).query("INSERT food (household_id, name) OUTPUT inserted.id VALUES (@h, @n)")).recordset[0].id;
  }
  /** A recipe of one line, planned for one day; returns what the tests need. */
  async function planned(household: string, foodId: string, quantity: number, unitAbbreviation: string | null) {
    const recipe = (
      await pool.request().input("h", household).query("INSERT recipe (household_id, name, servings) OUTPUT inserted.id VALUES (@h, 'Test dish', 1)")
    ).recordset[0].id as string;
    await pool
      .request()
      .input("r", recipe)
      .input("h", household)
      .input("f", foodId)
      .input("q", quantity)
      .input("u", unitAbbreviation === null ? null : unit[unitAbbreviation])
      .query("INSERT recipe_ingredient (recipe_id, household_id, position, food_id, quantity, unit_id) VALUES (@r, @h, 1, @f, @q, @u)");
    await pool
      .request()
      .input("h", household)
      .input("r", recipe)
      .query("INSERT planned_meal (household_id, plan_date, meal_slot, recipe_id, servings) VALUES (@h, CONVERT(DATE, '2026-11-23'), 'dinner', @r, 1)");
    return recipe;
  }
  async function referenceFood(name: string, measures: { description: string; gramsPerMl?: number; gramsPerEach?: number }[]): Promise<{ id: string; measures: string[] }> {
    const id = (
      await pool
        .request()
        .input("n", name)
        .input("s", Math.floor(Math.random() * 1_000_000))
        .query("INSERT reference_food (source, source_food_id, name) OUTPUT inserted.id VALUES ('usda-sr-legacy', @s, @n)")
    ).recordset[0].id as string;
    const ids: string[] = [];
    for (const m of measures) {
      ids.push(
        (
          await pool
            .request()
            .input("r", id)
            .input("d", m.description)
            .input("ml", m.gramsPerMl ?? null)
            .input("each", m.gramsPerEach ?? null)
            .query("INSERT reference_measure (reference_food_id, description, grams_per_ml, grams_per_each) OUTPUT inserted.id VALUES (@r, @d, @ml, @each)")
        ).recordset[0].id,
      );
    }
    return { id, measures: ids };
  }
  async function rejection(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
      () => undefined,
      (e: unknown) => e,
    );
  }
  const list = (h: string) => lists.generate(h, "2026-11-23", "2026-11-29");

  it("says what was left out when stock is in a different kind of unit, then counts it once a measure is typed", async () => {
    const h = await newHousehold();
    const cumin = await newFood(h, "Ground cumin");
    await planned(h, cumin, 2, "tsp");
    await pantry.addProduct(h, { foodId: cumin, unitId: unit.oz!, stockQuantity: 12, staple: true });

    const before = await list(h);
    expect(before.items.map((i) => `${i.name}: ${i.quantity} ${i.unit}`)).toEqual(["Ground cumin: 2 tsp"]);
    expect(before.items[0]?.uncounted).toEqual({ quantity: 12, unit: "oz" });

    await store.setMeasure(h, cumin, { kind: "density", amount: 1, unitId: unit.tsp!, grams: 2 });
    const after = await list(h);
    expect(after.items).toEqual([]); // 12 oz is far more than 2 tsp
  });

  it("only subtracts what the measure says the stock covers", async () => {
    const h = await newHousehold();
    const cumin = await newFood(h, "Ground cumin");
    await planned(h, cumin, 6, "tsp");
    await pantry.addProduct(h, { foodId: cumin, unitId: unit.g!, stockQuantity: 4, staple: true });
    await store.setMeasure(h, cumin, { kind: "density", amount: 1, unitId: unit.tsp!, grams: 2 });

    const result = await list(h);
    // 6 tsp need 12 g, 4 g covers 2 tsp, so 4 tsp remain.
    expect(result.items[0]?.quantity).toBeCloseTo(4, 3);
    expect(result.items[0]?.uncounted).toBeNull();
  });

  it("never applies one food's measure to another", async () => {
    const h = await newHousehold();
    const cumin = await newFood(h, "Ground cumin");
    const coriander = await newFood(h, "Ground coriander");
    await planned(h, coriander, 2, "tsp");
    await pantry.addProduct(h, { foodId: coriander, unitId: unit.oz!, stockQuantity: 12, staple: true });
    await store.setMeasure(h, cumin, { kind: "density", amount: 1, unitId: unit.tsp!, grams: 2 });

    expect((await list(h)).items[0]?.uncounted).toEqual({ quantity: 12, unit: "oz" });
  });

  it("keeps measures apart between households", async () => {
    const a = await newHousehold();
    const b = await newHousehold();
    const foodA = await newFood(a, "Ground cumin");
    const foodB = await newFood(b, "Ground cumin");
    await planned(b, foodB, 2, "tsp");
    await pantry.addProduct(b, { foodId: foodB, unitId: unit.oz!, stockQuantity: 12, staple: true });
    await store.setMeasure(a, foodA, { kind: "density", amount: 1, unitId: unit.tsp!, grams: 2 });

    expect((await list(b)).items[0]?.uncounted).toEqual({ quantity: 12, unit: "oz" });
    expect(await rejection(store.setMeasure(b, foodA, { kind: "density", amount: 1, unitId: unit.tsp!, grams: 2 }))).toBeInstanceOf(FoodMeasureError);
  });

  it("uses a linked reference measure when there is only one, and a typed value beats it and records the error", async () => {
    const h = await newHousehold();
    const cumin = await newFood(h, "Ground cumin");
    const ref = await referenceFood("Spices, cumin seed", [{ description: "tsp", gramsPerMl: 0.4 }]);
    await store.linkReference(h, cumin, ref.id);
    await planned(h, cumin, 10, "tsp");
    await pantry.addProduct(h, { foodId: cumin, unitId: unit.g!, stockQuantity: 20, staple: true });

    // 20 g at 0.4 g/ml is 50 ml, about 10.14 tsp: covers 10 tsp.
    expect((await list(h)).items).toEqual([]);

    const typed = await store.setMeasure(h, cumin, { kind: "density", amount: 1, unitId: unit.tsp!, grams: 2.2 });
    expect(typed.errorPercent).toBeGreaterThan(0);
    const row = (await pool.request().input("f", cumin).query("SELECT reference_value, error_percent FROM food_measure WHERE food_id = @f AND superseded_at IS NULL")).recordset[0];
    expect(Number(row.reference_value)).toBeCloseTo(0.4, 6);
    expect(Number(row.error_percent)).toBeCloseTo(typed.errorPercent!, 2);
    const made = (await pool.request().input("f", cumin).query("SELECT how, pilot_seed FROM food_measure WHERE food_id = @f AND superseded_at IS NULL")).recordset[0];
    expect(made).toMatchObject({ how: "typed", pilot_seed: true });
  });

  it("keeps the earlier measure as history when a new one replaces it", async () => {
    const h = await newHousehold();
    const food = await newFood(h, "Ground cumin");
    await store.setMeasure(h, food, { kind: "density", amount: 1, unitId: unit.tsp!, grams: 2 });
    await store.setMeasure(h, food, { kind: "density", amount: 1, unitId: unit.tsp!, grams: 2.4 });
    const rows = (await pool.request().input("f", food).query("SELECT superseded_at FROM food_measure WHERE food_id = @f")).recordset;
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.superseded_at === null)).toHaveLength(1);
  });

  it("asks for a choice when a reference food has several measures, and never averages them", async () => {
    const h = await newHousehold();
    const flour = await newFood(h, "Flour");
    const ref = await referenceFood("Wheat flour", [
      { description: "cup, sifted", gramsPerMl: 0.42 },
      { description: "cup, spooned", gramsPerMl: 0.5 },
    ]);
    await store.linkReference(h, flour, ref.id);
    await planned(h, flour, 1, "cup");
    await pantry.addProduct(h, { foodId: flour, unitId: unit.g!, stockQuantity: 2000, staple: true });

    // Not counted until a choice is made.
    expect((await list(h)).items[0]?.uncounted).toEqual({ quantity: 2000, unit: "g" });
    const inbox = await store.inbox(h);
    const variant = inbox.find((i) => i.type === "variant");
    expect(variant).toMatchObject({ type: "variant", food: "Flour", kind: "density" });

    await store.chooseMeasure(h, flour, ref.measures[1]!);
    expect((await list(h)).items).toEqual([]);
    expect((await store.inbox(h)).some((i) => i.type === "variant")).toBe(false);
  });

  it("suggests a reference food for one tap, and doesn't link anything by itself", async () => {
    const h = await newHousehold();
    const cumin = await newFood(h, "Ground cumin");
    await referenceFood("Spices, cumin, ground", [{ description: "tsp", gramsPerMl: 0.4 }]);
    await planned(h, cumin, 2, "tsp");
    await pantry.addProduct(h, { foodId: cumin, unitId: unit.oz!, stockQuantity: 12, staple: true });

    const inbox = await store.inbox(h);
    const item = inbox.find((i) => i.type === "link");
    expect(item).toMatchObject({ type: "link", food: "Ground cumin" });
    expect(item?.type === "link" && item.suggestions.map((s) => s.name)).toContain("Spices, cumin, ground");
    expect((await list(h)).items[0]?.uncounted).toEqual({ quantity: 12, unit: "oz" });

    if (item?.type === "link") await store.linkReference(h, cumin, item.suggestions[0]!.referenceFoodId);
    expect((await list(h)).items).toEqual([]);
    expect((await store.inbox(h)).filter((i) => i.food === "Ground cumin")).toEqual([]);
  });

  it("lists a food with no usable reference as a measure to type", async () => {
    const h = await newHousehold();
    const food = await newFood(h, "Zzyzx powder");
    await planned(h, food, 2, "tsp");
    await pantry.addProduct(h, { foodId: food, unitId: unit.oz!, stockQuantity: 3, staple: true });
    expect((await store.inbox(h)).find((i) => i.food === "Zzyzx powder")).toMatchObject({ type: "measure" });
  });

  it("counts a count line by an estimate, says so, and asks for a check", async () => {
    const h = await newHousehold();
    const onion = await newFood(h, "Onion");
    const ref = await referenceFood("Onions, raw", [{ description: "medium", gramsPerEach: 110 }]);
    await store.linkReference(h, onion, ref.id);
    await planned(h, onion, 2, null);
    await pantry.addProduct(h, { foodId: onion, unitId: unit.g!, stockQuantity: 150, staple: true });

    const result = await list(h);
    expect(result.items[0]?.quantity).toBeCloseTo(0.6364, 3); // 2 − 150/110
    expect(result.items[0]?.estimated).toEqual({ quantity: 150, unit: "g" });
    expect((await store.inbox(h)).find((i) => i.type === "estimate-check")).toMatchObject({ food: "Onion", kind: "each", source: "reference" });
  });

  it("lets one weighing replace an estimate, and the estimate stops being reported", async () => {
    const h = await newHousehold();
    const onion = await newFood(h, "Onion");
    const ref = await referenceFood("Onions, raw", [{ description: "medium", gramsPerEach: 110 }]);
    await store.linkReference(h, onion, ref.id);
    await planned(h, onion, 2, null);
    await pantry.addProduct(h, { foodId: onion, unitId: unit.g!, stockQuantity: 150, staple: true });
    expect((await list(h)).items[0]?.estimated).not.toBeNull();

    const result = await store.setMeasure(h, onion, { kind: "each", grams: 95, estimate: false });

    expect(result.estimate).toBe(false);
    const after = await list(h);
    expect(after.items[0]?.estimated).toBeNull();
    expect(after.items[0]?.quantity).toBeCloseTo(2 - 150 / 95, 3);
    expect((await store.inbox(h)).filter((i) => i.type === "estimate-check")).toEqual([]);
  });

  it("keeps an each typed without saying it was weighed as an estimate", async () => {
    const h = await newHousehold();
    const onion = await newFood(h, "Onion");
    expect((await store.setMeasure(h, onion, { kind: "each", grams: 100 })).estimate).toBe(true);
  });

  it("reports stock it can't count in 'I made this', then takes it off once a measure exists", async () => {
    const h = await newHousehold();
    const cumin = await newFood(h, "Ground cumin");
    const recipe = await planned(h, cumin, 2, "tsp");
    const product = await pantry.addProduct(h, { foodId: cumin, unitId: unit.g!, stockQuantity: 10, staple: true });

    const first = await cooking.cook(h, recipe);
    expect(first.uncounted).toEqual([{ food: "Ground cumin", product: "Ground cumin", amount: 10, unit: "g" }]);
    expect((await pantry.listProducts(h)).find((p) => p.id === product.id)?.stockQuantity).toBe(10);

    await store.setMeasure(h, cumin, { kind: "density", amount: 1, unitId: unit.tsp!, grams: 2 });
    const second = await cooking.cook(h, recipe);
    expect(second.uncounted).toEqual([]);
    expect(second.used).toEqual([{ product: "Ground cumin", amount: expect.closeTo(4, 2), unit: "g" }]);
    expect((await pantry.listProducts(h)).find((p) => p.id === product.id)?.stockQuantity).toBeCloseTo(6, 2);
  });

  it("has an inbox item for every food whose stock 'I made this' left alone, staple or not", async () => {
    const h = await newHousehold();
    const cumin = await newFood(h, "Ground cumin");
    const recipe = await planned(h, cumin, 2, "tsp");
    await pantry.addProduct(h, { foodId: cumin, unitId: unit.g!, stockQuantity: 10 }); // not a staple
    const cooked = await cooking.cook(h, recipe);
    expect(cooked.uncounted.map((u) => u.food)).toEqual(["Ground cumin"]);
    expect((await store.inbox(h)).map((i) => i.food)).toContain("Ground cumin");
  });

  it("takes a line with no unit ('2 onions') off stock in each, and through an estimate when stock is in grams", async () => {
    const h = await newHousehold();
    const eggs = await newFood(h, "Egg");
    const eggRecipe = await planned(h, eggs, 2, null);
    const carton = await pantry.addProduct(h, { foodId: eggs, unitId: unit.ea!, stockQuantity: 12 });
    await cooking.cook(h, eggRecipe);
    expect((await pantry.listProducts(h)).find((p) => p.id === carton.id)?.stockQuantity).toBe(10);

    const onion = await newFood(h, "Onion");
    const ref = await referenceFood("Onions, raw", [{ description: "medium", gramsPerEach: 110 }]);
    await store.linkReference(h, onion, ref.id);
    const onionRecipe = await planned(h, onion, 2, null);
    const bag = await pantry.addProduct(h, { foodId: onion, unitId: unit.g!, stockQuantity: 500 });
    const cooked = await cooking.cook(h, onionRecipe);
    expect((await pantry.listProducts(h)).find((p) => p.id === bag.id)?.stockQuantity).toBeCloseTo(280, 2);
    expect(cooked.estimated).toEqual([{ food: "Onion", product: "Onion", amount: expect.closeTo(220, 2), unit: "g" }]);
  });

  it("says a line with no unit couldn't be counted when stock is in grams and no measure exists", async () => {
    const h = await newHousehold();
    const leek = await newFood(h, "Leek");
    const recipe = await planned(h, leek, 2, null);
    await pantry.addProduct(h, { foodId: leek, unitId: unit.g!, stockQuantity: 300 });
    const cooked = await cooking.cook(h, recipe);
    expect(cooked.uncounted).toEqual([{ food: "Leek", product: "Leek", amount: 300, unit: "g" }]);
    expect(cooked.shortfalls).toEqual([]);
  });

  it("stores a weight at the largest size the column holds, and refuses one past it without an error from the database", async () => {
    const h = await newHousehold();
    const food = await newFood(h, "Ground cumin");
    const atCap = await store.setMeasure(h, food, { kind: "each", grams: 999_999 });
    expect(atCap.gramsPerUnit).toBe(999_999);
    expect(await rejection(store.setMeasure(h, food, { kind: "each", grams: 1_000_000 }))).toMatchObject({ code: "invalid" });
    // A tiny amount makes a huge density: refused, not an arithmetic overflow.
    expect(await rejection(store.setMeasure(h, food, { kind: "density", amount: 0.000001, unitId: unit.tsp!, grams: 900_000 }))).toMatchObject({ code: "invalid" });
  });

  it("tags a typed measure as a pilot seed only while the pilot setting is on", async () => {
    const h = await newHousehold();
    const food = await newFood(h, "Ground cumin");
    await store.setMeasure(h, food, { kind: "density", amount: 1, unitId: unit.tsp!, grams: 2 });
    const later = createFoodMeasures(pool, { pilotSeed: false });
    const other = await newFood(h, "Ground coriander");
    await later.setMeasure(h, other, { kind: "density", amount: 1, unitId: unit.tsp!, grams: 2 });
    const rows = (await pool.request().input("h", h).query("SELECT f.name, m.pilot_seed FROM food_measure m JOIN food f ON f.id = m.food_id WHERE m.household_id = @h ORDER BY f.name")).recordset;
    expect(rows.map((r) => [r.name, r.pilot_seed])).toEqual([["Ground coriander", false], ["Ground cumin", true]]);
  });

  it("refuses measures it can't use", async () => {
    const h = await newHousehold();
    const food = await newFood(h, "Ground cumin");
    expect(await rejection(store.setMeasure(h, food, { kind: "density", amount: 1, unitId: unit.oz!, grams: 2 }))).toMatchObject({ code: "invalid" });
    expect(await rejection(store.setMeasure(h, food, { kind: "density", amount: 1, unitId: unit.tsp!, grams: 0 }))).toMatchObject({ code: "invalid" });
    expect(await rejection(store.setMeasure(h, food, { kind: "density", amount: 0, unitId: unit.tsp!, grams: 2 }))).toMatchObject({ code: "invalid" });
    expect(await rejection(store.linkReference(h, food, "00000000-0000-0000-0000-000000000000"))).toMatchObject({ code: "not-found" });
  });
});
