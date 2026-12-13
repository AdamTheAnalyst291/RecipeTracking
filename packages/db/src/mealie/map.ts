import { createHash } from "node:crypto";
import { MEAL_SLOTS, type MealSlot } from "../mealPlan.js";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export interface MappedIngredient {
  food: string;
  quantity: number | null;
  /** A unit name or abbreviation from Mealie, looked up against the unit table when written. */
  unit: string | null;
  note: string | null;
}

// The sizes of the columns (migration 0017), matching RECIPE_LIMITS in @kitchen/shared, which
// this package doesn't depend on.
const LIMITS = { url: 2000, description: 4000, yield: 100, days: 3650, noteTitle: 200, noteText: 4000, notes: 20 } as const;

export interface MappedNote {
  title: string | null;
  text: string;
}

export interface MappedRecipe {
  mealieId: string;
  name: string;
  description: string | null;
  servings: number | null;
  yieldText: string | null;
  totalMinutes: number | null;
  fridgeDays: number | null;
  freezerDays: number | null;
  sourceUrl: string | null;
  sourceCredit: string | null;
  tags: string[];
  ingredients: MappedIngredient[];
  steps: string[];
  notes: MappedNote[];
}

export interface MappedMeal {
  mealieId: string;
  date: string;
  slot: MealSlot;
  mealieRecipeId: string;
}

/** Lines for the report: things the importer could not carry over exactly. */
export type Problems = string[];

/** Mealie's free-text durations: "1 Hour 30 Minutes", "45 minutes", "PT1H30M", or a bare number of minutes. */
export function parseMinutes(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  const s = text(value).toLowerCase();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  const iso = /^pt(?:(\d+)h)?(?:(\d+)m)?(?:\d+s)?$/.exec(s);
  if (iso) return Number(iso[1] ?? 0) * 60 + Number(iso[2] ?? 0);
  const days = /(\d+(?:\.\d+)?)\s*d(?:ay)?s?\b/.exec(s);
  const hours = /(\d+(?:\.\d+)?)\s*h(?:our|r)?s?\b/.exec(s);
  const minutes = /(\d+(?:\.\d+)?)\s*m(?:inute|in)?s?\b/.exec(s);
  if (!days && !hours && !minutes) return null;
  return Math.round(Number(days?.[1] ?? 0) * 1440 + Number(hours?.[1] ?? 0) * 60 + Number(minutes?.[1] ?? 0));
}

