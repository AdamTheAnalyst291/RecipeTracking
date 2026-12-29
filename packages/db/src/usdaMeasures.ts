/**
 * Reads the USDA FoodData Central CSV files (Foundation Foods or SR Legacy; public domain,
 * CC0) into reference foods and their household measures (ADR-40). Pure: the caller reads the
 * files. Only two kinds of measure are kept: a volume ("1 cup" and the grams it weighs) and a
 * named size ("1 medium"). Everything else (a slice, a stick, a package) is dropped, and so
 * is a row the caller's cutoff calls weak.
 */

const ML = { tsp: 4.92892159, tbsp: 14.78676478, "fl oz": 29.57352956, cup: 236.5882365 } as const;
type VolumeUnit = keyof typeof ML;

export interface ReferenceMeasureOut {
  description: string;
  gramsPerMl: number | null;
  gramsPerEach: number | null;
  dataPoints: number | null;
}

export interface ReferenceFoodOut {
  sourceFoodId: number;
  name: string;
  measures: ReferenceMeasureOut[];
}

export interface UsdaOptions {
  /** Drop a row with fewer data points than this. A row that doesn't say how many keeps. Unset: keep all. */
  minDataPoints?: number;
}

export interface UsdaReport {
  foods: ReferenceFoodOut[];
  /** Portions read, kept, and dropped for each reason. */
  portions: { read: number; volume: number; size: number; otherUnit: number; weak: number; invalid: number };
}

/** A CSV file as parsed: the header and the rows keyed by column name. */
export type CsvRows = Record<string, string>[];

/** Parses CSV text (RFC 4180: quoted fields, doubled quotes, commas and newlines inside quotes) into rows keyed by header. */
export function parseCsv(text: string): CsvRows {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    const c = src[i] as string;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows;
  if (!header) return [];
  return body.map((r) => Object.fromEntries(header.map((name, i) => [name.trim(), r[i] ?? ""])));
}

function need(rows: CsvRows, file: string, columns: string[]): void {
  const have = Object.keys(rows[0] ?? {});
  if (rows.length === 0) return;
  const missing = columns.filter((c) => !have.includes(c));
  if (missing.length > 0) throw new Error(`${file} has no column ${missing.join(", ")} (it has: ${have.join(", ")}). The USDA files may have changed shape.`);
}

/** The volume unit a measure's words name, or undefined when they name another kind of unit. */
export function volumeUnitOf(text: string): VolumeUnit | undefined {
  const t = text.toLowerCase().trim();
  if (/^(fl\.? ?oz|fluid ounce)/.test(t)) return "fl oz";
  if (/^(cups?)\b/.test(t)) return "cup";
  if (/^(tbsp|tablespoons?)\b/.test(t)) return "tbsp";
  if (/^(tsp|teaspoons?)\b/.test(t)) return "tsp";
  return undefined;
}

const SIZE_WORD = /\b(small|medium|large)\b/i;

/**
 * `foods`: food.csv. `portions`: food_portion.csv. `units`: measure_unit.csv. A portion's unit
 * comes from measure_unit when that names one, and otherwise from its description or modifier
 * (SR Legacy writes "cup, chopped" there), whichever names a volume.
 */
export function readUsdaMeasures(foods: CsvRows, portions: CsvRows, units: CsvRows, options: UsdaOptions = {}): UsdaReport {
  need(foods, "food.csv", ["fdc_id", "description"]);
  need(portions, "food_portion.csv", ["fdc_id", "amount", "gram_weight"]);
  need(units, "measure_unit.csv", ["id", "name"]);
  // A cutoff on a column that isn't there would drop nothing and say nothing.
  if (options.minDataPoints !== undefined) need(portions, "food_portion.csv", ["data_points"]);

  const unitName = new Map(units.map((u) => [u.id as string, (u.name ?? "").trim()]));
  const nameOf = new Map(foods.map((f) => [f.fdc_id as string, (f.description ?? "").trim()]));
  const report: UsdaReport = { foods: [], portions: { read: 0, volume: 0, size: 0, otherUnit: 0, weak: 0, invalid: 0 } };
  const byFood = new Map<string, ReferenceFoodOut>();

  for (const p of portions) {
    report.portions.read++;
    const name = nameOf.get(p.fdc_id as string);
    const amount = Number(p.amount);
    const grams = Number(p.gram_weight);
    if (!name || !Number.isFinite(amount) || amount <= 0 || !Number.isFinite(grams) || grams <= 0) {
      report.portions.invalid++;
      continue;
    }
    const dataPointsText = (p.data_points ?? "").trim();
    const dataPoints = dataPointsText === "" ? null : Number(dataPointsText);
    if (options.minDataPoints !== undefined && dataPoints !== null && Number.isFinite(dataPoints) && dataPoints < options.minDataPoints) {
      report.portions.weak++;
      continue;
    }

    const words = [unitName.get(p.measure_unit_id as string) ?? "", p.portion_description ?? "", p.modifier ?? ""];
    const volume = words.map(volumeUnitOf).find((u) => u !== undefined);
    const description = [p.portion_description, p.modifier].map((s) => (s ?? "").trim()).filter((s) => s !== "").join(" ") || (unitName.get(p.measure_unit_id as string) ?? "");
    let measure: ReferenceMeasureOut | undefined;
    if (volume) {
      measure = { description: `${amount} ${description}`.trim(), gramsPerMl: grams / (amount * ML[volume]), gramsPerEach: null, dataPoints };
      report.portions.volume++;
    } else if (words.some((w) => SIZE_WORD.test(w)) && !words.some((w) => /\b(cup|slice|oz|ounce|lb|pound|pint|quart|gallon|tbsp|tsp|stick|package|can|bottle)s?\b/i.test(w))) {
      // A named size: "1 medium" or "1 large (3-1/4" dia)". Only ever an estimate.
      measure = { description: `${amount} ${description}`.trim(), gramsPerMl: null, gramsPerEach: grams / amount, dataPoints };
      report.portions.size++;
    } else {
      report.portions.otherUnit++;
      continue;
    }
    const food = byFood.get(p.fdc_id as string) ?? { sourceFoodId: Number(p.fdc_id), name, measures: [] };
    food.measures.push(measure);
    byFood.set(p.fdc_id as string, food);
  }
  report.foods = [...byFood.values()].filter((f) => Number.isInteger(f.sourceFoodId)).sort((a, b) => a.sourceFoodId - b.sourceFoodId);
  return report;
}
