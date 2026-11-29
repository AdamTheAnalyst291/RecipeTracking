import type { MoneyCategory, MoneyRule, MoneyTransaction, ReceiptSplitLine, ReceiptSplitProposal, ReceiptSplitRequest, WaitingReceipt } from "@kitchen/shared";
import { MoneyApiError, type MoneyApi } from "./api.js";

// Made-up transactions for the money screen tests; the repo is public.
const tx = (id: string, date: string, payee: string, amountCents: number, category: MoneyCategory | null = null): MoneyTransaction => ({
  id,
  accountId: "a1",
  account: "Everyday Checking",
  date,
  amountCents,
  payee,
  description: payee.toUpperCase(),
  plaidTransactionId: `tx-${id}`,
  categoryId: category?.id ?? null,
  category: category?.name ?? null,
  categorySource: category ? "rule" : null,
  splits: [],
});

export const sampleCategories = (): MoneyCategory[] => [
  { id: "c-groceries", name: "Groceries", kind: "spending" },
  { id: "c-household", name: "Household", kind: "spending" },
];

export const sampleTransactions = (): MoneyTransaction[] => [
  tx("t3", "2026-11-04", "Corner Bakery", -1250),
  tx("t2", "2026-11-03", "Payroll Example Co", 150000),
  tx("t1", "2026-11-02", "Sample Grocer", -8437, { id: "c-groceries", name: "Groceries", kind: "spending" }),
];

/** A receipt the in-memory API holds: its lines with the category the proposal starts them in. */
export interface HeldReceipt {
  receipt: Omit<WaitingReceipt, "matches">;
  lines: ReceiptSplitLine[];
}

/** A mixed store trip and its charge, for the receipt-split tests. */
export function addTargetTrip(api: ReturnType<typeof inMemoryMoneyApi>, { charges = 1 }: { charges?: number } = {}): void {
  for (let i = 1; i <= charges; i++) api.txs.unshift({ ...tx(`t-target${i}`, `2026-11-2${i}`, "Target", -1100), description: "TARGET T-1234" });
  api.receipts.push({
    receipt: { id: "r1", store: "Target", date: "2026-11-21", totalCents: 1100 },
    lines: [
      { line: 1, name: "WHOLE MILK", priceCents: 400, food: "Whole milk", tax: false, categoryId: "c-groceries" },
      { line: 2, name: "GG PASTA", priceCents: 200, food: null, tax: false, categoryId: "c-household" },
      { line: 3, name: "DISH SOAP", priceCents: 400, food: null, tax: false, categoryId: "c-household" },
      { line: 4, name: "SALES TAX", priceCents: 100, food: null, tax: true, categoryId: null },
    ],
  });
}

