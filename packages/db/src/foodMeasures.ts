import mssql from "mssql";
import {
  errorAgainstReference,
  gramsPerMlFrom,
  makeMeasureConvert,
  pendingChoices,
  resolveFoodMeasures,
  type FoodLink,
  type FoodMeasures,
  type MeasureConvert,
  type TypedMeasures,
  type UnitInfo,
} from "./measures.js";

/** A reference food that might be the household's food. */
export interface MeasureSuggestion {
  referenceFoodId: string;
  name: string;
  /** It has a volume measure (a cup of it weighs...). */
  hasVolume: boolean;
  /** It has a named size ("1 medium"), which is only ever an estimate. */
  hasSize: boolean;
}

export interface MeasureChoice {
  measureId: string;
  description: string;
  value: number;
}

/** One thing waiting for the household to confirm (ADR-40). Derived on read; only decisions are stored. */
export type MeasureInboxItem =
  | { type: "link"; foodId: string; food: string; reason: string; suggestions: MeasureSuggestion[] }
  | { type: "measure"; foodId: string; food: string; reason: string }
  | { type: "variant"; foodId: string; food: string; kind: "density" | "each"; choices: MeasureChoice[] }
  | { type: "estimate-check"; foodId: string; food: string; kind: "density" | "each"; value: number; source: "typed" | "reference" };

/** A measure the household typed: "amount of unit weighs grams" (a volume) or "1 each weighs grams" (a size). */
export interface TypedMeasureInput {
  kind: "density" | "each";
  /** For a density: how much of `unitId` was weighed. Ignored for `each`. */
  amount?: number;
  unitId?: string;
  grams: number;
  /** True for a guess, false for a weighing. Left out: a density is a weighing and an each is an estimate. */
  estimate?: boolean;
}

export interface MeasureResult {
  kind: "density" | "each";
  gramsPerUnit: number;
  estimate: boolean;
  /** Typed value against the reference value, in percent, when the food is linked to a reference with one. */
  errorPercent: number | null;
}

/** `not-found`: no such food, unit or reference food. `invalid`: a value that can't be stored. */
export class FoodMeasureError extends Error {
  constructor(
    readonly code: "not-found" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "FoodMeasureError";
  }
}

export interface FoodMeasuresStore {
  /** Records a measure the household typed or weighed, replacing the current one and keeping it as history. */
  setMeasure(householdId: string, foodId: string, input: TypedMeasureInput): Promise<MeasureResult>;
  /** Confirms that the household's food is this reference food. Clears earlier choices of measure. */
  linkReference(householdId: string, foodId: string, referenceFoodId: string): Promise<void>;
  /** Chooses which of a linked reference food's measures to use. */
  chooseMeasure(householdId: string, foodId: string, measureId: string): Promise<void>;
  /** Everything waiting to be confirmed. */
  inbox(householdId: string): Promise<MeasureInboxItem[]>;
}

/** The largest value `food_measure.value` (DECIMAL(12, 6)) can hold, less a little, so the cap and the column agree. */
const MAX_VALUE = 999_999;
const MAX_GRAMS = MAX_VALUE;
const MAX_AMOUNT = 1_000_000;

/** The units, in grams, millilitres or each, from the unit table. Units of other kinds get 1 and are never converted across kinds. */
export async function loadUnitInfos(request: () => mssql.Request): Promise<UnitInfo[]> {
  const units = (await request().query("SELECT id, abbreviation, kind FROM unit")).recordset as { id: string; abbreviation: string; kind: string }[];
  const conversions = (await request().query("SELECT from_unit_id, to_unit_id, factor FROM unit_conversion")).recordset as {
    from_unit_id: string;
    to_unit_id: string;
    factor: number;
  }[];
  const idOf = (abbreviation: string): string | undefined => units.find((u) => u.abbreviation === abbreviation)?.id;
  const base = { mass: idOf("g"), volume: idOf("ml") } as Record<string, string | undefined>;
  return units.map((u) => {
    const baseId = base[u.kind];
    let toBase = 1;
    if (baseId !== undefined && String(baseId).toLowerCase() !== String(u.id).toLowerCase()) {
      const c = conversions.find((row) => String(row.from_unit_id).toLowerCase() === String(u.id).toLowerCase() && String(row.to_unit_id).toLowerCase() === String(baseId).toLowerCase());
      if (c) toBase = Number(c.factor);
    }
    return { id: String(u.id).toLowerCase(), kind: u.kind, toBase };
  });
}

