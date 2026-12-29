import mssql from "mssql";
import type { ReferenceFoodOut } from "./usdaMeasures.js";

export type UsdaSource = "usda-foundation" | "usda-sr-legacy";

export interface UsdaImportResult {
  foods: number;
  measures: number;
}

/**
 * Loads reference foods and their measures. Safe to run again: a food already there (same
 * source and USDA id) has its name and measures replaced; households' links to it stay. One
 * transaction, so a failure leaves the table as it was.
 */
export async function importUsdaMeasures(pool: mssql.ConnectionPool, source: UsdaSource, foods: ReferenceFoodOut[]): Promise<UsdaImportResult> {
  const tx = new mssql.Transaction(pool);
  await tx.begin();
  try {
    let measures = 0;
    for (const food of foods) {
      const id = (
        await new mssql.Request(tx)
          .input("s", mssql.VarChar(20), source)
          .input("i", mssql.Int, food.sourceFoodId)
          .input("n", mssql.NVarChar(300), food.name.slice(0, 300))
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
        await new mssql.Request(tx).input("r", mssql.UniqueIdentifier, id).query(
          "SELECT id, description, grams_per_ml, grams_per_each, data_points FROM reference_measure WHERE reference_food_id = @r",
        )
      ).recordset as { id: string; description: string; grams_per_ml: number | null; grams_per_each: number | null; data_points: number | null }[];
      const same = (m: ReferenceFoodOut["measures"][number], e: (typeof existing)[number]): boolean =>
        e.description === m.description &&
        Math.abs(Number(e.grams_per_ml ?? 0) - (m.gramsPerMl ?? 0)) < 1e-5 &&
        Math.abs(Number(e.grams_per_each ?? 0) - (m.gramsPerEach ?? 0)) < 1e-3;
      for (const m of food.measures) {
        const match = existing.find((e) => same(m, e));
        if (match) {
          // The same measure, but the source may now rest on more samples: update it in place, so a
          // household's choice of it stays and no duplicate appears.
          if ((match.data_points ?? null) !== m.dataPoints) {
            await new mssql.Request(tx)
              .input("m", mssql.UniqueIdentifier, match.id)
              .input("dp", mssql.Int, m.dataPoints)
              .query("UPDATE reference_measure SET data_points = @dp WHERE id = @m");
          }
          continue;
        }
        await new mssql.Request(tx)
          .input("r", mssql.UniqueIdentifier, id)
          .input("d", mssql.NVarChar(200), m.description.slice(0, 200))
          .input("ml", mssql.Decimal(12, 6), m.gramsPerMl === null ? null : Math.round(m.gramsPerMl * 1e6) / 1e6)
          .input("each", mssql.Decimal(12, 4), m.gramsPerEach === null ? null : Math.round(m.gramsPerEach * 1e4) / 1e4)
          .input("dp", mssql.Int, m.dataPoints)
          .query(
            "INSERT reference_measure (reference_food_id, description, grams_per_ml, grams_per_each, data_points) VALUES (@r, @d, @ml, @each, @dp)",
          );
      }
      for (const e of existing) {
        if (food.measures.some((m) => same(m, e))) continue;
        await new mssql.Request(tx).input("m", mssql.UniqueIdentifier, e.id).query(
          `DELETE reference_measure WHERE id = @m
             AND NOT EXISTS (SELECT 1 FROM food_reference_link WHERE chosen_density_id = @m OR chosen_each_id = @m)`,
        );
      }
      measures += food.measures.length;
    }
    await tx.commit();
    return { foods: foods.length, measures };
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    throw error;
  }
}
