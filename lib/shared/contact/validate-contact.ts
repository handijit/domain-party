import { fillText } from "@handijitcom/app-kit";
import type { Kurus, Pct2 } from "@handijitcom/decimal";
import { isCalendarDate } from "@handijitcom/data";
import { isIban } from "@handijitcom/tr";
import { isCurrencyCode } from "@handijitcom/tr-codes";

import type { Contact, ContactInput, DueRule } from "../../types/contact";
import type { TagId } from "../../types/ids";
import type { FieldIssue } from "../errors/party-error";
import { isValidDueRule } from "../ledger/due-date";
import { isMovementKindName } from "../ledger/movement-kinds";
import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";
import {
  isLanguageCode,
  LIFECYCLES,
  lifecycleStatus,
  PREFERRED_CHANNELS,
  TAX_PROFILES,
} from "./person-fields";
import { isParentKind } from "./relations";
import { checkTaxNumber, isValidEDocumentAlias } from "./tax-number";

/** A contact's fields as `validateContact` settles them, before the store gives it an id. */
type ContactFields = Omit<
  Contact,
  | "id"
  | "version"
  | "code"
  | "phoneE164"
  | "eInvoiceCheckedAt"
  | "tagIds"
  | "createdAt"
  | "updatedAt"
> & {
  /** Null: the store numbers it (a new contact) or keeps the saved code. */
  code: string | null;
  /** Null: the tags stay as saved. */
  tagIds: TagId[] | null;
};

/** Options of `validateContact`. */
type ValidateContactOptions = {
  /** The saved contact the input changes; fields left out keep its values. Default none. */
  existing?: Contact | null;
  /** The sentences of the issues. Default `PARTY_TEXTS`. */
  texts?: PartyTexts;
};

/** What `validateContact` returns: the settled fields and every issue found (none: valid). */
type ContactValidation = { contact: ContactFields; issues: FieldIssue[] };

/** The longest each text field may be, in characters. */
const MAX_LENGTH = {
  code: 30,
  name: 200,
  firstName: 100,
  lastName: 100,
  taxOffice: 80,
  phone: 30,
  email: 120,
  address: 400,
  district: 40,
  city: 40,
  postalCode: 10,
  eInvoiceAlias: 200,
  despatchAlias: 200,
  notes: 2000,
  personNo: 30,
  cardNo: 40,
  qrCode: 200,
  source: 100,
} as const;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COUNTRY = /^[A-Z]{2}$/;

type TextField = keyof typeof MAX_LENGTH;

/**
 * Settles a contact input against its saved version and checks every rule that needs no
 * database: required name, lengths, VKN/TCKN check digits, e-mail, IBAN, mailbox labels,
 * country and currency codes (`@handijitcom/tr-codes`), credit limit, discount, due rule, the
 * parent account's kind, the tax profile, the language, the roles, the lifecycle and the birth
 * date, the preferred channel. The store adds the checks that do (unique code, tax number, person and card numbers and
 * QR code, group, tags and parent account that exist, no parent cycle). Text is trimmed.
 */
