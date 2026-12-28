import { fillText } from "@handijitcom/app-kit";
import type { TemplateDefinition } from "@handijitcom/doc-template";
import type { DocumentCompany } from "@handijitcom/document-theme";
import { currencyLabelOf } from "@handijitcom/tr-codes";

import type { Account, Contact } from "../../types/contact";
import type { Statement } from "../../types/ledger";
import { followedAccountName } from "../account/account-name";
import { movementLabel } from "../format/labels";
import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";
import { templateText as text } from "./template-text";

/** The key the statement's template is installed under (`@handijitcom/doc-template`'s store). */
const STATEMENT_TEMPLATE_KEY = "party.statement";

/** What `statementDocumentData` takes. */
type StatementDocumentInput = {
  /** `ledger.statement`'s answer. */
  statement: Statement;
  contact: Contact;
  /** The statement's account; its code and name head the party box when given. */
  account?: Account | null;
  /** The program's own company (`data_company`), for the letterhead and the footer. */
  company: DocumentCompany;
  /** `YYYY-MM-DD` printed as the issue date. */
  printedOn: string;
  /** Print the balance confirmation request under the table. Default false. */
  isReconciliation?: boolean;
  /** Default `PARTY_TEXTS`. */
  texts?: PartyTexts;
};

/** One line of the statement as its template reads it. */
type StatementDocumentLine = {
  date: string;
  dueDate: string;
  /** The movement's kind in words ("Fatura", "Tahsilat (Ters kayıt)"). */
  label: string;
  reference: string;
  description: string;
  /** Null when the line is not on this side. */
  debit: number | null;
  credit: number | null;
  balance: number;
  /** The balance without its sign, and whose it is ("Borçlu", "Alacaklı"; "" when nothing is owed). */
  balanceAmount: number;
  balanceSide: string;
};

/** The data the statement's template (`statementTemplate`) reads. */
type StatementDocumentData = {
  company: DocumentCompany;
  /** The letterhead's title. */
  document: { title: string };
  party: {
    code: string;
    /** The contact's name, under the account's when it has one of its own. */
    name: string;
    phone: string;
    address: string;
    /** The tax office and number, or the number alone; "" for neither. */
    tax: string;
    taxOffice: string;
    taxNumber: string;
  };
  /** The unit of every amount; TRY when `inBase`. */
  currency: string;
  /** What the currency box shows ("USD", "Tüm hareketler TRY karşılığıyla"). */
  currencyNote: string;
  inBase: boolean;
  from: string | null;
  to: string | null;
  /** The day the closing balance stands at: the period's last, or the day it is printed. */
  asOf: string;
  printedOn: string;
  opening: number;
  openingAmount: number;
  openingSide: string;
  lines: StatementDocumentLine[];
  debitTotal: number;
  creditTotal: number;
  closing: number;
  /** The closing balance without its sign, and who owes whom in words. */
  closingAmount: number;
  closingSide: string;
  isReconciliation: boolean;
};

/**
 * A statement (cari hesap ekstresi) as the data its template reads: the program's company for
 * the theme's letterhead, the contact and account, the period, every line with its running
 * balance, the totals and the closing balance in words of side. Render it with
 * `@handijitcom/doc-template` (`renderDocument`, or the template store's `render` under
 * `STATEMENT_TEMPLATE_KEY`), like every other document of the program.
 */
const statementDocumentData = ({
  statement,
  contact,
  account = null,
  company,
  printedOn,
  isReconciliation = false,
  texts = PARTY_TEXTS,
}: StatementDocumentInput): StatementDocumentData => {
  const labels = texts.statement;
  const code = account?.code ?? contact.code;
  const sideOf = (balance: number): string =>
    balance === 0 ? "" : balance > 0 ? labels.owesUs : labels.weOwe;
  const joined = (parts: readonly string[], separator: string): string =>
    parts.filter((part) => part !== "").join(separator);
  return {
    company,
    document: {
      title: isReconciliation ? labels.reconciliationTitle : labels.title,
    },
    party: {
      code,
      name:
        account === null ||
        followedAccountName(account, contact.name, contact.name) !== null
          ? contact.name
          : `${account.name}\n${contact.name}`,
      phone: contact.phone,
      tax: joined([contact.taxOffice, contact.taxNumber], " "),
      address: joined([contact.address, contact.district, contact.city], ", "),
      taxOffice: contact.taxOffice,
      taxNumber: contact.taxNumber,
    },
    currency: statement.currency,
    currencyNote: statement.inBase
      ? fillText(labels.inBase, {
          currency: currencyLabelOf(statement.currency),
        })
      : currencyLabelOf(statement.currency),
    inBase: statement.inBase,
    from: statement.from,
    to: statement.to,
    asOf: statement.to ?? printedOn,
    printedOn,
    opening: statement.opening,
    openingAmount: Math.abs(statement.opening),
    openingSide: sideOf(statement.opening),
    lines: statement.lines.map((line) => ({
      date: line.movement.date,
      dueDate: line.movement.dueDate,
      label: movementLabel(line.movement, texts),
      reference: line.movement.reference,
      description: line.movement.description,
      debit: line.debit === 0 ? null : line.debit,
      credit: line.credit === 0 ? null : line.credit,
      balance: line.balance,
      balanceAmount: Math.abs(line.balance),
      balanceSide: sideOf(line.balance),
    })),
    debitTotal: statement.debitTotal,
    creditTotal: statement.creditTotal,
    closing: statement.closing,
    closingAmount: Math.abs(statement.closing),
    closingSide:
      statement.closing > 0
        ? labels.owesUs
        : statement.closing < 0
          ? labels.weOwe
          : labels.settled,
    isReconciliation,
  };
};

