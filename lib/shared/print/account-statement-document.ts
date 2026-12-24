import { formatDay, formatMoney } from "@handijitcom/app-kit";
import type { DataTable } from "@handijitcom/data";
import type { Kurus } from "@handijitcom/decimal";
import type { TemplateDefinition } from "@handijitcom/doc-template";
import { toUpperTr } from "@handijitcom/tr";
import { minorUnitOf } from "@handijitcom/tr-codes";

import { balanceInWords } from "../format/balance-words";
import { unitsOf } from "../io/units";
import type {
  CustomerStatement,
  CustomerStatementRow,
} from "../ledger/customer-statement";
import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";
import { templateText as text } from "./template-text";

/** The key the customer's statement is installed under unless the program has its own. */
const ACCOUNT_STATEMENT_TEMPLATE_KEY = "party.account-statement";

/** What `accountStatementData` takes. */
type AccountStatementDocumentInput = {
  statement: CustomerStatement;
  /** Whose account it is: the name and phone the page prints. */
  customer: { name: string; phone: string | null };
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
  customer: { name: string; phone: string | null };
  currency: string;
  /** "Başlangıçtan bugüne" or "01.11.2026 – 12.11.2026". */
  period: string;
  /** Every balance in words ("500,00 TL borçlu"). */
  opening: string;
  rows: (Omit<CustomerStatementRow, "balance"> & { balance: string })[];
  totals: { debit: Kurus; credit: Kurus };
  closing: string;
  /** What the account closes with when it is the customer's own, whose label then says so. */
  closingCredit: string | null;
  /** The page takes a supplier's words (`supplierStatement` of the texts). */
  isSupplier: boolean;
  /** Whether a row says the day it is to be paid by: the table then has the column. */
  hasDueDays?: boolean;
  /** `dues` as amounts to print. */
  dues?: { now: string; later: string };
};

/** Whether the statement's table has the payment days' column. */
const hasDueDays = ({ rows }: CustomerStatement): boolean =>
  rows.some(({ dueOn }) => (dueOn ?? null) !== null);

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
  return {
    named: [{ title: texts.accountStatement.title }],
    customer,
    currency,
    period:
      from === null && to === null
        ? texts.accountStatement.allTime
        : `${from === null ? "…" : formatDay(from)} – ${formatDay(to ?? today)}`,
    opening: words(statement.opening),
    rows: statement.rows.map((row) => ({
      ...row,
      balance: words(row.balance),
    })),
    totals: { debit: statement.debitTotal, credit: statement.creditTotal },
    closing: words(statement.closing),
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
  /** A sentence under the totals (how the engine's debts arise); default none. */
  note?: string;
  texts?: PartyTexts;
};

/**
 * The customer's statement (hesap dökümü, A4) for `@handijitcom/doc-template`: whose account, the
 * period, the balance carried in, each document with what is owed after it in words, and the
 * totals. The balance confirmation with due dates and rates is `statementTemplate`'s.
 */
