import { formatDay, formatMoney } from "@handijitcom/app-kit";
import type { DataTable } from "@handijitcom/data";
import type { Kurus } from "@handijitcom/decimal";
import type { TemplateDefinition } from "@handijitcom/doc-template";
import { toUpperTr } from "@handijitcom/tr";
import { minorUnitOf } from "@handijitcom/tr-codes";

import { balanceInWords } from "../format/balance-words";
import { unitsOf } from "../io/units";
import { statementRowDetail } from "../ledger/customer-statement";
import type {
  CustomerStatement,
  CustomerStatementRow,
} from "../ledger/customer-statement";
import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";
import { templateText as text } from "./template-text";

/** The key the customer's statement is installed under unless the program has its own. */
const ACCOUNT_STATEMENT_TEMPLATE_KEY = "party.account-statement";

/** Whose account it is; what the business does not know of them is not printed. */
type StatementCustomer = {
  name: string;
  phone: string | null;
  /** 1.28: their tax or T.C. number. */
  taxNumber?: string | null;
  /** 1.28: their address in one line. */
  address?: string | null;
};

/** What `accountStatementData` takes. */
type AccountStatementDocumentInput = {
  statement: CustomerStatement;
  customer: StatementCustomer;
  /** `YYYY-MM-DD`: the last day of a period without an end. */
  today: string;
  /**
   * The account of one the company buys from (a supplier, the owner of goods on consignment): what
   * they billed is their "Alacak" and what was paid to them the "Ödenen" (1.17). Default false.
   */
  isSupplier?: boolean;
  /**
   * What is to be paid by today beside what is not due yet (1.20), told apart under the totals;
   * null or left out: nothing is (no instalments).
   */
  dues?: StatementDues | null;
  texts?: PartyTexts;
};
/** The two parts of a debt that is paid by instalments. */
type StatementDues = { readonly now: Kurus; readonly later: Kurus };
/** The data the customer's statement template (`accountStatementTemplate`) reads. */
type AccountStatementDocumentData = {
  /** The document's own name beside the letterhead, when the program's data has no `document.title`. */
  named: { title: string }[];
  customer: StatementCustomer;
  currency: string;
  /** "Başlangıçtan bugüne" or "01.11.2026 – 12.11.2026". */
  period: string;
  /** Every balance in words ("500,00 TL borçlu"). */
  opening: string;
  /** Whether anything was owed before the period: nothing carried has no row. */
  hasOpening: boolean;
  rows: (Omit<CustomerStatementRow, "about" | "balance"> & {
    /** The record's name; "" for none. */
    about: string;
    /** Both sides as the page writes them, what was paid below zero; "" for no amount. */
    amounts: { debit: string; credit: string };
    balance: string;
  })[];
  /** Which columns any row fills. */
  has: StatementColumns;
  totals: { debit: Kurus; credit: Kurus };
  closing: string;
  /** Whether the customer owes: only then the company's bank accounts are printed. */
  isOwedToUs: boolean;
  /** What the account closes with when it is the customer's own, whose label then says so. */
  closingCredit: string | null;
  /** The page takes a supplier's words (`supplierStatement` of the texts). */
  isSupplier: boolean;
  /** Whether a row says the day it is to be paid by: the table then has the column. */
  hasDueDays?: boolean;
  /** `dues` as amounts to print. */
  dues?: { now: string; later: string };
};

/** The columns a statement has only when a row fills them. */
type StatementColumns = { about: boolean; description: boolean };

/** Whether the statement's table has the payment days' column. */
const hasDueDays = ({ rows }: CustomerStatement): boolean =>
  rows.some(({ dueOn }) => (dueOn ?? null) !== null);

const columnsOf = ({ rows }: CustomerStatement): StatementColumns => {
  const details = rows.map(statementRowDetail);
  return {
    about: details.some(({ about }) => (about?.label ?? "") !== ""),
    description: details.some(({ description }) => description !== ""),
  };
};

/**
 * The customer's statement as the data its template reads; the program adds its own `company`
 * for the letterhead. A `document` of its own names the paper instead of "Hesap dökümü".
 */