/**
 * The statement's template for `@handijitcom/doc-template` (A4, the theme's letterhead, field
 * boxes, line table and totals; no look of its own): install it in the program's template
 * store with the program's other documents. Its headings are the texts' (`PARTY_TEXTS` by
 * default); a user may change the installed template like any other.
 */
const statementTemplate = (
  texts: PartyTexts = PARTY_TEXTS
): TemplateDefinition => {
  const labels = texts.statement;
  const columns = texts.columns;
  const field = (label: string, value: string, wide = false): string =>
    `<div class="hd-field${wide ? " hd-field--2" : ""}"><span class="hd-field__label">${text(label)}</span><span class="hd-field__value">${value}</span></div>`;
  const source = `{{> letterhead}}
<div class="hd-boxes">
${field(columns.name, '<span class="hd-text">{{party.name}}</span>', true)}
{{#if party.phone}}${field(columns.phone, "{{party.phone | phone}}")}{{/if}}
{{#if party.tax}}${field(columns.taxNumber, "{{party.tax}}")}{{/if}}
{{#if party.address}}${field(columns.address, "{{party.address}}", true)}{{/if}}
${field(labels.period, `{{#if from}}{{from | day}} – {{asOf | day}}{{else}}{{#if to}}… – {{to | day}}{{else}}${text(labels.allTime)}{{/if}}{{/if}}`)}
${field(labels.currency, "{{currencyNote}}")}
</div>
<table class="hd-table">
<thead><tr><th>${text(columns.date)}</th><th>${text(columns.dueDate)}</th><th>${text(columns.movementKind)}</th><th>${text(columns.reference)}</th><th>${text(columns.description)}</th><th class="num">${text(columns.debit)}</th><th class="num">${text(columns.credit)}</th><th class="num">${text(columns.runningBalance)}</th></tr></thead>
<tbody>
{{#if openingAmount}}<tr><td colspan="7" class="hd-muted">${text(labels.opening)}</td><td class="num">{{openingAmount | amount:currency}} {{openingSide}}</td></tr>{{/if}}
{{#each lines as line}}
<tr><td>{{line.date | day}}</td><td>{{line.dueDate | day}}</td><td>{{line.label}}</td><td>{{line.reference}}</td><td>{{line.description}}</td><td class="num">{{#if line.debit}}{{line.debit | amount:currency}}{{/if}}</td><td class="num">{{#if line.credit}}{{line.credit | amount:currency}}{{/if}}</td><td class="num">{{line.balanceAmount | amount:currency}} {{line.balanceSide}}</td></tr>
{{else}}
<tr><td colspan="8" class="hd-muted">${text(labels.empty)}</td></tr>
{{/each}}
</tbody>
</table>
<table class="hd-totals">
<tr><td>${text(columns.debit)}</td><td>{{debitTotal | amount:currency}}</td></tr>
<tr><td>${text(columns.credit)}</td><td>{{creditTotal | amount:currency}}</td></tr>
<tr><td>${text(labels.closing)}</td><td>{{#if closingAmount}}{{closingAmount | money:currency}} {{/if}}{{closingSide}}</td></tr>
</table>
<p class="hd-note">${text(labels.printedAt)}: {{printedOn | day}}</p>
{{#if inBase}}
<p class="hd-note">${text(labels.rateNote)}</p>
{{/if}}
{{#if isReconciliation}}
<p class="hd-note">${text(labels.reconciliation).replace("{day}", "{{asOf | day}}")}</p>
{{/if}}
{{> footer}}`;
  return {
    key: STATEMENT_TEMPLATE_KEY,
    name: labels.title,
    kind: "statement",
    source,
    paper: "A4",
  };
};

export type {
  StatementDocumentData,
  StatementDocumentInput,
  StatementDocumentLine,
};
export { STATEMENT_TEMPLATE_KEY, statementDocumentData, statementTemplate };
