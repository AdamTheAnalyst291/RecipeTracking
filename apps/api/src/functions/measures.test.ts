import { HttpRequest, InvocationContext } from "@azure/functions";
import { FoodMeasureError, type FoodMeasuresStore } from "@kitchen/db";
import { describe, expect, it, vi } from "vitest";
import type { SignedInUser } from "../auth.js";
import { createMeasuresHandlers, type MeasuresAccess } from "./measures.js";

const HOUSEHOLD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FOOD = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const UNIT = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const REFERENCE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const user: SignedInUser = { objectId: "33333333-3333-4333-8333-333333333333", name: "Test User", household: { id: "home", memberObjectIds: [] } };

function setup(overrides: Partial<Record<keyof FoodMeasuresStore, unknown>> = {}) {
  const store = {
    setMeasure: vi.fn(async () => ({ kind: "density", gramsPerUnit: 0.4, estimate: false, errorPercent: null })),
    linkReference: vi.fn(async () => undefined),
    chooseMeasure: vi.fn(async () => undefined),
    inbox: vi.fn(async () => [{ type: "measure", foodId: FOOD, food: "Ground cumin", reason: "no measure" }]),
    ...overrides,
  };
  const access: MeasuresAccess = async (who) => {
    expect(who).toBe(user);
    return { measures: store as unknown as FoodMeasuresStore, householdId: HOUSEHOLD };
  };
  return { store, handlers: createMeasuresHandlers(access) };
}

function req(method: "GET" | "PUT", body?: unknown, id: string | undefined = FOOD): HttpRequest {
  return new HttpRequest({
    method,
    url: "http://localhost:7071/api/measures",
    params: id ? { id } : {},
    ...(body === undefined ? {} : { body: { string: typeof body === "string" ? body : JSON.stringify(body) }, headers: { "content-type": "application/json" } }),
  });
}
const ctx = () => new InvocationContext();

describe("GET /api/measures/inbox", () => {
  it("lists what is waiting for the household", async () => {
    const { store, handlers } = setup();
    const response = await handlers.inbox(req("GET"), ctx(), user);
    expect(response.status).toBe(200);
    expect(response.jsonBody).toEqual({ items: [{ type: "measure", foodId: FOOD, food: "Ground cumin", reason: "no measure" }] });
    expect(store.inbox).toHaveBeenCalledWith(HOUSEHOLD);
  });

  it("answers 503 without leaking the error when the database can't be reached", async () => {
    const { handlers } = setup({ inbox: vi.fn(async () => { throw new Error("login failed for sql-secret.database.windows.net"); }) });
    const response = await handlers.inbox(req("GET"), ctx(), user);
    expect(response.status).toBe(503);
    expect(JSON.stringify(response.jsonBody)).not.toContain("secret");
  });
});

describe("PUT /api/measures/foods/{id}", () => {
  it("records a typed measure", async () => {
    const { store, handlers } = setup();
    const response = await handlers.measure(req("PUT", { kind: "density", amount: 1, unitId: UNIT, grams: 2 }), ctx(), user);
    expect(response.status).toBe(200);
    expect(response.jsonBody).toEqual({ kind: "density", gramsPerUnit: 0.4, estimate: false, errorPercent: null });
    expect(store.setMeasure).toHaveBeenCalledWith(HOUSEHOLD, FOOD, { kind: "density", amount: 1, unitId: UNIT, grams: 2 });
  });

  it("rejects a body that can't be used", async () => {
    const { store, handlers } = setup();
    for (const body of ["nope", [], { kind: "mass", grams: 2 }, { kind: "density", grams: "2" }, { kind: "density", grams: 2, unitId: "x" }, { kind: "each", grams: 2, estimate: "yes" }]) {
      const response = await handlers.measure(req("PUT", body), ctx(), user);
      expect(response.status).toBe(400);
    }
    expect(store.setMeasure).not.toHaveBeenCalled();
  });

  it("answers 404 for a food id that isn't an ID, and passes the store's refusals on", async () => {
    const { handlers } = setup();
    expect((await handlers.measure(req("PUT", { kind: "each", grams: 100 }, "nope"), ctx(), user)).status).toBe(404);
    const missing = setup({ setMeasure: vi.fn(async () => { throw new FoodMeasureError("not-found", "No such food."); }) });
    expect((await missing.handlers.measure(req("PUT", { kind: "each", grams: 100 }), ctx(), user)).status).toBe(404);
    const invalid = setup({ setMeasure: vi.fn(async () => { throw new FoodMeasureError("invalid", "The weight must be a number of grams above 0."); }) });
    expect((await invalid.handlers.measure(req("PUT", { kind: "each", grams: 0 }), ctx(), user)).status).toBe(400);
  });
});

describe("PUT /api/measures/foods/{id}/reference and /choice", () => {
  it("links a reference food the household confirmed", async () => {
    const { store, handlers } = setup();
    const response = await handlers.reference(req("PUT", { referenceFoodId: REFERENCE }), ctx(), user);
    expect(response.status).toBe(204);
    expect(store.linkReference).toHaveBeenCalledWith(HOUSEHOLD, FOOD, REFERENCE);
  });

  it("chooses one of a linked food's measures", async () => {
    const { store, handlers } = setup();
    const response = await handlers.choice(req("PUT", { measureId: REFERENCE }), ctx(), user);
    expect(response.status).toBe(204);
    expect(store.chooseMeasure).toHaveBeenCalledWith(HOUSEHOLD, FOOD, REFERENCE);
  });

  it("rejects ids that aren't IDs", async () => {
    const { handlers } = setup();
    expect((await handlers.reference(req("PUT", { referenceFoodId: "x" }), ctx(), user)).status).toBe(400);
    expect((await handlers.choice(req("PUT", {}), ctx(), user)).status).toBe(400);
  });
});
