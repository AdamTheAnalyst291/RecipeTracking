/**
 * Conversion between unit kinds for one food (ADR-40). Pure: the caller loads the units and
 * the food's recorded measures, this turns them into a lookup. Nothing here guesses: a food
 * with no recorded measure has no conversion, and a measure that is an estimate says so.
 */

/** Stands for "one each" where a recipe line has no unit ("2 onions"). */
export const COUNT_UNIT = "__each";

/** `toBase`: how many grams (mass), millilitres (volume) or each (count) one of this unit is. */
export interface UnitInfo {
  id: string;
  kind: string;
  toBase: number;
}

/**
 * What is recorded about one food. `gramsPerMl` links volume and mass; `gramsPerEach` links a
 * count and mass. An estimate is a measure that came from a size name ("medium") or a typed
 * guess, never from a measurement, a label or a reference value.
 */
export interface FoodMeasures {
  foodId: string;
  gramsPerMl: number | null;
  gramsPerMlEstimate: boolean;
  gramsPerEach: number | null;
  gramsPerEachEstimate: boolean;
}

/** `factor`: how many `to` one `from` is. `estimate`: the factor rests on an estimate. */
export interface MeasuredFactor {
  factor: number;
  estimate: boolean;
}

/** How many `to` one `from` is for this food across unit kinds, or undefined when no measure covers it. */
export type MeasureConvert = (foodId: string, fromUnitId: string, toUnitId: string) => MeasuredFactor | undefined;

const key = (id: string): string => id.toLowerCase();

export function makeMeasureConvert(units: UnitInfo[], measures: FoodMeasures[]): MeasureConvert {
  const unitById = new Map(units.map((u) => [key(u.id), u]));
  unitById.set(COUNT_UNIT, { id: COUNT_UNIT, kind: "count", toBase: 1 });
  const measuresByFood = new Map(measures.map((m) => [key(m.foodId), m]));

  /** Grams in one of this unit, and whether an estimate went into it. */
  const grams = (unit: UnitInfo, m: FoodMeasures | undefined): MeasuredFactor | undefined => {
    if (unit.kind === "mass") return { factor: unit.toBase, estimate: false };
    if (unit.kind === "volume") {
      return m?.gramsPerMl ? { factor: unit.toBase * m.gramsPerMl, estimate: m.gramsPerMlEstimate } : undefined;
    }
    if (unit.kind === "count") {
      return m?.gramsPerEach ? { factor: unit.toBase * m.gramsPerEach, estimate: m.gramsPerEachEstimate } : undefined;
    }
    return undefined;
  };

  return (foodId, fromUnitId, toUnitId) => {
    const from = unitById.get(key(fromUnitId));
    const to = unitById.get(key(toUnitId));
    if (!from || !to) return undefined;
    const m = measuresByFood.get(key(foodId));
    const a = grams(from, m);
    const b = grams(to, m);
    if (!a || !b) return undefined;
    return { factor: a.factor / b.factor, estimate: a.estimate || b.estimate };
  };
}

/** Grams per millilitre from a typed measure such as "1 tsp = 2 g". */
export function gramsPerMlFrom(amount: number, ml: number, grams: number): number {
  return grams / (amount * ml);
}

/**
 * How far a typed measure is from the reference value, as a percentage of the reference
 * (positive: heavier than the reference). Recorded as measured error (ADR-40).
 */
export function errorAgainstReference(typedGramsPerMl: number, referenceGramsPerMl: number): number {
  return Math.round(((typedGramsPerMl - referenceGramsPerMl) / referenceGramsPerMl) * 10_000) / 100;
}

/** One measure of a reference food, as stored. Exactly one of the two is set. */
export interface ReferenceMeasureRow {
  id: string;
  description: string;
  gramsPerMl: number | null;
  gramsPerEach: number | null;
}

/** A household's confirmed link to a reference food, with that food's measures and any choice made. */
export interface FoodLink {
  referenceFoodId: string;
  chosenDensityId: string | null;
  chosenEachId: string | null;
  measures: ReferenceMeasureRow[];
}

/** What the household typed or measured for a food: the current rows only. */
export interface TypedMeasures {
  density: { value: number; estimate: boolean } | null;
  each: { value: number; estimate: boolean } | null;
}

/**
 * The measures to use for one food. A household value wins over a reference one. From a
 * linked reference food, a measure is used only when it is chosen or is the only one of its
 * kind: several (a cup of flour spooned or sifted) are never averaged, they wait for a choice.
 * A size measure ("1 medium") is always an estimate.
 */
export function resolveFoodMeasures(foodId: string, typed: TypedMeasures | undefined, link: FoodLink | undefined): FoodMeasures {
  const out: FoodMeasures = { foodId, gramsPerMl: null, gramsPerMlEstimate: false, gramsPerEach: null, gramsPerEachEstimate: false };
  if (typed?.density) {
    out.gramsPerMl = typed.density.value;
    out.gramsPerMlEstimate = typed.density.estimate;
  }
  if (typed?.each) {
    out.gramsPerEach = typed.each.value;
    out.gramsPerEachEstimate = typed.each.estimate;
  }
  if (link) {
    const pick = (field: "gramsPerMl" | "gramsPerEach", chosen: string | null): ReferenceMeasureRow | undefined => {
      const rows = link.measures.filter((m) => m[field] !== null);
      return rows.find((m) => chosen !== null && m.id.toLowerCase() === chosen.toLowerCase()) ?? (rows.length === 1 ? rows[0] : undefined);
    };
    if (out.gramsPerMl === null) {
      const m = pick("gramsPerMl", link.chosenDensityId);
      if (m) out.gramsPerMl = m.gramsPerMl;
    }
    if (out.gramsPerEach === null) {
      const m = pick("gramsPerEach", link.chosenEachId);
      if (m) {
        out.gramsPerEach = m.gramsPerEach;
        out.gramsPerEachEstimate = true;
      }
    }
  }
  return out;
}

/** The kinds of measure a linked food still needs a choice for: several are on offer and none is chosen or typed. */
export function pendingChoices(typed: TypedMeasures | undefined, link: FoodLink): Array<"density" | "each"> {
  const out: Array<"density" | "each"> = [];
  const open = (field: "gramsPerMl" | "gramsPerEach", chosen: string | null): boolean => {
    const rows = link.measures.filter((m) => m[field] !== null);
    return rows.length > 1 && !rows.some((m) => chosen !== null && m.id.toLowerCase() === chosen.toLowerCase());
  };
  if (!typed?.density && open("gramsPerMl", link.chosenDensityId)) out.push("density");
  if (!typed?.each && open("gramsPerEach", link.chosenEachId)) out.push("each");
  return out;
}
