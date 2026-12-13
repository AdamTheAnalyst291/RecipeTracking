import { describe, expect, it } from "vitest";
import { mapMealPlanEntry, mapRecipe, matchUnit, parseMinutes, servingsAndYield, unplacedInFood, unplacedInRecipe } from "./map.js";

describe("parseMinutes", () => {
  it.each([
    ["1 Hour 30 Minutes", 90],
    ["45 minutes", 45],
    ["PT1H30M", 90],
    ["2 hours", 120],
    ["30", 30],
    ["", null],
    ["soon", null],
  ])("reads %j as %j", (input, expected) => {
    expect(parseMinutes(input)).toBe(expected);
  });
});

describe("mapRecipe", () => {
  it("falls back to prep + cook time and a yield number, and drops blank steps", () => {
    const recipe = mapRecipe(
      { id: "x", name: "Bread", recipeYield: "2 loaves", prepTime: "20 minutes", performTime: "40 minutes", recipeInstructions: [{ text: " " }, { text: "Bake." }] },
      [],
    );
    expect(recipe).toMatchObject({ servings: null, yieldText: "2 loaves", totalMinutes: 60, steps: ["Bake."] });
  });

  it("keeps an unparsed ingredient line as a food and says so", () => {
    const problems: string[] = [];
    const recipe = mapRecipe({ id: "x", name: "Soup", recipeIngredient: [{ food: null, note: "", originalText: "salt to taste" }] }, problems);
    expect(recipe?.ingredients).toEqual([{ food: "salt to taste", quantity: null, unit: null, note: null }]);
    expect(problems).toHaveLength(1);
  });

  it("skips a recipe with no name", () => {
    const problems: string[] = [];
    expect(mapRecipe({ id: "x" }, problems)).toBeNull();
    expect(problems).toHaveLength(1);
  });

  it("uses the web site as the credit and merges tags and categories without repeats", () => {
    const recipe = mapRecipe(
      { id: "x", name: "A", orgURL: "https://www.site.test/a", tags: [{ name: "Soup" }], recipeCategory: [{ name: "soup" }, { name: "Dinner" }] },
      [],
    );
    expect(recipe).toMatchObject({ sourceCredit: "site.test", tags: ["Soup", "Dinner"] });
  });
});

describe("servingsAndYield", () => {
  it.each([
    [{ recipeYieldQuantity: 2, recipeYield: "cups" }, null, "2 cups"],
    [{ recipeYieldQuantity: 9, recipeYield: "lb" }, null, "9 lb"],
    [{ recipeYield: "2 cups" }, null, "2 cups"],
    [{ recipeYieldQuantity: 4, recipeYield: "servings" }, 4, null],
    [{ recipeServings: 4, recipeYield: "servings" }, 4, null],
    [{ recipeServings: 4, recipeYield: "4 servings" }, 4, null],
    [{ recipeYield: "Serves 6" }, 6, null],
    [{ recipeYield: "6" }, 6, null],
    [{ recipeYield: "4-6 servings" }, 4, "4-6 servings"],
    [{ recipeServings: 6, recipeYieldQuantity: 12, recipeYield: "muffins" }, 6, "12 muffins"],
    [{ recipeServings: 0, recipeYieldQuantity: 0, recipeYield: "" }, null, null],
    [{ recipeYieldQuantity: 2, recipeYield: "9-inch pans" }, null, "2 9-inch pans"],
    [{ recipeYield: "2 cups (4 servings)" }, 4, "2 cups (4 servings)"],
    [{ recipeYield: "makes 2 loaves, serves 8" }, 8, "makes 2 loaves, serves 8"],
    [{ recipeYieldQuantity: 2, recipeYield: "8 oz jars" }, null, "2 8 oz jars"],
    [{ recipeYieldQuantity: 1.5, recipeYield: "1 1/2 cups" }, null, "1 1/2 cups"],
    [{ recipeYieldQuantity: 0.5, recipeYield: "½ cup" }, null, "½ cup"],
  ])("reads %j as %j servings and yield %j", (raw, servings, yieldText) => {
    expect(servingsAndYield(raw)).toEqual({ servings, yieldText });
  });
});

