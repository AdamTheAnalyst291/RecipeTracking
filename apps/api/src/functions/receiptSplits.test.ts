import { HttpRequest, InvocationContext } from "@azure/functions";
import { MoneyError, type ReceiptSplits } from "@kitchen/db";
import { describe, expect, it, vi } from "vitest";
import type { SignedInUser } from "../auth.js";
import { createReceiptSplitHandlers, type ReceiptSplitAccess } from "./receiptSplits.js";

const HOUSEHOLD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RECEIPT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TX = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CAT = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const user: SignedInUser = { objectId: "33333333-3333-4333-8333-333333333333", name: "Test User", household: { id: "home", memberObjectIds: [] } };

function fake(overrides: Partial<Record<keyof ReceiptSplits, unknown>> = {}) {
  const splits = {
    waiting: vi.fn(async () => [{ id: RECEIPT, store: "Target", date: "2026-11-21", totalCents: 5247, matches: [] }]),
    propose: vi.fn(async () => ({ problem: null, parts: [] })),
    confirm: vi.fn(async () => ({ id: TX })),
    ...overrides,
  };
  const access: ReceiptSplitAccess = async (who) => {
    expect(who).toBe(user);
    return { receiptSplits: splits as unknown as ReceiptSplits, householdId: HOUSEHOLD };
  };
  return { splits, handlers: createReceiptSplitHandlers(access) };
}

const req = (method: "GET" | "POST" | "PUT", { body, params = {} }: { body?: unknown; params?: Record<string, string> } = {}) =>
  new HttpRequest({
    method,
    url: "http://localhost:7071/api/money/receipt-splits",
    params,
    ...(body === undefined ? {} : { body: { string: JSON.stringify(body) }, headers: { "content-type": "application/json" } }),
  });
const ctx = () => new InvocationContext();

describe("receipt-split routes", () => {
  it("lists the household's receipts waiting for a split", async () => {
    const { splits, handlers } = fake();
    const r = await handlers.waiting(req("GET"), ctx(), user);
    expect(r.status).toBe(200);
    expect((r.jsonBody as { receipts: unknown[] }).receipts).toHaveLength(1);
    expect(splits.waiting).toHaveBeenCalledWith(HOUSEHOLD);
  });

  it("proposes a split for a receipt on a charge, with the person's line choices, and confirms nothing", async () => {
    const { splits, handlers } = fake();
    const body = { transactionId: TX, choices: [{ line: 3, categoryId: CAT }] };
    const r = await handlers.proposal(req("POST", { params: { id: RECEIPT }, body }), ctx(), user);
    expect(r.status).toBe(200);
    expect(splits.propose).toHaveBeenCalledWith(HOUSEHOLD, RECEIPT, TX, [{ line: 3, categoryId: CAT }]);
    expect(splits.confirm).not.toHaveBeenCalled();
  });

  it("confirms only through its own route", async () => {
    const { splits, handlers } = fake();
    const r = await handlers.confirm(req("POST", { params: { id: RECEIPT }, body: { transactionId: TX } }), ctx(), user);
    expect(r.status).toBe(200);
    expect(r.jsonBody).toEqual({ id: TX });
    expect(splits.confirm).toHaveBeenCalledWith(HOUSEHOLD, RECEIPT, TX, []);
  });

  it("refuses a body without a charge id, or with choices that aren't whole line numbers and category ids", async () => {
    const { splits, handlers } = fake();
    for (const body of [{}, { transactionId: "x" }, { transactionId: TX, choices: "x" }, { transactionId: TX, choices: [{ line: 1.5, categoryId: CAT }] }, { transactionId: TX, choices: [{ line: 1, categoryId: "x" }] }]) {
      expect((await handlers.confirm(req("POST", { params: { id: RECEIPT }, body }), ctx(), user)).status).toBe(400);
    }
    expect((await handlers.confirm(req("POST", { params: { id: "nope" }, body: { transactionId: TX } }), ctx(), user)).status).toBe(400);
    expect(splits.confirm).not.toHaveBeenCalled();
  });

  it("passes the store's refusals on: a problem as 400, another receipt's charge as 409, and a missing receipt as 404", async () => {
    for (const [code, status] of [["invalid", 400], ["conflict", 409], ["not-found", 404]] as const) {
      const { handlers } = fake({ confirm: vi.fn(async () => Promise.reject(new MoneyError(code, "No."))) });
      const r = await handlers.confirm(req("POST", { params: { id: RECEIPT }, body: { transactionId: TX } }), ctx(), user);
      expect(r.status).toBe(status);
      expect(r.jsonBody).toEqual({ error: "No." });
    }
  });

  it("answers 405 for another method", async () => {
    const { handlers } = fake();
    expect((await handlers.confirm(req("PUT", { params: { id: RECEIPT }, body: { transactionId: TX } }), ctx(), user)).status).toBe(405);
  });
});
