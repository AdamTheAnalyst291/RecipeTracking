import type { Recipe, RecipeInput, RecipeSummary, Unit } from "@kitchen/shared";
import { matchUnit, resolveHousehold } from "@kitchen/db";
import mssql from "mssql";
import type { SignedInUser } from "../auth.js";

/** The recipe input names something that doesn't exist, like a unit. The message is for the person. */
export class RecipeInputError extends Error {}

/** Fields a recipe edit can leave as they are. */
export type KeptField = "description" | "yieldText" | "fridgeDays" | "freezerDays" | "notes";

/** Where recipes live. Every call acts within the signed-in person's household. */
export interface RecipeStore {
  list(user: SignedInUser): Promise<RecipeSummary[]>;
  get(user: SignedInUser, id: string): Promise<Recipe | null>;
  create(user: SignedInUser, input: RecipeInput): Promise<Recipe>;
  /** Replaces the whole recipe; null when this household has no such recipe. */
  /** Rewrites a recipe; the fields named in `keep` stay as they are. */
  replace(user: SignedInUser, id: string, input: RecipeInput, keep?: ReadonlySet<KeptField>): Promise<Recipe | null>;
  /** False when this household has no such recipe. */
  remove(user: SignedInUser, id: string): Promise<boolean>;
  units(): Promise<Unit[]>;
  /** The names in the household's food table. */
  foods(user: SignedInUser): Promise<string[]>;
}

const UNIQUE_VIOLATION = [2601, 2627];

function isUniqueViolation(error: unknown): boolean {
  return error instanceof mssql.RequestError && UNIQUE_VIOLATION.includes(Number(error.number));
}

