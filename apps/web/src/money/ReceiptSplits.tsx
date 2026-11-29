import type { MoneyCategory, MoneyTransaction, ReceiptSplitProposal, ReceiptSplitRequest, WaitingReceipt } from "@kitchen/shared";
import { useEffect, useState } from "react";
import type { MoneyApi } from "./api.js";
import { centsText } from "./format.js";

const reasonOf = (error: unknown) => (error instanceof Error && error.message ? error.message : "Something went wrong.");
/** What the API is asked for: the charge, and the person's line choices. */
const splitRequest = (chargeId: string, choices: ReadonlyMap<number, string>): ReceiptSplitRequest => ({
  transactionId: chargeId,
  choices: [...choices].map(([line, categoryId]) => ({ line, categoryId })),
});
const partsText = (t: MoneyTransaction) => t.splits.map((s) => `${s.category} ${centsText(s.amountCents)}`).join(" · ") || (t.category ?? "");

/**
 * Receipt-matched splits (card $4, ADR-27): a saved receipt is matched to its bank charge and the
 * charge is split by the receipt's lines. Nothing changes until the person presses Confirm, and
 * then only the charge's categories do.
 */
export function ReceiptSplits({ api, cats, onSplit }: { api: MoneyApi; cats: MoneyCategory[]; onSplit: (saved: MoneyTransaction) => void }) {
  const [receipts, setReceipts] = useState<WaitingReceipt[] | undefined>(undefined);
  const [open, setOpen] = useState<{ receipt: WaitingReceipt; charge: MoneyTransaction } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.waitingReceipts().then(
      (r) => !cancelled && setReceipts(r),
      (error: unknown) => {
        if (cancelled) return;
        setReceipts([]);
        setProblem(reasonOf(error));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api]);

  return (
    <>
      <h3>Receipts</h3>
      <p className="money-meta">A saved receipt can split its store charge by what was bought. Nothing changes until you confirm.</p>
      {problem && (
        <p role="alert" className="money-problem">
          {problem}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {receipts === undefined && <p>Loading receipts…</p>}
      {receipts?.length === 0 && !problem && <p>No receipts waiting to be split.</p>}
      {receipts?.map((r) => (
        <article key={r.id} className="money-tx" aria-label={`${r.store} receipt ${r.date}`}>
          <h4>
            {r.store} · {r.date} · {centsText(r.totalCents, { sign: false })}
          </h4>
          {r.matches.length === 0 && <p className="money-meta">No matching charge yet. It shows here once the bank sends a {r.store} charge of this total.</p>}
          {r.matches.length > 1 && <p className="money-meta">{r.matches.length} charges match. Choose the one this receipt was.</p>}
          {r.matches.map((t) => (
            <button key={t.id} type="button" onClick={() => setOpen({ receipt: r, charge: t })}>
              Split the charge on {t.date} · {t.account} · {centsText(t.amountCents)}
            </button>
          ))}
          {open?.receipt.id === r.id && (
            <Proposal
              api={api}
              cats={cats}
              receipt={r}
              charge={open.charge}
              onCancel={() => setOpen(null)}
              onConfirmed={(saved) => {
                setOpen(null);
                setReceipts((list) => list?.filter((x) => x.id !== r.id));
                setNotice(`Split ${r.store} ${centsText(saved.amountCents)}: ${partsText(saved)}.`);
                onSplit(saved);
              }}
            />
          )}
        </article>
      ))}
    </>
  );
}

function Proposal(props: {
  api: MoneyApi;
  cats: MoneyCategory[];
  receipt: WaitingReceipt;
  charge: MoneyTransaction;
  onCancel: () => void;
  onConfirmed: (saved: MoneyTransaction) => void;
}) {
  const { api, cats, receipt, charge } = props;
  const [choices, setChoices] = useState<Map<number, string>>(new Map());
  const [proposal, setProposal] = useState<ReceiptSplitProposal | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** A proposal for the latest choices is on its way; Confirm waits for it, so what's confirmed is what's shown. */
  const [loading, setLoading] = useState(true);

  // The proposal is worked out again by the API on every change; that reads only.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.proposeReceiptSplit(receipt.id, splitRequest(charge.id, choices)).then(
      (p) => {
        if (cancelled) return;
        setProposal(p);
        setProblem(null);
        setLoading(false);
      },
      (error: unknown) => {
        if (cancelled) return;
        setProblem(reasonOf(error));
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, receipt.id, charge.id, choices]);

  const confirm = async () => {
    setBusy(true);
    try {
      props.onConfirmed(await api.confirmReceiptSplit(receipt.id, splitRequest(charge.id, choices)));
    } catch (error) {
      setProblem(reasonOf(error));
      setBusy(false);
    }
  };

  const blocked = proposal?.problem ?? problem;
  return (
    <fieldset className="money-split">
      <legend>
        Proposed split of {receipt.store} {centsText(charge.amountCents)}
      </legend>
      {proposal === undefined && !problem && <p>Working out the split…</p>}
      {proposal && (
        <>
          <ul className="money-list" aria-label="Receipt lines">
            {proposal.lines.map((l) => (
              <li key={l.line} className="money-part">
                <span>
                  {l.line}. {l.name} {centsText(l.priceCents, { sign: false })}
                  {l.tax && " · tax, shared out"}
                </span>
                {!l.tax && (
                  <select
                    aria-label={`Category for ${l.name}`}
                    value={l.categoryId ?? ""}
                    disabled={busy}
                    onChange={(e) => setChoices((c) => new Map(c).set(l.line, e.target.value))}
                  >
                    <option value="" disabled>
                      Choose…
                    </option>
                    {cats.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                )}
              </li>
            ))}
          </ul>
          <ul className="money-list" aria-label="Split parts">
            {proposal.parts.map((p) => (
              <li key={p.categoryId}>
                <strong>
                  {p.category} {centsText(p.amountCents)}
                </strong>
                <span className="money-meta">
                  {" "}
                  lines {centsText(p.linesCents, { sign: false })}
                  {p.extraCents !== 0 && ` ${p.extraCents > 0 ? "+" : "−"} ${centsText(Math.abs(p.extraCents), { sign: false })} tax and rounding`}
                </span>
              </li>
            ))}
          </ul>
          {(proposal.transaction.splits.length > 0 || proposal.transaction.category) && !proposal.confirmed && (
            <p className="money-meta">Confirming replaces what the charge has now: {partsText(proposal.transaction)}.</p>
          )}
          {proposal.parts.length > 0 && <p className="money-left">Adds up to the charge, {centsText(proposal.parts.reduce((sum, p) => sum + p.amountCents, 0))}.</p>}
        </>
      )}
      {blocked && (
        <p role="alert" className="money-problem">
          {blocked}
        </p>
      )}
      <div className="money-split-actions">
        <button type="button" disabled={busy || loading || !proposal || blocked !== null} onClick={() => void confirm()}>
          Confirm split
        </button>
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </fieldset>
  );
}