/** The number that goes with a serving word: "serves 8", "4-6 servings". */
const BESIDE_SERVINGS = /\b(?:serves|feeds|servings?:?|portions?:?)\s*(\d+)|(\d+)(?:\s*(?:-|–|to)\s*\d+)?\s*(?:servings?|portions?|people)\b/i;
/** Words that open with a size, not a count: "9-inch pans", "9x13 pan". */
const STARTS_WITH_SIZE = /^\d+(\.\d+)?(-[a-z]| ?[x×"]| ?(inch|in\.))/i;

const FRACTIONS: Record<string, number> = { "½": 1 / 2, "⅓": 1 / 3, "⅔": 2 / 3, "¼": 1 / 4, "¾": 3 / 4, "⅛": 1 / 8 };
/** The number words open with ("2", "1.5", "1 1/2", "1½"), or null. */
function leadingNumber(words: string): number | null {
  const slash = /^(?:(\d+)[ -])?(\d+)\/(\d+)/.exec(words);
  if (slash) return Number(slash[1] ?? 0) + Number(slash[2]) / Number(slash[3]);
  const [, whole, fraction] = /^(\d+(?:\.\d+)?)? ?([½⅓⅔¼¾⅛])?/.exec(words) ?? [];
  return whole || fraction ? Number(whole ?? 0) + (FRACTIONS[fraction ?? ""] ?? 0) : null;
}

/**
 * Mealie's servings, and the yield as written when it says something else. Mealie keeps a
 * yield as a number (`recipeYieldQuantity`) and words (`recipeYield`): "2" and "cups". Only a
 * bare number or a count of servings is read as servings, so "2 cups" never becomes 2 servings.
 */
export function servingsAndYield(raw: Json): { servings: number | null; yieldText: string | null } {
  const positive = (v: unknown): number | null => {
    const n = typeof v === "number" ? v : Number(text(v) || Number.NaN);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const words = text(raw.recipeYield);
  const quantity = positive(raw.recipeYieldQuantity);
  const amount = quantity === null ? "" : String(Number(quantity.toFixed(3)));
  // The words already carry the amount only when they open with it: "1 1/2 cups", not "8 oz jars" for 2.
  const leading = leadingNumber(words);
  const counted = leading !== null && quantity !== null && Math.abs(leading - quantity) < 0.01 && !STARTS_WITH_SIZE.test(words);
  const written = words && amount && !counted ? `${amount} ${words}` : words || amount;

  const direct = positive(raw.recipeServings);
  let servings = direct === null ? null : Math.max(1, Math.round(direct));
  const beside = BESIDE_SERVINGS.exec(written);
  const count = /^\d+(\.\d+)?$/.test(written) ? written : (beside?.[1] ?? beside?.[2]);
  if (servings === null && count !== undefined) servings = Math.max(1, Math.round(Number(count)));
  // Nothing to keep when it only says "servings", or repeats the servings.
  const plain = /^(?:serves )?(\d+)?(?: ?(?:servings?|portions?|people))?$/i.exec(written);
  const repeats = plain !== null && (plain[1] === undefined || Number(plain[1]) === servings);
  return { servings, yieldText: written === "" || repeats ? null : written };
}

/** Days from Mealie's text field ("4", "0", "3 days"); null when blank or not a number of days. */
function parseDays(value: unknown): number | null {
  const match = /^(\d+)(?: ?days?)?$/i.exec(typeof value === "number" ? String(value) : text(value));
  const days = match ? Number(match[1]) : Number.NaN;
  return days <= LIMITS.days ? days : null;
}

const extrasOf = (raw: Json): Json => (isObject(raw.extras) ? raw.extras : {});

/** A link to another Mealie recipe would point at nothing once Mealie is gone, so keep its name. */
const withoutRecipeLinks = (s: string): string =>
  s.replace(/\[([^\]]+)\]\((?:https?:\/\/[^/)\s]+)?\/g\/[^/)\s]+\/r\/[^)\s]*\)/g, "$1");

const isStorageNote = (note: unknown): boolean => isObject(note) && text(note.title).toLowerCase() === "storage";
/** Mealie's "Storage" note repeats the two day fields, so it is left out when both are filled in. */
const repeatsDays = (raw: Json): boolean => parseDays(extrasOf(raw).fridge_days) !== null && parseDays(extrasOf(raw).freezer_days) !== null;

/** Mealie's notes, less a "Storage" note that only repeats the days. */
function notesOf(raw: Json, label: string, problems: Problems): MappedNote[] {
  const notes: MappedNote[] = [];
  for (const item of Array.isArray(raw.notes) ? raw.notes : []) {
    if (!isObject(item)) continue;
    let title = text(item.title);
    let body = withoutRecipeLinks(text(item.text));
    if (repeatsDays(raw) && isStorageNote(item)) continue;
    if (!body) [title, body] = ["", title];
    if (!body) continue;
    notes.push({
      title: title ? fit(title, LIMITS.noteTitle, `${label} note title`, problems) : null,
      text: fit(body, LIMITS.noteText, `${label} note`, problems),
    });
  }
  if (notes.length > LIMITS.notes) problems.push(`${label} has more than ${LIMITS.notes} notes; the rest were left out.`);
  return notes.slice(0, LIMITS.notes);
}

/** Whether Mealie holds anything here: an empty string, list or all-empty object holds nothing. */
function hasValue(v: unknown): boolean {
  if (typeof v === "string") return v.trim() !== "";
  if (Array.isArray(v)) return v.some(hasValue);
  if (isObject(v)) return Object.values(v).some(hasValue);
  return Boolean(v);
}

// Mealie keys the importer carries over, or leaves on purpose because they are only Mealie's
// bookkeeping. Anything else with a value is named in the report.
const RECIPE_KEYS = new Set([
  "id", "slug", "name", "description", "recipeServings", "recipeYield", "recipeYieldQuantity", "totalTime",
  "prepTime", "performTime", "cookTime", "orgURL", "tags", "recipeCategory", "recipeIngredient",
  "recipeInstructions", "notes", "extras", "userId", "householdId", "groupId", "dateAdded", "dateUpdated",
  "createdAt", "updatedAt", "update_at", "settings",
]);
const RECIPE_NAMES: Record<string, string> = {
  image: "an image", rating: "a rating", nutrition: "nutrition facts", tools: "tools", comments: "comments",
  assets: "attached files", lastMade: "a last-made date",
};
const INGREDIENT_KEYS = new Set(["id", "referenceId", "quantity", "unit", "food", "note", "originalText", "display", "disableAmount", "isFood"]);
const INGREDIENT_NAMES: Record<string, string> = { title: "ingredient section headings", referencedRecipe: "ingredients that are other recipes" };
const STEP_KEYS = new Set(["id", "text"]);
const STEP_NAMES: Record<string, string> = { title: "step headings", summary: "step summaries", ingredientReferences: "links between steps and ingredients" };