const validateContact = (
  input: ContactInput,
  { existing = null, texts = PARTY_TEXTS }: ValidateContactOptions = {}
): ContactValidation => {
  const issues: FieldIssue[] = [];
  const errors = texts.errors;
  const text = (field: TextField): string => {
    const given = input[field] as string | null | undefined;
    const value = (
      given ??
      (existing?.[field] as string | undefined) ??
      ""
    ).trim();
    if (value.length > MAX_LENGTH[field]) {
      issues.push({
        field,
        message: fillText(errors.tooLong, { max: MAX_LENGTH[field] }),
      });
    }
    return value;
  };

  const entity = input.entity ?? existing?.entity ?? "company";
  const firstName = text("firstName");
  const lastName = text("lastName");
  let name = text("name");
  if (name === "" && entity === "person") {
    name = `${firstName} ${lastName}`.trim();
  }
  if (name === "") {
    issues.push({
      field: entity === "person" ? "firstName" : "name",
      message:
        entity === "person" ? errors.personNameRequired : errors.nameRequired,
    });
  }

  const country = (input.country ?? existing?.country ?? "TR")
    .trim()
    .toUpperCase();
  if (!COUNTRY.test(country)) {
    issues.push({ field: "country", message: errors.countryInvalid });
  }

  const tax = checkTaxNumber(
    input.taxNumber ?? existing?.taxNumber ?? "",
    country
  );
  if (tax.issue !== null) {
    issues.push({
      field: "taxNumber",
      message:
        tax.issue === "length"
          ? errors.taxNumberLength
          : errors.taxNumberInvalid,
    });
  }

  const email = text("email");
  if (email !== "" && !EMAIL.test(email)) {
    issues.push({ field: "email", message: errors.emailInvalid });
  }

  const ibanText = (input.iban ?? existing?.iban ?? "").trim();
  // A valid IBAN is kept compact and upper-case (TR330006100519786457841326).
  const iban = isIban(ibanText)
    ? ibanText.replace(/\s/g, "").toUpperCase()
    : ibanText;
  if (iban !== "" && !isIban(iban)) {
    issues.push({ field: "iban", message: errors.ibanInvalid });
  }

  for (const field of ["eInvoiceAlias", "despatchAlias"] as const) {
    const alias = text(field);
    if (alias !== "" && !isValidEDocumentAlias(alias)) {
      issues.push({ field, message: errors.aliasInvalid });
    }
  }

  // An empty currency is the saved one, or lira.
  const givenCurrency = (input.currency ?? "").trim().toUpperCase();
  const currency =
    givenCurrency === "" ? (existing?.currency ?? "TRY") : givenCurrency;
  if (!isCurrencyCode(currency)) {
    issues.push({ field: "currency", message: errors.currencyInvalid });
  }

  const creditLimit =
    input.creditLimit === undefined
      ? (existing?.creditLimit ?? null)
      : input.creditLimit;
  if (
    creditLimit !== null &&
    !(Number.isSafeInteger(creditLimit) && creditLimit >= 0)
  ) {
    issues.push({ field: "creditLimit", message: errors.creditLimitInvalid });
  }

  const discountRate = input.discountRate ?? existing?.discountRate ?? 0;
  if (!(
    Number.isInteger(discountRate) &&
    discountRate >= 0 &&
    discountRate <= 10_000
  )) {
    issues.push({ field: "discountRate", message: errors.discountInvalid });
  }

  const dueRule: DueRule | null =
    input.dueRule === undefined ? (existing?.dueRule ?? null) : input.dueRule;
  if (dueRule !== null && !isValidDueRule(dueRule)) {
    issues.push({ field: "dueRule", message: errors.dueRuleInvalid });
  }

  const parentId =
    input.parentId === undefined
      ? (existing?.parentId ?? null)
      : input.parentId;
  const parentKind =
    parentId === null
      ? null
      : (input.parentKind ?? existing?.parentKind ?? "other");
  if (parentKind !== null && !isParentKind(parentKind)) {
    issues.push({ field: "parentKind", message: errors.parentKindInvalid });
  }

  const taxProfile = input.taxProfile ?? existing?.taxProfile ?? "";
  if (!TAX_PROFILES.includes(taxProfile)) {
    issues.push({ field: "taxProfile", message: errors.taxProfileInvalid });
  }

  const language = (input.language ?? existing?.language ?? "")
    .trim()
    .toLowerCase();
  if (!isLanguageCode(language)) {
    issues.push({ field: "language", message: errors.languageInvalid });
  }

  const roles =
    input.roles === undefined
      ? [...(existing?.roles ?? [])]
      : [...new Set(input.roles.map((role) => role.trim()))];
  if (!roles.every(isMovementKindName)) {
    issues.push({ field: "roles", message: errors.roleInvalid });
  }

  const lifecycle =
    input.lifecycle === undefined
      ? (existing?.lifecycle ?? null)
      : input.lifecycle;
  if (lifecycle !== null && !LIFECYCLES.includes(lifecycle)) {
    issues.push({ field: "lifecycle", message: errors.lifecycleInvalid });
  }

  const birthDate =
    input.birthDate === undefined
      ? (existing?.birthDate ?? null)
      : input.birthDate;
  if (birthDate !== null && !isCalendarDate(birthDate)) {
    issues.push({ field: "birthDate", message: errors.dateInvalid });
  }

  const preferredChannel =
    input.preferredChannel ?? existing?.preferredChannel ?? "";
  if (!PREFERRED_CHANNELS.includes(preferredChannel)) {
    issues.push({ field: "preferredChannel", message: errors.channelInvalid });
  }

  // A lifecycle given without a status sets it; a status given wins.
  const status =
    input.status ??
    (input.lifecycle !== undefined &&
    input.lifecycle !== null &&
    LIFECYCLES.includes(input.lifecycle)
      ? lifecycleStatus(input.lifecycle)
      : (existing?.status ?? "active"));

  const codeText = input.code === undefined ? null : (input.code ?? "").trim();
  if (codeText !== null && codeText.length > MAX_LENGTH.code) {
    issues.push({
      field: "code",
      message: fillText(errors.tooLong, { max: MAX_LENGTH.code }),
    });
  }

  return {
    contact: {
      kind: input.kind,
      entity,
      code: codeText === null || codeText === "" ? null : codeText,
      name,
      firstName,
      lastName,
      taxOffice: text("taxOffice"),
      taxNumber: tax.value,
      phone: text("phone"),
      email,
      address: text("address"),
      district: text("district"),
      city: text("city"),
      country,
      postalCode: text("postalCode"),
      iban,
      currency,
      dueRule,
      creditLimit: creditLimit as Kurus | null,
      riskAction: input.riskAction ?? existing?.riskAction ?? "warn",
      discountRate: discountRate as Pct2,
      eInvoiceStatus:
        input.eInvoiceStatus ?? existing?.eInvoiceStatus ?? "unknown",
      eInvoiceAlias: text("eInvoiceAlias"),
      despatchAlias: text("despatchAlias"),
      groupId:
        input.groupId === undefined
          ? (existing?.groupId ?? null)
          : input.groupId,
      notes: text("notes"),
      status,
      tagIds: input.tagIds === undefined ? null : [...new Set(input.tagIds)],
      parentId,
      parentKind,
      taxProfile,
      language,
      roles,
      lifecycle,
      personNo: text("personNo"),
      cardNo: text("cardNo"),
      qrCode: text("qrCode"),
      birthDate,
      preferredChannel,
      source: text("source"),
    },
    issues,
  };
};

/** The longest each contact text field may be (for a form's `maxLength`). */
const CONTACT_FIELD_LIMITS: Readonly<Record<TextField, number>> = MAX_LENGTH;

export type { ContactFields, ContactValidation, ValidateContactOptions };
export { CONTACT_FIELD_LIMITS, validateContact };
