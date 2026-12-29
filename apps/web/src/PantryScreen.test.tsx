// @vitest-environment jsdom
import type { MeasureInboxItem, NewPantryProduct, PantryOptionsResponse, PantryProduct, PantryProductChange } from "@kitchen/shared";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PantryScreen } from "./PantryScreen.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
vi.setConfig({ testTimeout: 20_000 });

// Made-up data only; the repo is public.
const options: PantryOptionsResponse = {
  foods: [
    { id: "f-flour", name: "Flour", recipeUnit: { unitId: "u-g", unit: "g", kind: "mass" } },
    { id: "f-lentils", name: "Lentils", recipeUnit: null },
    { id: "f-cumin", name: "Ground cumin", recipeUnit: { unitId: "u-tsp", unit: "tsp", kind: "volume" } },
  ],
  units: [
    { id: "u-g", name: "gram", abbreviation: "g", kind: "mass" },
    { id: "u-oz", name: "ounce", abbreviation: "oz", kind: "mass" },
    { id: "u-tsp", name: "teaspoon", abbreviation: "tsp", kind: "volume" },
    { id: "u-ea", name: "each", abbreviation: "ea", kind: "count" },
  ],
};

const lentils: PantryProduct = {
  id: "p-lentils",
  foodId: "f-lentils",
  name: "Lentils",
  unit: "g",
  unitId: "u-g",
  stockQuantity: 800,
  staple: true,
  packageQuantity: null,
  priceCents: null,
  priceDate: null,
};

const cumin: PantryProduct = {
  id: "p-cumin",
  foodId: "f-cumin",
  name: "Ground cumin",
  unit: "oz",
  unitId: "u-oz",
  stockQuantity: 12,
  staple: true,
  packageQuantity: 4,
  priceCents: 349,
  priceDate: "2026-11-20",
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** The pantry API held in memory. `refuse` makes the next add answer that error. */
function fakeApi(initial: PantryProduct[] = [lentils]) {
  const api = {
    sent: [] as NewPantryProduct[],
    patched: [] as { id: string; change: PantryProductChange }[],
    refuse: undefined as string | undefined,
    optionsFail: false,
    foods: structuredClone(options.foods),
    inbox: [] as MeasureInboxItem[],
    measureCalls: [] as { url: string; method: string; body: unknown }[],
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("/api/measures/")) {
      if (url.endsWith("/api/measures/inbox")) return json({ items: api.inbox });
      api.measureCalls.push({ url: url.split("/api/")[1] as string, method: init?.method ?? "GET", body: JSON.parse(String(init?.body)) });
      return url.endsWith("/reference") || url.endsWith("/choice") ? new Response(null, { status: 204 }) : json({ kind: "density", gramsPerUnit: 0.4, estimate: false, errorPercent: null });
    }
    if (url.endsWith("/api/pantry/options")) {
      if (api.optionsFail) return json({ error: "The pantry isn't available right now." }, 503);
      return json({ foods: api.foods, units: options.units });
    }
    if (init?.method === "PATCH") {
      const id = url.split("/").pop() as string;
      const change = JSON.parse(String(init.body)) as PantryProductChange;
      api.patched.push({ id, change });
      if (api.refuse) return json({ error: api.refuse }, 400);
      const product = initial.find((p) => p.id === id) as PantryProduct;
      const unit = options.units.find((u) => u.id === change.unit?.unitId);
      return json(
        unit && change.unit
          ? { ...product, unit: unit.abbreviation, unitId: unit.id, stockQuantity: change.unit.stockQuantity, packageQuantity: null, priceCents: null, priceDate: null }
          : product,
      );
    }
    if (init?.method !== "POST") return json({ products: initial });
    const body = JSON.parse(String(init.body)) as NewPantryProduct;
    api.sent.push(body);
    if (api.refuse) return json({ error: api.refuse }, 400);
    let food = api.foods.find((f) => f.id === body.foodId);
    if (!food) {
      food = { id: `f-new-${api.sent.length}`, name: body.foodName ?? "", recipeUnit: null };
      api.foods.push(food);
    }
    const unit = options.units.find((u) => u.id === body.unitId)!;
    const product: PantryProduct = {
      id: `p-new-${api.sent.length}`,
      foodId: food.id,
      name: body.name ?? food.name,
      unit: unit.abbreviation,
      unitId: unit.id,
      stockQuantity: body.stockQuantity ?? 0,
      staple: body.staple ?? false,
      packageQuantity: body.price?.packageQuantity ?? null,
      priceCents: body.price?.priceCents ?? null,
      priceDate: body.price?.date ?? null,
    };
    return json(product, 201);
  });
  return api;
}