/** A money API held in memory, for the screen tests. Splits are checked the way the API checks them. */
export function inMemoryMoneyApi(): MoneyApi & { txs: MoneyTransaction[]; cats: MoneyCategory[]; ruleList: MoneyRule[]; receipts: HeldReceipt[]; confirmed: { receiptId: string; request: ReceiptSplitRequest }[] } {
  let next = 1;
  /** Groups lines by category; the tax all goes on the first part, which is enough for the screen. */
  function propose(receiptId: string, request: ReceiptSplitRequest): ReceiptSplitProposal {
    const held = api.receipts.find((r) => r.receipt.id === receiptId);
    const charge = api.txs.find((t) => t.id === request.transactionId);
    if (!held || !charge) throw new MoneyApiError(404, "There's no such receipt.");
    const lines = held.lines.map((l) => ({ ...l, categoryId: request.choices?.find((c) => c.line === l.line)?.categoryId ?? l.categoryId }));
    const kept = lines.filter((l) => !l.tax);
    const extraCents = held.receipt.totalCents - kept.reduce((sum, l) => sum + l.priceCents, 0);
    const unchosen = kept.find((l) => l.categoryId === null);
    if (unchosen) return { receipt: held.receipt, transaction: structuredClone(charge), lines, parts: [], extraCents, problem: `Choose a category for line ${unchosen.line}.`, confirmed: false };
    const parts: ReceiptSplitProposal["parts"] = [];
    for (const l of kept) {
      let part = parts.find((p) => p.categoryId === l.categoryId);
      if (!part) {
        part = { categoryId: l.categoryId!, category: api.cats.find((c) => c.id === l.categoryId)?.name ?? "?", lines: [], linesCents: 0, extraCents: parts.length === 0 ? extraCents : 0, amountCents: 0 };
        parts.push(part);
      }
      part.lines.push(l.line);
      part.linesCents += l.priceCents;
    }
    for (const p of parts) p.amountCents = -(p.linesCents + p.extraCents);
    return { receipt: held.receipt, transaction: structuredClone(charge), lines, parts, extraCents, problem: null, confirmed: false };
  }
  const api: ReturnType<typeof inMemoryMoneyApi> = {
    txs: sampleTransactions(),
    cats: sampleCategories(),
    ruleList: [],
    receipts: [],
    confirmed: [],
    async waitingReceipts() {
      return api.receipts.map((r) => ({
        ...r.receipt,
        matches: structuredClone(api.txs.filter((t) => t.payee === r.receipt.store && t.amountCents === -r.receipt.totalCents)),
      }));
    },
    async proposeReceiptSplit(receiptId, request) {
      return propose(receiptId, request);
    },
    async confirmReceiptSplit(receiptId, request) {
      const { parts } = propose(receiptId, request);
      api.confirmed.push({ receiptId, request: structuredClone(request) });
      api.receipts = api.receipts.filter((r) => r.receipt.id !== receiptId);
      return parts.length === 1 ? api.setCategory(request.transactionId, parts[0]!.categoryId) : api.setSplits(request.transactionId, parts.map((p) => ({ categoryId: p.categoryId, amountCents: p.amountCents })));
    },
    async transactions(options = {}) {
      const all = structuredClone(api.txs);
      return options.uncategorized ? all.filter((t) => t.categoryId === null && t.splits.length === 0) : all;
    },
    async setCategory(id, categoryId) {
      const t = api.txs.find((x) => x.id === id);
      if (!t) throw new MoneyApiError(404, "There's no such transaction.");
      const cat = api.cats.find((c) => c.id === categoryId);
      Object.assign(t, { categoryId: cat?.id ?? null, category: cat?.name ?? null, categorySource: cat ? "manual" : null, splits: [] });
      return structuredClone(t);
    },
    async setSplits(id, splits) {
      const t = api.txs.find((x) => x.id === id);
      if (!t) throw new MoneyApiError(404, "There's no such transaction.");
      const total = splits.reduce((sum, s) => sum + s.amountCents, 0);
      if (splits.length > 0 && total !== t.amountCents) throw new MoneyApiError(400, "The splits must add up to the transaction.");
      t.splits = splits.map((s) => ({ ...s, category: api.cats.find((c) => c.id === s.categoryId)?.name ?? "?" }));
      Object.assign(t, { categoryId: null, category: null, categorySource: null });
      return structuredClone(t);
    },
    async categories() {
      return structuredClone(api.cats);
    },
    async addCategory(name, kind = "spending") {
      const cat: MoneyCategory = { id: `c-new${next++}`, name: name.trim(), kind };
      api.cats.push(cat);
      return { ...cat };
    },
    async setCategoryKind(categoryId, kind) {
      const cat = api.cats.find((c) => c.id === categoryId);
      if (!cat) throw new MoneyApiError(404, "There's no such category.");
      cat.kind = kind;
      return { ...cat };
    },
    async rules() {
      return structuredClone(api.ruleList);
    },
    async addRule(rule) {
      const saved: MoneyRule = {
        ...rule,
        id: `r${next++}`,
        position: api.ruleList.length + 1,
        category: api.cats.find((c) => c.id === rule.categoryId)?.name ?? "?",
      };
      api.ruleList.push(saved);
      return { ...saved };
    },
    async removeRule(ruleId) {
      api.ruleList = api.ruleList.filter((r) => r.id !== ruleId);
    },
    async reorderRules(ruleIds) {
      api.ruleList = ruleIds.map((id, i) => ({ ...api.ruleList.find((r) => r.id === id)!, position: i + 1 }));
      return structuredClone(api.ruleList);
    },
    async applyRules() {
      let categorized = 0;
      for (const t of api.txs) {
        if (t.categorySource === "manual" || t.splits.length > 0) continue;
        const rule = api.ruleList.find((r) => (r.field === "payee" ? t.payee : t.description).toLowerCase().includes(r.pattern.toLowerCase()));
        if (rule && t.categoryId !== rule.categoryId) {
          Object.assign(t, { categoryId: rule.categoryId, category: rule.category, categorySource: "rule" });
          categorized++;
        }
      }
      return { categorized };
    },
  };
  return api;
}
