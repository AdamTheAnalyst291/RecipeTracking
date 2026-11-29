import mssql from "mssql";
import {
  MoneyError,
  inDatabaseTransaction,
  loadTransactions,
  lockTransaction,
  oneTransaction,
  writeCategory,
  writeSplits,
  type Runner,
  type Transaction,
} from "./money.js";
import { proposeSplit, type ProposedPart } from "./money/receiptSplit.js";

// Card $4 (ADR-27): a saved receipt is matched to its bank charge and the charge is split by the
// receipt's lines, but only once the person confirms. It only re-categorizes: no amount, account
// or date changes, and no transaction is made.

/** A charge posted this many days before the receipt's date, up to MATCH_DAYS_AFTER after, can be its charge. */
export const MATCH_DAYS_BEFORE = 1;
export const MATCH_DAYS_AFTER = 3;

/** A receipt not yet split onto a charge, with every charge it could be. */
export interface WaitingReceipt {
  id: string;
  store: string;
  /** `YYYY-MM-DD`. */
  date: string;
  totalCents: number;
  /** None, one, or several; never a guess between them. */
  matches: Transaction[];
}

export interface ReceiptSplitLine {
  line: number;
  name: string;
  priceCents: number;
  /** The kitchen food it matched, if any. */
  food: string | null;
  /** A tax line is shared out across the parts, not put in a category. */
  tax: boolean;
  /** Null for a tax line, or while no category is chosen. */
  categoryId: string | null;
}

export interface ReceiptSplitPart extends ProposedPart {
  category: string;
}

export interface ReceiptSplitProposal {
  receipt: { id: string; store: string; date: string; totalCents: number };
  transaction: Transaction;
  lines: ReceiptSplitLine[];
  /** Adds up exactly to the charge. Empty when there's a problem. */
  parts: ReceiptSplitPart[];
  /** The receipt's total less its lines other than tax: tax, mostly. */
  extraCents: number;
  /** Why it can't be confirmed as it stands, worded for the person; null when it can. */
  problem: string | null;
  /** This receipt was already split onto this charge. */
  confirmed: boolean;
}

/** The person's category for one receipt line, overriding the proposal's. */
export interface LineChoice {
  line: number;
  categoryId: string;
}

export interface ReceiptSplits {
  /** The newest receipts not yet split onto a charge, each with the charges it matches. */
  waiting(householdId: string, limit?: number): Promise<WaitingReceipt[]>;
  /** The split for this receipt on this charge. Reads only: nothing changes. */
  propose(householdId: string, receiptId: string, transactionId: string, choices?: LineChoice[]): Promise<ReceiptSplitProposal>;
  /**
   * Saves the proposed split on the charge, as the person confirmed it, and remembers the
   * receipt is done. Only the charge's categories change. All or nothing.
   */
  confirm(householdId: string, receiptId: string, transactionId: string, choices?: LineChoice[]): Promise<Transaction>;
}

const GUID = mssql.UniqueIdentifier;
const id = (value: unknown) => String(value).toLowerCase();
const MAX_WAITING = 50;
const ALREADY_SPLIT = "That charge was already split from another receipt.";

/** Store names compare on their letters and digits only, so "Trader Joe's" is in "TRADER JOE S #123". */
const storeKey = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const fromStore = (store: string, tx: Transaction) => {
  const key = storeKey(store);
  return key.length > 0 && (storeKey(tx.payee).includes(key) || storeKey(tx.description).includes(key));
};
const isTax = (name: string) => /\btax\b/i.test(name);

interface ReceiptRow {
  id: string;
  store: string;
  date: string;
  totalCents: number;
}

async function loadReceipt(request: Runner, householdId: string, receiptId: string): Promise<ReceiptRow> {
  const r = await request()
    .input("h", GUID, householdId)
    .input("r", GUID, receiptId)
    .query("SELECT id, store, CONVERT(CHAR(10), receipt_date, 23) AS date, total_cents AS totalCents FROM receipt WHERE id = @r AND household_id = @h");
  const row = r.recordset[0] as ReceiptRow | undefined;
  if (!row) throw new MoneyError("not-found", "There's no such receipt.");
  return { ...row, id: id(row.id) };
}

