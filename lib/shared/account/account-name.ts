import { currencyLabelOf } from "@handijitcom/tr-codes";

/** The longest an account's code and name may be. */
const ACCOUNT_FIELD_LIMITS = { code: 40, name: 200 } as const;

/**
 * The name an account takes from its card when nobody gives it one: the card's, with the currency
 * after it for an account that is not in lira ("Ada USD"), while that fits.
 */
const defaultAccountName = (cardName: string, currency: string): string => {
  if (currency === "TRY") return cardName;
  const name = `${cardName} ${currencyLabelOf(currency)}`;
  return name.length > ACCOUNT_FIELD_LIMITS.name ? cardName : name;
};

/**
 * What an account is called once its card goes from one name to another: the new name for an
 * account that was called as the card was, null for one that has a name of its own.
 */
const followedAccountName = (
  account: { readonly name: string; readonly currency: string },
  from: string,
  to: string
): string | null =>
  account.name === from
    ? to
    : account.name === defaultAccountName(from, account.currency)
      ? defaultAccountName(to, account.currency)
      : null;

export { ACCOUNT_FIELD_LIMITS, defaultAccountName, followedAccountName };
