import type { Unit } from "@kitchen/shared";
import { createIngredientParser } from "@kitchen/ingredient-line";
import { describe, expect, it } from "vitest";
import { createIngredientParser as fromApiPath } from "./ingredientLine.js";

const cup: Unit = { name: "cup", abbreviation: "c" };

describe("@kitchen/ingredient-line entry point", () => {
  it("is the same parser the API imports", () => {
    expect(createIngredientParser).toBe(fromApiPath);
  });

  it("parses a made-up line when imported by package name", () => {
    const parse = createIngredientParser({ units: [cup], foods: ["flour"] });
    expect(parse("2 cups flour")).toMatchObject({ quantity: 2 });
  });
});
