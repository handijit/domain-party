import { formatMoney } from "@handijitcom/app-kit";
import type { Kurus } from "@handijitcom/decimal";
import type { ReactElement } from "react";

/** Props of `Amount`. */
type AmountProps = {
  /** In the currency's minor unit. */
  value: Kurus;
  /** A `@handijitcom/tr-codes` currency code (`TRY`, `USD`, `HAS-G`). */
  currency: string;
  /** Colour a debit balance (owed to us) and a credit balance (owed by us). Default false. */
  isSigned?: boolean;
};

/** An amount with its currency (app-kit's `formatMoney`), in tabular figures. */
const Amount = ({
  value,
  currency,
  isSigned = false,
}: AmountProps): ReactElement => {
  const tone =
    !isSigned || value === 0
      ? ""
      : value > 0
        ? " hd-party-amount--debit"
        : " hd-party-amount--credit";
  return (
    <span className={`hd-party-amount${tone}`}>
      {formatMoney(value, currency)}
    </span>
  );
};

export type { AmountProps };
export { Amount };