describe("recipe details", () => {
  const base = { id: "x", name: "A" };

  it("turns only Mealie's own recipe links into names", () => {
    const text = "Use [Sauce](/g/home/r/sauce), see [the post](https://www.reddit.com/r/Cooking/abc).";
    expect(mapRecipe({ ...base, notes: [{ title: "Tip", text }] }, [])?.notes[0]?.text).toBe(
      "Use Sauce, see [the post](https://www.reddit.com/r/Cooking/abc).",
    );
  });

  it("turns recipe links into names in the description and steps too", () => {
    const link = "[Sauce](/g/home/r/sauce)";
    const mapped = mapRecipe({ ...base, description: `Goes with ${link}.`, recipeInstructions: [{ text: `Make ${link} first.` }] }, []);
    expect(mapped).toMatchObject({ description: "Goes with Sauce.", steps: ["Make Sauce first."] });
  });

  const line = (originalText: string, quantity: number, unit: string | null, food: string, note = "") => {
    const problems: string[] = [];
    const item = { originalText, quantity, unit: unit === null ? null : { name: unit }, food: { name: food }, note };
    mapRecipe({ ...base, recipeIngredient: [item] }, problems);
    return problems;
  };

  it.each([
    ["2 cloves garlic, minced", 2, "clove", "garlic", "minced"],
    ["1½ cups of flour", 1.5, "cup", "flour", ""],
    ["1 1/2 tablespoons olive oil", 1.5, "tbsp", "olive oil", ""],
    ["3 tomatoes", 3, null, "tomato", ""],
    ["¼ tsp salt", 0.25, "teaspoon", "salt", ""],
  ])("says nothing when %j was carried whole", (original, quantity, unit, food, note) => {
    expect(line(original, quantity, unit, food, note)).toEqual([]);
  });

  it.each([
    ["1 cup flour, sifted", 1, "cup", "flour"],
    ["1 (14 oz) can tomatoes", 1, "can", "tomatoes"],
    ["2-3 cloves garlic", 2, "clove", "garlic"],
    ["salt to taste", 0, null, "salt"],
  ])("reports %j, which says more than was carried", (original, quantity, unit, food) => {
    expect(line(original, quantity, unit, food)).toEqual([`Recipe "A": the ingredient wording "${original}" says more than what was carried over.`]);
  });

  it("reports a food's on-hand mark, which the kitchen app can't take over", () => {
    expect(unplacedInFood({ id: "f", name: "Rice", householdsWithIngredientFood: ["family"] })).toEqual(["on hand"]);
    expect(unplacedInFood({ id: "f", name: "Rice", householdsWithIngredientFood: [] })).toEqual([]);
  });

  it("tells freezer \"0\" (not recommended) from unknown, and reports days it can't read", () => {
    expect(mapRecipe({ ...base, extras: { fridge_days: "3 days", freezer_days: "0" } }, [])).toMatchObject({ fridgeDays: 3, freezerDays: 0 });
    const odd = { ...base, extras: { fridge_days: "a week", freezer_days: "" } };
    expect(mapRecipe(odd, [])).toMatchObject({ fridgeDays: null, freezerDays: null });
    expect(unplacedInRecipe(odd)).toEqual(["fridge days that aren't a number"]);
  });

  it("keeps the Storage note when the day fields don't say it", () => {
    const recipe = mapRecipe({ ...base, extras: { fridge_days: "3" }, notes: [{ title: "Storage", text: "Freeze the sauce alone." }] }, []);
    expect(recipe?.notes).toEqual([{ title: "Storage", text: "Freeze the sauce alone." }]);
  });

  it("keeps a note that is only a title, and drops an empty one", () => {
    expect(mapRecipe({ ...base, notes: [{ title: "Make the stock first", text: "" }, { title: "", text: " " }] }, [])?.notes).toEqual([
      { title: null, text: "Make the stock first" },
    ]);
  });

  it("finds nothing unplaced in empty Mealie fields, and names unused times", () => {
    const empty = { ...base, image: null, rating: 0, nutrition: { calories: null }, tools: [], settings: { public: true } };
    expect(unplacedInRecipe(empty)).toEqual([]);
    expect(unplacedInRecipe({ ...base, totalTime: "1 hour", prepTime: "10 minutes" })).toEqual(["a separate prep time"]);
    expect(unplacedInRecipe({ ...base, prepTime: "10 minutes", performTime: "20 minutes" })).toEqual([]);
  });
});

describe("mapMealPlanEntry", () => {
  it("plans a side as dinner and says so", () => {
    const problems: string[] = [];
    expect(mapMealPlanEntry({ id: "m", date: "2026-11-24", entryType: "side", recipeId: "r" }, problems)).toMatchObject({ slot: "dinner" });
    expect(problems).toHaveLength(1);
  });

  it("skips a note-only entry and a bad date", () => {
    const problems: string[] = [];
    expect(mapMealPlanEntry({ id: "m", date: "2026-11-24", entryType: "dinner", title: "Out" }, problems)).toBeNull();
    expect(mapMealPlanEntry({ id: "m", date: "2026-02-31", entryType: "dinner", recipeId: "r" }, problems)).toBeNull();
    expect(problems).toHaveLength(2);
  });
});

describe("matchUnit", () => {
  const ids = new Map([["cup", "U1"], ["tbsp", "U2"], ["g", "U3"], ["gram", "U3"]]);
  it("matches names, plurals and abbreviations, and returns nothing for an unknown unit", () => {
    expect(matchUnit(ids, "Cups")).toBe("U1");
    expect(matchUnit(ids, "tablespoons")).toBe("U2");
    expect(matchUnit(ids, "Gram")).toBe("U3");
    expect(matchUnit(ids, "can")).toBeUndefined();
  });

  it.each(["clove", "bunch", "handful", "stick", "head", "knob", "rib", "serving"])("matches %s and its plural", (unit) => {
    const plural = unit === "bunch" ? "bunches" : `${unit}s`;
    const units = new Map([[unit, "U"]]);
    expect(matchUnit(units, plural)).toBe("U");
    expect(matchUnit(units, ` ${unit.toUpperCase()} `)).toBe("U");
  });
});