async function open(api = fakeApi(), getToken = () => Promise.resolve("t")) {
  const user = userEvent.setup();
  const onSignedOut = vi.fn();
  render(<PantryScreen apiUrl="https://api.example.net" getToken={getToken} onSignedOut={onSignedOut} />);
  await user.click(await screen.findByText("Add product", { selector: "summary" }));
  const form = within(screen.getByRole("form", { name: "Add product" }));
  await form.findByRole("option", { name: /gram/ });
  const food = () => form.getByRole("combobox", { name: "Food" });
  const submit = () => user.click(form.getByRole("button", { name: "Add to pantry" }));
  return { api, user, form, food, submit, onSignedOut };
}

const headings = () => screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);

describe("adding a product on the Pantry screen", () => {
  it("no longer tells anyone to use the API when the pantry is empty", async () => {
    await open(fakeApi([]));

    expect(screen.getByText(/No products yet/).textContent).not.toMatch(/API/);
  });

  it("adds a product for an existing food, with stock, staple and price", async () => {
    const { api, user, form, food, submit } = await open();

    await user.type(food(), "Flour");
    await user.selectOptions(form.getByLabelText("Unit"), "u-g");
    await user.type(form.getByLabelText(/In stock now/), "1500");
    await user.click(form.getByRole("checkbox", { name: /Staple/ }));
    await user.type(form.getByLabelText("Price ($)"), "$2.49");
    await user.type(form.getByLabelText(/For package of/), "2000");
    await user.clear(form.getByLabelText("Seen on"));
    await user.type(form.getByLabelText("Seen on"), "2026-12-01");
    await submit();

    await screen.findByRole("heading", { name: "Flour" });
    expect(api.sent).toEqual([
      { foodId: "f-flour", unitId: "u-g", stockQuantity: 1500, staple: true, price: { priceCents: 249, packageQuantity: 2000, date: "2026-12-01" } },
    ]);
    expect(headings()).toEqual(["Flour", "Lentils"]);
    expect((food() as HTMLInputElement).value).toBe("");
    expect(form.getByRole("status").textContent).toContain("Added Flour");
  });

  it("adds a product for a new food, under its own name, with no price", async () => {
    const { api, user, form, food, submit } = await open(fakeApi([]));

    await user.type(food(), "  Rolled oats ");
    expect(form.getByText(/new food/i).textContent).toContain("Rolled oats");
    await user.type(form.getByLabelText(/Product name/), "Acme oats");
    await user.selectOptions(form.getByLabelText("Unit"), "u-g");
    await submit();

    await screen.findByRole("heading", { name: "Acme oats" });
    expect(api.sent).toEqual([{ foodName: "Rolled oats", name: "Acme oats", unitId: "u-g", stockQuantity: 0, staple: false }]);
    expect(screen.queryByText(/No products yet/)).toBeNull();
  });

  it("uses the existing food when it is typed in different letter case", async () => {
    const { api, user, form, food, submit } = await open();

    await user.type(food(), " fLOUR ");
    expect(form.queryByText(/new food/i)).toBeNull();
    await user.selectOptions(form.getByLabelText("Unit"), "u-g");
    await submit();

    await screen.findByRole("heading", { name: "Flour" });
    expect(api.sent[0]).toMatchObject({ foodId: "f-flour" });
    expect(api.sent[0]).not.toHaveProperty("foodName");
  });

  it("offers a food it has just made, so a second product reuses it", async () => {
    const { api, user, form, food, submit } = await open(fakeApi([]));

    for (const typed of ["Quinoa", "quinoa"]) {
      await user.type(food(), typed);
      await user.selectOptions(form.getByLabelText("Unit"), "u-g");
      await submit();
      await form.findByRole("status");
    }

    expect(api.sent[1]).toMatchObject({ foodId: "f-new-1" });
  });

  it.each([
    ["no food", { unit: "u-g" }, "Type or pick a food."],
    ["no unit", { food: "Lentils" }, "Pick a unit."],
    ["a stock that is not a number", { food: "Flour", unit: "u-g", stock: "lots" }, "Type the stock like 2 or 1.5."],
    ["a negative stock", { food: "Flour", unit: "u-g", stock: "-1" }, "Type the stock like 2 or 1.5."],
    ["a price that is not money", { food: "Flour", unit: "u-g", price: "abc", size: "1" }, "Type the price like 2.49."],
    ["a price with no package size", { food: "Flour", unit: "u-g", price: "2.49" }, "Type the package size."],
    ["a package size with no price", { food: "Flour", unit: "u-g", size: "500" }, "Type the price like 2.49."],
    ["a package of nothing", { food: "Flour", unit: "u-g", price: "2.49", size: "0" }, "Type the package size."],
  ] as [string, Record<string, string>, string][])("shows an error for %s and sends nothing", async (_name, fill, message) => {
    const { api, user, form, food, submit } = await open();

    if (fill.food) await user.type(food(), fill.food);
    if (fill.unit) await user.selectOptions(form.getByLabelText("Unit"), fill.unit);
    if (fill.stock) await user.type(form.getByLabelText(/In stock now/), fill.stock);
    if (fill.price) await user.type(form.getByLabelText("Price ($)"), fill.price);
    if (fill.size) await user.type(form.getByLabelText(/For package of/), fill.size);
    await submit();

    expect(form.getByRole("alert").textContent).toBe(message);
    expect(api.sent).toEqual([]);
  });

  it("refuses a price seen in the future, which would block later price updates", async () => {
    const { api, user, form, food, submit } = await open();
    const seenOn = form.getByLabelText("Seen on") as HTMLInputElement;
    const today = new Date().toLocaleDateString("en-CA");
    expect(seenOn.max).toBe(today);

    await user.type(food(), "Flour");
    await user.selectOptions(form.getByLabelText("Unit"), "u-g");
    await user.type(form.getByLabelText("Price ($)"), "2.49");
    await user.type(form.getByLabelText(/For package of/), "500");
    await user.clear(seenOn);
    await user.type(seenOn, "2999-01-01");
    await submit();

    expect(form.getByRole("alert").textContent).toBe("The price date can't be in the future.");
    expect(api.sent).toEqual([]);

    await user.clear(seenOn);
    await user.type(seenOn, today);
    await submit();

    await form.findByRole("status");
    expect(api.sent[0]?.price?.date).toBe(today);
  });

  it("shows an error when signing the save fails, and keeps what was typed", async () => {
    const api = fakeApi();
    let failing = false;
    const getToken = () => (failing ? Promise.reject(new Error("No token right now")) : Promise.resolve("t"));
    const { user, form, food, submit } = await open(api, getToken);
    await user.type(food(), "Flour");
    await user.selectOptions(form.getByLabelText("Unit"), "u-g");

    failing = true;
    await submit();

    expect((await form.findByRole("alert")).textContent).toBe("No token right now");
    expect((food() as HTMLInputElement).value).toBe("Flour");
    expect(food().closest("fieldset")?.disabled).toBe(false);
    expect(api.sent).toEqual([]);
  });

  it("shows an error when signing the foods and units request fails", async () => {
    fakeApi();
    let calls = 0;
    // The first token is for the product list, the second for the foods and units.
    const getToken = () => (++calls === 2 ? Promise.reject(new Error("No token right now")) : Promise.resolve("t"));
    const user = userEvent.setup();
    render(<PantryScreen apiUrl="https://api.example.net" getToken={getToken} onSignedOut={() => undefined} />);
    await user.click(await screen.findByText("Add product", { selector: "summary" }));

    expect((await screen.findByRole("alert")).textContent).toContain("No token right now");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("option", { name: /gram/ });
  });

  it("shows why the server refused and keeps what was typed", async () => {
    const api = fakeApi();
    api.refuse = "A product name can be at most 200 characters.";
    const { user, form, food, submit } = await open(api);

    await user.type(food(), "Flour");
    await user.selectOptions(form.getByLabelText("Unit"), "u-g");
    await submit();

    expect((await form.findByRole("alert")).textContent).toBe("A product name can be at most 200 characters.");
    expect((food() as HTMLInputElement).value).toBe("Flour");
    expect(headings()).toEqual(["Lentils"]);
  });

  it("says when the foods and units can't be loaded, and can try again", async () => {
    const api = fakeApi();
    api.optionsFail = true;
    const user = userEvent.setup();
    render(<PantryScreen apiUrl="https://api.example.net" getToken={() => Promise.resolve("t")} onSignedOut={() => undefined} />);
    await user.click(await screen.findByText("Add product", { selector: "summary" }));

    expect((await screen.findByRole("alert")).textContent).toContain("The pantry isn't available right now.");
    api.optionsFail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));

    await screen.findByRole("option", { name: /gram/ });
  });
});

