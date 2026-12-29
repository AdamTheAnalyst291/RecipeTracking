import mssql from "mssql";

/** A product as the pantry shows it. Dates are `YYYY-MM-DD`. */
export interface Product {
  id: string;
  foodId: string;
  name: string;
  /** The unit stock and package size are counted in, such as `g`. */
  unit: string;
  unitId: string;
  stockQuantity: number;
  staple: boolean;
  /** The size the latest price is for, in `unit`. */
  packageQuantity: number | null;
  priceCents: number | null;
  priceDate: string | null;
}

/** Names its food by exactly one of `foodId` (one the household has) or `foodName`. */
export interface NewProduct {
  foodId?: string;
  /** Reuses the household's food of this name, whatever its letter case, and otherwise makes it. */
  foodName?: string;
  unitId: string;
  /** Defaults to the food's name. */
  name?: string;
  staple?: boolean;
  stockQuantity?: number;
  price?: Price;
}

/** What the add-product form chooses from. */
export interface FormOptions {
  /** `recipeUnit`: the unit the household's recipes use most for the food, or null when none has it with a unit. */
  foods: { id: string; name: string; recipeUnit: { unitId: string; unit: string; kind: string } | null }[];
  units: { id: string; name: string; abbreviation: string; kind: string }[];
}

export type StockChange = { set: number } | { delta: number };

export interface Price {
  priceCents: number;
  packageQuantity: number;
  date: string;
}

/** `not-found`: no such product, food or unit in this household. `invalid`: a value that can't be stored. */
export class PantryError extends Error {
  constructor(
    readonly code: "not-found" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "PantryError";
  }
}

export interface Pantry {
  addProduct(householdId: string, product: NewProduct): Promise<Product>;
  listProducts(householdId: string): Promise<Product[]>;
  formOptions(householdId: string): Promise<FormOptions>;
  adjustStock(householdId: string, productId: string, change: StockChange): Promise<Product>;
  setStaple(householdId: string, productId: string, staple: boolean): Promise<Product>;
  /**
   * Counts the product in another unit, with the stock counted again in it. Nothing is
   * converted: a spice in oz becomes tsp by saying how many tsp are there. The latest price is
   * for a package in the old unit, so it is cleared. One statement, so no half-change.
   */
  setUnit(householdId: string, productId: string, unitId: string, stockQuantity: number): Promise<Product>;
  setPrice(householdId: string, productId: string, price: Price): Promise<Product>;
  /**
   * Of these foods, the ones to assume we need: those no staple product tracks, and tracked
   * ones that have run out. Only staples are tracked, so anything else is "assume we need it".
   */
  needsBuying(householdId: string, foodIds: string[]): Promise<string[]>;
  /** Writes today's stock-and-price row for every product, replacing one already written for `date`. Returns the row count. */
  snapshotAll(date: string): Promise<number>;
}

const MAX_QUANTITY = 99_999_999_999_999; // DECIMAL(18, 4) holds 14 digits before the point
const MAX_PRICE_CENTS = 2_147_483_647;

const productSelect = `
  SELECT p.id, p.food_id AS foodId, p.name, u.abbreviation AS unit, p.unit_id AS unitId,
         p.stock_quantity AS stockQuantity, p.is_staple AS staple, p.package_quantity AS packageQuantity,
         p.price_cents AS priceCents, CONVERT(CHAR(10), p.price_date, 23) AS priceDate
  FROM product p JOIN unit u ON u.id = p.unit_id`;

interface ProductRow extends Omit<Product, "staple"> {
  staple: boolean | number;
}

function toProduct(row: ProductRow): Product {
  return { ...row, staple: Boolean(row.staple) };
}

function checkQuantity(value: number, what: string, { allowZero }: { allowZero: boolean }): void {
  if (!Number.isFinite(value) || value > MAX_QUANTITY || (allowZero ? value < 0 : value <= 0)) {
    throw new PantryError("invalid", `${what} must be a number ${allowZero ? "of 0 or more" : "above 0"}.`);
  }
}

/** Accepts only a real calendar date written `YYYY-MM-DD`. */
function checkDate(value: string, what: string): void {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : undefined;
  const valid = parsed !== undefined && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  if (!valid) throw new PantryError("invalid", `${what} must be a date like 2026-11-22.`);
}

