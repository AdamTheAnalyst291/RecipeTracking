import mssql from "mssql";
import type { ReferenceFoodOut } from "./usdaMeasures.js";

export type UsdaSource = "usda-foundation" | "usda-sr-legacy";

export interface UsdaImportResult {
  foods: number;
  measures: number;
}

export interface UsdaImportOptions {
  /** Foods sent to the database in one request. Default 500. */
  batchSize?: number;
  /** Called after each batch is written (still inside the transaction): foods loaded so far, and the total. */
  onProgress?: (loaded: number, total: number) => void;
}

/**
 * About 500 foods and their measures is one request of roughly 100 KB: one round trip, a second or
 * two even from far away, so SR Legacy (about 3,300 foods) is seven requests instead of 10,000+.
 */
const DEFAULT_BATCH_SIZE = 500;

// A measure in the file is "the same" as one in the table when the description is the same text
// (compared by bytes, so "1 Cup" and "1 cup" stay two measures) and both conversions agree
// within a rounding tolerance. The JS this replaced used the same rule.
const SAME_MEASURE = `e.description COLLATE Latin1_General_BIN2 = m.d COLLATE Latin1_General_BIN2
    AND DATALENGTH(e.description) = DATALENGTH(m.d)
    AND ABS(ISNULL(e.grams_per_ml, 0) - ISNULL(m.ml, 0)) < 0.00001
    AND ABS(ISNULL(e.grams_per_each, 0) - ISNULL(m.ea, 0)) < 0.001`;

// One request per batch. The foods arrive as one JSON text (no table type, so no migration).
// Households' choices point at measure rows, so a re-import keeps the rows a link uses: it adds
// what is new, updates data_points on a measure it already has, and removes a measure the source
// no longer has only when no household chose it. MERGE is not used for measures because a food
// can list the same measure twice, and MERGE refuses two source rows for one target row.
const BATCH_SQL = `
SET XACT_ABORT ON;

SELECT x.i, x.n INTO #f FROM OPENJSON(@j) WITH (i INT '$.i', n NVARCHAR(300) '$.n') AS x;

MERGE reference_food AS t
USING #f AS x ON t.source = @s AND t.source_food_id = x.i
WHEN MATCHED THEN UPDATE SET name = x.n, imported_at = SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT (source, source_food_id, name) VALUES (@s, x.i, x.n);

SELECT r.id AS rid, f.i INTO #ids FROM #f f JOIN reference_food r ON r.source = @s AND r.source_food_id = f.i;

SELECT f.rid, CAST(m.[key] AS INT) AS ord,
       CAST(JSON_VALUE(m.value, '$.d') AS NVARCHAR(200)) AS d,
       CAST(JSON_VALUE(m.value, '$.ml') AS DECIMAL(12, 6)) AS ml,
       CAST(JSON_VALUE(m.value, '$.ea') AS DECIMAL(12, 4)) AS ea,
       CAST(JSON_VALUE(m.value, '$.dp') AS INT) AS dp
INTO #m
FROM (SELECT ids.rid, j.ms FROM OPENJSON(@j) WITH (i INT '$.i', ms NVARCHAR(MAX) '$.m' AS JSON) AS j JOIN #ids ids ON ids.i = j.i) AS f
CROSS APPLY OPENJSON(f.ms) AS m;

DELETE e FROM reference_measure e
WHERE e.reference_food_id IN (SELECT rid FROM #ids)
  AND NOT EXISTS (SELECT 1 FROM #m m WHERE m.rid = e.reference_food_id AND ${SAME_MEASURE})
  AND NOT EXISTS (SELECT 1 FROM food_reference_link l WHERE l.chosen_density_id = e.id OR l.chosen_each_id = e.id);

UPDATE e SET data_points = x.dp
FROM reference_measure e
CROSS APPLY (SELECT TOP 1 m.dp FROM #m m WHERE m.rid = e.reference_food_id AND ${SAME_MEASURE} ORDER BY m.ord DESC) AS x
WHERE e.data_points <> x.dp OR (e.data_points IS NULL AND x.dp IS NOT NULL) OR (e.data_points IS NOT NULL AND x.dp IS NULL);

INSERT reference_measure (reference_food_id, description, grams_per_ml, grams_per_each, data_points)
SELECT m.rid, m.d, m.ml, m.ea, m.dp FROM #m m
WHERE NOT EXISTS (SELECT 1 FROM reference_measure e WHERE e.reference_food_id = m.rid AND ${SAME_MEASURE})
ORDER BY m.rid, m.ord;
`;

/** Cuts text to what the column holds, and says so, because the cut text is what a re-run compares. */
function truncated(text: string, max: number): string {
  if (text.length <= max) return text;
  console.warn(`Description longer than ${max} characters, cut to fit: ${text.slice(0, 60)}...`);
  return text.slice(0, max);
}

const toJson = (foods: ReferenceFoodOut[]): string =>
  JSON.stringify(
    foods.map((food) => ({
      i: food.sourceFoodId,
      n: food.name.slice(0, 300),
      m: food.measures.map((m) => ({
        d: truncated(m.description, 200),
        // As strings, rounded the way the table stores them, so a tiny number never turns up in exponent form.
        ml: m.gramsPerMl === null ? null : (Math.round(m.gramsPerMl * 1e6) / 1e6).toFixed(6),
        ea: m.gramsPerEach === null ? null : (Math.round(m.gramsPerEach * 1e4) / 1e4).toFixed(4),
        dp: m.dataPoints,
      })),
    })),
  );

/**
 * Loads reference foods and their measures. Safe to run again: a food already there (same
 * source and USDA id) has its name and measures replaced; households' links to it stay. One
 * transaction, so a failure leaves the table as it was. The work goes in batches (one request
 * each) because every round trip to a far-away database costs a third of a second or more.
 */
export async function importUsdaMeasures(
  pool: mssql.ConnectionPool,
  source: UsdaSource,
  foods: ReferenceFoodOut[],
  options: UsdaImportOptions = {},
): Promise<UsdaImportResult> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new Error("batchSize must be a whole number of at least 1");
  // A food listed twice is loaded once, as the last listing says (one MERGE refuses two rows for one food).
  const unique = [...new Map(foods.map((f) => [f.sourceFoodId, f])).values()];

  const tx = new mssql.Transaction(pool);
  await tx.begin();
  try {
    for (let from = 0; from < unique.length; from += batchSize) {
      await new mssql.Request(tx)
        .input("s", mssql.VarChar(20), source)
        .input("j", mssql.NVarChar(mssql.MAX), toJson(unique.slice(from, from + batchSize)))
        .query(BATCH_SQL);
      options.onProgress?.(Math.min(from + batchSize, unique.length), unique.length);
    }
    await tx.commit();
    return { foods: unique.length, measures: unique.reduce((n, f) => n + f.measures.length, 0) };
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    throw error;
  }
}