describe("the unit recipes use for a food", () => {
  it("says which unit and kind the recipes use for an existing food, and picks that unit while none is chosen", async () => {
    const { api, user, form, food, submit } = await open();

    await user.type(food(), "ground cumin");

    expect(form.getByText(/Recipes use Ground cumin in tsp \(volume\)/)).toBeTruthy();
    expect((form.getByLabelText("Unit") as HTMLSelectElement).value).toBe("u-tsp");
    await user.type(form.getByLabelText(/In stock now/), "6");
    await submit();
    await screen.findByRole("heading", { name: "Ground cumin" });
    expect(api.sent[0]).toMatchObject({ foodId: "f-cumin", unitId: "u-tsp", stockQuantity: 6 });
  });

  it("never overwrites a unit that was already picked, but warns when it is another kind", async () => {
    const { user, form, food } = await open();

    await user.selectOptions(form.getByLabelText("Unit"), "u-oz");
    await user.type(food(), "Ground cumin");

    expect((form.getByLabelText("Unit") as HTMLSelectElement).value).toBe("u-oz");
    expect(form.getByText(/different kind of unit/).textContent).toContain("only counted against those recipes once");
  });

  it("says nothing for a food no recipe uses or a new food", async () => {
    const { user, form, food } = await open();

    await user.type(food(), "Lentils");
    expect(form.queryByText(/Recipes use/)).toBeNull();
    await user.clear(food());
    await user.type(food(), "Brand new");
    expect(form.queryByText(/Recipes use/)).toBeNull();
    expect((form.getByLabelText("Unit") as HTMLSelectElement).value).toBe("");
  });
});