const accountStatementTemplate = ({
  key = ACCOUNT_STATEMENT_TEMPLATE_KEY,
  partyLabel,
  supplierLabel,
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
${field(columns.phone, '{{customer.phone | phone | default:"–"}}')}
${field(texts.statement.period, "{{period}}", " hd-field--key")}
</div>
<div class="hd-section">02 · ${text(toUpperTr(words.movements))}</div>
<table class="hd-table">
<thead><tr><th>${text(columns.date)}</th><th>${text(words.document)}</th>${whenDue(`<th>${text(words.dueOn)}</th>`)}<th class="num">${either(columns.debit, theirs.paid)}</th><th class="num">${either(words.paid, theirs.billed)}</th><th class="num">${either(words.owed, theirs.left)}</th></tr></thead>
<tbody>
<tr><td></td><td>${text(words.carried)}</td>${whenDue("<td></td>")}<td class="num"></td><td class="num"></td><td class="num">{{opening}}</td></tr>
{{#each rows as row}}
<tr><td>{{row.date | day}}</td><td>{{row.label}}</td>${whenDue("<td>{{#if row.dueOn}}{{row.dueOn | day}}{{/if}}</td>")}<td class="num">{{row.debit | money:currency}}</td><td class="num">{{row.credit | money:currency}}</td><td class="num">{{row.balance}}</td></tr>
{{else}}
<tr><td colspan="5" class="hd-muted">${text(texts.statement.empty)}</td></tr>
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
${note === undefined ? "" : `<p class="hd-note">${text(note)}</p>\n`}{{> footer}}`,
  };
};

/**
 * The end of a printout given to the customer (an invoice, a delivery slip): "Önceki borcunuz +
 * Bu belge − Ödenen = Toplam borcunuz" from the data's `account` (`accountLine`'s answer),
 * nothing without one. A balance in the customer's favour is called theirs ("Önceki alacağınız") and
 * the sum under the table is written the way it then goes. A piece of a template's source, not a template.
 */
const accountLinePartial = (texts: PartyTexts = PARTY_TEXTS): string => {
  const words = texts.accountLine;
  const row = (label: string, value: string): string =>
    `<tr><td>${text(label)}</td><td class="num">${value}</td></tr>`;
  const either = (when: string, then: string, otherwise: string): string =>
    `{{#if ${when}}}${then}{{else}}${otherwise}{{/if}}`;
  const balance = (key: "previous" | "total"): string =>
    either(
      `account.credit.${key}`,
      row(words[`${key}Credit`], `{{account.credit.${key}}}`),
      row(words[key], `{{account.${key}}}`)
    );
  // Every amount is printed without a sign: the sum starts from what makes it positive.
  const { document, paid, previous, previousCredit, total, totalCredit } =
    words;
  const sum = (paidMinus: string, paidPlus: string): string =>
    either(
      "account.credit.previous",
      either(
        "account.credit.total",
        text(`${previousCredit} − ${document}${paidPlus} = ${totalCredit}`),
        text(`${document} − ${previousCredit}${paidMinus} = ${total}`)
      ),
      either(
        "account.credit.total",
        text(`${paid} − ${previous} − ${document} = ${totalCredit}`),
        text(`${previous} + ${document}${paidMinus} = ${total}`)
      )
    );
  return `{{#if account}}
<table class="hd-totals hd-account">
${balance("previous")}
${row(document, "{{account.document}}")}
{{#if account.paid}}${row(paid, "{{account.paid}}")}{{/if}}
${balance("total")}
</table>
<p class="hd-note">${either("account.paid", sum(` − ${paid}`, ` + ${paid}`), sum("", ""))}</p>
{{/if}}`;
};

/** `accountLinePartial` with the package's own words. */
const ACCOUNT_LINE_PARTIAL = accountLinePartial();

/** What `accountStatementFile` takes. */
type AccountStatementFileInput = Pick<
  AccountStatementDocumentInput,
  "statement" | "today" | "isSupplier" | "dues" | "texts"
>;

/** The customer's statement as an Excel file: its name and its one sheet. */
const accountStatementFile = ({
  statement,
  today,
  isSupplier = false,
  dues = null,
  texts = PARTY_TEXTS,
}: AccountStatementFileInput): { fileName: string; tables: DataTable[] } => {
  const { from, to, currency } = statement;
  const words = texts.accountStatement;
  const heads = isSupplier
    ? texts.supplierStatement
    : { paid: texts.columns.debit, billed: words.paid, left: words.owed };
  // A money cell has two decimals; gold and the yen have their own.
  const money = minorUnitOf(currency) === 2 ? "money" : "number";
  const owed = (balance: Kurus): string =>
    balanceInWords(balance, currency, texts);
  const isDated = hasDueDays(statement);
  const blank = isDated ? [null] : [];
  return {
    fileName: `hesap-dokumu-${from ?? "baslangic"}-${to ?? today}.xlsx`,
    tables: [
      {
        name: words.title,
        columns: [
          { header: texts.columns.date, kind: "date" },
          { header: words.document, width: 30 },
          ...(isDated ? [{ header: words.dueOn, kind: "date" as const }] : []),
          { header: heads.paid, kind: money },
          { header: heads.billed, kind: money },
          { header: heads.left, width: 22 },
        ],
        rows: [
          [null, words.carried, ...blank, null, null, owed(statement.opening)],
          ...statement.rows.map((row) => [
            row.date,
            row.label,
            ...(isDated ? [row.dueOn ?? null] : []),
            unitsOf(row.debit, currency),
            unitsOf(row.credit, currency),
            owed(row.balance),
          ]),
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
                ...blank,
                null,
                null,
                formatMoney(amount, currency),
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
