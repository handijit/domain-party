import { formatMoney } from "@handijitcom/app-kit";
import type { Kurus } from "@handijitcom/decimal";

import { PARTY_TEXTS, type PartyTexts } from "../texts/party.texts";

/**
 * A debt-positive balance in words, as the screens write it (app-kit's `formatBalance`):
 * "1.200,00 TL borçlu", "50,00 USD alacaklı", "—" when nothing is owed; never a signed amount.
 */
const balanceInWords = (
  balance: Kurus,
  currency = "TRY",
  texts: PartyTexts = PARTY_TEXTS
): string => {
  const words = texts.accountStatement;
  if (balance === 0) return words.settled;
  const amount = formatMoney(Math.abs(balance) as Kurus, currency);
  return `${amount} ${balance > 0 ? words.owes : words.inCredit}`;
};

export { balanceInWords };