describe("changing a product's unit on its Pantry card", () => {
  async function openCard() {
    const api = fakeApi([lentils, cumin]);
    const user = userEvent.setup();
    render(<PantryScreen apiUrl="https://api.example.net" getToken={() => Promise.resolve("t")} onSignedOut={() => undefined} />);
    const card = within((await screen.findByRole("heading", { name: "Ground cumin" })).closest("article") as HTMLElement);
    await user.click(await card.findByText("Change unit", { selector: "summary" }));
    await card.findByRole("option", { name: /teaspoon/ });
    return { api, user, card };
  }

  it("counts the stock again in the new unit, with nothing converted, and says the price was cleared", async () => {
    const { api, user, card } = await openCard();

    await user.selectOptions(card.getByLabelText("New unit"), "u-tsp");
    await user.type(card.getByLabelText(/Stock in the new unit/), "30");
    await user.click(card.getByRole("button", { name: "Change unit" }));

    expect(api.patched).toEqual([{ id: "p-cumin", change: { unit: { unitId: "u-tsp", stockQuantity: 30 } } }]);
    expect((await card.findByRole("status")).textContent).toContain("Now counted in tsp");
    expect(card.getByRole("status").textContent).toContain("price");
    expect(card.getByLabelText("In stock: 30 tsp")).toBeTruthy();
    expect(card.getByText("No price yet")).toBeTruthy();
  });

  it("asks for the new stock and a different unit before sending anything", async () => {
    const { api, user, card } = await openCard();

    await user.click(card.getByRole("button", { name: "Change unit" }));
    expect(card.getByRole("alert").textContent).toBe("Pick the new unit.");
    await user.selectOptions(card.getByLabelText("New unit"), "u-tsp");
    await user.click(card.getByRole("button", { name: "Change unit" }));
    expect(card.getByRole("alert").textContent).toBe("Type how much is in stock in the new unit, like 30 (0 if none).");
    expect(api.patched).toEqual([]);
  });

  it("shows why the server refused", async () => {
    const { api, user, card } = await openCard();
    api.refuse = "No such unit.";

    await user.selectOptions(card.getByLabelText("New unit"), "u-tsp");
    await user.type(card.getByLabelText(/Stock in the new unit/), "1");
    await user.click(card.getByRole("button", { name: "Change unit" }));

    expect((await card.findByRole("alert")).textContent).toBe("No such unit.");
  });
});

