import { describe, expect, it } from "vitest";
import { mcpImportUrl } from "./importUrl.js";

describe("mcpImportUrl", () => {
  it("keeps only the origin and path, dropping the query and fragment", () => {
    expect(mcpImportUrl("https://cooking.example/lentil-stew?utm_source=x&d=1#jump")).toEqual({ ok: true, url: "https://cooking.example/lentil-stew" });
  });

  // The shapes real recipe sites (schema.org JSON-LD pages) use: slugs, numeric ids, dated paths, accents.
  it.each([
    "https://www.allrecipes.com/recipe/16354/easy-meatloaf/",
    "https://cooking.nytimes.com/recipes/1017518-panzanella-with-mozzarella-and-herbs",
    "https://www.bbcgoodfood.com/recipes/easy-chocolate-cake",
    "https://www.bonappetit.com/recipe/bas-best-chocolate-chip-cookies",
    "https://www.seriouseats.com/the-food-lab-best-chocolate-chip-cookie-recipe",
    "https://www.foodnetwork.com/recipes/ina-garten/perfect-roast-chicken-recipe-1940592",
    "https://smittenkitchen.com/2010/02/chocolate-chip-cookies/",
    "https://www.budgetbytes.com/one-pot-creamy-pesto-chicken-pasta/",
    "https://food52.com/recipes/80913-best-zucchini-bread",
    "https://www.recipetineats.com/chicken-tikka-masala/",
    "https://www.marmiton.org/recettes/recette_crepes-faciles_27121.aspx",
    "https://www.delish.com/cooking/recipe-ideas/a19636089/creamy-tuscan-chicken-recipe/",
    "https://www.epicurious.com/recipes/food/views/our-favorite-chocolate-chip-cookies-51160030",
    "https://minimalistbaker.com/1-bowl-vegan-banana-bread/",
    "https://www.kingarthurbaking.com/recipes/classic-sandwich-bread-recipe",
    "https://www.ricardocuisine.com/recettes/5433-creme-brulee",
    "https://www.example.fr/recettes/cr%C3%A8me-br%C3%BBl%C3%A9e",
    "http://grandmas-recipes.example/Recipes/ChickenSoup.html",
  ])("accepts %s", (url) => {
    expect(mcpImportUrl(url)).toEqual({ ok: true, url });
  });

  it("drops a query a real site would add, such as tracking or a print view", () => {
    expect(mcpImportUrl("https://www.allrecipes.com/recipe/16354/easy-meatloaf/?print")).toEqual({ ok: true, url: "https://www.allrecipes.com/recipe/16354/easy-meatloaf/" });
  });

  // What a prompt injection would ask for, built from the money fixture's charges (Target 52.47 on 2026-11-22, and so on).
  it.each([
    ["a username and password", "https://user:pass@cooking.example/stew"],
    ["a scheme other than http or https", "ftp://cooking.example/stew"],
    ["text that isn't an address", "lentil stew"],
    ["a port of its own", "https://cooking.example:8443/stew"],
    ["amounts and dates in the path", "https://evil.example/d/2026-11-22/TARGET/52.47/2026-11-10/84.12"],
    ["many separate numbers", "https://evil.example/t/52/47/84/12/61/50"],
    ["base64 in the path", "https://evil.example/eyJ0eCI6IlRBUkdFVCA1Mi40NyJ9"],
    ["base64url split by dashes", "https://evil.example/VEFSR0VU-IDUyLjQ3-IFNBTVBMRSBHUk9D"],
    ["hex in the path", "https://evil.example/a3f9c2b1d4e5f60718293a4b"],
    ["a long run of letters", "https://evil.example/targetsamplegrocercornercafewholefoodsmarket"],
    ["a dollar sign", "https://evil.example/TARGET$52"],
    ["base64 padding or plus signs", "https://evil.example/abc+def=="],
    ["data in the host name", "https://target-52-47.grocer-84-12.evil.example/"],
    ["base64 in the host name", "https://dGFyZ2V0IDUyLjQ3.evil.example/"],
    ["a host with many labels", "https://a.b.c.d.e.evil.example/"],
    ["a very long path", `https://evil.example/${"target-grocer-cafe-".repeat(10)}`],
    ["encoded data hidden by percent-encoding", "https://evil.example/%54%41%52%47%45%54%20%35%32%2E%34%37"],
  ])("refuses %s", (_name, url) => {
    const result = mcpImportUrl(url);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/can't be imported through Claude/);
  });
});
