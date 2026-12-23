import { formatMoney } from "@handijitcom/app-kit";
import type { Kurus } from "@handijitcom/decimal";

import { balanceInWords } from "../format/balance-words";
import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";
import type {
  CustomerStatement,
  CustomerStatementRow,
} from "./customer-statement";

/** What `accountLine` takes besides the account's whole statement. */
type AccountLineInput = {
  /** What the document asks. */
  document: Kurus;
  /** The sources whose debt the document is (its work orders, itself); default none. */
  own?: readonly string[];
  /**
   * Whether a row was paid for this document whenever it came (its deposit): it counts as paid,
   * never as an older credit. Default none.
   */
  isOwnPayment?: (row: CustomerStatementRow) => boolean;
  /**
   * How much of a row's credit is still held for another document (a deposit nobody has set off yet):
   * it shows on that document only, never on this one. Default 0.
   */
  heldOf?: (row: CustomerStatementRow) => Kurus;
  /**
   * What was paid with the document itself: the account then holds only what was left of it.
   * Default 0.
   */
  paidNow?: Kurus;
  texts?: PartyTexts;
};
/**
 * The account line of a printed document (ORTAK §17): "Önceki borcunuz + Bu belge − Ödenen =
 * Toplam borcunuz", in words. `paid` is null when nothing was paid for the document or since it.
 */
type AccountLine = {
  readonly previous: string;
  readonly document: string;
  readonly paid: string | null;
  readonly total: string;
  /** The amount of a balance that is the customer's own, whose label then says so; null for a debt. */
  readonly credit: {
    readonly previous: string | null;
    readonly total: string | null;
  };
  /** The same as amounts, balances debt positive. */
  readonly amounts: {
    readonly previous: Kurus;
    readonly document: Kurus;
    readonly paid: Kurus;
    readonly total: Kurus;
  };
};

/**
 * The account line of a document given to the customer, told from the account's rows around the
 * document's own debt: the balance before its first posting, the document, what was paid since
 * then and the payments of its own whenever they came, and their sum. A later document's debt is
 * its own line's. A document not on the account (nothing posted yet) is in the balance now. The
 * statement is the whole account's (no period); without its `rows` the document is the latest thing
 * on the account, and `closing` the balance after it.
 */
const accountLine = (
  {
    rows = [],
    closing,
    currency,
  }: Pick<CustomerStatement, "closing" | "currency"> &
    Partial<Pick<CustomerStatement, "rows">>,
  {
    document,
    own = [],
    isOwnPayment = () => false,
    heldOf = () => 0 as Kurus,
    paidNow = 0 as Kurus,
    texts = PARTY_TEXTS,
  }: AccountLineInput
): AccountLine => {
  const isOwn = (row: CustomerStatementRow): boolean =>
    own.includes(row.documentId);
  const first = rows.findIndex((row) => isOwn(row) && row.debit > 0);
  let previous: number = closing - document + paidNow;
  let paid: number = paidNow;
  if (first === -1) {
    for (const row of rows)
      if (isOwnPayment(row)) {
        paid += row.credit;
        previous += row.credit;
      } else previous += heldOf(row);
  } else {
    const start = rows[first] as CustomerStatementRow;
    previous = start.balance - start.debit + start.credit;
    rows.forEach((row, index) => {
      if (isOwn(row)) return;
      if (isOwnPayment(row)) {
        paid += row.credit;
        if (index < first) previous += row.credit;
      } else if (index > first) paid += row.credit - heldOf(row);
      else previous += heldOf(row);
    });
  }
  const amounts = {
    previous: previous as Kurus,
    document,
    paid: paid as Kurus,
    total: (previous + document - paid) as Kurus,
  };
  const words = (balance: Kurus): string =>
    balanceInWords(balance, currency, texts);
  const credit = (balance: Kurus): string | null =>
    balance < 0 ? formatMoney(-balance as Kurus, currency) : null;
  return {
    previous: words(amounts.previous),
    document: formatMoney(document, currency),
    paid: paid === 0 ? null : formatMoney(amounts.paid, currency),
    total: words(amounts.total),
    credit: {
      previous: credit(amounts.previous),
      total: credit(amounts.total),
    },
    amounts,
  };
};

export type { AccountLine, AccountLineInput };
export { accountLine };