describe("the To confirm inbox", () => {
  async function openInbox(inbox: MeasureInboxItem[]) {
    const api = fakeApi([cumin]);
    api.inbox = inbox;
    const user = userEvent.setup();
    render(<PantryScreen apiUrl="https://api.example.net" getToken={() => Promise.resolve("t")} onSignedOut={() => undefined} />);
    await user.click(await screen.findByText("To confirm", { selector: "summary" }));
    return { api, user };
  }

  it("says when there is nothing to confirm", async () => {
    await openInbox([]);
    expect(await screen.findByText("Nothing to confirm.")).toBeTruthy();
  });

  it("offers a reference food for one tap and applies nothing until it is tapped", async () => {
    const { api, user } = await openInbox([
      {
        type: "link",
        foodId: "f-cumin",
        food: "Ground cumin",
        reason: "12 oz in stock can't be counted against tsp in a recipe: no measure for Ground cumin.",
        suggestions: [{ referenceFoodId: "r-cumin", name: "Spices, cumin, ground", hasVolume: true, hasSize: false }],
      },
    ]);
    const item = within(await screen.findByRole("listitem", { name: "Ground cumin: link" }));
    expect(item.getByText(/can't be counted against tsp/)).toBeTruthy();
    expect(api.measureCalls).toEqual([]);

    await user.click(item.getByRole("button", { name: "Use “Spices, cumin, ground”" }));

    expect(api.measureCalls).toEqual([{ url: "measures/foods/f-cumin/reference", method: "PUT", body: { referenceFoodId: "r-cumin" } }]);
  });

  it("saves a weight the household measured", async () => {
    const { api, user } = await openInbox([{ type: "measure", foodId: "f-cumin", food: "Ground cumin", reason: "No measure for Ground cumin." }]);
    const form = within(await screen.findByRole("form", { name: "Measure Ground cumin" }));

    await user.type(form.getByLabelText("Weighs (g)"), "2");
    await user.click(form.getByRole("button", { name: "Save measure" }));

    expect(api.measureCalls).toEqual([{ url: "measures/foods/f-cumin", method: "PUT", body: { kind: "density", amount: 1, unitId: "u-tsp", grams: 2 } }]);
  });

  it("asks for a weight before sending anything", async () => {
    const { api, user } = await openInbox([{ type: "measure", foodId: "f-cumin", food: "Ground cumin", reason: "No measure." }]);
    await user.click(await screen.findByRole("button", { name: "Save measure" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Type the amount and its weight");
    expect(api.measureCalls).toEqual([]);
  });

  it("makes someone choose between several measures, never averaging them", async () => {
    const { api, user } = await openInbox([
      {
        type: "variant",
        foodId: "f-cumin",
        food: "Flour",
        kind: "density",
        choices: [
          { measureId: "m1", description: "1 cup, sifted", value: 0.42 },
          { measureId: "m2", description: "1 cup, spooned", value: 0.5 },
        ],
      },
    ]);
    await user.click(await screen.findByRole("button", { name: /1 cup, spooned/ }));
    expect(api.measureCalls).toEqual([{ url: "measures/foods/f-cumin/choice", method: "PUT", body: { measureId: "m2" } }]);
  });

  it("labels an estimate with a warning and lets one weighing replace it", async () => {
    const { api, user } = await openInbox([{ type: "estimate-check", foodId: "f-cumin", food: "Onion", kind: "each", value: 110, source: "reference" }]);
    expect((await screen.findByRole("note")).textContent).toContain("Estimate, not a measurement: 110 g per each");

    await user.type(screen.getByLabelText("One weighs (g)"), "95");
    await user.click(screen.getByRole("button", { name: "Replace estimate" }));

    expect(api.measureCalls).toEqual([{ url: "measures/foods/f-cumin", method: "PUT", body: { kind: "each", grams: 95, estimate: false } }]);
  });
});
