import sql from "mssql";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "./migrate.js";
import { createEmptyDatabase, testServer } from "./test-database.js";
import { importUsdaMeasures } from "./usdaImport.js";
import type { ReferenceFoodOut } from "./usdaMeasures.js";

type Food = ReferenceFoodOut;

// The import as it was before batching (one MERGE, SELECT and write per food and measure), kept here
// as the reference the batched import must match row for row.
async function importOneByOne(pool: sql.ConnectionPool, source: string, foods: Food[]): Promise<void> {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    for (const food of foods) {
      const id = (
        await new sql.Request(tx)
          .input("s", sql.VarChar(20), source)
          .input("i", sql.Int, food.sourceFoodId)
          .input("n", sql.NVarChar(300), food.name.slice(0, 300))
          .query(
            `MERGE reference_food AS t
             USING (SELECT @s AS source, @i AS source_food_id) AS x ON t.source = x.source AND t.source_food_id = x.source_food_id
             WHEN MATCHED THEN UPDATE SET name = @n, imported_at = SYSUTCDATETIME()
             WHEN NOT MATCHED THEN INSERT (source, source_food_id, name) VALUES (@s, @i, @n)
             OUTPUT inserted.id;`,
          )
      ).recordset[0].id as string;

      // Households' choices point at measure rows, so a re-import keeps the rows a link uses
      // by only adding what is new and removing what the source no longer has and nothing uses.
      const existing = (
        await new sql.Request(tx).input("r", sql.UniqueIdentifier, id).query(
          "SELECT id, description, grams_per_ml, grams_per_each, data_points FROM reference_measure WHERE reference_food_id = @r",
        )
      ).recordset as { id: string; description: string; grams_per_ml: number | null; grams_per_each: number | null; data_points: number | null }[];
      const same = (m: Food["measures"][number], e: (typeof existing)[number]): boolean =>
        e.description === m.description &&
        Math.abs(Number(e.grams_per_ml ?? 0) - (m.gramsPerMl ?? 0)) < 1e-5 &&
        Math.abs(Number(e.grams_per_each ?? 0) - (m.gramsPerEach ?? 0)) < 1e-3;
      for (const m of food.measures) {
        const match = existing.find((e) => same(m, e));
        if (match) {
          // The same measure, but the source may now rest on more samples: update it in place, so a
          // household's choice of it stays and no duplicate appears.
          if ((match.data_points ?? null) !== m.dataPoints) {
            await new sql.Request(tx)
              .input("m", sql.UniqueIdentifier, match.id)
              .input("dp", sql.Int, m.dataPoints)
              .query("UPDATE reference_measure SET data_points = @dp WHERE id = @m");
          }
          continue;
        }
        await new sql.Request(tx)
          .input("r", sql.UniqueIdentifier, id)
          .input("d", sql.NVarChar(200), m.description.slice(0, 200))
          .input("ml", sql.Decimal(12, 6), m.gramsPerMl === null ? null : Math.round(m.gramsPerMl * 1e6) / 1e6)
          .input("each", sql.Decimal(12, 4), m.gramsPerEach === null ? null : Math.round(m.gramsPerEach * 1e4) / 1e4)
          .input("dp", sql.Int, m.dataPoints)
          .query(
            "INSERT reference_measure (reference_food_id, description, grams_per_ml, grams_per_each, data_points) VALUES (@r, @d, @ml, @each, @dp)",
          );
      }
      for (const e of existing) {
        if (food.measures.some((m) => same(m, e))) continue;
        await new sql.Request(tx).input("m", sql.UniqueIdentifier, e.id).query(
          `DELETE reference_measure WHERE id = @m
             AND NOT EXISTS (SELECT 1 FROM food_reference_link WHERE chosen_density_id = @m OR chosen_each_id = @m)`,
        );
      }
    }
    await tx.commit();

  } catch (error) {
    await tx.rollback().catch(() => undefined);
    throw error;
  }
}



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

const vol = (description: string, gramsPerMl: number, dataPoints: number | null = 5) => ({ description, gramsPerMl, gramsPerEach: null, dataPoints });
const each = (description: string, gramsPerEach: number, dataPoints: number | null = 5) => ({ description, gramsPerMl: null, gramsPerEach, dataPoints });