const accountStatementData = ({
  statement,
  customer,
  today,
  isSupplier = false,
  dues = null,
  texts = PARTY_TEXTS,
}: AccountStatementDocumentInput): AccountStatementDocumentData => {
  const { from, to, currency } = statement;
  const words = (balance: Kurus): string =>
    balanceInWords(balance, currency, texts);
  const written = (amount: number): string =>
    amount === 0 ? "" : formatMoney(amount as Kurus, currency);
  return {
    named: [{ title: texts.accountStatement.title }],
    customer,
    currency,
    period:
      from === null && to === null
        ? texts.accountStatement.allTime
        : `${from === null ? "…" : formatDay(from)} – ${formatDay(to ?? today)}`,
    opening: words(statement.opening),
    hasOpening: statement.opening !== 0,
    rows: statement.rows.map((row) => {
      const detail = statementRowDetail(row);
      return {
        ...row,
        ...detail,
        about: detail.about?.label ?? "",
        amounts: {
          debit: written(isSupplier ? -row.debit : row.debit),
          credit: written(isSupplier ? row.credit : -row.credit),
        },
        balance: words(row.balance),
      };
    }),
    has: columnsOf(statement),
    totals: { debit: statement.debitTotal, credit: statement.creditTotal },
    // A total is an amount: an account that owes nothing says so, it does not say "–".
    closing:
      statement.closing === 0
        ? formatMoney(0 as Kurus, currency)
        : words(statement.closing),
    isOwedToUs: !isSupplier && statement.closing > 0,
    closingCredit:
      statement.closing < 0
        ? formatMoney(-statement.closing as Kurus, currency)
        : null,
    isSupplier,
    ...(hasDueDays(statement) ? { hasDueDays: true } : {}),
    ...(dues === null
      ? {}
      : {
          dues: {
            now: formatMoney(dues.now, currency),
            later: formatMoney(dues.later, currency),
          },
        }),
  };
};

/**
 * The letterhead with the program's own `document.title`, else with the name the data carries: the
 * loop's `document` is what the letterhead reads. Data of neither prints no name, as it did.
 */
const NAMED_LETTERHEAD =
  "{{#if document.title}}{{> letterhead}}{{else}}{{#each named as document}}{{> letterhead}}{{else}}{{> letterhead}}{{/each}}{{/if}}";

/** What `accountStatementTemplate` takes. */
type AccountStatementTemplateOptions = {
  /** Default `ACCOUNT_STATEMENT_TEMPLATE_KEY`; an engine that had its own keeps its key. */
  key?: string;
  /** What the account's owner is called ("Müşteri", "Danışan", "Veli"); default the texts'. */
  partyLabel?: string;
  /** What a supplier is called ("Araç sahibi"); default the texts' "Tedarikçi" (1.17). */
  supplierLabel?: string;
  /** 1.28: the heading of the record a row is about ("Plaka", "Oda"); default "İlgili kayıt". */
  aboutLabel?: string;
  /** A sentence under the totals (how the engine's debts arise); default none. */
  note?: string;
  texts?: PartyTexts;
};

/**
 * The customer's statement (hesap dökümü, A4) for `@handijitcom/doc-template`: whose account, the
 * period, the balance carried in, each document on one line (type, number, the record it is about,
 * what was done, amount, paid) with what is owed after it in words, the totals, and the company's bank
 * accounts for a customer who owes. The balance confirmation with due dates and rates is `statementTemplate`'s.
 */
