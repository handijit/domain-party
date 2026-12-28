import type { Kurus } from "@handijitcom/decimal";

import type { AccountStatement, AccountStatementRow } from "../../types/ledger";
import { movementKindLabel } from "../format/labels";
import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";

/** A document as a row of the customer's statement names it. */
type StatementDocumentName = {
  /** What it is, for the screen that opens it (`workOrder`, `invoice`, `collection`, `opening`). */
  readonly document: string;
  /** Its id. */
  readonly documentId: string;
  /** Its own number as its page names it. */
  readonly number: string;
  /** The document in words, for the printout ("İş emri IE000041"). */
  readonly label: string;
  /** The day it is to be paid by (1.20); the printout has the column once a row says one. */
  readonly dueOn?: string | null;
};
/** Names the document of a ledger row, or null when it is gone (the row is then named by its kind). */
type StatementSource = (
  documentId: string,
  row: AccountStatementRow
) => StatementDocumentName | null;
/** How each source type of the host names its documents (`workorder.work_order` → …). */
type StatementSources = ReadonlyMap<string, StatementSource>;
/**
 * A document the statement shows without an amount: one of work whose debt is a row already (an
 * invoice of a work order writes no second debt, ORTAK §17).
 */
type StatementDocument = StatementDocumentName & {
  readonly id: string;
  /** `YYYY-MM-DD`. */
  readonly date: string;
  /** When it was issued (ISO 8601 UTC): its place among the day's rows. */
  readonly postedAt: string;
};
/** A row of the customer's statement (Hesap), each opening its document. */
type CustomerStatementRow = StatementDocumentName & {
  /** The movement's id, or the document's. */
  readonly id: string;
  readonly date: string;
  readonly debit: Kurus;
  readonly credit: Kurus;
  /** What is owed after this row (debt positive). */
  readonly balance: Kurus;
  /** With `cancelled`: the record was cancelled for good; its cancelling is a row of its own. */
  readonly isCancelled?: true;
  /** With `cancelled`: the row takes another back. */
  readonly isReversal?: true;
};
/** The customer's statement: the account's rows with the documents among them. */
type CustomerStatement = Omit<AccountStatement, "rows"> & {
  readonly rows: readonly CustomerStatementRow[];
};
/** What `buildCustomerStatement` takes besides the account's statement. */
type CustomerStatementOptions = {
  sources?: StatementSources;
  /** In any order; one outside the statement's period is left out. */
  documents?: readonly StatementDocument[];
  /** The statement was asked with `cancelled`: the rows say what is cancelled and what cancels. */
  cancelled?: boolean;
  texts?: PartyTexts;
};

/** A row no source names: the devir, a collection's receipt or its cancelling, or the movement's kind. */
const nameByKind = (
  row: AccountStatementRow,
  texts: PartyTexts
): StatementDocumentName => {
  const kind = movementKindLabel(row.kind, texts);
  const isNumbered = row.documentLabel !== kind;
  const cancelled =
    row.isReversal === true ? texts.cancelledKinds[row.kind] : undefined;
  const words = cancelled ?? kind;
  return {
    document:
      row.kind === "opening"
        ? "opening"
        : row.kind === "payment"
          ? "payment"
          : row.credit > 0
            ? "collection"
            : "movement",
    documentId: row.documentId,
    number: row.kind === "opening" || !isNumbered ? words : row.documentLabel,
    label:
      row.kind === "opening" || !isNumbered
        ? words
        : `${words} ${row.documentLabel}`,
  };
};

/**
 * The customer's statement (hesap dökümü) from `ledger.accountStatement`'s answer: each row named
 * by its source, and the documents of no amount where they were issued among the day's rows,
 * each with what is owed after it.
 */
const buildCustomerStatement = (
  statement: AccountStatement,
  {
    sources = new Map(),
    documents = [],
    cancelled = false,
    texts = PARTY_TEXTS,
  }: CustomerStatementOptions = {}
): CustomerStatement => {
  const { from, to, opening } = statement;
  const momentOf = (row: { date: string; postedAt: string }): string =>
    `${row.date}|${row.postedAt}`;
  const waiting = documents
    .filter(
      ({ date }) =>
        (from === null || date >= from) && (to === null || date <= to)
    )
    .map((document) => ({ at: momentOf(document), document }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const rows: CustomerStatementRow[] = [];
  let balance = opening;
  const placeDocuments = (until: string | null): void => {
    for (;;) {
      const entry = waiting[0];
      if (entry === undefined || (until !== null && entry.at >= until)) return;
      const { id, date, document, documentId, dueOn, number, label } =
        entry.document;
      rows.push({
        id,
        date,
        document,
        documentId,
        number,
        label,
        ...(dueOn === undefined ? {} : { dueOn }),
        debit: 0 as Kurus,
        credit: 0 as Kurus,
        balance,
      });
      waiting.shift();
    }
  };
  for (const row of statement.rows) {
    placeDocuments(momentOf(row));
    balance = row.runningBalance;
    rows.push({
      id: row.id,
      date: row.date,
      ...(sources.get(row.documentType)?.(row.documentId, row) ??
        nameByKind(row, texts)),
      debit: row.debit,
      credit: row.credit,
      balance,
      ...(cancelled && row.isCancelled === true ? { isCancelled: true } : {}),
      ...(cancelled && row.isReversal === true ? { isReversal: true } : {}),
    });
  }
  placeDocuments(null);
  return { ...statement, rows };
};

export type {
  CustomerStatement,
  CustomerStatementOptions,
  CustomerStatementRow,
  StatementDocument,
  StatementDocumentName,
  StatementSource,
  StatementSources,
};
export { buildCustomerStatement };