/** What one Mealie recipe holds that the kitchen app has no place for, each kind named once. */
export function unplacedInRecipe(raw: Json): string[] {
  const found = new Set<string>();
  for (const [key, value] of Object.entries(raw)) {
    if (!RECIPE_KEYS.has(key) && hasValue(value)) found.add(RECIPE_NAMES[key] ?? `the field "${key}"`);
  }
  for (const [key, value] of Object.entries(extrasOf(raw))) {
    if (!hasValue(value)) continue;
    if (key !== "fridge_days" && key !== "freezer_days") found.add(`the extra field "${key}"`);
    else if (parseDays(value) === null) found.add(`${key.replace("_", " ")} that aren't a number`);
  }

  const total = parseMinutes(raw.totalTime);
  if (total === null && hasValue(raw.totalTime)) found.add("a total time that couldn't be read");
  for (const [key, name] of [["prepTime", "a separate prep time"], ["performTime", "a separate cook time"], ["cookTime", "a separate cook time"]] as const) {
    // Prep and perform time are added up into the total when Mealie has none.
    const used = total === null && key !== "cookTime" && parseMinutes(raw[key]) !== null;
    if (!used && hasValue(raw[key])) found.add(name);
  }
  if (text(raw.orgURL).length > LIMITS.url) found.add("a source link too long to keep");
  // Its words aren't compared with the days, so say which recipes had one.
  if (repeatsDays(raw) && Array.isArray(raw.notes) && raw.notes.some(isStorageNote)) {
    found.add('a "Storage" note, left out because the fridge and freezer days are filled in');
  }

  const parts = (list: unknown, keys: Set<string>, names: Record<string, string>, what: string) => {
    for (const item of Array.isArray(list) ? list : []) {
      if (!isObject(item)) continue;
      for (const [key, value] of Object.entries(item)) {
        if (!keys.has(key) && hasValue(value)) found.add(names[key] ?? `the ${what} field "${key}"`);
      }
    }
  };
  parts(raw.recipeIngredient, INGREDIENT_KEYS, INGREDIENT_NAMES, "ingredient");
  parts(raw.recipeInstructions, STEP_KEYS, STEP_NAMES, "step");
  return [...found];
}

const FOOD_KEYS = new Set(["id", "name", "createdAt", "updatedAt", "update_at", "groupId", "labelId"]);

/** The same for a Mealie food: only its name is carried over. */
export function unplacedInFood(raw: Json): string[] {
  return Object.entries(raw)
    .filter(([key, value]) => !FOOD_KEYS.has(key) && hasValue(value) && !(key === "pluralName" && text(value).toLowerCase() === text(raw.name).toLowerCase()))
    .map(([key]) => (key === "householdsWithIngredientFood" ? "on hand" : key));
}

/** Cuts text to a column's length, noting it in the report when something was lost. */
function fit(value: string, max: number, what: string, problems: Problems): string {
  if (value.length <= max) return value;
  problems.push(`${what} is longer than ${max} characters and was cut short.`);
  return value.slice(0, max);
}

const FILLER_WORDS = new Set(["of", "a", "an", "the", "and", "or", "to"]);
const NUMBER_OR_WORD = /\d+(?:[ -]+\d+\/\d+)|\d+\/\d+|\d+(?:\.\d+)?|\p{L}+/gu;

/** A line's words and numbers, with "½" and accents written out so the two sides compare. */
function tokens(s: string): { words: string[]; numbers: number[] } {
  const plain = s.replace(/([½⅓⅔¼¾⅛])/g, " $1").normalize("NFKD").replace(/⁄/g, "/").replace(/\p{M}/gu, "").toLowerCase();
  const found = plain.match(NUMBER_OR_WORD) ?? [];
  return {
    words: found.filter((t) => /^\p{L}/u.test(t)),
    numbers: found.filter((t) => /^\d/.test(t)).map((t) => leadingNumber(t) ?? Number.NaN),
  };
}

