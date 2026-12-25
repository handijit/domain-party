import type { Kurus } from "@handijitcom/decimal";

import type { DebtPart, DueBasis, DuePart } from "../../types/ledger";
import { overdueDaysOf } from "./account-statement";
import { dueDaySql } from "./due-day-sql";

/** A part as `party_item_due.parts` keeps it: `after` is what the parts due later hold together. */
type StoredDuePart = DuePart & { readonly after: number };

/** The parts in the order of their days, those of one day put together. */
const arrangeDueParts = (parts: readonly DuePart[]): DuePart[] => {
  const byDay = new Map<string, number>();
  for (const { dueOn, amount } of parts)
    byDay.set(dueOn, (byDay.get(dueOn) ?? 0) + amount);
  return [...byDay]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([dueOn, amount]) => ({ dueOn, amount: amount as Kurus }));
};

/**
 * The parts of a debt whose amount is now `amount`: the days stay, and the difference is the last
 * part's. A part the debt no longer reaches goes.
 */
const fitDueParts = (parts: readonly DuePart[], amount: number): DuePart[] => {
  let left = amount;
  return parts.flatMap(({ dueOn, amount: held }, index) => {
    const taken = index === parts.length - 1 ? left : Math.min(held, left);
    left -= taken;
    return taken === 0 ? [] : [{ dueOn, amount: taken as Kurus }];
  });
};

/** Splits a debt's parts over the movements it is written in, the earliest days on the first. */
const spreadDueParts = (
  parts: readonly DuePart[],
  amounts: readonly number[]
): DuePart[][] => {
  const total = amounts.reduce((sum, amount) => sum + amount, 0);
  const rest = fitDueParts([...parts].reverse(), total).reverse();
  return amounts.map((amount) => {
    let left = amount;
    const own: DuePart[] = [];
    while (left > 0) {
      const { dueOn, amount: held } = rest[0] as DuePart;
      const taken = Math.min(held, left);
      own.push({ dueOn, amount: taken as Kurus });
      left -= taken;
      if (taken === held) rest.shift();
      else rest[0] = { dueOn, amount: (held - taken) as Kurus };
    }
    return own;
  });
};

const storeDueParts = (parts: readonly DuePart[]): StoredDuePart[] => {
  let after = parts.reduce((sum, { amount }) => sum + amount, 0);
  return parts.map(({ dueOn, amount }) => {
    after -= amount;
    return { dueOn, amount, after };
  });
};

/** What is open of each part: what is paid of the debt closed the earliest days first. */
const openDueParts = (
  parts: readonly StoredDuePart[],
  openAmount: number,
  today: string
): DebtPart[] =>
  parts.map(({ dueOn, amount, after }) => {
    const open = Math.max(0, Math.min(amount, openAmount - after));
    const overdueDays = open === 0 ? 0 : overdueDaysOf(dueOn, today);
    return {
      dueOn,
      amount,
      openAmount: open as Kurus,
      overdue: overdueDays > 0,
      overdueDays,
    };
  });

/** What `duePartsSql` answers: pieces of a query over `party_open_item o` and its `party_item_due d`. */
type DuePartsSql = {
  /** Comes after the join of `d`: a row for each part, one for a debt without parts. */
  readonly join: string;
  /** The day the row is late from, or null. */
  readonly day: string;
  /** What is open on the row; 0 for a part that is paid, which a query leaves out (`> 0`). */
  readonly open: string;
};

/**
 * The parts a debt is due in (`setDue({ movementId, parts })`), as SQL for a report's source or a
 * host's query of open or late debts. Of a debt without parts the row is the debt itself:
 * `dueDaySql(dueBy, "o")` and `o.open_amount`.
 */
const duePartsSql = (dueBy: DueBasis): DuePartsSql => ({
  join: "LEFT JOIN party_due_part p ON p.movement_id = o.movement_id",
  day: `COALESCE(p.due_on, ${dueDaySql(dueBy, "o")})`,
  open: `CASE WHEN p.due_on IS NULL THEN o.open_amount
    ELSE MAX(0, MIN(p.amount, o.open_amount - p.after)) END`,
});

export type { DuePartsSql, StoredDuePart };
export {
  arrangeDueParts,
  duePartsSql,
  fitDueParts,
  openDueParts,
  spreadDueParts,
  storeDueParts,
};
