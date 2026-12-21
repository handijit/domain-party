import { rescale } from "@handijitcom/decimal";
import { minorUnitOf } from "@handijitcom/tr-codes";

/** The columns of a card that hold an amount, one per currency. */
type ContactMoneyField =
  "balance" | "overdue" | "opening_balance" | "opening_payable";

/** The digits an amount field of the currency holds: two (`kurus`), else four (`qty4`). */
const digitsOf = (currency: string): 2 | 4 =>
  minorUnitOf(currency) === 2 ? 2 : 4;

/**
 * An amount column's name for a currency: the first currency's has the plain name, another's its
 * code after it (`balance_usd`, `opening_balance_has_g`).
 */
const contactMoneyField = (
  field: ContactMoneyField,
  currency: string,
  first: string
): string =>
  currency === first
    ? field
    : `${field}_${currency.toLowerCase().replace(/[^a-z0-9]/g, "_")}`;

/** An amount in the currency's minor unit as its field holds it (gold's milligram at four digits). */
const toContactAmount = (amount: number, currency: string): number =>
  rescale(amount, minorUnitOf(currency), digitsOf(currency));

/** A field's amount in the currency's minor unit, or null when it is finer than that unit. */
const fromContactAmount = (value: number, currency: string): number | null => {
  const amount = rescale(value, digitsOf(currency), minorUnitOf(currency));
  return toContactAmount(amount, currency) === value ? amount : null;
};

export type { ContactMoneyField };
export { digitsOf, fromContactAmount, contactMoneyField, toContactAmount };