/**
 * Whether the wording of an ingredient line says something that the quantity, unit, food and note
 * don't. Compared word by word, so it errs towards reporting. (Mealie's "display" is rebuilt from
 * those parts, so only "originalText" can hold more.)
 */
function saysMore(original: string, quantity: number | null, unit: unknown, food: unknown, note: string): boolean {
  const names = (o: unknown) =>
    isObject(o) ? [o.name, o.pluralName, o.abbreviation, o.pluralAbbreviation].map(text).filter(Boolean) : [];
  const unitNames = names(unit).flatMap((name) => {
    const canonical = UNIT_ALIASES[name.toLowerCase()] ?? name.toLowerCase();
    return [name, canonical, ...Object.keys(UNIT_ALIASES).filter((alias) => UNIT_ALIASES[alias] === canonical)];
  });
  const kept = tokens([...names(food), ...unitNames, note].join(" , "));
  const words = new Set(kept.words);
  const numbers = [...(quantity === null ? [] : [quantity]), ...kept.numbers];

  const said = tokens(original);
  const carried = (w: string) =>
    [w, `${w}s`, `${w}es`, w.replace(/s$/, ""), w.replace(/es$/, "")].some((form) => words.has(form));
  if (said.words.some((w) => !FILLER_WORDS.has(w) && !carried(w))) return true;
  return said.numbers.some((n) => {
    const at = numbers.findIndex((m) => Math.abs(m - n) < 0.01);
    if (at >= 0) numbers.splice(at, 1);
    return at < 0;
  });
}

/** Turns one Mealie recipe (full detail) into the kitchen app's shape; null when it has no usable name or id. */
export function mapRecipe(raw: Json, problems: Problems): MappedRecipe | null {
  const mealieId = text(raw.id);
  const name = text(raw.name);
  if (!mealieId || !name) {
    problems.push(`A recipe (${mealieId || text(raw.slug) || "no id"}) has no name or id and was skipped.`);
    return null;
  }
  const label = `Recipe "${name}"`;

  const total = parseMinutes(raw.totalTime);
  const parts = (parseMinutes(raw.prepTime) ?? 0) + (parseMinutes(raw.performTime) ?? 0);
  const totalMinutes = total ?? (parts > 0 ? parts : null);

  const sourceUrl = text(raw.orgURL) || null;
  let sourceCredit: string | null = null;
  if (sourceUrl) {
    try {
      sourceCredit = new URL(sourceUrl).hostname.replace(/^www\./, "").slice(0, 200);
    } catch {
      sourceCredit = null;
    }
  }

  const seen = new Set<string>();
  const tags: string[] = [];
  for (const group of [raw.tags, raw.recipeCategory]) {
    for (const item of Array.isArray(group) ? group : []) {
      const tag = fit(isObject(item) ? text(item.name) : "", 50, `${label} tag`, problems);
      if (tag && !seen.has(tag.toLowerCase())) {
        seen.add(tag.toLowerCase());
        tags.push(tag);
      }
    }
  }

  const ingredients: MappedIngredient[] = [];
  for (const item of Array.isArray(raw.recipeIngredient) ? raw.recipeIngredient : []) {
    if (!isObject(item)) continue;
    const note = text(item.note);
    const original = text(item.originalText) || text(item.display);
    const foodName = isObject(item.food) ? text(item.food.name) : "";
    const unitRaw = isObject(item.unit) ? text(item.unit.name) || text(item.unit.abbreviation) : "";
    const quantity = typeof item.quantity === "number" && item.quantity > 0 ? item.quantity : null;

    if (!foodName) {
      // An unparsed line ("2 cups flour"): keep the whole line as the food so nothing is lost.
      const line = original || note;
      if (!line) continue;
      problems.push(`${label}: ingredient "${line}" has no food, so the whole line became a food.`);
      ingredients.push({ food: fit(line, 200, `${label} ingredient`, problems), quantity: null, unit: null, note: null });
      continue;
    }
    const said = text(item.originalText);
    if (said && saysMore(said, quantity, item.unit, item.food, note)) {
      problems.push(`${label}: the ingredient wording "${said}" says more than what was carried over.`);
    }
    ingredients.push({
      food: fit(foodName, 200, `${label} food`, problems),
      quantity,
      unit: unitRaw || null,
      note: note ? fit(note, 500, `${label} ingredient note`, problems) : null,
    });
  }

  const steps: string[] = [];
  for (const item of Array.isArray(raw.recipeInstructions) ? raw.recipeInstructions : []) {
    const step = isObject(item) ? withoutRecipeLinks(text(item.text)) : "";
    if (step) steps.push(fit(step, 4000, `${label} step ${steps.length + 1}`, problems));
  }

  const extras = extrasOf(raw);
  const fridgeDays = parseDays(extras.fridge_days);
  const freezerDays = parseDays(extras.freezer_days);
  const { servings, yieldText } = servingsAndYield(raw);
  const description = withoutRecipeLinks(text(raw.description));

  return {
    mealieId,
    name: fit(name, 200, `${label} name`, problems),
    description: description ? fit(description, LIMITS.description, `${label} description`, problems) : null,
    servings,
    yieldText: yieldText === null ? null : fit(yieldText, LIMITS.yield, `${label} yield`, problems),
    totalMinutes,
    fridgeDays,
    freezerDays,
    sourceUrl: sourceUrl && sourceUrl.length <= LIMITS.url ? sourceUrl : null,
    sourceCredit,
    tags,
    ingredients,
    steps,
    notes: notesOf(raw, label, problems),
  };
}

