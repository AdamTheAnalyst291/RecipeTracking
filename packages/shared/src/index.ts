/** Response body of the API's health endpoint, shared by the API and the web app. */
export interface HealthResponse {
  status: "ok";
}

/** Response body of `GET /api/me`: who is signed in and their household. */
export interface MeResponse {
  name: string | null;
  household: { id: string };
}

export * from "./mealPlan.js";
export * from "./recipes.js";
export * from "./cooking.js";
/** A pantry product: something bought or kept, tied to a food. Dates are `YYYY-MM-DD`. */
export interface PantryProduct {
  id: string;
  foodId: string;
  name: string;
  /** The unit stock and package size are counted in, such as `g`. */
  unit: string;
  unitId: string;
  stockQuantity: number;
  /** Only staples are tracked; a food with no staple product counts as "assume we need it". */
  staple: boolean;
  /** The size the latest price is for, in `unit`. */
  packageQuantity: number | null;
  priceCents: number | null;
  priceDate: string | null;
}

/** Response body of `GET /api/pantry/products`. */
export interface PantryResponse {
  products: PantryProduct[];
}

/** Response body of `GET /api/pantry/options`: what the add-product form chooses from. */
export interface PantryOptionsResponse {
  /** `recipeUnit`: the unit the household's recipes use most for this food, or null when no recipe has it with a unit. */
  foods: { id: string; name: string; recipeUnit: { unitId: string; unit: string; kind: string } | null }[];
  /** `kind`: `mass`, `volume`, `count` and so on. Stock only offsets a recipe line of the same kind. */
  units: { id: string; name: string; abbreviation: string; kind: string }[];
}

/** A price as seen on a date: whole cents for a package of this size, in the product's unit. */
export interface PantryPrice {
  priceCents: number;
  packageQuantity: number;
  date: string;
}

/**
 * Body of `POST /api/pantry/products`. The food is named by exactly one of `foodId` or
 * `foodName`; a `foodName` the household already has, in any letter case, is that food, and
 * any other becomes a new one. `name` defaults to the food's name.
 */
export interface NewPantryProduct {
  foodId?: string;
  foodName?: string;
  unitId: string;
  name?: string;
  staple?: boolean;
  stockQuantity?: number;
  price?: PantryPrice;
}

/** Body of `PATCH /api/pantry/products/{id}`: any of these, at least one. `set` makes stock exact; `delta` adds or takes away. */
export interface PantryProductChange {
  stock?: { set: number } | { delta: number };
  staple?: boolean;
  price?: PantryPrice;
  /**
   * Counts the product in another unit, with the stock counted again in it (nothing is
   * converted across kinds). The price is for a package in the old unit, so it is cleared.
   * Not sent together with `stock`, `price` or `staple`.
   */
  unit?: { unitId: string; stockQuantity: number };
}

/** Error body of the pantry routes. */
export interface ApiError {
  error: string;
}
export * from "./shopping.js";
export * from "./money.js";
export * from "./banks.js";
export * from "./budgets.js";
export * from "./receiptSplits.js";
export * from "./measures.js";
