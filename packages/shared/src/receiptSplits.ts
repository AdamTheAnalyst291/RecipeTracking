// Receipt-matched splits (card $4, ADR-27). Amounts are whole cents; a charge is money out, so
// below 0, and its parts are too.
import type { MoneyTransaction } from "./money.js";

/** A saved receipt not yet split onto a charge, with every charge it could be (none, one or several). */
export interface WaitingReceipt {
  id: string;
  store: string;
  /** `YYYY-MM-DD`. */
  date: string;
  totalCents: number;
  matches: MoneyTransaction[];
}

/** Response of `GET /api/money/receipt-splits`. */
export interface WaitingReceiptsResponse {
  receipts: WaitingReceipt[];
}

export interface ReceiptSplitLine {
  line: number;
  name: string;
  priceCents: number;
  food: string | null;
  /** Tax is shared out across the parts, not put in a category. */
  tax: boolean;
  categoryId: string | null;
}

export interface ReceiptSplitPart {
  categoryId: string;
  category: string;
  lines: number[];
  linesCents: number;
  /** This part's share of the tax (or of a total below the lines). */
  extraCents: number;
  amountCents: number;
}

/** Response of `POST /api/money/receipt-splits/{id}/proposal`. Nothing has changed yet. */
export interface ReceiptSplitProposal {
  receipt: { id: string; store: string; date: string; totalCents: number };
  transaction: MoneyTransaction;
  lines: ReceiptSplitLine[];
  /** Adds up exactly to the charge; empty when there's a problem. */
  parts: ReceiptSplitPart[];
  extraCents: number;
  problem: string | null;
  confirmed: boolean;
}

/** Body of `POST /api/money/receipt-splits/{id}/proposal` and `.../confirm`. */
export interface ReceiptSplitRequest {
  transactionId: string;
  /** Categories the person chose for lines, over the proposal's own. */
  choices?: { line: number; categoryId: string }[];
}
