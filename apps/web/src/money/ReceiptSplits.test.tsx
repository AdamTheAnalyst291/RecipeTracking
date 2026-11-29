// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Money } from "./Money.js";
import { addTargetTrip, inMemoryMoneyApi } from "./test-api.js";
import { inMemoryBudgetApi } from "./test-budget-api.js";

afterEach(cleanup);
vi.setConfig({ testTimeout: 20_000 });

async function openReceipts(setup: (api: ReturnType<typeof inMemoryMoneyApi>) => void = (api) => addTargetTrip(api)) {
  const api = inMemoryMoneyApi();
  setup(api);
  const user = userEvent.setup();
  render(<Money api={api} budgets={inMemoryBudgetApi()} today="2026-11-27" />);
  await screen.findByText("Sample Grocer");
  await user.click(screen.getByRole("tab", { name: "Receipts" }));
  return { api, user };
}
const receipt = () => screen.findByRole("article", { name: /Target receipt/ });

describe("the money screen: receipt-matched splits", () => {
  it("shows a receipt's matching charge and its proposed split, and changes nothing until confirmed", async () => {
    const { api, user } = await openReceipts();
    const card = await receipt();
    expect(within(card).getByText("Target · 2026-11-21 · $11.00")).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: /Split the charge on 2026-11-21/ }));

    const proposal = await screen.findByRole("group", { name: "Proposed split of Target −$11.00" });
    expect(within(proposal).getByText("Groceries −$5.00")).toBeTruthy();
    expect(within(proposal).getByText("Household −$6.00")).toBeTruthy();
    expect(within(proposal).getByText(/SALES TAX.*shared out/)).toBeTruthy();
    expect(within(proposal).getByText("Adds up to the charge, −$11.00.")).toBeTruthy();
    expect(api.confirmed).toEqual([]);
    expect(api.txs.find((t) => t.id === "t-target1")).toMatchObject({ categoryId: null, splits: [] });
  });

  it("moves a line to another category, then saves exactly that split once confirmed", async () => {
    const { api, user } = await openReceipts();
    await user.click(within(await receipt()).getByRole("button", { name: /Split the charge/ }));
    const proposal = await screen.findByRole("group", { name: /Proposed split/ });
    await user.selectOptions(within(proposal).getByLabelText("Category for GG PASTA"), "Groceries");
    await within(proposal).findByText("Groceries −$7.00");
    expect(api.confirmed).toEqual([]);

    await user.click(within(proposal).getByRole("button", { name: "Confirm split" }));

    await vi.waitFor(() => expect(api.confirmed).toEqual([{ receiptId: "r1", request: { transactionId: "t-target1", choices: [{ line: 2, categoryId: "c-groceries" }] } }]));
    expect(api.txs.find((t) => t.id === "t-target1")?.splits.map((s) => [s.category, s.amountCents])).toEqual([
      ["Groceries", -700],
      ["Household", -400],
    ]);
    expect(await screen.findByText("Split Target −$11.00: Groceries −$7.00 · Household −$4.00.")).toBeTruthy();
    expect(screen.queryByRole("article", { name: /Target receipt/ })).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Transactions" }));
    expect(within(screen.getByRole("listitem", { name: /^Target/ })).getByText("Groceries −$7.00 · Household −$4.00")).toBeTruthy();
  });

  it("lists every matching charge to choose from rather than picking one", async () => {
    await openReceipts((api) => addTargetTrip(api, { charges: 2 }));
    const card = await receipt();
    expect(within(card).getByText("2 charges match. Choose the one this receipt was.")).toBeTruthy();
    expect(within(card).getAllByRole("button", { name: /Split the charge on/ })).toHaveLength(2);
  });

  it("says when no charge matches yet", async () => {
    await openReceipts((api) => addTargetTrip(api, { charges: 0 }));
    expect(within(await receipt()).getByText(/No matching charge yet/)).toBeTruthy();
  });

  it("warns when confirming would replace the category the charge already has", async () => {
    const { user } = await openReceipts((a) => {
      addTargetTrip(a);
      Object.assign(a.txs[0]!, { categoryId: "c-household", category: "Household", categorySource: "manual" });
    });
    await user.click(within(await receipt()).getByRole("button", { name: /Split the charge/ }));
    const proposal = await screen.findByRole("group", { name: /Proposed split/ });
    expect(await within(proposal).findByText("Confirming replaces what the charge has now: Household.")).toBeTruthy();
  });

  it("won't confirm while a line has no category", async () => {
    const { api, user } = await openReceipts((a) => {
      addTargetTrip(a);
      a.receipts[0]!.lines[2]!.categoryId = null;
    });
    await user.click(within(await receipt()).getByRole("button", { name: /Split the charge/ }));
    const proposal = await screen.findByRole("group", { name: /Proposed split/ });
    expect(within(proposal).getByText("Choose a category for line 3.")).toBeTruthy();
    expect((within(proposal).getByRole("button", { name: "Confirm split" }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.confirmed).toEqual([]);
  });
});
