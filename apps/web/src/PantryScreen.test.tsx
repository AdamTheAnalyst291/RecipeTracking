// @vitest-environment jsdom
import type { NewPantryProduct, PantryOptionsResponse, PantryProduct } from "@kitchen/shared";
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
    { id: "f-flour", name: "Flour" },
    { id: "f-lentils", name: "Lentils" },
  ],
  units: [
    { id: "u-g", name: "gram", abbreviation: "g" },
    { id: "u-ea", name: "each", abbreviation: "ea" },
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

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** The pantry API held in memory. `refuse` makes the next add answer that error. */
function fakeApi(initial: PantryProduct[] = [lentils]) {
  const api = {
    sent: [] as NewPantryProduct[],
    refuse: undefined as string | undefined,
    optionsFail: false,
    foods: structuredClone(options.foods),
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/pantry/options")) {
      if (api.optionsFail) return json({ error: "The pantry isn't available right now." }, 503);
      return json({ foods: api.foods, units: options.units });
    }
    if (init?.method !== "POST") return json({ products: initial });
    const body = JSON.parse(String(init.body)) as NewPantryProduct;
    api.sent.push(body);
    if (api.refuse) return json({ error: api.refuse }, 400);
    let food = api.foods.find((f) => f.id === body.foodId);
    if (!food) {
      food = { id: `f-new-${api.sent.length}`, name: body.foodName ?? "" };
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
    ["no unit", { food: "Flour" }, "Pick a unit."],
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