const accountStatementTemplate = ({
  key = ACCOUNT_STATEMENT_TEMPLATE_KEY,
  partyLabel,
  supplierLabel,
  aboutLabel,
  note,
  texts = PARTY_TEXTS,
}: AccountStatementTemplateOptions = {}): TemplateDefinition => {
  const words = texts.accountStatement;
  const columns = texts.columns;
  const party = partyLabel ?? words.party;
  const theirs = texts.supplierStatement;
  const supplier = supplierLabel ?? theirs.party;
  /** The page's own word, or the one a supplier reads in its place. */
  const either = (word: string, supplierWord: string): string =>
    `{{#if isSupplier}}${text(supplierWord)}{{else}}${text(word)}{{/if}}`;
  /** A piece of the table only a statement with payment days has. */
  const whenDue = (cell: string): string => `{{#if hasDueDays}}${cell}{{/if}}`;
  /** A number or a plate stays on one line, unless the payment days need the page's width too. */
  const unbroken = (cell: string, look = "white-space:nowrap"): string =>
    `{{#if hasDueDays}}<td>${cell}</td>{{else}}<td style="${look}">${cell}</td>{{/if}}`;
  const whenAbout = (cell: string): string => `{{#if has.about}}${cell}{{/if}}`;
  const whenDescribed = (cell: string): string =>
    `{{#if has.description}}${cell}{{/if}}`;
  const labelled = (label: string, value: string, look = ""): string =>
    `<div class="hd-field${look}"><div class="hd-field__label">${label}</div><div class="hd-field__value">${value}</div></div>`;
  const field = (label: string, value: string, look = ""): string =>
    labelled(text(label), value, look);
  return {
    key,
    name: words.title,
    kind: "report",
    paper: "A4",
    source: `${NAMED_LETTERHEAD}<div class="hd-section">01 · ${either(toUpperTr(party), toUpperTr(supplier))}</div>
<div class="hd-boxes hd-boxes--3">
${labelled(either(party, supplier), "{{customer.name}}")}
{{#if customer.phone}}${field(columns.phone, "{{customer.phone | phone}}")}{{/if}}
{{#if customer.taxNumber}}${field(columns.taxNumber, "{{customer.taxNumber}}")}{{/if}}
{{#if customer.address}}${field(columns.address, "{{customer.address}}")}{{/if}}
${field(texts.statement.period, "{{period}}", " hd-field--key")}
</div>
<div class="hd-section">02 · ${text(toUpperTr(words.movements))}</div>
<table class="hd-table">
<thead><tr><th>${text(columns.date)}</th><th>${text(words.type)}</th><th>${text(words.number)}</th>${whenAbout(`<th>${text(aboutLabel ?? words.about)}</th>`)}${whenDescribed(`<th>${text(words.description)}</th>`)}${whenDue(`<th>${text(words.dueOn)}</th>`)}<th class="num">${either(words.amount, theirs.paid)}</th><th class="num">${either(words.paid, theirs.billed)}</th><th class="num">${either(words.left, theirs.left)}</th></tr></thead>
<tbody>
{{#if hasOpening}}<tr><td></td><td>${text(words.carried)}</td><td></td>${whenAbout("<td></td>")}${whenDescribed("<td></td>")}${whenDue("<td></td>")}<td class="num"></td><td class="num"></td><td class="num">{{opening}}</td></tr>{{/if}}
{{#each rows as row}}
<tr><td>{{row.date | day}}</td><td>{{row.type}}</td>${unbroken("{{row.no}}")}${whenAbout(unbroken("{{row.about}}", "min-width:20mm"))}${whenDescribed("<td>{{row.description}}</td>")}${whenDue("<td>{{#if row.dueOn}}{{row.dueOn | day}}{{/if}}</td>")}<td class="num">{{row.amounts.debit}}</td><td class="num">{{row.amounts.credit}}</td><td class="num">{{row.balance}}</td></tr>
{{else}}
<tr><td colspan="6" class="hd-muted">${text(texts.statement.empty)}</td></tr>
{{/each}}
</tbody>
</table>
<table class="hd-totals">
<tr><td>${either(words.debitTotal, theirs.paidTotal)}</td><td class="num">{{totals.debit | money:currency}}</td></tr>
<tr><td>${either(words.paidTotal, theirs.billedTotal)}</td><td class="num">{{totals.credit | money:currency}}</td></tr>
{{#if dues}}<tr><td>${text(words.dueNow)}</td><td class="num">{{dues.now}}</td></tr>
<tr><td>${text(words.dueLater)}</td><td class="num">{{dues.later}}</td></tr>
{{/if}}{{#if closingCredit}}<tr><td>${text(words.closingCredit)}</td><td class="num">{{closingCredit}}</td></tr>{{else}}<tr><td>${text(words.closing)}</td><td class="num">{{closing}}</td></tr>{{/if}}
</table>
${note === undefined ? "" : `<p class="hd-note">${text(note)}</p>\n`}{{#if isOwedToUs}}{{> payment}}{{/if}}{{> footer}}`,
  };
};

/**
 * Was the customer's older debt at the end of an invoice or a delivery slip. A document says its own
 * amount, what was taken and what is left of it; what the customer owes in all is on their
 * statement alone. Empty, and its name stays: an engine's template that ends with it prints no debt.
 */