/** Throws PantryError("invalid") for a price the store would refuse. Lets a caller check a whole change before applying any of it. */
export function validatePrice(price: Price): void {
  if (!Number.isInteger(price.priceCents) || price.priceCents < 0 || price.priceCents > MAX_PRICE_CENTS) {
    throw new PantryError("invalid", "The price must be a whole number of cents, 0 or more.");
  }
  checkQuantity(price.packageQuantity, "The package size", { allowZero: false });
  // DECIMAL(18, 4) would store anything smaller as 0, which the table refuses.
  if (price.packageQuantity < 0.0001) throw new PantryError("invalid", "The package size must be at least 0.0001.");
  checkDate(price.date, "The price date");
}

/** Throws PantryError("invalid") for a stock change the store would refuse outright (a delta that goes below 0 is only known against the stored stock). */
export function validateStockChange(change: StockChange): void {
  const isSet = "set" in change;
  const amount = isSet ? change.set : change.delta;
  if (typeof amount !== "number" || !Number.isFinite(amount) || Math.abs(amount) > MAX_QUANTITY) {
    throw new PantryError("invalid", "The stock change must be a number.");
  }
  if (isSet && amount < 0) throw new PantryError("invalid", "Stock can't be below 0.");
}

export function createPantry(pool: mssql.ConnectionPool): Pantry {
  async function getProduct(householdId: string, productId: string): Promise<Product> {
    const r = await pool
      .request()
      .input("h", mssql.UniqueIdentifier, householdId)
      .input("p", mssql.UniqueIdentifier, productId)
      .query(`${productSelect} WHERE p.household_id = @h AND p.id = @p`);
    const row = r.recordset[0] as ProductRow | undefined;
    if (!row) throw new PantryError("not-found", "No such product.");
    return toProduct(row);
  }

  return {
    async addProduct(householdId, product) {
      const stock = product.stockQuantity ?? 0;
      checkQuantity(stock, "Stock", { allowZero: true });
      const name = product.name?.trim();
      if (product.name !== undefined && !name) throw new PantryError("invalid", "A product needs a name.");
      if ((name?.length ?? 0) > 200) throw new PantryError("invalid", "A product name can be at most 200 characters.");
      if ((product.foodId === undefined) === (product.foodName === undefined)) {
        throw new PantryError("invalid", "Name the food by its id or its name, not both.");
      }
      const foodName = product.foodName?.trim();
      if (foodName !== undefined && !foodName) throw new PantryError("invalid", "A food needs a name.");
      if ((foodName?.length ?? 0) > 200) throw new PantryError("invalid", "A food name can be at most 200 characters.");
      const { price } = product;
      if (price) validatePrice(price);

      // One transaction, so a refusal or a failure can't leave a new food behind without its product.
      const tx = new mssql.Transaction(pool);
      await tx.begin();
      let id: string;
      try {
        const request = () => new mssql.Request(tx).input("h", mssql.UniqueIdentifier, householdId);

        const unit = await request().input("u", mssql.UniqueIdentifier, product.unitId).query("SELECT 1 AS ok FROM unit WHERE id = @u");
        if (unit.recordset.length === 0) throw new PantryError("not-found", "No such unit.");

        let foodId = product.foodId;
        if (foodName !== undefined) {
          // The column's collation ignores letter case. The locks hold the name until commit, so
          // the same new food added twice at once is still made once.
          const found = await request()
            .input("food", mssql.NVarChar(200), foodName)
            .query(`
              DECLARE @id UNIQUEIDENTIFIER = (SELECT id FROM food WITH (UPDLOCK, HOLDLOCK) WHERE household_id = @h AND name = @food);
              IF @id IS NULL
              BEGIN
                DECLARE @made TABLE (id UNIQUEIDENTIFIER);
                INSERT food (household_id, name) OUTPUT inserted.id INTO @made VALUES (@h, @food);
                SELECT @id = id FROM @made;
              END
              SELECT @id AS id;`);
          foodId = found.recordset[0].id as string;
        }

        const inserted = await request()
          .input("f", mssql.UniqueIdentifier, foodId)
          .input("u", mssql.UniqueIdentifier, product.unitId)
          .input("name", mssql.NVarChar(200), name ?? null)
          .input("staple", mssql.Bit, product.staple ?? false)
          .input("stock", mssql.Decimal(18, 4), stock)
          .input("cents", mssql.Int, price?.priceCents ?? null)
          .input("size", mssql.Decimal(18, 4), price?.packageQuantity ?? null)
          .input("date", mssql.VarChar(10), price?.date ?? null)
          .query(`
            INSERT product (household_id, food_id, name, unit_id, is_staple, stock_quantity, price_cents, package_quantity, price_date)
            OUTPUT inserted.id
            SELECT f.household_id, f.id, COALESCE(@name, f.name), @u, @staple, @stock, @cents, @size, CONVERT(DATE, @date)
            FROM food f WHERE f.id = @f AND f.household_id = @h`);
        if (!inserted.recordset[0]) throw new PantryError("not-found", "No such food.");
        id = inserted.recordset[0].id as string;
        await tx.commit();
      } catch (error) {
        await tx.rollback().catch(() => undefined);
        throw error;
      }
      return getProduct(householdId, id);
    },

    async formOptions(householdId) {
      const foods = await pool
        .request()
        .input("h", mssql.UniqueIdentifier, householdId)
        .query(`
          SELECT f.id, f.name, r.unit_id AS unitId, r.unit, r.kind
          FROM food f
          LEFT JOIN (
            SELECT i.food_id, i.unit_id, u.abbreviation AS unit, u.kind,
                   ROW_NUMBER() OVER (PARTITION BY i.food_id ORDER BY COUNT(*) DESC, u.name) AS rank
            FROM recipe_ingredient i JOIN unit u ON u.id = i.unit_id
            WHERE i.household_id = @h
            GROUP BY i.food_id, i.unit_id, u.abbreviation, u.kind, u.name
          ) r ON r.food_id = f.id AND r.rank = 1
          WHERE f.household_id = @h ORDER BY f.name`);
      // Weights, then volumes, then everything counted, as the recipe editor lists them.
      const units = await pool
        .request()
        .query("SELECT id, name, abbreviation, kind FROM unit ORDER BY CASE kind WHEN 'mass' THEN 1 WHEN 'volume' THEN 2 ELSE 3 END, name");
      return {
        foods: (foods.recordset as { id: string; name: string; unitId: string | null; unit: string | null; kind: string | null }[]).map((f) => ({
          id: f.id,
          name: f.name,
          recipeUnit: f.unitId === null ? null : { unitId: f.unitId, unit: f.unit as string, kind: f.kind as string },
        })),
        units: units.recordset as FormOptions["units"],
      };
    },

    async listProducts(householdId) {
      const r = await pool
        .request()
        .input("h", mssql.UniqueIdentifier, householdId)
        .query(`${productSelect} WHERE p.household_id = @h ORDER BY p.name, p.id`);
      return (r.recordset as ProductRow[]).map(toProduct);
    },

    async adjustStock(householdId, productId, change) {
      validateStockChange(change);
      const isSet = "set" in change;
      const amount = isSet ? change.set : change.delta;

      // One statement, so two changes at once both land, and stock never goes negative.
      const r = await pool
        .request()
        .input("h", mssql.UniqueIdentifier, householdId)
        .input("p", mssql.UniqueIdentifier, productId)
        .input("amount", mssql.Decimal(18, 4), amount)
        .query(`
          UPDATE product SET stock_quantity = ${isSet ? "@amount" : "stock_quantity + @amount"}
          OUTPUT inserted.id
          WHERE household_id = @h AND id = @p ${isSet ? "" : "AND stock_quantity + @amount >= 0"}`);
      if (r.recordset.length === 0) {
        // Either there is no such product or the change would take stock below 0.
        await getProduct(householdId, productId);
        throw new PantryError("invalid", "Stock can't go below 0.");
      }
      return getProduct(householdId, productId);
    },

    async setStaple(householdId, productId, staple) {
      const r = await pool
        .request()
        .input("h", mssql.UniqueIdentifier, householdId)
        .input("p", mssql.UniqueIdentifier, productId)
        .input("staple", mssql.Bit, staple)
        .query("UPDATE product SET is_staple = @staple OUTPUT inserted.id WHERE household_id = @h AND id = @p");
      if (r.recordset.length === 0) throw new PantryError("not-found", "No such product.");
      return getProduct(householdId, productId);
    },

    async setUnit(householdId, productId, unitId, stockQuantity) {
      checkQuantity(stockQuantity, "Stock", { allowZero: true });
      const r = await pool
        .request()
        .input("h", mssql.UniqueIdentifier, householdId)
        .input("p", mssql.UniqueIdentifier, productId)
        .input("u", mssql.UniqueIdentifier, unitId)
        .input("stock", mssql.Decimal(18, 4), stockQuantity)
        .query(`
          UPDATE product SET unit_id = @u, stock_quantity = @stock, price_cents = NULL, package_quantity = NULL, price_date = NULL
          OUTPUT inserted.id WHERE household_id = @h AND id = @p`)
        .catch((error: unknown) => {
          // The unit foreign key is the only thing that can refuse a valid-looking change here.
          if (error instanceof mssql.RequestError && error.number === 547) throw new PantryError("not-found", "No such unit.");
          throw error;
        });
      if (r.recordset.length === 0) throw new PantryError("not-found", "No such product.");
      return getProduct(householdId, productId);
    },

    async setPrice(householdId, productId, price) {
      validatePrice(price);
      const r = await pool
        .request()
        .input("h", mssql.UniqueIdentifier, householdId)
        .input("p", mssql.UniqueIdentifier, productId)
        .input("cents", mssql.Int, price.priceCents)
        .input("size", mssql.Decimal(18, 4), price.packageQuantity)
        .input("date", mssql.Date, price.date)
        .query(`
          UPDATE product SET price_cents = @cents, package_quantity = @size, price_date = CONVERT(DATE, @date)
          OUTPUT inserted.id WHERE household_id = @h AND id = @p
            AND (price_date IS NULL OR price_date <= CONVERT(DATE, @date))`);
      // A price dated before the one on record is history, not the latest: leave the latest alone.
      // (No row updated is then either that or no such product; getProduct tells them apart.)
      void r;
      return getProduct(householdId, productId);
    },

    async needsBuying(householdId, foodIds) {
      if (foodIds.length === 0) return [];
      const request = pool.request().input("h", mssql.UniqueIdentifier, householdId);
      const names = foodIds.map((id, i) => {
        request.input(`f${i}`, mssql.UniqueIdentifier, id);
        return `@f${i}`;
      });
      const r = await request.query(`
        SELECT DISTINCT p.food_id AS id FROM product p
        WHERE p.household_id = @h AND p.is_staple = 1 AND p.stock_quantity > 0 AND p.food_id IN (${names.join(", ")})`);
      const inStock = new Set((r.recordset as { id: string }[]).map((row) => row.id.toLowerCase()));
      return foodIds.filter((id) => !inStock.has(id.toLowerCase()));
    },

    async snapshotAll(date) {
      checkDate(date, "The snapshot date");
      const r = await pool
        .request()
        .input("date", mssql.Date, date)
        .query(`
          MERGE pantry_snapshot WITH (HOLDLOCK) AS s
          USING (SELECT id, stock_quantity, unit_id, package_quantity, price_cents, price_date FROM product) AS p
            ON s.product_id = p.id AND s.snapshot_date = CONVERT(DATE, @date)
          WHEN MATCHED THEN UPDATE SET stock_quantity = p.stock_quantity, unit_id = p.unit_id,
            package_quantity = p.package_quantity, price_cents = p.price_cents, price_date = p.price_date,
            taken_at = SYSUTCDATETIME()
          WHEN NOT MATCHED THEN INSERT (product_id, snapshot_date, stock_quantity, unit_id, package_quantity, price_cents, price_date)
            VALUES (p.id, CONVERT(DATE, @date), p.stock_quantity, p.unit_id, p.package_quantity, p.price_cents, p.price_date);
          SELECT @@ROWCOUNT AS written;`);
      return r.recordset[0].written as number;
    },
  };
}
