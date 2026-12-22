import type {
  FieldDef,
  FieldMap,
  FilterDef,
  TextRef,
} from "@handijitcom/engine-kit";

import { fillText } from "@handijitcom/app-kit";
import { currencyLabelOf } from "@handijitcom/tr-codes";

import { TAX_PROFILES } from "../contact/person-fields";
import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";
import {
  digitsOf,
  contactMoneyField,
  type ContactMoneyField,
} from "./contact-money";

/** A record a reference field of the card names: its definition's id. */
type RecordName = string;

/** What `contactFields` takes: which of the card's fields the engine's record has. */
type ContactFieldsOptions = {
  /** The engine's kinds of a contact in the order offered; the first is a new card's. */
  kinds: readonly { readonly value: string; readonly label: TextRef }[];
  /**
   * The currencies the record keeps amounts in, as `contactRecordService`'s: with `byCurrency`
   * a set of amount fields each. Default `["TRY"]`.
   */
  currencies?: readonly string[];
  /** The record is a contact with accounts in several currencies: amounts per currency. */
  byCurrency?: boolean;
  /** The invoice's party (ORTAK §13). Default true. */
  invoice?: boolean;
  /**
   * "Önceki borcu": `debit` (default) what the customer owed before; `both` also "Önceki borcumuz",
   * what we owed (a program with suppliers); `none`.
   */
  opening?: "debit" | "both" | "none";
  /** The credit limit, and the due day count (`days`) or the whole due rule (`rule`). Default none. */
  terms?: "days" | "rule";
  /** Birth date, person and card numbers, QR code. Default false. */
  person?: boolean;
  /** The tax profile. Default false. */
  taxProfile?: boolean;
  /** Etkin or pasif. Default false. */
  status?: boolean;
  /** A choice of the account's currency, when the record is one account. Default false. */
  currency?: boolean;
  /** Roles beside the kind, each a yes or no field `role_<value>`. */
  roles?: readonly { readonly value: string; readonly label: TextRef }[];
  /** The record of a parent account (this record itself); null: none. Default null. */
  parent?: RecordName | null;
  /** The parent reference's table: `party_account` (default), or `party_contact`. */
  parentTable?: "party_account" | "party_contact";
  /** The tags' record. Default null: none. */
  tags?: RecordName | null;
  /** The contact group's record. Default null: none. */
  group?: RecordName | null;
  texts?: PartyTexts;
};

const choices = (
  labels: Readonly<Record<string, string>>,
  values: readonly string[]
) => values.map((value) => ({ value, label: labels[value] as string }));

/**
 * The fields of a contact's card for engine-kit's `defineRecord` (spread them, then the engine's
 * own), under the names `contactRecordService` reads and writes: name, kind, the invoice's
 * party, phone, e-mail, what is owed and late, "Önceki borcu", and what the options add.
 */
