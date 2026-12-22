import { fillText } from "@handijitcom/app-kit";
import { currencyLabelOf, isCurrencyCode } from "@handijitcom/tr-codes";

import type {
  Account,
  AccountInput,
  AccountKind,
  Contact,
  ContactStatus,
  DueRule,
  RiskAction,
} from "../../types/contact";
import type { ContactId } from "../../types/ids";
import { ACCOUNT_KINDS } from "../contact/person-fields";
import type { FieldIssue } from "../errors/party-error";
import { isValidDueRule } from "../ledger/due-date";
import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";

/** An account's fields as `validateAccount` settles them, before the store gives it an id. */
type AccountFields = {
  /** Null: the store derives it from the contact's code. */
  code: string | null;
  name: string;
  currency: string;
  dueRule: DueRule | null;
  creditLimit: number | null;
  riskAction: RiskAction;
  status: ContactStatus;
  kind: AccountKind | null;
  responsibleId: ContactId | null;
};

/** Options of `validateAccount`. */
type ValidateAccountOptions = {
  /** The account's contact: its defaults fill a new account's terms. */
  contact: Contact;
  /** The saved account the input changes; fields left out keep its values. Default none. */
  existing?: Account | null;
  /** Default `PARTY_TEXTS`. */
  texts?: PartyTexts;
};

/** The longest an account's code and name may be. */
const ACCOUNT_FIELD_LIMITS = { code: 40, name: 200 } as const;

/**
 * Settles an account input against its saved version and its contact's defaults (data contract
 * §7.1: a new account takes the contact's currency, due rule, credit limit and risk action) and
 * checks what needs no database: lengths, the currency code (`@handijitcom/tr-codes`, `HAS-G`
 * included), the credit limit, the due rule and the kind. The store adds the rest (a unique
 * code, a currency fixed once the account has movements, a responsible person who exists).
 */
const validateAccount = (
  input: AccountInput,
  { contact, existing = null, texts = PARTY_TEXTS }: ValidateAccountOptions
): { account: AccountFields; issues: FieldIssue[] } => {
  const issues: FieldIssue[] = [];
  const errors = texts.errors;
  const tooLong = (field: keyof typeof ACCOUNT_FIELD_LIMITS, value: string) => {
    if (value.length > ACCOUNT_FIELD_LIMITS[field])
      issues.push({
        field,
        message: fillText(errors.tooLong, { max: ACCOUNT_FIELD_LIMITS[field] }),
      });
  };
  // An empty currency is the saved one, or the contact's.
  const givenCurrency = (input.currency ?? "").trim().toUpperCase();
  const currency =
    givenCurrency === ""
      ? (existing?.currency ?? contact.currency)
      : givenCurrency;
  if (!isCurrencyCode(currency))
    issues.push({ field: "currency", message: errors.currencyInvalid });
  const codeText =
    input.code === undefined || input.code === null
      ? (existing?.code ?? null)
      : input.code.trim() === ""
        ? (existing?.code ?? null)
        : input.code.trim();
  if (codeText !== null) tooLong("code", codeText);
  const givenName = (input.name ?? existing?.name ?? "").trim();
  const name =
    givenName !== ""
      ? givenName
      : currency === "TRY"
        ? contact.name
        : `${contact.name} ${currencyLabelOf(currency)}`;
  tooLong("name", name);
  const creditLimit =
    input.creditLimit === undefined
      ? existing === null
        ? contact.creditLimit
        : existing.creditLimit
      : input.creditLimit;
  if (
    creditLimit !== null &&
    !(Number.isSafeInteger(creditLimit) && creditLimit >= 0)
  )
    issues.push({ field: "creditLimit", message: errors.creditLimitInvalid });
  const dueRule =
    input.dueRule === undefined
      ? existing === null
        ? contact.dueRule
        : existing.dueRule
      : input.dueRule;
  if (dueRule !== null && !isValidDueRule(dueRule))
    issues.push({ field: "dueRule", message: errors.dueRuleInvalid });
  const kind = input.kind === undefined ? (existing?.kind ?? null) : input.kind;
  if (kind !== null && !ACCOUNT_KINDS.includes(kind))
    issues.push({ field: "kind", message: errors.accountKindInvalid });
  return {
    account: {
      code: codeText,
      name,
      currency,
      dueRule,
      creditLimit,
      riskAction:
        input.riskAction ?? existing?.riskAction ?? contact.riskAction,
      status: input.status ?? existing?.status ?? "active",
      kind,
      responsibleId:
        input.responsibleId === undefined
          ? (existing?.responsibleId ?? null)
          : input.responsibleId,
    },
    issues,
  };
};

export type { AccountFields, ValidateAccountOptions };
export { ACCOUNT_FIELD_LIMITS, validateAccount };