/** The charges `receipt` could be: its store, minus its total, posted near its date, and not split from another receipt. */
async function matchesFor(request: Runner, householdId: string, receipt: ReceiptRow, only?: string): Promise<Transaction[]> {
  const found = await loadTransactions(
    request,
    householdId,
    `AND t.amount_cents = @amount AND t.posted_on BETWEEN DATEADD(DAY, -@before, @date) AND DATEADD(DAY, @after, @date)
     AND NOT EXISTS (SELECT 1 FROM receipt_transaction rt WHERE rt.transaction_id = t.id AND rt.receipt_id <> @r)
     ${only ? "AND t.id = @only" : ""}`,
    100,
    (r) => {
      r.input("amount", mssql.BigInt, -receipt.totalCents)
        .input("date", mssql.Date, receipt.date)
        .input("before", mssql.Int, MATCH_DAYS_BEFORE)
        .input("after", mssql.Int, MATCH_DAYS_AFTER)
        .input("r", GUID, receipt.id);
      return only ? r.input("only", GUID, only) : r;
    },
  );
  return found.filter((tx) => fromStore(receipt.store, tx));
}

async function buildProposal(request: Runner, householdId: string, receiptId: string, transactionId: string, choices: LineChoice[]): Promise<ReceiptSplitProposal> {
  const receipt = await loadReceipt(request, householdId, receiptId);
  const [transaction] = await matchesFor(request, householdId, receipt, transactionId);
  if (!transaction) {
    const taken = await request().input("h", GUID, householdId).input("t", GUID, transactionId).query("SELECT 1 AS yes FROM receipt_transaction WHERE household_id = @h AND transaction_id = @t");
    if (taken.recordset.length > 0) throw new MoneyError("conflict", ALREADY_SPLIT);
    throw new MoneyError("invalid", "That charge doesn't match the receipt's store, date and total.");
  }

  const categories = (await request().input("h", GUID, householdId).query("SELECT id, name FROM money_category WHERE household_id = @h")).recordset as { id: string; name: string }[];
  const names = new Map(categories.map((c) => [id(c.id), c.name]));
  const named = (name: string) => {
    const found = categories.find((c) => c.name.toLowerCase() === name.toLowerCase());
    return found ? id(found.id) : null;
  };
  const groceries = named("Groceries");
  const household = named("Household");

  const rows = (
    await request()
      .input("h", GUID, householdId)
      .input("r", GUID, receiptId)
      .query(
        `SELECT l.line_no AS line, l.name, l.price_cents AS priceCents, f.name AS food
         FROM price_ledger l LEFT JOIN food f ON f.id = l.food_id
         WHERE l.receipt_id = @r AND l.household_id = @h ORDER BY l.line_no`,
      )
  ).recordset as { line: number; name: string; priceCents: number; food: string | null }[];

  // Food goes in Groceries and anything else in Household; a discount on its own line goes with
  // the line above it. The person can move any line before confirming.
  let previous: string | null = null;
  const lines = rows.map((row): ReceiptSplitLine => {
    const tax = row.food === null && isTax(row.name);
    let categoryId: string | null = null;
    if (!tax) {
      categoryId = row.food !== null ? groceries : row.priceCents < 0 && previous !== null ? previous : household;
      previous = categoryId;
    }
    return { line: row.line, name: row.name, priceCents: row.priceCents, food: row.food, tax, categoryId };
  });

  for (const choice of choices) {
    const line = lines.find((l) => l.line === choice.line);
    if (!line) throw new MoneyError("invalid", `The receipt has no line ${choice.line}.`);
    if (line.tax) throw new MoneyError("invalid", `Line ${choice.line} is tax, which is shared out rather than put in a category.`);
    const categoryId = id(choice.categoryId);
    if (!names.has(categoryId)) throw new MoneyError("not-found", "There's no such category.");
    line.categoryId = categoryId;
  }

  const { parts, extraCents, problem } = proposeSplit(transaction.amountCents, receipt.totalCents, lines.filter((l) => !l.tax));
  const confirmed = (
    await request().input("h", GUID, householdId).input("r", GUID, receiptId).input("t", GUID, transaction.id)
      .query("SELECT 1 AS yes FROM receipt_transaction WHERE household_id = @h AND receipt_id = @r AND transaction_id = @t")
  ).recordset.length > 0;
  return {
    receipt,
    transaction,
    lines,
    parts: parts.map((p) => ({ ...p, category: names.get(p.categoryId)! })),
    extraCents,
    problem,
    confirmed,
  };
}