interface MeasureRows {
  typed: Map<string, TypedMeasures>;
  links: Map<string, FoodLink>;
}

/** The household's typed measures and confirmed links, and the measures of every reference food it has linked. */
async function loadMeasureRows(request: () => mssql.Request): Promise<MeasureRows> {
  const typed = new Map<string, TypedMeasures>();
  const typedRows = (
    await request().query(
      `SELECT food_id, kind, value, tier FROM food_measure WHERE household_id = @h AND superseded_at IS NULL`,
    )
  ).recordset as { food_id: string; kind: "density" | "each"; value: number; tier: string }[];
  for (const row of typedRows) {
    const id = String(row.food_id).toLowerCase();
    const entry = typed.get(id) ?? { density: null, each: null };
    entry[row.kind] = { value: Number(row.value), estimate: row.tier === "estimate" };
    typed.set(id, entry);
  }

  const links = new Map<string, FoodLink>();
  const linkRows = (
    await request().query(
      `SELECT l.food_id, l.reference_food_id, l.chosen_density_id, l.chosen_each_id,
              m.id AS measure_id, m.description, m.grams_per_ml, m.grams_per_each
       FROM food_reference_link l
       JOIN reference_measure m ON m.reference_food_id = l.reference_food_id
       WHERE l.household_id = @h
       ORDER BY m.description, m.id`,
    )
  ).recordset as Record<string, unknown>[];
  for (const row of linkRows) {
    const id = String(row.food_id).toLowerCase();
    const link =
      links.get(id) ??
      ({
        referenceFoodId: String(row.reference_food_id).toLowerCase(),
        chosenDensityId: row.chosen_density_id === null ? null : String(row.chosen_density_id).toLowerCase(),
        chosenEachId: row.chosen_each_id === null ? null : String(row.chosen_each_id).toLowerCase(),
        measures: [],
      } satisfies FoodLink);
    link.measures.push({
      id: String(row.measure_id).toLowerCase(),
      description: String(row.description),
      gramsPerMl: row.grams_per_ml === null ? null : Number(row.grams_per_ml),
      gramsPerEach: row.grams_per_each === null ? null : Number(row.grams_per_each),
    });
    links.set(id, link);
  }
  // A link whose reference food has no measures still counts as a link.
  const bare = (await request().query("SELECT food_id, reference_food_id, chosen_density_id, chosen_each_id FROM food_reference_link WHERE household_id = @h")).recordset as Record<string, unknown>[];
  for (const row of bare) {
    const id = String(row.food_id).toLowerCase();
    if (!links.has(id)) {
      links.set(id, { referenceFoodId: String(row.reference_food_id).toLowerCase(), chosenDensityId: null, chosenEachId: null, measures: [] });
    }
  }
  return { typed, links };
}

/** The foods the household has a measure for, resolved: a household value first, then a chosen or only reference measure. */
export async function loadFoodMeasures(request: () => mssql.Request): Promise<FoodMeasures[]> {
  const { typed, links } = await loadMeasureRows(request);
  const ids = new Set([...typed.keys(), ...links.keys()]);
  return [...ids].map((id) => resolveFoodMeasures(id, typed.get(id), links.get(id)));
}

/**
 * A conversion across unit kinds for each of the household's foods. `request` must come with `@h`
 * (the household) already bound, and may belong to a transaction.
 */
export async function loadMeasureConvert(request: () => mssql.Request): Promise<MeasureConvert> {
  return makeMeasureConvert(await loadUnitInfos(request), await loadFoodMeasures(request));
}

export interface FoodMeasuresOptions {
  /**
   * Whether a measure typed now is tagged a pilot seed (ADR-40: entered by hand while the app is
   * being seeded, to be compared with the reference). It is on while the pilot runs. To end the
   * pilot, pass `pilotSeed: false` where this is created (`database.ts`); rows already written
   * keep their tag.
   */
  pilotSeed?: boolean;
}

