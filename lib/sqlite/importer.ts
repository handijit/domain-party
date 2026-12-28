import { fillText } from "@handijitcom/app-kit";
import { searchText, uniqueKey } from "@handijitcom/data";
import type {
  CellValue,
  ImportField,
  ImportReportBase,
  ImportRequestBase,
} from "@handijitcom/data";
import type { Kurus, Rate6 } from "@handijitcom/decimal";
import {
  cellAmount,
  cellDay,
  cellInteger,
  cellRate,
  cellText,
  checkTaxNumber,
  CONTACT_IMPORT_FIELDS,
  isPartyError,
  isValidEDocumentAlias,
  OPENING_IMPORT_FIELDS,
  parseContactKind,
  parseContactRole,
} from "@handijitcom/domain-party";
import type {
  Contact,
  ContactId,
  ContactInput,
  MovementId,
  MovementSide,
  TagId,
} from "@handijitcom/domain-party";
import { isCurrencyCode } from "@handijitcom/tr-codes";

import type { StoreContext } from "./context";
import type { PartyStore } from "./store-types";

/** A row as the import reads it: the field keys of the import's fields and their cells. */
type ImportRow = Readonly<Record<string, CellValue | undefined>>;

/** What an import request carries besides its kind and file name. */
type PartyImportRequest = ImportRequestBase & {
  /** A contact already on file: left as it is (default) or updated from the row. */
  onExisting?: "skip" | "update";
  /** The sheet row of the first data row, for the messages. Default 2 (under a header). */
  firstRowNumber?: number;
};

/** One finding of an import, at a sheet row and a field. */
type ImportIssue = {
  row: number;
  field: string;
  message: string;
  /** An error stops the commit; a warning says what the import did instead. */
  severity: "error" | "warning";
};

/** An import's report: what it would write or wrote, and what it found. */
type PartyImportReport = ImportReportBase & {
  skipCount: number;
  warningCount: number;
  issues: ImportIssue[];
};

/** What taking one written record back needs: its table, its id and, for a change, before. */
type PartyUndoEntry = {
  table: string;
  id: string;
  previous?: Record<string, unknown>;
};

/** What taking entries back did. */
type PartyUndoOutcome = {
  done: number;
  skipped: { id: string; reason: string }[];
};

/** One import: its fields, the step that reads (and writes) the rows, and its undo. */
type PartyImport = {
  fields: readonly ImportField[];
  process: (
    request: PartyImportRequest,
    rows: readonly ImportRow[],
    apply: boolean
  ) => { report: PartyImportReport; undo: PartyUndoEntry[] };
  undo: (entry: PartyUndoEntry) => PartyUndoOutcome;
};

/** The module's imports: the contact list and the opening balances. */
type PartyImports = { contacts: PartyImport; openings: PartyImport };