const accountLinePartial = (texts?: PartyTexts): string => {
  void texts;
  return "";
};

/** `accountLinePartial`, empty as it is. */
const ACCOUNT_LINE_PARTIAL = accountLinePartial();

/** What `accountStatementFile` takes. */
type AccountStatementFileInput = Pick<
  AccountStatementDocumentInput,
  "statement" | "today" | "isSupplier" | "dues" | "texts"
> &
  Pick<AccountStatementTemplateOptions, "aboutLabel">;

/**
 * The customer's statement as an Excel file: its name and its one sheet, with the columns of the paper.
 * Every amount is a number, to be added and sorted; what was paid is below zero; what is left is below zero when it is the other side that owes it.
 */
const accountStatementFile = ({
  statement,
  today,
  isSupplier = false,
  dues = null,
  aboutLabel,
  texts = PARTY_TEXTS,
}: AccountStatementFileInput): { fileName: string; tables: DataTable[] } => {
  const { from, to, currency } = statement;
  const words = texts.accountStatement;
  const heads = isSupplier
    ? texts.supplierStatement
    : { paid: words.amount, billed: words.paid, left: words.left };
  // A money cell has two decimals; gold and the yen have their own.
  const money = minorUnitOf(currency) === 2 ? "money" : "number";
  // A supplier's sheet counts what they are owed, a customer's what they owe.
  const left = (balance: Kurus): number =>
    balance === 0 ? 0 : unitsOf(isSupplier ? -balance : balance, currency);
  const isDated = hasDueDays(statement);
  const has = columnsOf(statement);
  /** The cells between a row's type and its amounts, those of the columns drawn. */
  const between = (cells: {
    no?: string;
    about?: string;
    description?: string;
    dueOn?: string | null;
  }): (string | null)[] => [
    cells.no || null,
    ...(has.about ? [cells.about || null] : []),
    ...(has.description ? [cells.description || null] : []),
    ...(isDated ? [cells.dueOn ?? null] : []),
  ];
  // Empty, as on the screen and the paper: a payment owes nothing, it does not owe 0,00.
  const written = (amount: number): number | null =>
    amount === 0 ? null : unitsOf(amount, currency);
  return {
    fileName: `hesap-dokumu-${from ?? "baslangic"}-${to ?? today}.xlsx`,
    tables: [
      {
        name: words.title,
        columns: [
          { header: texts.columns.date, kind: "date" },
          { header: words.type, width: 18 },
          { header: words.number, width: 18 },
          ...(has.about
            ? [{ header: aboutLabel ?? words.about, width: 16 }]
            : []),
          ...(has.description
            ? [{ header: words.description, width: 36 }]
            : []),
          ...(isDated ? [{ header: words.dueOn, kind: "date" as const }] : []),
          { header: heads.paid, kind: money },
          { header: heads.billed, kind: money },
          { header: heads.left, kind: money },
        ],
        rows: [
          ...(statement.opening === 0
            ? []
            : [
                [
                  null,
                  words.carried,
                  ...between({}),
                  null,
                  null,
                  left(statement.opening),
                ],
              ]),
          ...statement.rows.map((row) => {
            const { type, no, about, description } = statementRowDetail(row);
            return [
              row.date,
              type,
              ...between({
                no,
                about: about?.label ?? "",
                description,
                dueOn: row.dueOn ?? null,
              }),
              written(isSupplier ? -row.debit : row.debit),
              written(isSupplier ? row.credit : -row.credit),
              left(row.balance),
            ];
          }),
          ...(dues === null
            ? []
            : (
                [
                  [words.dueNow, dues.now],
                  [words.dueLater, dues.later],
                ] as const
              ).map(([label, amount]) => [
                null,
                label,
                ...between({}),
                null,
                null,
                unitsOf(amount, currency),
              ])),
        ],
      },
    ],
  };
};

export type {
  AccountStatementDocumentData,
  AccountStatementDocumentInput,
  AccountStatementFileInput,
  AccountStatementTemplateOptions,
  StatementCustomer,
  StatementDues,
};
export {
  ACCOUNT_LINE_PARTIAL,
  ACCOUNT_STATEMENT_TEMPLATE_KEY,
  accountLinePartial,
  accountStatementData,
  accountStatementFile,
  accountStatementTemplate,
};