/** Mealie's other entry types, and the slot they are planned in. */
const SLOT_OF: Record<string, MealSlot> = { side: "dinner", dessert: "dinner" };

/** A planned meal from a Mealie entry; null (and a report line) for entries that can't be a planned recipe. */
export function mapMealPlanEntry(raw: Json, problems: Problems): MappedMeal | null {
  const mealieId = text(raw.id);
  const date = text(raw.date).slice(0, 10);
  const what = `Meal plan entry ${date || mealieId}`;
  const title = text(raw.title);
  const recipeId = text(raw.recipeId) || (isObject(raw.recipe) ? text(raw.recipe.id) : "");
  if (!recipeId) {
    problems.push(`${what}${title ? ` ("${title}")` : ""} is a note, not a recipe, so it was skipped.`);
    return null;
  }
  const entryType = text(raw.entryType).toLowerCase();
  const slot = (MEAL_SLOTS as readonly string[]).includes(entryType) ? (entryType as MealSlot) : SLOT_OF[entryType];
  if (!slot) {
    problems.push(`${what} has an unknown meal type "${entryType}" and was skipped.`);
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
    problems.push(`${what} has no valid date and was skipped.`);
    return null;
  }
  if (!mealieId) {
    problems.push(`${what} has no id and was skipped.`);
    return null;
  }
  if (entryType in SLOT_OF) problems.push(`${what} was a "${entryType}"; it was planned as ${slot}.`);
  return { mealieId, date, slot, mealieRecipeId: recipeId };
}

/** Changes whenever anything the importer would write for this item changes. */
export function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Other names a unit might go by (in Mealie or on a recipe web page), to the abbreviations in the unit table. */
const UNIT_ALIASES: Record<string, string> = {
  grams: "g", gram: "g", gr: "g", kilograms: "kg", kilogram: "kg", ounces: "oz", ounce: "oz",
  pounds: "lb", pound: "lb", lbs: "lb", millilitres: "ml", milliliters: "ml", millilitre: "ml", milliliter: "ml",
  litres: "l", liters: "l", litre: "l", liter: "l", teaspoons: "tsp", teaspoon: "tsp", tsps: "tsp",
  tablespoons: "tbsp", tablespoon: "tbsp", tbsps: "tbsp", tbs: "tbsp", tbl: "tbsp",
  "fluid ounces": "fl oz", "fl. oz": "fl oz", cups: "cup", c: "cup",
  pieces: "ea", piece: "ea", whole: "ea",
  cloves: "clove", bunches: "bunch", handfuls: "handful", sticks: "stick", heads: "head",
  knobs: "knob", ribs: "rib", servings: "serving",
};

/** What `unitIds` holds for a unit name (it is keyed by lower-case name and abbreviation), or undefined. */
export function matchUnit(unitIds: ReadonlyMap<string, string>, name: string): string | undefined {
  const key = name.trim().toLowerCase();
  const alias = UNIT_ALIASES[key];
  return unitIds.get(key) ?? (alias === undefined ? undefined : unitIds.get(alias));
}