describe.skipIf(!testServer)("the batched USDA import against the one-by-one import", () => {
  let batched: sql.ConnectionPool;
  let reference: sql.ConnectionPool;
  const drops: (() => Promise<void>)[] = [];

  beforeAll(async () => {
    for (const set of [(p: sql.ConnectionPool) => (batched = p), (p: sql.ConnectionPool) => (reference = p)]) {
      const db = await createEmptyDatabase();
      await runMigrations(db.pool);
      set(db.pool);
      drops.push(db.drop);
    }
  });
  afterAll(async () => {
    for (const drop of drops) await drop();
  });

  // What the tables hold, without ids and the import time (both differ between two databases and runs).
  const rows = async (pool: sql.ConnectionPool) =>
    (
      await pool.request().query(
        `SELECT f.source, f.source_food_id, f.name, m.description, m.grams_per_ml, m.grams_per_each, m.data_points
         FROM reference_food f LEFT JOIN reference_measure m ON m.reference_food_id = f.id
         ORDER BY f.source, f.source_food_id, m.description COLLATE Latin1_General_BIN2, m.grams_per_ml, m.grams_per_each, m.data_points`,
      )
    ).recordset;
  const withIds = async (pool: sql.ConnectionPool) =>
    (await pool.request().query("SELECT f.id AS food, f.imported_at, m.id AS measure, m.data_points FROM reference_food f LEFT JOIN reference_measure m ON m.reference_food_id = f.id ORDER BY f.id, m.id")).recordset;
  const linkMeasure = async (pool: sql.ConnectionPool, sourceFoodId: number, description: string) => {
    const h = (await pool.request().query("INSERT household (name) OUTPUT inserted.id VALUES ('Test household')")).recordset[0].id;
    const food = (await pool.request().input("h", h).query("INSERT food (household_id, name) OUTPUT inserted.id VALUES (@h, 'Linked food')")).recordset[0].id;
    const ref = (await pool.request().input("i", sourceFoodId).query("SELECT id FROM reference_food WHERE source_food_id = @i")).recordset[0].id;
    const measure = (await pool.request().input("r", ref).input("d", description).query("SELECT id FROM reference_measure WHERE reference_food_id = @r AND description = @d")).recordset[0].id;
    await pool
      .request()
      .input("f", food)
      .input("h", h)
      .input("r", ref)
      .input("m", measure)
      .query("INSERT food_reference_link (food_id, household_id, reference_food_id, chosen_density_id) VALUES (@f, @h, @r, @m)");
  };
  const both = async (foods: Food[]) => {
    await importOneByOne(reference, "usda-sr-legacy", foods);
    await importUsdaMeasures(batched, "usda-sr-legacy", foods, { batchSize: 2 });
    expect(await rows(batched)).toEqual(await rows(reference));
  };

  it("gives the same rows through a load, a changed load and a load that drops measures", async () => {
    // Five foods over batches of two. Food 1 has a measure whose description differs only by case,
    // a measure a household will choose, and a measure the source lists twice.
    await both([
      { sourceFoodId: 1, name: "Flour, wheat", measures: [vol("1 cup", 0.5), vol("1 Cup", 0.5), vol("1 tbsp", 0.52), vol("1 tsp", 0.53), vol("1 tsp", 0.53)] },
      { sourceFoodId: 2, name: "Eggs, whole", measures: [each("1 large", 50.3), each("1 medium", 44)] },
      { sourceFoodId: 3, name: "Sugar", measures: [vol("1 cup", 0.84, null), each("1 packet", 4.2)] },
      { sourceFoodId: 4, name: "Salt", measures: [vol("1 tsp", 1.22)] },
      { sourceFoodId: 5, name: "Butter", measures: [vol("1 tbsp", 0.95), each("1 pat", 5)] },
    ]);
    for (const pool of [batched, reference]) await linkMeasure(pool, 1, "1 tbsp");

    await both([
      // 1 tbsp changes value (the chosen row must stay), 1 cup gets a new sample count, both 1 tsp rows go.
      { sourceFoodId: 1, name: "Flour, wheat, white", measures: [vol("1 cup", 0.5, 9), vol("1 Cup", 0.5), vol("1 tbsp", 0.6)] },
      { sourceFoodId: 2, name: "Eggs, whole", measures: [each("1 large", 50.3)] },
      { sourceFoodId: 3, name: "Sugar", measures: [vol("1 cup", 0.84, 4), each("1 packet", 4.2)] },
      // Food 4 is absent this time and stays as it was. Food 5 loses all its measures.
      { sourceFoodId: 5, name: "Butter", measures: [] },
      { sourceFoodId: 6, name: "Honey", measures: [vol("1 tbsp", 1.42)] },
    ]);
    const after = await rows(batched);
    // The household's old 1 tbsp row survives next to the new value.
    expect(after.filter((r) => r.source_food_id === 1 && r.description === "1 tbsp")).toHaveLength(2);
    expect(after.filter((r) => r.source_food_id === 4)).toHaveLength(1);
    // The household still points at its old 1 tbsp row (0.52 g per ml), not the new 0.6 one.
    for (const pool of [batched, reference]) {
      const chosen = (await pool.request().query("SELECT m.grams_per_ml FROM food_reference_link l JOIN reference_measure m ON m.id = l.chosen_density_id")).recordset;
      expect(chosen.map((r) => Number(r.grams_per_ml))).toEqual([0.52]);
    }
  });

  it("changes nothing when the same load runs again", async () => {
    const foods: Food[] = [
      { sourceFoodId: 10, name: "Oats", measures: [vol("1 cup", 0.34), each("1 packet", 28), each("1 packet", 28)] },
      { sourceFoodId: 11, name: "Rice", measures: [vol("1 cup", 0.78)] },
      { sourceFoodId: 12, name: "x".repeat(400), measures: [vol("a".repeat(250), 0.1)] },
    ];
    await importUsdaMeasures(batched, "usda-sr-legacy", foods, { batchSize: 2 });
    const first = await withIds(batched);
    const result = await importUsdaMeasures(batched, "usda-sr-legacy", foods, { batchSize: 2 });
    const second = await withIds(batched);
    expect(result).toEqual({ foods: 3, measures: 5 });
    // The same measure rows, with the same ids. Only the food's import time moves.
    expect(second.map((r) => [r.food, r.measure, r.data_points])).toEqual(first.map((r) => [r.food, r.measure, r.data_points]));
  });

  it("leaves the tables as they were when a later batch fails", async () => {
    const before = await withIds(batched);
    const beforeRows = await rows(batched);
    const foods: Food[] = [
      { sourceFoodId: 20, name: "Fine food", measures: [vol("1 cup", 0.5)] },
      { sourceFoodId: 21, name: "Another fine food", measures: [vol("1 cup", 0.5)] },
      // The second batch holds a measure that breaks a table rule (grams per ml of zero).
      { sourceFoodId: 22, name: "Bad food", measures: [vol("1 cup", 0)] },
      { sourceFoodId: 1, name: "Renamed by a load that fails", measures: [vol("1 cup", 0.5, 99)] },
    ];
    await expect(importUsdaMeasures(batched, "usda-sr-legacy", foods, { batchSize: 2 })).rejects.toThrow(/ck_reference_measure_ml/);
    expect(await withIds(batched)).toEqual(before);
    expect(await rows(batched)).toEqual(beforeRows);
  });

  it("counts a food listed twice once, as the last listing says", async () => {
    const seen: [number, number][] = [];
    const foods = [
      { sourceFoodId: 40, name: "Old name", measures: [vol("1 cup", 0.5), each("1 pat", 5)] },
      { sourceFoodId: 41, name: "Other", measures: [vol("1 cup", 0.6)] },
      { sourceFoodId: 40, name: "New name", measures: [vol("1 cup", 0.7)] },
    ];
    const result = await importUsdaMeasures(batched, "usda-sr-legacy", foods, { onProgress: (loaded, total) => seen.push([loaded, total]) });
    expect(result).toEqual({ foods: 2, measures: 2 });
    expect(seen).toEqual([[2, 2]]);
    const written = (await batched.request().query("SELECT f.name, m.grams_per_ml FROM reference_food f JOIN reference_measure m ON m.reference_food_id = f.id WHERE f.source_food_id = 40")).recordset;
    expect(written.map((r) => [r.name, Number(r.grams_per_ml)])).toEqual([["New name", 0.7]]);
  });

  it("reports progress after each batch", async () => {
    const seen: [number, number][] = [];
    const foods = [30, 31, 32, 33, 34].map((id) => ({ sourceFoodId: id, name: `Food ${id}`, measures: [vol("1 cup", 0.5)] }));
    await importUsdaMeasures(batched, "usda-sr-legacy", foods, { batchSize: 2, onProgress: (loaded, total) => seen.push([loaded, total]) });
    expect(seen).toEqual([
      [2, 5],
      [4, 5],
      [5, 5],
    ]);
  });
});
