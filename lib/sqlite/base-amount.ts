import { asKurus, BASE_CURRENCY, mulDiv, toBase } from "@handijitcom/decimal";
import type { Kurus, Rate6 } from "@handijitcom/decimal";
import { minorUnitOf } from "@handijitcom/tr-codes";

/**
 * The lira value of an amount in its currency at `rate` (data contract §4.2, `decimal.toBase`):
 * the amount itself for TRY. The minor-unit digits come from `@handijitcom/tr-codes` (USD 2, JPY 0,
 * HAS-G 3).
 */
const baseAmountOf = (amount: Kurus, currency: string, rate: Rate6): Kurus =>
  currency === BASE_CURRENCY
    ? amount
    : toBase(amount, rate, { minorDigits: minorUnitOf(currency) });

/**
 * Whether a lira value a caller holds (a cash desk's own amount) may stand for `amount` at
 * `rate`: equal for TRY; otherwise at most the lira value of one minor unit of the currency
 * away (at least one kuruş), the most a conversion rounded once can be off.
 */
const isBaseOf = (
  amountBase: Kurus,
  amount: Kurus,
  currency: string,
  rate: Rate6
): boolean => {
  const exact = baseAmountOf(amount, currency, rate);
  if (currency === BASE_CURRENCY) return amountBase === exact;
  const unit = Math.max(1, baseAmountOf(asKurus(1), currency, rate));
  return Math.abs(amountBase - exact) <= unit;
};

/**
 * The lira value of `take` more of a movement worth `amountBase` for `amount`, `matched` of it
 * already matched for `matchedBase`: in proportion (rounded once, `decimal.mulDiv`), and the
 * rest exactly when the take closes it, so a fully matched movement's parts add up to its value.
 */
const baseShareOf = ({
  amount,
  amountBase,
  matched,
  matchedBase,
  take,
}: {
  amount: Kurus;
  amountBase: Kurus;
  matched: Kurus;
  matchedBase: Kurus;
  take: Kurus;
}): Kurus =>
  asKurus(
    matched + take === amount
      ? amountBase - matchedBase
      : mulDiv(amountBase, matched + take, amount) -
          mulDiv(amountBase, matched, amount)
  );

export { baseAmountOf, baseShareOf, isBaseOf };