const contactFields = ({
  kinds,
  currencies = ["TRY"],
  byCurrency = false,
  invoice = true,
  opening = "debit",
  terms,
  person = false,
  taxProfile = false,
  status = false,
  currency = false,
  roles = [],
  parent = null,
  parentTable = "party_account",
  tags = null,
  group = null,
  texts = PARTY_TEXTS,
}: ContactFieldsOptions): FieldMap => {
  const { labels, helps } = texts.fields;
  const first = currencies[0] as string;
  /** What an amount is in: the account's own choice, or the one it is kept in. */
  const unitOf = (code: string) => (currency ? { field: "currency" } : code);
  const fields: Record<string, FieldDef> = {};
  /** An amount field per currency the record tells apart. */
  const money = (
    field: ContactMoneyField,
    more: Omit<FieldDef, "label" | "kind">
  ): void => {
    for (const code of byCurrency ? currencies : [first])
      fields[contactMoneyField(field, code, first)] = {
        kind: "number",
        label:
          byCurrency && currencies.length > 1
            ? fillText(texts.fields.inCurrency, {
                label: labels[field],
                currency: currencyLabelOf(code),
              })
            : labels[field],
        scale: digitsOf(code) === 2 ? "kurus" : "qty4",
        currency: unitOf(code),
        ...more,
      } as FieldDef;
  };
  const text = (
    field: keyof typeof labels,
    maxLength: number,
    more: Partial<FieldDef> = {}
  ): void => {
    fields[field] = {
      kind: "text",
      label: labels[field],
      maxLength,
      ...more,
    } as FieldDef;
  };

  fields.name = {
    kind: "text",
    label: labels.name,
    required: true,
    search: true,
  };
  fields.kind = {
    kind: "choice",
    label: labels.kind,
    required: true,
    default: kinds[0]?.value as string,
    options: kinds,
  };
  for (const role of roles)
    fields[`role_${role.value}`] = { kind: "boolean", label: role.label };
  if (status)
    fields.status = {
      kind: "choice",
      label: labels.status,
      default: "active",
      options: choices(texts.statuses, ["active", "passive"]),
    };
  if (invoice) {
    if (taxProfile)
      fields.tax_profile = {
        kind: "choice",
        label: labels.tax_profile,
        options: choices(
          texts.taxProfiles,
          TAX_PROFILES.filter((value) => value !== "")
        ),
      };
    // A code: compared by its folded key, a VKN or a TCKN whose check the store makes.
    fields.tax_number = {
      kind: "code",
      label: labels.tax_number,
      maxLength: 11,
      search: true,
      help: helps.tax_number,
    };
    text("tax_office", 100);
    text("address", 300);
    text("district", 100);
    text("city", 100);
    fields.e_invoice = {
      kind: "boolean",
      label: labels.e_invoice,
      help: helps.e_invoice,
    };
  }
  fields.phone = { kind: "phone", label: labels.phone, search: true };
  fields.email = { kind: "email", label: labels.email, search: true };
  if (person) {
    fields.birth_date = { kind: "date", label: labels.birth_date };
    text("person_no", 40, { search: true });
    text("card_no", 40, { search: true });
    text("qr_code", 200);
  }
  if (parent !== null)
    fields.parent_account = {
      kind: "ref",
      label: labels.parent_account,
      record: parent,
      display: "name",
      table: parentTable,
    };
  if (group !== null)
    fields.contact_group = {
      kind: "ref",
      label: labels.contact_group,
      record: group,
      display: "name",
      table: "party_group",
    };
  if (currency)
    fields.currency = {
      kind: "choice",
      label: labels.currency,
      default: first,
      options: currencies.map((value) => ({
        value,
        label: currencyLabelOf(value),
      })),
    };
  if (terms !== undefined) {
    fields.credit_limit = {
      kind: "number",
      label: labels.credit_limit,
      scale: digitsOf(first) === 2 ? "kurus" : "qty4",
      currency: unitOf(first),
      min: 0,
    };
    if (terms === "days")
      fields.due_days = {
        kind: "integer",
        label: labels.due_days,
        min: 0,
        max: 3650,
      };
    else {
      fields.due_rule = {
        kind: "choice",
        label: labels.due_rule,
        options: choices(texts.dueRuleKinds, [
          "days",
          "month-end-plus",
          "day-of-month",
        ]),
      };
      fields.due_value = {
        kind: "integer",
        label: labels.due_value,
        min: 0,
        max: 3650,
      };
    }
  }
  money("balance", { readOnly: true });
  money("overdue", { readOnly: true });
  for (const flag of [
    "is_debtor",
    "is_overdue",
    ...(terms === undefined ? [] : (["is_over_limit"] as const)),
  ] as const)
    fields[flag] = { kind: "boolean", label: labels[flag], readOnly: true };
  fields.last_movement = {
    kind: "date",
    label: labels.last_movement,
    readOnly: true,
  };
  if (opening !== "none")
    money("opening_balance", {
      min: 0,
      help: helps.opening_balance,
    } as Partial<FieldDef>);
  if (opening === "both")
    money("opening_payable", {
      min: 0,
      help: helps.opening_payable,
    } as Partial<FieldDef>);
  fields.preferred_channel = {
    kind: "choice",
    label: labels.preferred_channel,
    options: choices(texts.channels, ["phone", "email", "sms", "whatsapp"]),
  };
  text("source", 100);
  if (tags !== null)
    fields.tags = {
      kind: "ref-list",
      label: labels.tags,
      record: tags,
      display: "name",
      table: "party_tag",
    };
  return fields;
};

/** The list filters `contactRecordService` answers over the card's own fields. */
type ContactFilterId =
  | "kind"
  | "status"
  | "parent"
  | "group"
  | "tag"
  | "currency"
  | "debtor"
  | "overdue"
  | "over-limit"
  | "last-movement";

const FILTERS: Readonly<
  Record<ContactFilterId, Pick<FilterDef, "field" | "kind">>
> = {
  kind: { field: "kind", kind: "choice" },
  status: { field: "status", kind: "choice" },
  parent: { field: "parent_account", kind: "ref" },
  group: { field: "contact_group", kind: "ref" },
  tag: { field: "tags", kind: "ref" },
  currency: { field: "currency", kind: "choice" },
  debtor: { field: "is_debtor", kind: "boolean" },
  overdue: { field: "is_overdue", kind: "boolean" },
  "over-limit": { field: "is_over_limit", kind: "boolean" },
  "last-movement": { field: "last_movement", kind: "date-range" },
};

/** The filters of a card's list by name, for `defineRecord`'s `list.filters`. */
const contactFilters = (
  ids: readonly ContactFilterId[],
  texts: PartyTexts = PARTY_TEXTS
): FilterDef[] =>
  ids.map((id) => ({ id, label: texts.fields.filters[id], ...FILTERS[id] }));

export type { ContactFieldsOptions, ContactFilterId };
export { contactFields, contactFilters };
