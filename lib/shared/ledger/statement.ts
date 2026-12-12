import type { Kurus } from "@handijitcom/decimal";

import type { AccountId } from "../../types/ids";
import type { Movement, Statement, StatementLine } from "../../types/ledger";

/** What `buildStatement` takes. */
type StatementInput = {
  accountId: AccountId;
  currency: string;
  /** Amounts in kuruş of TRY (`amountBase`) instead of the account's currency. */
  inBase: boolean;
  from: string | null;
  to: string | null;
  /** The balance before `from`. */
  opening: Kurus;
  /** The period's movements, in the order to print (date, then id). */
  movements: readonly Movement[];
};

/**
 * A statement from the balance brought forward and the period's movements: each line's debit
 * or credit and the running balance after it (debit minus credit; above zero the account owes
 * us), the period's totals and the closing balance.
 */
const buildStatement = ({
  accountId,
  currency,
  inBase,
  from,
  to,
  opening,
  movements,
}: StatementInput): Statement => {
  let balance: number = opening;
  let debitTotal = 0;
  let creditTotal = 0;
  const lines: StatementLine[] = movements.map((movement) => {
    const amount = inBase ? movement.amountBase : movement.amount;
    const debit = movement.side === "debit" ? amount : 0;
    const credit = movement.side === "credit" ? amount : 0;
    balance += debit - credit;
    debitTotal += debit;
    creditTotal += credit;
    return {
      movement,
      debit: debit as Kurus,
      credit: credit as Kurus,
      balance: balance as Kurus,
    };
  });
  return {
    accountId,
    currency,
    inBase,
    from,
    to,
    opening,
    lines,
    debitTotal: debitTotal as Kurus,
    creditTotal: creditTotal as Kurus,
    closing: balance as Kurus,
  };
};

/** Amount-weighted average of day counts, rounded to one decimal; null without weight. */
const weightedAverageDays = (
  parts: readonly { days: number; weight: number }[]
): number | null => {
  let weight = 0;
  let sum = 0;
  for (const part of parts) {
    weight += part.weight;
    sum += part.days * part.weight;
  }
  return weight === 0 ? null : Math.round((sum / weight) * 10) / 10;
};

export type { StatementInput };
export { buildStatement, weightedAverageDays };