const SIDE_DEBIT = /^(b|borc|borclu|debit|d)$/;
const SIDE_CREDIT = /^(a|alacak|alacakli|credit|c)$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const createImports = (ctx: StoreContext, store: PartyStore): PartyImports => {
  const texts = ctx.texts.import;

  const newReport = (): PartyImportReport => ({
    createCount: 0,
    updateCount: 0,
    errorCount: 0,
    skipCount: 0,
    warningCount: 0,
    issues: [],
  });

  const note = (report: PartyImportReport, issue: ImportIssue): void => {
    report.issues.push(issue);
    if (issue.severity === "error") report.errorCount += 1;
    else report.warningCount += 1;
  };

  /** A refusal of the store, as the row's errors; anything else is the program's bug. */
  const noteRefusal = (
    report: PartyImportReport,
    row: number,
    error: unknown
  ): void => {
    if (!isPartyError(error)) throw error;
    const fields =
      error.fields.length > 0
        ? error.fields
        : [{ field: "", message: error.message }];
    for (const field of fields)
      note(report, { row, ...field, severity: "error" });
  };

  const findContact = (
    code: string,
    taxNumber: string,
    name: string,
    personNo = ""
  ): ContactId | undefined =>
    (personNo === ""
      ? undefined
      : ctx.get<{ id: string }>(
          "SELECT id FROM party_contact WHERE person_no_key = ? AND person_no_key <> '' AND deleted_at IS NULL",
          uniqueKey(personNo)
        )?.id) ??
    (code === ""
      ? undefined
      : ctx.get<{ id: string }>(
          "SELECT id FROM party_contact WHERE code_key = ? AND deleted_at IS NULL",
          uniqueKey(code)
        )?.id) ??
    (taxNumber === ""
      ? undefined
      : ctx.get<{ id: string }>(
          "SELECT id FROM party_contact WHERE tax_number = ? AND tax_number <> '' AND deleted_at IS NULL ORDER BY status, id LIMIT 1",
          taxNumber
        )?.id) ??
    (name === ""
      ? undefined
      : ctx.get<{ id: string }>(
          "SELECT id FROM party_contact WHERE name_key = ? AND deleted_at IS NULL ORDER BY status, id LIMIT 1",
          uniqueKey(name)
        )?.id);

  const namedId = (
    table: "party_group" | "party_tag",
    name: string
  ): string | undefined =>
    ctx.get<{ id: string }>(
      `SELECT id FROM ${table} WHERE name_key = ? AND deleted_at IS NULL`,
      uniqueKey(name)
    )?.id;

  const groupIdOf = (name: string): string =>
    namedId("party_group", name) ?? store.groups.save({ name }).id;

  const tagIdsOf = (text: string): TagId[] =>
    text
      .split(/[,;]/)
      .map((name) => name.trim())
      .filter((name) => name !== "")
      .map(
        (name) => namedId("party_tag", name) ?? store.tags.save({ name }).id
      );

  // ---------------------------------------------------------------------------- contacts ---
  const processContacts: PartyImport["process"] = (request, rows) => {
    const report = newReport();
    const undo: PartyUndoEntry[] = [];
    const first = request.firstRowNumber ?? 2;
    rows.forEach((cells, index) => {
      const row = first + index;
      const value = (key: string): string => cellText(cells[key]);
      const name = value("name");
      if (name === "") {
        note(report, {
          row,
          field: "name",
          message: texts.nameMissing,
          severity: "error",
        });
        return;
      }
      const code = value("code");
      const countryText = value("country").toUpperCase();
      const country = countryText === "" ? "TR" : countryText;
      let taxNumber = checkTaxNumber(value("taxNumber"), country).value;
      if (
        taxNumber !== "" &&
        checkTaxNumber(taxNumber, country).issue !== null
      ) {
        note(report, {
          row,
          field: "taxNumber",
          message: fillText(texts.taxNumberWarning, { value: taxNumber }),
          severity: "warning",
        });
        taxNumber = "";
      }
      let email = value("email");
      if (email !== "" && !EMAIL.test(email)) {
        note(report, {
          row,
          field: "email",
          message: fillText(texts.emailWarning, { value: email }),
          severity: "warning",
        });
        email = "";
      }
      const aliases: Record<"eInvoiceAlias" | "despatchAlias", string> = {
        eInvoiceAlias: value("eInvoiceAlias"),
        despatchAlias: value("despatchAlias"),
      };
      for (const field of ["eInvoiceAlias", "despatchAlias"] as const) {
        if (aliases[field] !== "" && !isValidEDocumentAlias(aliases[field])) {
          note(report, {
            row,
            field,
            message: fillText(texts.aliasWarning, { value: aliases[field] }),
            severity: "warning",
          });
          aliases[field] = "";
        }
      }
      const personNo = value("personNo");
      const birthText = value("birthDate");
      const birthDate = birthText === "" ? null : cellDay(cells.birthDate);
      if (birthText !== "" && birthDate === null)
        note(report, {
          row,
          field: "birthDate",
          message: fillText(texts.birthDateWarning, { value: birthText }),
          severity: "warning",
        });
      const roles: string[] = [];
      for (const role of value("roles").split(/[,;]/)) {
        if (role.trim() === "") continue;
        // The role's Turkish name in any spelling or its code (Üye, uye, member → member).
        const code = parseContactRole(role, ctx.texts.roles);
        if (code !== null) roles.push(code);
        else
          note(report, {
            row,
            field: "roles",
            message: fillText(texts.rolesWarning, { value: role.trim() }),
            severity: "warning",
          });
      }
      const existing = findContact(code, taxNumber, name, personNo);
      if (existing !== undefined && request.onExisting !== "update") {
        report.skipCount += 1;
        return;
      }
      const current: Contact | null =
        existing === undefined ? null : store.contacts.get(existing);
      const currency = value("currency").toUpperCase();
      const dueDays = cellInteger(cells.dueDays);
      const creditLimit = cellAmount(
        cells.creditLimit,
        isCurrencyCode(currency) ? currency : (current?.currency ?? "TRY")
      );
      // Only what the row says changes an existing contact; an empty cell keeps the card's value.
      const given = (
        text: string,
        key: keyof ContactInput
      ): Partial<ContactInput> => (text === "" ? {} : { [key]: text });
      const input: ContactInput = {
        ...(current === null
          ? {}
          : { id: current.id, version: current.version }),
        kind: parseContactKind(value("kind")) ?? current?.kind ?? "customer",
        ...(code === "" ? {} : { code }),
        name,
        ...given(value("taxOffice"), "taxOffice"),
        ...given(taxNumber, "taxNumber"),
        ...given(value("phone"), "phone"),
        ...given(email, "email"),
        ...given(value("address"), "address"),
        ...given(value("district"), "district"),
        ...given(value("city"), "city"),
        ...given(value("notes"), "notes"),
        ...given(value("country").toUpperCase(), "country"),
        ...given(value("postalCode"), "postalCode"),
        ...given(value("iban"), "iban"),
        ...given(currency, "currency"),
        ...given(aliases.eInvoiceAlias, "eInvoiceAlias"),
        ...given(aliases.despatchAlias, "despatchAlias"),
        ...given(personNo, "personNo"),
        ...given(value("cardNo"), "cardNo"),
        ...(birthDate === null ? {} : { birthDate }),
        ...(roles.length === 0
          ? {}
          : { roles: [...new Set([...(current?.roles ?? []), ...roles])] }),
        ...(dueDays === null
          ? {}
          : { dueRule: { kind: "days", days: dueDays } }),
        ...(creditLimit === null ? {} : { creditLimit: creditLimit as Kurus }),
      };
      try {
        ctx.transaction(() => {
          const group = value("group");
          const tags = value("tags");
          const saved = store.contacts.save({
            ...input,
            ...(group === "" ? {} : { groupId: groupIdOf(group) }),
            ...(tags === ""
              ? {}
              : {
                  tagIds: [
                    ...new Set([...(current?.tagIds ?? []), ...tagIdsOf(tags)]),
                  ],
                }),
          });
          if (current === null) {
            report.createCount += 1;
            undo.push({ table: "party_contact", id: saved.id });
          } else {
            report.updateCount += 1;
            undo.push({
              table: "party_contact",
              id: saved.id,
              previous: current as unknown as Record<string, unknown>,
            });
          }
        });
      } catch (error) {
        noteRefusal(report, row, error);
      }
    });
    return { report, undo };
  };

  const undoContact: PartyImport["undo"] = (entry) => {
    const current = store.contacts.get(entry.id);
    if (current === null) return { done: 0, skipped: [] };
    try {
      if (entry.previous === undefined)
        store.contacts.remove(current.id, current.version);
      else
        store.contacts.save({
          ...(entry.previous as unknown as ContactInput),
          id: current.id,
          version: current.version,
        });
      return { done: 1, skipped: [] };
    } catch (error) {
      if (!isPartyError(error)) throw error;
      return {
        done: 0,
        skipped: [
          {
            id: entry.id,
            reason: fillText(texts.undoInUse, { name: current.name }),
          },
        ],
      };
    }
  };

  // ---------------------------------------------------------------------------- openings ---
  const processOpenings: PartyImport["process"] = (request, rows) => {
    const report = newReport();
    const undo: PartyUndoEntry[] = [];
    const first = request.firstRowNumber ?? 2;
    rows.forEach((cells, index) => {
      const row = first + index;
      const value = (key: string): string => cellText(cells[key]);
      const errorsBefore = report.errorCount;
      const error = (field: string, message: string): void =>
        note(report, { row, field, message, severity: "error" });
      const code = value("code");
      const taxNumber = value("taxNumber").replace(/\s+/g, "");
      const name = value("name");
      if (code === "" && taxNumber === "" && name === "") {
        error("code", texts.contactKeyMissing);
        return;
      }
      const contactId = findContact(code, taxNumber, name);
      const contact =
        contactId === undefined ? null : store.contacts.get(contactId);
      if (contact === null)
        error(
          "code",
          fillText(texts.contactMissing, {
            value: code !== "" ? code : taxNumber !== "" ? taxNumber : name,
          })
        );
      const currencyText = value("currency").toUpperCase();
      const currency =
        currencyText === "" ? (contact?.currency ?? "TRY") : currencyText;
      const knownCurrency = isCurrencyCode(currency);
      if (!knownCurrency)
        error(
          "currency",
          fillText(texts.currencyInvalid, { value: value("currency") })
        );
      const amount = cellAmount(cells.amount, knownCurrency ? currency : "TRY");
      const sideText = searchText(value("side"));
      let side: MovementSide | null = null;
      if (SIDE_DEBIT.test(sideText)) side = "debit";
      else if (SIDE_CREDIT.test(sideText)) side = "credit";
      else if (sideText !== "")
        error("side", fillText(texts.sideInvalid, { value: value("side") }));
      if (amount === null || Number.isNaN(amount) || amount === 0)
        error("amount", texts.amountInvalid);
      const rate = cellRate(cells.rate);
      if (rate !== null && Number.isNaN(rate))
        error("rate", fillText(texts.rateInvalid, { value: value("rate") }));
      const days: Record<"date" | "dueDate", string | null> = {
        date: cellDay(cells.date),
        dueDate: cellDay(cells.dueDate),
      };
      for (const field of ["date", "dueDate"] as const) {
        if (value(field) !== "" && days[field] === null)
          error(field, fillText(texts.dateInvalid, { value: value(field) }));
      }
      if (report.errorCount > errorsBefore) return;
      const signed = amount as number;
      try {
        ctx.transaction(() => {
          const account = store.accounts.ensure(
            (contact as Contact).id,
            currency
          );
          const movement = store.ledger.postOpening({
            accountId: account.id,
            date: days.date ?? ctx.today(),
            ...(days.dueDate === null ? {} : { dueDate: days.dueDate }),
            side: side ?? (signed > 0 ? "debit" : "credit"),
            amount: Math.abs(signed) as Kurus,
            ...(rate === null ? {} : { rate: rate as Rate6 }),
            description: value("description"),
          });
          report.createCount += 1;
          undo.push({ table: "party_movement", id: movement.id });
        });
      } catch (refusal) {
        noteRefusal(report, row, refusal);
      }
    });
    return { report, undo };
  };

  // An opening balance is a ledger row: taking it back is its reversal (data contract §1).
  const undoOpening: PartyImport["undo"] = (entry) => {
    const movement = store.ledger.get(entry.id as MovementId);
    if (movement === null) return { done: 0, skipped: [] };
    if (movement.reversedBy !== null)
      return {
        done: 0,
        skipped: [{ id: entry.id, reason: texts.undoReversed }],
      };
    // The file was a mistake: on its own day, the opening balance never was.
    store.ledger.reverse(movement.id, { date: movement.date });
    return { done: 1, skipped: [] };
  };

  return {
    contacts: {
      fields: CONTACT_IMPORT_FIELDS,
      process: processContacts,
      undo: undoContact,
    },
    openings: {
      fields: OPENING_IMPORT_FIELDS,
      process: processOpenings,
      undo: undoOpening,
    },
  };
};

export type {
  PartyImport,
  PartyImportReport,
  PartyImportRequest,
  PartyImports,
  PartyUndoEntry,
  PartyUndoOutcome,
  ImportIssue,
  ImportRow,
};
export { createImports };