export function createFoodMeasures(pool: mssql.ConnectionPool, options: FoodMeasuresOptions = {}): FoodMeasuresStore {
  const pilotSeed = options.pilotSeed ?? true;
  const GUID = mssql.UniqueIdentifier;
  const forHousehold = (householdId: string) => () => new mssql.Request(pool).input("h", GUID, householdId);

  async function requireFood(householdId: string, foodId: string): Promise<string> {
    const food = (await forHousehold(householdId)().input("f", GUID, foodId).query("SELECT name FROM food WHERE id = @f AND household_id = @h")).recordset[0] as
      | { name: string }
      | undefined;
    if (!food) throw new FoodMeasureError("not-found", "No such food.");
    return food.name;
  }

  return {
    async setMeasure(householdId, foodId, input) {
      if (input.kind !== "density" && input.kind !== "each") throw new FoodMeasureError("invalid", "The measure must be a density or an each.");
      if (!Number.isFinite(input.grams) || input.grams <= 0 || input.grams > MAX_GRAMS) {
        throw new FoodMeasureError("invalid", "The weight must be a number of grams above 0.");
      }
      await requireFood(householdId, foodId);

      let value: number;
      let typedText: string;
      if (input.kind === "density") {
        if (input.amount === undefined || !Number.isFinite(input.amount) || input.amount <= 0 || input.amount > MAX_AMOUNT) {
          throw new FoodMeasureError("invalid", "The amount must be a number above 0.");
        }
        if (!input.unitId) throw new FoodMeasureError("invalid", "Pick the unit you measured in.");
        const units = await loadUnitInfos(forHousehold(householdId));
        const unit = units.find((u) => u.id === input.unitId?.toLowerCase());
        if (!unit) throw new FoodMeasureError("not-found", "No such unit.");
        if (unit.kind !== "volume") throw new FoodMeasureError("invalid", "A density is measured in a volume unit such as tsp, tbsp or cup.");
        value = Math.round(gramsPerMlFrom(input.amount, unit.toBase, input.grams) * 1_000_000) / 1_000_000;
        const abbreviation = (await forHousehold(householdId)().input("u", GUID, input.unitId).query("SELECT abbreviation FROM unit WHERE id = @u")).recordset[0]?.abbreviation;
        typedText = `${input.amount} ${abbreviation} = ${input.grams} g`;
      } else {
        value = Math.round(input.grams * 1_000_000) / 1_000_000;
        typedText = `1 each = ${input.grams} g`;
      }
      if (!(value > 0)) throw new FoodMeasureError("invalid", "That weight is too small to record.");
      if (value > MAX_VALUE) throw new FoodMeasureError("invalid", "That works out to more grams per unit than can be recorded; check the amount and the weight.");
      // A weight typed for "one each" is an estimate unless the person says they weighed one.
      const estimate = input.estimate ?? input.kind === "each";

      const tx = new mssql.Transaction(pool);
      await tx.begin();
      try {
        const request = () => new mssql.Request(tx).input("h", GUID, householdId).input("f", GUID, foodId);

        // The reference value for the same food, when it is linked and has exactly one or a chosen density.
        let referenceValue: number | null = null;
        let errorPercent: number | null = null;
        if (input.kind === "density") {
          const { links } = await loadMeasureRows(() => new mssql.Request(tx).input("h", GUID, householdId));
          const link = links.get(foodId.toLowerCase());
          if (link) {
            const reference = resolveFoodMeasures(foodId, undefined, link).gramsPerMl;
            if (reference !== null) {
              referenceValue = reference;
              errorPercent = errorAgainstReference(value, reference);
            }
          }
        }

        await request().input("k", mssql.VarChar(10), input.kind).query(
          "UPDATE food_measure SET superseded_at = SYSUTCDATETIME() WHERE household_id = @h AND food_id = @f AND kind = @k AND superseded_at IS NULL",
        );
        await request()
          .input("k", mssql.VarChar(10), input.kind)
          .input("v", mssql.Decimal(12, 6), value)
          .input("tier", mssql.VarChar(10), estimate ? "estimate" : "measured")
          .input("text", mssql.NVarChar(100), typedText)
          .input("rv", mssql.Decimal(12, 6), referenceValue)
          .input("err", mssql.Decimal(9, 2), errorPercent)
          .input("seed", mssql.Bit, pilotSeed)
          .query(
            `INSERT food_measure (household_id, food_id, kind, value, tier, typed_text, how, pilot_seed, reference_value, error_percent)
             VALUES (@h, @f, @k, @v, @tier, @text, 'typed', @seed, @rv, @err)`,
          );
        await tx.commit();
        return { kind: input.kind, gramsPerUnit: value, estimate, errorPercent };
      } catch (error) {
        await tx.rollback().catch(() => undefined);
        throw error;
      }
    },

    async linkReference(householdId, foodId, referenceFoodId) {
      await requireFood(householdId, foodId);
      const exists = (await new mssql.Request(pool).input("r", GUID, referenceFoodId).query("SELECT 1 AS x FROM reference_food WHERE id = @r")).recordset.length > 0;
      if (!exists) throw new FoodMeasureError("not-found", "No such reference food.");
      await forHousehold(householdId)()
        .input("f", GUID, foodId)
        .input("r", GUID, referenceFoodId)
        .query(
          `MERGE food_reference_link AS t
           USING (SELECT @f AS food_id) AS s ON t.food_id = s.food_id
           WHEN MATCHED THEN UPDATE SET reference_food_id = @r, chosen_density_id = NULL, chosen_each_id = NULL, confirmed_at = SYSUTCDATETIME()
           WHEN NOT MATCHED THEN INSERT (food_id, household_id, reference_food_id) VALUES (@f, @h, @r);`,
        );
    },

    async chooseMeasure(householdId, foodId, measureId) {
      await requireFood(householdId, foodId);
      const row = (
        await forHousehold(householdId)()
          .input("f", GUID, foodId)
          .input("m", GUID, measureId)
          .query(
            `SELECT m.grams_per_ml FROM food_reference_link l
             JOIN reference_measure m ON m.reference_food_id = l.reference_food_id
             WHERE l.food_id = @f AND l.household_id = @h AND m.id = @m`,
          )
      ).recordset[0] as { grams_per_ml: number | null } | undefined;
      if (!row) throw new FoodMeasureError("not-found", "That measure isn't one of the linked food's.");
      const column = row.grams_per_ml === null ? "chosen_each_id" : "chosen_density_id";
      await forHousehold(householdId)()
        .input("f", GUID, foodId)
        .input("m", GUID, measureId)
        .query(`UPDATE food_reference_link SET ${column} = @m WHERE food_id = @f AND household_id = @h`);
    },

    async inbox(householdId) {
      const request = forHousehold(householdId);
      const { typed, links } = await loadMeasureRows(request);
      const measures = new Map((await loadFoodMeasures(request)).map((m) => [m.foodId.toLowerCase(), m]));
      const items: MeasureInboxItem[] = [];

      // Foods whose stock and recipe lines are in different kinds of unit.
      const gaps = (
        await request().query(
          `SELECT f.id, f.name,
                  MAX(pu.abbreviation) AS stock_unit, MAX(pu.kind) AS stock_kind,
                  MAX(ru.abbreviation) AS recipe_unit, MAX(CASE WHEN i.unit_id IS NULL THEN 'count' ELSE ru.kind END) AS recipe_kind
           FROM food f
           JOIN product p ON p.food_id = f.id AND p.household_id = f.household_id AND p.stock_quantity > 0
           JOIN unit pu ON pu.id = p.unit_id
           JOIN recipe_ingredient i ON i.food_id = f.id
           LEFT JOIN unit ru ON ru.id = i.unit_id
           WHERE f.household_id = @h AND i.quantity IS NOT NULL
             AND pu.kind IN ('mass', 'volume', 'count') AND (i.unit_id IS NULL OR ru.kind IN ('mass', 'volume', 'count'))
             AND pu.kind <> CASE WHEN i.unit_id IS NULL THEN 'count' ELSE ru.kind END
           GROUP BY f.id, f.name
           ORDER BY f.name`,
        )
      ).recordset as { id: string; name: string; stock_unit: string; stock_kind: string; recipe_unit: string | null; recipe_kind: string }[];

      for (const gap of gaps) {
        const id = String(gap.id).toLowerCase();
        const m = measures.get(id);
        const covered = (kind: string): boolean => (kind === "count" ? m?.gramsPerEach != null : m?.gramsPerMl != null);
        // A cross-kind gap needs the volume measure (mass and volume) or the size measure (any count).
        const needsEach = gap.stock_kind === "count" || gap.recipe_kind === "count";
        if (covered(needsEach ? "count" : "volume")) continue;
        const link = links.get(id);
        if (link && pendingChoices(typed.get(id), link).length > 0) continue; // asked below as a choice
        const reason = `${gap.stock_unit} in stock can't be counted against ${gap.recipe_unit ?? "a count"} in a recipe: no measure for ${gap.name}.`;
        if (link) {
          items.push({ type: "measure", foodId: id, food: gap.name, reason: `${reason} Its reference food has no ${needsEach ? "size" : "volume"} measure.` });
          continue;
        }
        const suggestions = await suggest(gap.name);
        items.push(suggestions.length > 0 ? { type: "link", foodId: id, food: gap.name, reason, suggestions } : { type: "measure", foodId: id, food: gap.name, reason });
      }

      for (const [id, link] of links) {
        const name = (await request().input("f", GUID, id).query("SELECT name FROM food WHERE id = @f AND household_id = @h")).recordset[0]?.name as string | undefined;
        if (!name) continue;
        for (const kind of pendingChoices(typed.get(id), link)) {
          const choices = link.measures
            .filter((c) => (kind === "density" ? c.gramsPerMl !== null : c.gramsPerEach !== null))
            .map((c) => ({ measureId: c.id, description: c.description, value: (kind === "density" ? c.gramsPerMl : c.gramsPerEach) as number }));
          items.push({ type: "variant", foodId: id, food: name, kind, choices });
        }
      }

      for (const [id, m] of measures) {
        const name = (await request().input("f", GUID, id).query("SELECT name FROM food WHERE id = @f AND household_id = @h")).recordset[0]?.name as string | undefined;
        if (!name) continue;
        const t = typed.get(id);
        if (m.gramsPerMlEstimate && m.gramsPerMl !== null) items.push({ type: "estimate-check", foodId: id, food: name, kind: "density", value: m.gramsPerMl, source: t?.density ? "typed" : "reference" });
        if (m.gramsPerEachEstimate && m.gramsPerEach !== null) items.push({ type: "estimate-check", foodId: id, food: name, kind: "each", value: m.gramsPerEach, source: t?.each ? "typed" : "reference" });
      }
      return items;

      async function suggest(foodName: string): Promise<MeasureSuggestion[]> {
        // Names that contain every word of the food's name: a suggestion for one tap, never applied by itself.
        const words = foodName
          .toLowerCase()
          .split(/[^a-z]+/)
          .filter((w) => w.length > 2)
          .slice(0, 4);
        if (words.length === 0) return [];
        const req = new mssql.Request(pool);
        const where = words.map((w, i) => (req.input(`w${i}`, mssql.NVarChar(50), `%${w}%`), `r.name LIKE @w${i}`)).join(" AND ");
        const rows = (
          await req.query(
            `SELECT TOP 5 r.id, r.name,
                    MAX(CASE WHEN m.grams_per_ml IS NOT NULL THEN 1 ELSE 0 END) AS has_volume,
                    MAX(CASE WHEN m.grams_per_each IS NOT NULL THEN 1 ELSE 0 END) AS has_size
             FROM reference_food r LEFT JOIN reference_measure m ON m.reference_food_id = r.id
             WHERE ${where}
             GROUP BY r.id, r.name
             ORDER BY LEN(r.name), r.name`,
          )
        ).recordset as { id: string; name: string; has_volume: number; has_size: number }[];
        return rows.map((r) => ({ referenceFoodId: String(r.id).toLowerCase(), name: r.name, hasVolume: Boolean(r.has_volume), hasSize: Boolean(r.has_size) }));
      }
    },
  };
}
