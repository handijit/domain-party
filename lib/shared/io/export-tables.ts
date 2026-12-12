import type { DataTable } from "@handijitcom/data";
import { toNumber } from "@handijitcom/decimal";
import { minorUnitOf } from "@handijitcom/tr-codes";

import type { Contact } from "../../types/contact";
import type { GroupId, TagId } from "../../types/ids";
import type { AgingRow, Statement } from "../../types/ledger";
import { agingBucketLabels, DEFAULT_AGING_BUCKETS } from "../ledger/aging";
import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";
import { movementLabel } from "../format/labels";

/** Options shared by the export tables. */
type ExportOptions = {
  /** Default `PARTY_TEXTS`. */
  texts?: PartyTexts;
};

/** Options of `contactsTable`. */
type ContactsTableOptions = ExportOptions & {
  /** Group names by id, for the Grup column. */
  groupNames?: ReadonlyMap<GroupId, string>;
  /** Tag names by id, for the Etiketler column (comma-separated, as the import reads it). */
  tagNames?: ReadonlyMap<TagId, string>;
};

// A sheet's number cell holds a real number: an amount is written in units of its currency,
// read exactly from its decimal text (data contract §4.4), never divided as a double.
const unitsOf = (amount: number, currency: string): number =>
  toNumber(amount, minorUnitOf(currency));

/**
 * The contact list as a sheet: the import's columns in its order, then the status; a lira
 * balance column when the rows carry `balanceBase` (the list's rows). Its headers are the
 * import's labels, so an exported file imports back as it is.
 */
const contactsTable = (
  rows: readonly (Contact & { balanceBase?: number })[],
  { texts = PARTY_TEXTS, groupNames, tagNames }: ContactsTableOptions = {}
): DataTable => {
  const columns = texts.columns;
  const hasBalance = rows.some((row) => row.balanceBase !== undefined);
  return {
    name: texts.sheets.contacts,
    columns: [
      { header: columns.code, kind: "text", width: 12 },
      { header: columns.name, kind: "text", width: 36 },
      { header: columns.kind, kind: "text", width: 14 },
      { header: columns.taxOffice, kind: "text", width: 16 },
      { header: columns.taxNumber, kind: "text", width: 14 },
      { header: columns.phone, kind: "text", width: 16 },
      { header: columns.email, kind: "text", width: 24 },
      { header: columns.address, kind: "text", width: 40 },
      { header: columns.district, kind: "text", width: 14 },
      { header: columns.city, kind: "text", width: 12 },
      { header: columns.notes, kind: "text", width: 30 },
      { header: columns.country, kind: "text", width: 6 },
      { header: columns.postalCode, kind: "text", width: 8 },
      { header: columns.iban, kind: "text", width: 30 },
      { header: columns.currency, kind: "text", width: 8 },
      { header: columns.dueDays, kind: "integer", width: 8 },
      { header: columns.creditLimit, kind: "money", width: 14 },
      { header: columns.eInvoiceAlias, kind: "text", width: 28 },
      { header: columns.despatchAlias, kind: "text", width: 28 },
      { header: columns.group, kind: "text", width: 16 },
      { header: columns.tags, kind: "text", width: 20 },
      { header: columns.personNo, kind: "text", width: 12 },
      { header: columns.cardNo, kind: "text", width: 14 },
      { header: columns.birthDate, kind: "date", width: 12 },
      { header: columns.roles, kind: "text", width: 20 },
      { header: columns.status, kind: "text", width: 8 },
      ...(hasBalance
        ? [{ header: columns.balance, kind: "money" as const, width: 14 }]
        : []),
    ],
    rows: rows.map((row) => [
      row.code,
      row.name,
      texts.kinds[row.kind],
      row.taxOffice,
      row.taxNumber,
      row.phone,
      row.email,
      row.address,
      row.district,
      row.city,
      row.notes,
      row.country,
      row.postalCode,
      row.iban,
      row.currency,
      row.dueRule?.kind === "days" ? row.dueRule.days : null,
      row.creditLimit === null ? null : unitsOf(row.creditLimit, row.currency),
      row.eInvoiceAlias,
      row.despatchAlias,
      row.groupId === null ? "" : (groupNames?.get(row.groupId) ?? ""),
      row.tagIds
        .map((id) => tagNames?.get(id))
        .filter((name) => name !== undefined)
        .join(", "),
      row.personNo,
      row.cardNo,
      row.birthDate,
      // The roles' names; the import reads them back to the same codes.
      row.roles.map((role) => texts.roles[role] ?? role).join(", "),
      texts.statuses[row.status],
      ...(hasBalance ? [unitsOf(row.balanceBase ?? 0, "TRY")] : []),
    ]),
  };
};

