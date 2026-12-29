/** A reference food that might be the household's food (ADR-40). Never applied without a tap. */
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
  /** Grams per millilitre for a density, grams per each for a size. */
  value: number;
}

/** One thing waiting for the household to confirm. */
export type MeasureInboxItem =
  | { type: "link"; foodId: string; food: string; reason: string; suggestions: MeasureSuggestion[] }
  | { type: "measure"; foodId: string; food: string; reason: string }
  | { type: "variant"; foodId: string; food: string; kind: "density" | "each"; choices: MeasureChoice[] }
  | { type: "estimate-check"; foodId: string; food: string; kind: "density" | "each"; value: number; source: "typed" | "reference" };

/** `GET /api/measures/inbox` */
export interface MeasureInboxResponse {
  items: MeasureInboxItem[];
}

/**
 * `PUT /api/measures/foods/{id}`: a weight the household measured. A `density` is "amount of
 * unit weighs grams" (a volume unit); an `each` is "one each weighs grams". A density counts as a
 * weighing and an each as an estimate unless `estimate` says otherwise.
 */
export interface MeasureRequest {
  kind: "density" | "each";
  amount?: number;
  unitId?: string;
  grams: number;
  /** True for a guess, false for a weighing; shown with a warning everywhere an estimate is used. */
  estimate?: boolean;
}

export interface MeasureResponse {
  kind: "density" | "each";
  gramsPerUnit: number;
  estimate: boolean;
  /** The typed value against the reference value, in percent, when the food is linked to a reference with one. */
  errorPercent: number | null;
}

/** `PUT /api/measures/foods/{id}/reference` */
export interface LinkReferenceRequest {
  referenceFoodId: string;
}

/** `PUT /api/measures/foods/{id}/choice` */
export interface ChooseMeasureRequest {
  measureId: string;
}
