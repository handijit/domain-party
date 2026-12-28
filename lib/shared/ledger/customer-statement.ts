import type { Kurus } from "@handijitcom/decimal";

import type { AccountStatement, AccountStatementRow } from "../../types/ledger";
import { movementKindLabel } from "../format/labels";
import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";

/** The record a row is about (a vehicle's plate, a room, a member), and what opens its page. */
type StatementAbout = {
  readonly label: string;
  /** What it is and its id, for the screen that opens it. */
  readonly document?: string;
  readonly documentId?: string;
};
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
  /**
   * 1.28: what it is without its number ("İş emri", "Fatura", "Tahsilat", "İade"). Left out, it is read
   * from `label`: "Tahsilat · Nakit TH-1" is a "Tahsilat" described as "Nakit".
   */
  readonly type?: string;
  /** 1.28: the record it is about. */
  readonly about?: StatementAbout | null;
  /** 1.28: what was done, in one line; how the money came for a collection. */
  readonly description?: string;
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
  /** 1.28: the document's number for a column of its own; "" for one without a number. */
  readonly no?: string;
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

/** The columns of a row: what it is, its number, the record it is about and what was done. */
type StatementRowDetail = {
  readonly type: string;
  readonly no: string;
  readonly about: StatementAbout | null;
  readonly description: string;
};

/** Between the parts of a document's name ("Tahsilat · Nakit"). */
const PART = " · ";

/**
 * The columns of a row (1.28): its source's own words, else read from its name in words, so a
 * program that names its documents as before has them too.
 */
const statementRowDetail = (
  name: StatementDocumentName
): StatementRowDetail => {
  const words =
    name.number === "" ? name.label : name.label.replace(` ${name.number}`, "");
  const [type, ...rest] = words.split(PART) as [string, ...string[]];
  // A document without a number of its own is numbered by its words ("Devir").
  const isNumbered = name.number !== (name.type ?? type);
  return {
    type: name.type ?? type,
    no: isNumbered ? name.number : "",
    about: name.about ?? null,
    description:
      name.description ?? (name.type === undefined ? rest.join(PART) : ""),
  };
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
    type: words,
    ...(row.description === undefined ? {} : { description: row.description }),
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
        ...statementRowDetail(entry.document),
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
    const name =
      sources.get(row.documentType)?.(row.documentId, row) ??
      nameByKind(row, texts);
    rows.push({
      id: row.id,
      date: row.date,
      ...name,
      ...statementRowDetail(name),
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
  StatementAbout,
  StatementRowDetail,
  CustomerStatement,
  CustomerStatementOptions,
  CustomerStatementRow,
  StatementDocument,
  StatementDocumentName,
  StatementSource,
  StatementSources,
};
export { buildCustomerStatement, statementRowDetail };