export function createSqlRecipeStore(pool: mssql.ConnectionPool): RecipeStore {
  /** The database household this person belongs to (created on a member's first request). */
  const householdId = (user: SignedInUser) => resolveHousehold(pool, { objectId: user.objectId, displayName: user.name });

  const GUID = mssql.UniqueIdentifier;

  async function read(db: mssql.ConnectionPool | mssql.Transaction, household: string, id: string): Promise<Recipe | null> {
    const q = (text: string) =>
      (db instanceof mssql.Transaction ? new mssql.Request(db) : db.request())
        .input("h", GUID, household)
        .input("id", GUID, id)
        .query(text);
    const recipe = await q(
      `SELECT id, name, description, servings, yield_text, total_minutes, fridge_days, freezer_days, source_url, source_credit
       FROM recipe WHERE id = @id AND household_id = @h`,
    );
    const row = recipe.recordset[0];
    if (!row) return null;
    // One after another: a transaction's connection runs one request at a time.
    const tags = await q("SELECT tag FROM recipe_tag WHERE recipe_id = @id ORDER BY tag");
    const ingredients = await q(
      `SELECT f.name AS food, i.quantity, u.abbreviation AS unit, i.note
       FROM recipe_ingredient i
       JOIN food f ON f.id = i.food_id
       LEFT JOIN unit u ON u.id = i.unit_id
       WHERE i.recipe_id = @id ORDER BY i.position`,
    );
    const steps = await q("SELECT instruction FROM recipe_step WHERE recipe_id = @id ORDER BY position");
    const notes = await q("SELECT title, body FROM recipe_note WHERE recipe_id = @id ORDER BY position");
    return {
      id: String(row.id).toLowerCase(),
      name: row.name,
      description: row.description,
      servings: row.servings,
      yieldText: row.yield_text,
      totalMinutes: row.total_minutes,
      fridgeDays: row.fridge_days,
      freezerDays: row.freezer_days,
      sourceUrl: row.source_url,
      sourceCredit: row.source_credit,
      tags: tags.recordset.map((t) => t.tag),
      ingredients: ingredients.recordset.map((i) => ({
        food: i.food,
        quantity: i.quantity === null ? null : Number(i.quantity),
        unit: i.unit,
        note: i.note,
      })),
      steps: steps.recordset.map((s) => s.instruction),
      notes: notes.recordset.map((n) => ({ title: n.title, text: n.body })),
    };
  }

  /** Writes a recipe's tags, ingredients, steps and notes. Throws RecipeInputError for an unknown unit. */
  async function writeParts(tx: mssql.Transaction, household: string, id: string, input: RecipeInput): Promise<void> {
    const req = () => new mssql.Request(tx).input("h", GUID, household).input("id", GUID, id);

    const unitRows = await new mssql.Request(tx).query("SELECT id, name, abbreviation FROM unit");
    const unitIds = new Map<string, string>();
    for (const u of unitRows.recordset) {
      unitIds.set(String(u.name).toLowerCase(), u.id);
      unitIds.set(String(u.abbreviation).toLowerCase(), u.id);
    }

    for (const tag of input.tags) {
      await req().input("tag", mssql.NVarChar(50), tag).query("INSERT recipe_tag (recipe_id, tag) VALUES (@id, @tag)");
    }

    for (const [i, ingredient] of input.ingredients.entries()) {
      let unitId: string | null = null;
      if (ingredient.unit !== null) {
        unitId = matchUnit(unitIds, ingredient.unit) ?? null;
        if (unitId === null) throw new RecipeInputError(`Ingredient ${i + 1}'s unit "${ingredient.unit}" isn't a known unit.`);
      }
      const existing = await req().input("name", mssql.NVarChar(200), ingredient.food).query(
        "SELECT id FROM food WHERE household_id = @h AND name = @name",
      );
      let foodId: string | undefined = existing.recordset[0]?.id;
      if (!foodId) {
        try {
          const added = await req()
            .input("name", mssql.NVarChar(200), ingredient.food)
            .query("INSERT food (household_id, name) OUTPUT inserted.id VALUES (@h, @name)");
          foodId = added.recordset[0].id as string;
        } catch (error) {
          // Another request added the same food a moment ago: use theirs.
          if (!isUniqueViolation(error)) throw error;
          const winner = await req().input("name", mssql.NVarChar(200), ingredient.food).query(
            "SELECT id FROM food WHERE household_id = @h AND name = @name",
          );
          foodId = winner.recordset[0]?.id as string | undefined;
          if (!foodId) throw error;
        }
      }
      await req()
        .input("pos", mssql.Int, i + 1)
        .input("food", GUID, foodId)
        .input("qty", mssql.Decimal(12, 4), ingredient.quantity)
        .input("unit", GUID, unitId)
        .input("note", mssql.NVarChar(500), ingredient.note)
        .query(
          `INSERT recipe_ingredient (recipe_id, household_id, position, food_id, quantity, unit_id, note)
           VALUES (@id, @h, @pos, @food, @qty, @unit, @note)`,
        );
    }

    for (const [i, instruction] of input.steps.entries()) {
      await req()
        .input("pos", mssql.Int, i + 1)
        .input("text", mssql.NVarChar(4000), instruction)
        .query("INSERT recipe_step (recipe_id, position, instruction) VALUES (@id, @pos, @text)");
    }

    for (const [i, note] of input.notes.entries()) {
      await req()
        .input("pos", mssql.Int, i + 1)
        .input("title", mssql.NVarChar(200), note.title)
        .input("body", mssql.NVarChar(4000), note.text)
        .query("INSERT recipe_note (recipe_id, position, title, body) VALUES (@id, @pos, @title, @body)");
    }
  }

  async function inTransaction<T>(work: (tx: mssql.Transaction) => Promise<T>): Promise<T> {
    const tx = new mssql.Transaction(pool);
    await tx.begin();
    try {
      const result = await work(tx);
      await tx.commit();
      return result;
    } catch (error) {
      await tx.rollback().catch(() => undefined);
      throw error;
    }
  }

  const fields = (request: mssql.Request, input: RecipeInput) =>
    request
      .input("name", mssql.NVarChar(200), input.name)
      .input("description", mssql.NVarChar(4000), input.description)
      .input("servings", mssql.Int, input.servings)
      .input("yield", mssql.NVarChar(100), input.yieldText)
      .input("fridge", mssql.Int, input.fridgeDays)
      .input("freezer", mssql.Int, input.freezerDays)
      .input("minutes", mssql.Int, input.totalMinutes)
      .input("url", mssql.NVarChar(2000), input.sourceUrl)
      .input("credit", mssql.NVarChar(200), input.sourceCredit);

  return {
    async list(user) {
      const household = await householdId(user);
      const rows = await pool.request().input("h", GUID, household).query(
        `SELECT r.id, r.name, r.servings, r.total_minutes, t.tag
         FROM recipe r LEFT JOIN recipe_tag t ON t.recipe_id = r.id
         WHERE r.household_id = @h
         ORDER BY r.name, r.id, t.tag`,
      );
      const byId = new Map<string, RecipeSummary>();
      for (const row of rows.recordset) {
        const id = String(row.id).toLowerCase();
        let summary = byId.get(id);
        if (!summary) {
          summary = { id, name: row.name, servings: row.servings, totalMinutes: row.total_minutes, tags: [] };
          byId.set(id, summary);
        }
        if (row.tag !== null) summary.tags.push(row.tag);
      }
      return [...byId.values()];
    },

    async get(user, id) {
      return read(pool, await householdId(user), id);
    },

    async create(user, input) {
      const household = await householdId(user);
      return inTransaction(async (tx) => {
        const created = await fields(new mssql.Request(tx).input("h", GUID, household), input).query(
          `INSERT recipe (household_id, name, description, servings, yield_text, total_minutes, fridge_days, freezer_days, source_url, source_credit)
           OUTPUT inserted.id
           VALUES (@h, @name, @description, @servings, @yield, @minutes, @fridge, @freezer, @url, @credit)`,
        );
        const id = String(created.recordset[0].id).toLowerCase();
        await writeParts(tx, household, id, input);
        const saved = await read(tx, household, id);
        if (!saved) throw new Error("A recipe just inserted was not found");
        return saved;
      });
    },

    async replace(user, id, input, keep = new Set()) {
      const household = await householdId(user);
      return inTransaction(async (tx) => {
        const request = new mssql.Request(tx).input("h", GUID, household).input("id", GUID, id);
        for (const field of ["description", "yieldText", "fridgeDays", "freezerDays"] as const) {
          request.input(`keep_${field}`, mssql.Bit, keep.has(field));
        }
        const updated = await fields(request, input).query(
          `UPDATE recipe
           SET name = @name, servings = @servings,
               description = IIF(@keep_description = 1, description, @description),
               yield_text = IIF(@keep_yieldText = 1, yield_text, @yield),
               total_minutes = @minutes,
               fridge_days = IIF(@keep_fridgeDays = 1, fridge_days, @fridge),
               freezer_days = IIF(@keep_freezerDays = 1, freezer_days, @freezer),
               source_url = @url, source_credit = @credit, updated_at = SYSUTCDATETIME()
           WHERE id = @id AND household_id = @h`,
        );
        if (updated.rowsAffected[0] === 0) return null;
        const rewritten = ["recipe_tag", "recipe_ingredient", "recipe_step", ...(keep.has("notes") ? [] : ["recipe_note"])];
        for (const table of rewritten) {
          await new mssql.Request(tx).input("id", GUID, id).query(`DELETE ${table} WHERE recipe_id = @id`);
        }
        await writeParts(tx, household, id, keep.has("notes") ? { ...input, notes: [] } : input);
        return read(tx, household, id);
      });
    },

    async remove(user, id) {
      const household = await householdId(user);
      const deleted = await pool.request().input("h", GUID, household).input("id", GUID, id).query(
        "DELETE recipe WHERE id = @id AND household_id = @h",
      );
      return (deleted.rowsAffected[0] ?? 0) > 0;
    },

    async foods(user) {
      const rows = await pool.request().input("h", GUID, await householdId(user)).query(
        "SELECT name FROM food WHERE household_id = @h ORDER BY name",
      );
      return rows.recordset.map((f) => f.name as string);
    },

    async units() {
      // Weights, then volumes, then everything counted.
      const rows = await pool.request().query(
        "SELECT name, abbreviation FROM unit ORDER BY CASE kind WHEN 'mass' THEN 1 WHEN 'volume' THEN 2 ELSE 3 END, name",
      );
      return rows.recordset.map((u) => ({ name: u.name, abbreviation: u.abbreviation }));
    },
  };
}
