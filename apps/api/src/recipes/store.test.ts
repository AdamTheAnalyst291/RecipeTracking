import { runMigrations } from "@kitchen/db";
import { createEmptyDatabase, testServer } from "@kitchen/db/test-database";
import type { RecipeInput } from "@kitchen/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SignedInUser } from "../auth.js";
import { createSqlRecipeStore, type RecipeStore } from "./store.js";

const toast: RecipeInput = {
  name: "Toast",
  description: null,
  servings: 1,
  yieldText: null,
  totalMinutes: 5,
  fridgeDays: null,
  freezerDays: null,
  sourceUrl: null,
  sourceCredit: null,
  tags: [],
  ingredients: [{ food: "Bread", quantity: 2, unit: "ea", note: null }],
  steps: ["Toast the bread."],
  notes: [],
};

const user = (objectId: string, members: string[]): SignedInUser => ({
  objectId,
  name: undefined,
  household: { id: "home", memberObjectIds: members },
});

describe.skipIf(!testServer)("SQL recipe store households", () => {
  let store: RecipeStore;
  let drop: () => Promise<void>;
  const A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  const A2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
  const B1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
  const householdA1 = user(A1, [A1, A2]);
  const householdA2 = user(A2, [A1, A2]);
  const householdB = user(B1, [B1]);

  beforeAll(async () => {
    const database = await createEmptyDatabase();
    drop = database.drop;
    await runMigrations(database.pool);
    // resolveHousehold puts everyone in the one existing household, so a second household
    // (which the app doesn't make yet) is set up directly.
    store = createSqlRecipeStore(database.pool);
    await store.list(householdA1); // creates the first household, with A1 in it
    await database.pool.request().input("oid", B1).query(
      `DECLARE @h TABLE (id UNIQUEIDENTIFIER);
       INSERT household (name) OUTPUT inserted.id INTO @h VALUES (N'Other');
       INSERT [user] (household_id, entra_object_id) SELECT id, @oid FROM @h;`,
    );
  });
  afterAll(async () => {
    await drop();
  });

  it("shares recipes between members of one household", async () => {
    const made = await store.create(householdA1, toast);

    expect(await store.get(householdA2, made.id)).toEqual(made);
    expect((await store.list(householdA2)).map((r) => r.id)).toContain(made.id);
  });

  it("keeps the description, storage days, yield and notes, and replaces them", async () => {
    const sauce: RecipeInput = {
      ...toast,
      name: "Sauce",
      description: "A made-up sauce.",
      yieldText: "2 cups",
      fridgeDays: 7,
      freezerDays: 0,
      ingredients: [{ food: "Garlic", quantity: 3, unit: "clove", note: null }],
      notes: [
        { title: "Make first", text: "The stock." },
        { title: null, text: "Keeps its colour." },
      ],
    };
    const made = await store.create(householdA1, sauce);
    expect(made).toEqual({ ...sauce, id: made.id });

    const changed = { ...sauce, freezerDays: null, notes: [{ title: "Variant", text: "Add chilli." }] };
    expect(await store.replace(householdA1, made.id, changed)).toEqual({ ...changed, id: made.id });
  });

  it("takes a unit's plural, and lists weights and volumes before what is counted", async () => {
    const made = await store.create(householdA1, { ...toast, ingredients: [{ food: "Garlic", quantity: 2, unit: "Cloves", note: null }] });
    expect(made.ingredients[0]?.unit).toBe("clove");
    const units = (await store.units()).map((u) => u.abbreviation);
    expect(units.indexOf("g")).toBeLessThan(units.indexOf("cup"));
    expect(units.indexOf("cup")).toBeLessThan(units.indexOf("bunch"));
  });

  it("keeps another household's recipes out of sight and out of reach", async () => {
    const made = await store.create(householdA1, toast);

    expect(await store.list(householdB)).toEqual([]);
    expect(await store.get(householdB, made.id)).toBeNull();
    expect(await store.replace(householdB, made.id, { ...toast, name: "Stolen" })).toBeNull();
    expect(await store.remove(householdB, made.id)).toBe(false);
    expect((await store.get(householdA1, made.id))?.name).toBe("Toast");
  });
});
