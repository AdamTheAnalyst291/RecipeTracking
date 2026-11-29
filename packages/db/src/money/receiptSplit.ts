/** One receipt line and the category it goes in (null while the person hasn't chosen one). */
export interface LineCategory {
  line: number;
  /** Cents paid for the whole line; below 0 for a discount. */
  priceCents: number;
  categoryId: string | null;
}

/** One category's share of the charge. */
export interface ProposedPart {
  categoryId: string;
  /** The receipt lines in it, in receipt order. */
  lines: number[];
  /** What those lines add up to. */
  linesCents: number;
  /** Its share of the difference between the receipt's total and its lines (tax, mostly). */
  extraCents: number;
  /** linesCents + extraCents, with the transaction's sign: the split part to save. */
  amountCents: number;
}

export interface Proposal {
  /** In the order each category first appears on the receipt. Empty when there's a problem. */
  parts: ProposedPart[];
  /** The receipt's total less its lines: tax, or below 0 when the lines come to more. */
  extraCents: number;
  /** Why no split can be proposed, worded for the person; null when it can. */
  problem: string | null;
}

const listed = (lines: number[]) => (lines.length === 1 ? `${lines[0]}` : `${lines.slice(0, -1).join(", ")} and ${lines.at(-1)}`);

/**
 * Splits a charge of `amountCents` (money out, so below 0) across the categories of its
 * receipt's lines. Each category gets its lines' subtotal plus a share of the extra (the
 * receipt's total less its lines, which is tax, or a discount not on its own line) in
 * proportion to that subtotal. Shares are whole cents: each is rounded down and the cents left
 * over go one each to the largest remainders, earliest category first on a tie, so the parts
 * add up exactly to the charge. Pure: nothing is read or saved.
 */
export function proposeSplit(amountCents: number, totalCents: number, lines: readonly LineCategory[]): Proposal {
  const linesTotal = lines.reduce((sum, l) => sum + l.priceCents, 0);
  const extraCents = totalCents - linesTotal;
  const refuse = (problem: string): Proposal => ({ parts: [], extraCents, problem });
  if (amountCents >= 0 || amountCents !== -totalCents) return refuse("The charge isn't the receipt's total.");
  if (lines.length === 0) return refuse("The receipt has no lines to split.");
  const unchosen = lines.find((l) => l.categoryId === null);
  if (unchosen) return refuse(`Choose a category for line ${unchosen.line}.`);

  const groups = new Map<string, { lines: number[]; linesCents: number }>();
  for (const l of lines) {
    const group = groups.get(l.categoryId!) ?? { lines: [], linesCents: 0 };
    group.lines.push(l.line);
    group.linesCents += l.priceCents;
    groups.set(l.categoryId!, group);
  }
  const empty = [...groups.values()].find((g) => g.linesCents <= 0);
  if (empty) {
    return refuse(
      empty.lines.length === 1
        ? `Line ${empty.lines[0]} comes to nothing or less in its category; move it to a category with other lines.`
        : `Lines ${listed(empty.lines)} come to nothing or less in their category; move them to a category with other lines.`,
    );
  }

  // Every subtotal is above 0, so linesTotal is too. Shares are worked out on the extra's size
  // and given its sign afterwards, so rounding treats tax and an over-count the same way.
  const entries = [...groups.entries()];
  const size = Math.abs(extraCents);
  const exact = entries.map(([, g]) => (size * g.linesCents) / linesTotal);
  const shares = exact.map(Math.floor);
  let left = size - shares.reduce((sum, s) => sum + s, 0);
  const byRemainder = exact.map((x, i) => ({ i, remainder: x - Math.floor(x) })).sort((a, b) => b.remainder - a.remainder || a.i - b.i);
  for (const { i } of byRemainder) {
    if (left === 0) break;
    shares[i]! += 1;
    left--;
  }

  const sign = Math.sign(extraCents);
  const parts = entries.map(([categoryId, g], i): ProposedPart => {
    const extra = sign * shares[i]! || 0;
    return { categoryId, lines: g.lines, linesCents: g.linesCents, extraCents: extra, amountCents: -(g.linesCents + extra) };
  });
  const zero = parts.find((p) => p.amountCents >= 0);
  if (zero) return refuse(`Lines ${listed(zero.lines)} come to nothing once the total is shared out; move them to another category.`);
  return { parts, extraCents, problem: null };
}