/**
 * A statement as a sheet: the balance brought forward, one row per movement with its running
 * balance, and the closing row. Amounts in units of the statement's currency.
 */
const statementTable = (
  statement: Statement,
  { texts = PARTY_TEXTS }: ExportOptions = {}
): DataTable => {
  const columns = texts.columns;
  const money = minorUnitOf(statement.currency) === 2 ? "money" : "number";
  const units = (amount: number): number => unitsOf(amount, statement.currency);
  return {
    name: texts.sheets.statement,
    columns: [
      { header: columns.date, kind: "date", width: 11 },
      { header: columns.dueDate, kind: "date", width: 11 },
      { header: columns.movementKind, kind: "text", width: 16 },
      { header: columns.reference, kind: "text", width: 18 },
      { header: columns.description, kind: "text", width: 36 },
      { header: columns.debit, kind: money, width: 14 },
      { header: columns.credit, kind: money, width: 14 },
      { header: columns.runningBalance, kind: money, width: 14 },
      { header: columns.currency, kind: "text", width: 8 },
    ],
    rows: [
      [
        statement.from,
        null,
        texts.statement.opening,
        "",
        "",
        null,
        null,
        units(statement.opening),
        statement.currency,
      ],
      ...statement.lines.map((line) => [
        line.movement.date,
        line.movement.dueDate,
        movementLabel(line.movement, texts),
        line.movement.reference,
        line.movement.description,
        line.debit === 0 ? null : units(line.debit),
        line.credit === 0 ? null : units(line.credit),
        units(line.balance),
        statement.currency,
      ]),
      [
        statement.to,
        null,
        texts.statement.totals,
        "",
        "",
        units(statement.debitTotal),
        units(statement.creditTotal),
        units(statement.closing),
        statement.currency,
      ],
    ],
  };
};

/** Options of `agingTable`. */
type AgingTableOptions = ExportOptions & {
  /** The bucket limits the rows were aged with. Default 30, 60, 90. */
  limits?: readonly number[];
};

/** An aging report as a sheet: one row per account, one column per bucket. */
const agingTable = (
  rows: readonly AgingRow[],
  {
    texts = PARTY_TEXTS,
    limits = DEFAULT_AGING_BUCKETS,
  }: AgingTableOptions = {}
): DataTable => {
  const columns = texts.columns;
  return {
    name: texts.sheets.aging,
    columns: [
      { header: columns.accountCode, kind: "text", width: 12 },
      { header: columns.accountName, kind: "text", width: 36 },
      { header: columns.currency, kind: "text", width: 8 },
      { header: columns.notDue, kind: "number", width: 14 },
      ...agingBucketLabels(limits, texts).map((header) => ({
        header,
        kind: "number" as const,
        width: 14,
      })),
      { header: columns.total, kind: "number", width: 14 },
      { header: columns.oldest, kind: "integer", width: 10 },
    ],
    rows: rows.map((row) => [
      row.code,
      row.name,
      row.currency,
      unitsOf(row.notDue, row.currency),
      ...row.buckets.map((amount) => unitsOf(amount, row.currency)),
      unitsOf(row.total, row.currency),
      row.oldestDays,
    ]),
  };
};

export type { AgingTableOptions, ContactsTableOptions, ExportOptions };
export { agingTable, contactsTable, statementTable };
