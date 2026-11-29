import { readFileSync } from "node:fs";
import type sql from "mssql";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "./migrate.js";
import { MoneyError, createMoney, type Money, type PlaidImport, type Transaction } from "./money.js";
import { createReceiptSplits, type ReceiptSplits } from "./receiptSplits.js";
import { createReceipts, type NewReceipt } from "./receipts.js";
import { createEmptyDatabase, testServer } from "./test-database.js";

// A made-up mixed store trip and its bank charges; the repo is public.
const fixture = JSON.parse(readFileSync(new URL("../test-fixtures/receipt-split.json", import.meta.url), "utf8")) as PlaidImport & { receipt: NewReceipt };

describe.skipIf(!testServer)("receipt-matched splits", () => {
  let pool: sql.ConnectionPool;
  let drop: () => Promise<void>;
  let money: Money;
  let splits: ReceiptSplits;

  beforeAll(async () => {
    ({ pool, drop } = await createEmptyDatabase());
    await runMigrations(pool);
    money = createMoney(pool);
    splits = createReceiptSplits(pool);
  });
  afterAll(async () => {
    await drop();
  });

  /** A household with the fixture's charges, its receipt saved, and Groceries and Household categories. */
  async function trip(changes: { receipt?: Partial<NewReceipt>; transactions?: PlaidImport["transactions"] } = {}) {
    const h = String((await pool.request().query("INSERT household (name) OUTPUT inserted.id VALUES ('Test household')")).recordset[0].id).toLowerCase();
    for (const food of ["Whole milk", "Bananas", "Frozen pizza"]) await pool.request().input("h", h).input("n", food).query("INSERT food (household_id, name) VALUES (@h, @n)");
    await money.importPlaid(h, structuredClone({ accounts: fixture.accounts, transactions: changes.transactions ?? fixture.transactions }));
    const groceries = await money.addCategory(h, "Groceries");
    const household = await money.addCategory(h, "Household");
    const receipt = await createReceipts(pool).add(h, { ...structuredClone(fixture.receipt), ...changes.receipt });
    const txs = await money.transactions(h);
    const charge = (plaidId: string) => txs.find((t) => t.plaidTransactionId === plaidId)!;
    return { h, receiptId: receipt.id, groceries: groceries.id, household: household.id, charge };
  }

  const snapshot = async (h: string) => ({
    transactions: await money.transactions(h),
    links: (await pool.request().input("h", h).query("SELECT receipt_id, transaction_id FROM receipt_transaction WHERE household_id = @h")).recordset,
  });

  async function rejection(promise: Promise<unknown>): Promise<MoneyError> {
    const e = await promise.then(
      () => undefined,
      (error: unknown) => error,
    );
    if (!(e instanceof MoneyError)) throw new Error(`Expected a MoneyError, got ${String(e)}`);
    return e;
  }

  describe("matching a receipt to its charge", () => {
    it("finds the charge with the receipt's store and exact total, posted within a few days, and no other", async () => {
      const { h, receiptId, charge } = await trip();
      const waiting = await splits.waiting(h);
      expect(waiting).toHaveLength(1);
      expect(waiting[0]).toMatchObject({ id: receiptId, store: "Target", date: "2026-11-21", totalCents: 5247 });
      expect(waiting[0]!.matches.map((t) => t.id)).toEqual([charge("tx-target").id]);
    });

    it("shows every charge that fits rather than guessing between them", async () => {
      const second = { ...fixture.transactions[0]!, transaction_id: "tx-target-again", date: "2026-11-21" };
      const { h, charge } = await trip({ transactions: [...fixture.transactions, second] });
      const [receipt] = await splits.waiting(h);
      expect(receipt!.matches.map((t) => t.id).sort()).toEqual([charge("tx-target").id, charge("tx-target-again").id].sort());
    });

    it("finds nothing when no charge has come in yet", async () => {
      const { h } = await trip({ transactions: fixture.transactions.slice(1) });
      expect((await splits.waiting(h))[0]!.matches).toEqual([]);
    });
  });

  describe("proposing a split", () => {
    it("puts food lines in Groceries and the rest in Household, shares the tax, and adds up exactly to the charge", async () => {
      const { h, receiptId, groceries, household, charge } = await trip();
      const proposal = await splits.propose(h, receiptId, charge("tx-target").id);

      expect(proposal.problem).toBeNull();
      expect(proposal.lines.map((l) => [l.line, l.categoryId, l.tax])).toEqual([
        [1, groceries, false],
        [2, groceries, false],
        [3, household, false],
        [4, household, false],
        [5, household, false],
        // A discount on its own line goes with the line above it.
        [6, household, false],
        [7, groceries, false],
        // Tax is shared out, not put in a category.
        [8, null, true],
      ]);
      expect(proposal.extraCents).toBe(374);
      expect(proposal.parts).toEqual([
        { categoryId: groceries, category: "Groceries", lines: [1, 2, 7], linesCents: 2396, extraCents: 184, amountCents: -2580 },
        { categoryId: household, category: "Household", lines: [3, 4, 5, 6], linesCents: 2477, extraCents: 190, amountCents: -2667 },
      ]);
      expect(proposal.parts.reduce((sum, p) => sum + p.amountCents, 0)).toBe(proposal.transaction.amountCents);
    });

    it("takes the person's choice of category for a line", async () => {
      const { h, receiptId, groceries, household, charge } = await trip();
      const proposal = await splits.propose(h, receiptId, charge("tx-target").id, [{ line: 3, categoryId: groceries }]);
      expect(proposal.parts).toEqual([
        { categoryId: groceries, category: "Groceries", lines: [1, 2, 3, 7], linesCents: 2525, extraCents: 194, amountCents: -2719 },
        { categoryId: household, category: "Household", lines: [4, 5, 6], linesCents: 2348, extraCents: 180, amountCents: -2528 },
      ]);
    });

    it("changes nothing before it's confirmed", async () => {
      const { h, receiptId, groceries, charge } = await trip();
      const before = await snapshot(h);
      await splits.propose(h, receiptId, charge("tx-target").id);
      await splits.propose(h, receiptId, charge("tx-target").id, [{ line: 3, categoryId: groceries }]);
      await splits.waiting(h);
      expect(await snapshot(h)).toEqual(before);
    });

    it("says which line still needs a category when there's no Household category", async () => {
      const { h, receiptId, household, charge } = await trip();
      await pool.request().input("c", household).query("UPDATE money_category SET name = 'Home goods' WHERE id = @c");
      const proposal = await splits.propose(h, receiptId, charge("tx-target").id);
      expect(proposal.parts).toEqual([]);
      expect(proposal.problem).toBe("Choose a category for line 3.");
    });

    it("refuses a charge the receipt doesn't match, another household's receipt, and an unknown category or line", async () => {
      const { h, receiptId, groceries, charge } = await trip();
      expect((await rejection(splits.propose(h, receiptId, charge("tx-target-later").id))).code).toBe("invalid");
      expect((await rejection(splits.propose(h, receiptId, charge("tx-other-store").id))).code).toBe("invalid");
      const other = await trip();
      expect((await rejection(splits.propose(other.h, receiptId, other.charge("tx-target").id))).code).toBe("not-found");
      expect((await rejection(splits.propose(h, receiptId, charge("tx-target").id, [{ line: 3, categoryId: other.groceries }]))).code).toBe("not-found");
      expect((await rejection(splits.propose(h, receiptId, charge("tx-target").id, [{ line: 99, categoryId: groceries }]))).code).toBe("invalid");
      expect((await rejection(splits.propose(h, receiptId, charge("tx-target").id, [{ line: 8, categoryId: groceries }]))).code).toBe("invalid");
    });
  });

  describe("confirming the split", () => {
    const unchanged = (t: Transaction) => ({ id: t.id, accountId: t.accountId, account: t.account, date: t.date, amountCents: t.amountCents, payee: t.payee, description: t.description, plaidTransactionId: t.plaidTransactionId });

    it("splits the charge as proposed, and changes no amount, account or other transaction", async () => {
      const { h, receiptId, groceries, household, charge } = await trip();
      const before = await money.transactions(h);
      const target = charge("tx-target");

      const saved = await splits.confirm(h, receiptId, target.id, [{ line: 3, categoryId: groceries }]);

      expect(saved.splits).toEqual([
        { categoryId: groceries, category: "Groceries", amountCents: -2719 },
        { categoryId: household, category: "Household", amountCents: -2528 },
      ]);
      expect(saved.categoryId).toBeNull();
      const after = await money.transactions(h);
      expect(after.map(unchanged)).toEqual(before.map(unchanged));
      expect(after.filter((t) => t.id !== target.id)).toEqual(before.filter((t) => t.id !== target.id));
      expect(await money.accounts(h)).toHaveLength(1);
    });

    it("stops offering the receipt, and shows a later proposal for it as confirmed", async () => {
      const { h, receiptId, charge } = await trip();
      await splits.confirm(h, receiptId, charge("tx-target").id);
      expect(await splits.waiting(h)).toEqual([]);
      expect((await splits.propose(h, receiptId, charge("tx-target").id)).confirmed).toBe(true);
    });

    it("refuses to move a confirmed receipt onto another charge, leaving the first split as it was", async () => {
      const second = { ...fixture.transactions[0]!, transaction_id: "tx-target-again", date: "2026-11-21" };
      const { h, receiptId, charge } = await trip({ transactions: [...fixture.transactions, second] });
      await splits.confirm(h, receiptId, charge("tx-target").id);
      const before = await snapshot(h);
      expect(await rejection(splits.confirm(h, receiptId, charge("tx-target-again").id))).toMatchObject({
        code: "conflict",
        message: "This receipt was already split onto another charge.",
      });
      expect(await snapshot(h)).toEqual(before);
      // Confirming it again on the same charge, with other choices, is still allowed.
      await splits.confirm(h, receiptId, charge("tx-target").id);
    });

    it("sets one category by hand when every line is in it", async () => {
      const { h, receiptId, groceries, charge } = await trip();
      const all = [3, 4, 5, 6].map((line) => ({ line, categoryId: groceries }));
      const saved = await splits.confirm(h, receiptId, charge("tx-target").id, all);
      expect(saved).toMatchObject({ categoryId: groceries, categorySource: "manual", splits: [] });
    });

    it("refuses, changing nothing, when there's a problem, the charge doesn't match, or the charge has another receipt's split", async () => {
      const { h, receiptId, household, charge } = await trip();
      await pool.request().input("c", household).query("UPDATE money_category SET name = 'Home goods' WHERE id = @c");
      const before = await snapshot(h);
      expect(await rejection(splits.confirm(h, receiptId, charge("tx-target").id))).toMatchObject({ code: "invalid", message: "Choose a category for line 3." });
      expect((await rejection(splits.confirm(h, receiptId, charge("tx-other-store").id))).code).toBe("invalid");
      expect(await snapshot(h)).toEqual(before);

      const second = await createReceipts(pool).add(h, { ...structuredClone(fixture.receipt), secondPurchase: true });
      const all = [3, 4, 5, 6].map((line) => ({ line, categoryId: household }));
      await splits.confirm(h, receiptId, charge("tx-target").id, all);
      expect((await rejection(splits.confirm(h, second.id, charge("tx-target").id, all))).code).toBe("conflict");
      expect((await splits.waiting(h)).find((r) => r.id === second.id)!.matches).toEqual([]);
    });
  });
});