export function createReceiptSplits(pool: mssql.ConnectionPool): ReceiptSplits {
  const onPool: Runner = () => pool.request();

  return {
    async waiting(householdId, limit = 20) {
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_WAITING) throw new MoneyError("invalid", `The limit must be a whole number from 1 to ${MAX_WAITING}.`);
      const receipts = (
        await onPool()
          .input("h", GUID, householdId)
          .input("top", mssql.Int, limit)
          .query(
            `SELECT TOP (@top) r.id, r.store, CONVERT(CHAR(10), r.receipt_date, 23) AS date, r.total_cents AS totalCents FROM receipt r
             WHERE r.household_id = @h AND NOT EXISTS (SELECT 1 FROM receipt_transaction rt WHERE rt.receipt_id = r.id)
             ORDER BY r.receipt_date DESC, r.created_at DESC, r.id DESC`,
          )
      ).recordset as ReceiptRow[];
      const waiting: WaitingReceipt[] = [];
      for (const row of receipts) {
        const receipt = { ...row, id: id(row.id) };
        waiting.push({ ...receipt, matches: await matchesFor(onPool, householdId, receipt) });
      }
      return waiting;
    },

    propose: (householdId, receiptId, transactionId, choices = []) => buildProposal(onPool, householdId, receiptId, transactionId, choices),

    confirm(householdId, receiptId, transactionId, choices = []) {
      return inDatabaseTransaction(pool, async (request) => {
        // The receipt is locked first, then the charge (always in that order), so two confirms of
        // one receipt run one after the other, and the bank import can't change the amount
        // between the check and the write.
        const link = await request()
          .input("h", GUID, householdId)
          .input("r", GUID, receiptId)
          .query(
            `SELECT rt.transaction_id AS transactionId FROM receipt r WITH (UPDLOCK, ROWLOCK)
             LEFT JOIN receipt_transaction rt ON rt.receipt_id = r.id WHERE r.id = @r AND r.household_id = @h`,
          );
        const locked = link.recordset[0] as { transactionId: string | null } | undefined;
        if (!locked) throw new MoneyError("not-found", "There's no such receipt.");
        if (locked.transactionId !== null && id(locked.transactionId) !== id(transactionId)) {
          throw new MoneyError("conflict", "This receipt was already split onto another charge.");
        }
        const { amountCents } = await lockTransaction(request, householdId, transactionId);
        const proposal = await buildProposal(request, householdId, receiptId, transactionId, choices);
        if (proposal.problem) throw new MoneyError("invalid", proposal.problem);
        const [only, ...more] = proposal.parts;
        if (more.length === 0) await writeCategory(request, householdId, transactionId, only!.categoryId);
        else await writeSplits(request, householdId, transactionId, amountCents, proposal.parts);
        try {
          await request()
            .input("h", GUID, householdId)
            .input("r", GUID, receiptId)
            .input("t", GUID, transactionId)
            .query(
              `DELETE receipt_transaction WHERE receipt_id = @r AND household_id = @h;
               INSERT receipt_transaction (receipt_id, household_id, transaction_id) VALUES (@r, @h, @t);`,
            );
        } catch (e) {
          if (e instanceof Error && "number" in e && (e.number === 2627 || e.number === 2601)) {
            throw new MoneyError("conflict", ALREADY_SPLIT);
          }
          throw e;
        }
        return oneTransaction(request, householdId, transactionId);
      });
    },
  };
}
