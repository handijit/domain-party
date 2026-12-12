import { isTckn, isVkn } from "@handijitcom/tr";

/**
 * The TCKN an e-Arşiv invoice carries for a buyer whose identity number is not known (GİB's
 * convention). Its check digit does not hold, so it is accepted by name, and it is never
 * required to be unique.
 */
const UNKNOWN_TCKN = "11111111111";

/** What `checkTaxNumber` found. */
type TaxNumberCheck = {
  /** The number as stored: no spaces. */
  value: string;
  /** `vkn` (10 digits), `tckn` (11 digits), or null (empty, or a foreign number). */
  type: "vkn" | "tckn" | null;
  /** Why it is refused: not 10 or 11 digits, or a check digit that does not hold; null: fine. */
  issue: "length" | "checksum" | null;
};

const WHITESPACE = /\s+/g;
const DIGITS = /^\d+$/;

/**
 * Checks a VKN or TCKN of a contact in Türkiye: 10 digits with a valid VKN check digit, or 11
 * with a valid TCKN check digit (or `UNKNOWN_TCKN`). Empty is fine (the field is optional). A
 * foreign contact's number (`country` other than `TR`) is taken as typed.
 */
const checkTaxNumber = (value: string, country = "TR"): TaxNumberCheck => {
  const compact = value.replace(WHITESPACE, "");
  if (compact === "" || country !== "TR") {
    return { value: compact, type: null, issue: null };
  }
  if (
    !DIGITS.test(compact) ||
    (compact.length !== 10 && compact.length !== 11)
  ) {
    return { value: compact, type: null, issue: "length" };
  }
  if (compact.length === 10) {
    return {
      value: compact,
      type: "vkn",
      issue: isVkn(compact) ? null : "checksum",
    };
  }
  return {
    value: compact,
    type: "tckn",
    issue: compact === UNKNOWN_TCKN || isTckn(compact) ? null : "checksum",
  };
};

/** A GİB mailbox label: `urn:mail:` and an address (`urn:mail:defaultpk@firma.com.tr`). */
const E_DOCUMENT_ALIAS = /^urn:mail:[^\s@]+@[^\s@]+$/;

/** True for a GİB e-Fatura or e-İrsaliye mailbox label. */
const isValidEDocumentAlias = (value: string): boolean =>
  E_DOCUMENT_ALIAS.test(value);

export type { TaxNumberCheck };
export { checkTaxNumber, isValidEDocumentAlias, UNKNOWN_TCKN };
