import { describe, expect, it } from "vitest";
import { parseRecipeInput } from "./recipes.js";

const valid = {
  name: "  Lentil soup ",
  description: "A made-up soup.",
  yieldText: "6 cups",
  fridgeDays: 4,
  freezerDays: 0,
  notes: [{ title: "Make first", text: "The made-up stock." }],
  servings: 4,
  totalMinutes: 45,
  sourceUrl: "https://example.com/lentil-soup",
  sourceCredit: "Made-up Cookbook",
  tags: ["Soup", "soup", " quick "],
  ingredients: [
    { food: "Red lentils", quantity: 1.5, unit: "cup", note: "rinsed" },
    { food: "Salt", quantity: null, unit: null, note: null },
  ],
  steps: ["Simmer the lentils.", "  Season and serve. "],
};

describe("parseRecipeInput", () => {
  it("trims text, drops duplicate tags and keeps the order of ingredients and steps", () => {
    const result = parseRecipeInput(valid);

    expect(result).toEqual({
      ok: true,
      value: {
        ...valid,
        name: "Lentil soup",
        tags: ["Soup", "quick"],
        steps: ["Simmer the lentils.", "Season and serve."],
      },
    });
  });

  it("fills in what a bare recipe leaves out", () => {
    expect(parseRecipeInput({ name: "Toast" })).toEqual({
      ok: true,
      value: {
        name: "Toast",
        description: null,
        servings: null,
        yieldText: null,
        totalMinutes: null,
        fridgeDays: null,
        freezerDays: null,
        sourceUrl: null,
        sourceCredit: null,
        tags: [],
        ingredients: [],
        steps: [],
        notes: [],
      },
    });
  });

  it.each([
    ["not an object", "soup"],
    ["no name", { ...valid, name: "   " }],
    ["a name that is too long", { ...valid, name: "x".repeat(201) }],
    ["zero servings", { ...valid, servings: 0 }],
    ["negative fridge days", { ...valid, fridgeDays: -1 }],
    ["fractional freezer days", { ...valid, freezerDays: 1.5 }],
    ["more days than ten years", { ...valid, fridgeDays: 3651 }],
    ["a description that is too long", { ...valid, description: "x".repeat(4001) }],
    ["a yield that is too long", { ...valid, yieldText: "x".repeat(101) }],
    ["a note with no text", { ...valid, notes: [{ title: "Variant", text: " " }] }],
    ["too many notes", { ...valid, notes: Array.from({ length: 21 }, () => ({ title: null, text: "x" })) }],
    ["notes that aren't a list", { ...valid, notes: "freeze it" }],
    ["fractional servings", { ...valid, servings: 2.5 }],
    ["a negative time", { ...valid, totalMinutes: -5 }],
    ["a source link that isn't http(s)", { ...valid, sourceUrl: "javascript:alert(1)" }],
    ["tags that aren't a list", { ...valid, tags: "soup" }],
    ["an ingredient with no food", { ...valid, ingredients: [{ food: "", quantity: 1, unit: null, note: null }] }],
    ["a quantity of zero", { ...valid, ingredients: [{ food: "Salt", quantity: 0, unit: null, note: null }] }],
    ["a blank step", { ...valid, steps: ["Stir.", "  "] }],
  ])("rejects %s", (_name, body) => {
    const result = parseRecipeInput(body);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.length).toBeGreaterThan(0);
  });
});
