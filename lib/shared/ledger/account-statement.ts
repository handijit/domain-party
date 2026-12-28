import { daysUntil } from "@handijitcom/app-kit";
import type { Kurus } from "@handijitcom/decimal";

import type { AccountId } from "../../types/ids";
import type {
  AccountStatement,
  AccountStatementRow,
  Movement,
} from "../../types/ledger";
import { movementKindLabel } from "../format/labels";
import { PARTY_RECORD_TYPES } from "./movement-kinds";
import { PARTY_TEXTS } from "../texts/party.texts";
import type { PartyTexts } from "../texts/party.texts";

/**
 * Days a payment day (vade) is past on `today`: 0 without one, on the day itself or before it.
 * A debt with no payment day agreed is never overdue (ORTAK §17).
 */
const overdueDaysOf = (dueOn: string | null, today: string): number =>
  dueOn === null ? 0 : Math.max(0, -daysUntil(dueOn, today));

/** What `buildAccountStatement` takes. */
type AccountStatementInput = {
  accountId: AccountId;
  currency: string;
  from: string | null;
  to: string | null;
  /** The balance before `from`. */
  opening: Kurus;
  /** The period's live movements, in the order to show (date, then age). */
  movements: readonly Movement[];
  /** When each movement's source was first posted; default the movement's own moment. */
  postedAt?: ReadonlyMap<string, string>;
  /** The movements of records cancelled for good, by id: their rows say so. */
  cancelled?: ReadonlySet<string>;
  texts?: PartyTexts;
};

/**
 * The customer's statement (hesap dökümü, UX madde 8) from the balance before the period and its
 * live movements: one row per movement with the document it opens (its source, or the movement
 * itself), its label (the reference, or the kind's name: `Devir`, `Tahsilat`), its debit or
 * credit and the debt-positive running balance after it.
 */
const buildAccountStatement = ({
  accountId,
  currency,
  from,
  to,
  opening,
  movements,
  postedAt,
  cancelled,
  texts = PARTY_TEXTS,
}: AccountStatementInput): AccountStatement => {
  let balance: number = opening;
  let debitTotal = 0;
  let creditTotal = 0;
  const rows: AccountStatementRow[] = movements.map((movement) => {
    const debit = movement.side === "debit" ? movement.amount : 0;
    const credit = movement.side === "credit" ? movement.amount : 0;
    balance += debit - credit;
    debitTotal += debit;
    creditTotal += credit;
    return {
      id: movement.id,
      date: movement.date,
      kind: movement.kind,
      documentType: movement.sourceType ?? PARTY_RECORD_TYPES.movement,
      documentId: movement.sourceId ?? movement.id,
      documentLabel:
        movement.reference === ""
          ? movementKindLabel(movement.kind, texts)
          : movement.reference,
      ...(movement.description === undefined || movement.description === ""
        ? {}
        : { description: movement.description }),
      ...(movement.reversalOf === null ? {} : { isReversal: true as const }),
      ...(cancelled?.has(movement.id) === true && movement.reversalOf === null
        ? { isCancelled: true as const }
        : {}),
      debit: debit as Kurus,
      credit: credit as Kurus,
      runningBalance: balance as Kurus,
      postedAt: postedAt?.get(movement.id) ?? movement.createdAt,
    };
  });
  return {
    accountId,
    currency,
    from,
    to,
    opening,
    rows,
    debitTotal: debitTotal as Kurus,
    creditTotal: creditTotal as Kurus,
    closing: balance as Kurus,
  };
};

export type { AccountStatementInput };
export { buildAccountStatement, overdueDaysOf };
