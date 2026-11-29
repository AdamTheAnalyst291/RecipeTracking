import type { HttpRequest, HttpResponseInit } from "@azure/functions";
import type { LineChoice, ReceiptSplits } from "@kitchen/db";
import type { WaitingReceiptsResponse } from "@kitchen/shared";
import type { AuthenticatedHandler, SignedInUser } from "../auth.js";
import { BadRequest, fail, guid, idParam, isObject, readObject, respond } from "./money.js";

/** The receipt-split store for the signed-in user's household, and that household's id. */
export type ReceiptSplitAccess = (user: SignedInUser) => Promise<{ receiptSplits: ReceiptSplits; householdId: string }>;

function splitRequest(body: Record<string, unknown>): { transactionId: string; choices: LineChoice[] } {
  const transactionId = guid(body.transactionId, "transactionId");
  if (body.choices === undefined) return { transactionId, choices: [] };
  if (!Array.isArray(body.choices)) throw new BadRequest("choices must be a list.");
  const choices = body.choices.map((c: unknown): LineChoice => {
    if (!isObject(c)) throw new BadRequest("Each choice must be an object.");
    if (typeof c.line !== "number" || !Number.isSafeInteger(c.line) || c.line < 1) throw new BadRequest("Each choice needs a line number.");
    return { line: c.line, categoryId: guid(c.categoryId, "Each choice's categoryId") };
  });
  return { transactionId, choices };
}

/**
 * The receipt-split routes (card $4, ADR-27), within the signed-in member's household. A
 * proposal reads only; the split is saved only through `confirm`, and only re-categorizes.
 */
export function createReceiptSplitHandlers(access: ReceiptSplitAccess): Record<"waiting" | "proposal" | "confirm", AuthenticatedHandler> {
  const route =
    (method: string, work: (request: HttpRequest, open: () => ReturnType<ReceiptSplitAccess>) => Promise<HttpResponseInit>): AuthenticatedHandler =>
    (request, context, user) =>
      respond(context, async () => (request.method === method ? work(request, () => access(user)) : fail(405, "Method not allowed.")));

  return {
    waiting: route("GET", async (_request, open) => {
      const { receiptSplits, householdId } = await open();
      return { status: 200, jsonBody: { receipts: await receiptSplits.waiting(householdId) } satisfies WaitingReceiptsResponse };
    }),

    proposal: route("POST", async (request, open) => {
      const receiptId = idParam(request, "receipt");
      const { transactionId, choices } = splitRequest(await readObject(request));
      const { receiptSplits, householdId } = await open();
      return { status: 200, jsonBody: await receiptSplits.propose(householdId, receiptId, transactionId, choices) };
    }),

    confirm: route("POST", async (request, open) => {
      const receiptId = idParam(request, "receipt");
      const { transactionId, choices } = splitRequest(await readObject(request));
      const { receiptSplits, householdId } = await open();
      return { status: 200, jsonBody: await receiptSplits.confirm(householdId, receiptId, transactionId, choices) };
    }),
  };
}
