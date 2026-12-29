import type sql from "mssql";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "./migrate.js";
import { createEmptyDatabase, testServer } from "./test-database.js";
import { importUsdaMeasures } from "./usdaImport.js";

describe.skipIf(!testServer)("loading USDA measures", () => {
  let pool: sql.ConnectionPool;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ pool, drop } = await createEmptyDatabase());
    await runMigrations(pool);
  });
  afterAll(async () => {
    await drop();
  });

  const cumin = (grams: number) => ({
    sourceFoodId: 1,
    name: "Spices, cumin seed",
    measures: [{ description: "1 tsp", gramsPerMl: grams / 4.92892159, gramsPerEach: null, dataPoints: 8 }],
  });
  const counts = async () => ({
    foods: (await pool.request().query("SELECT COUNT(*) AS n FROM reference_food")).recordset[0].n as number,
    measures: (await pool.request().query("SELECT COUNT(*) AS n FROM reference_measure")).recordset[0].n as number,
  });

  it("loads foods and measures, and loading again changes nothing", async () => {
    expect(await importUsdaMeasures(pool, "usda-sr-legacy", [cumin(2.1)])).toEqual({ foods: 1, measures: 1 });
    expect(await counts()).toEqual({ foods: 1, measures: 1 });
    await importUsdaMeasures(pool, "usda-sr-legacy", [cumin(2.1)]);
    expect(await counts()).toEqual({ foods: 1, measures: 1 });
  });

  it("updates the sample count in place when the source changes it, without a second copy", async () => {
    const withCount = (dataPoints: number) => ({
      sourceFoodId: 2,
      name: "Spices, coriander seed",
      measures: [{ description: "1 tsp", gramsPerMl: 1.8 / 4.92892159, gramsPerEach: null, dataPoints }],
    });
    await importUsdaMeasures(pool, "usda-sr-legacy", [withCount(3)]);
    await importUsdaMeasures(pool, "usda-sr-legacy", [withCount(9)]);
    const rows = (
      await pool.request().query("SELECT m.data_points FROM reference_measure m JOIN reference_food f ON f.id = m.reference_food_id WHERE f.source_food_id = 2")
    ).recordset;
    expect(rows.map((r) => r.data_points)).toEqual([9]);
  });

  it("replaces a measure the source has changed, and keeps one a household chose", async () => {
    const h = (await pool.request().query("INSERT household (name) OUTPUT inserted.id VALUES ('Test household')")).recordset[0].id;
    const food = (await pool.request().input("h", h).query("INSERT food (household_id, name) OUTPUT inserted.id VALUES (@h, 'Ground cumin')")).recordset[0].id;
    const ref = (await pool.request().query("SELECT id FROM reference_food WHERE source_food_id = 1")).recordset[0].id;
    const measure = (await pool.request().query("SELECT TOP 1 id FROM reference_measure")).recordset[0].id;
    await pool
      .request()
      .input("f", food)
      .input("h", h)
      .input("r", ref)
      .input("m", measure)
      .query("INSERT food_reference_link (food_id, household_id, reference_food_id, chosen_density_id) VALUES (@f, @h, @r, @m)");

    await importUsdaMeasures(pool, "usda-sr-legacy", [cumin(2.5)]);

    // The new value is added; the old row stays because a household chose it.
    const cuminMeasures = (await pool.request().query("SELECT COUNT(*) AS n FROM reference_measure m JOIN reference_food f ON f.id = m.reference_food_id WHERE f.source_food_id = 1")).recordset[0].n;
    expect(cuminMeasures).toBe(2);
  });
});
