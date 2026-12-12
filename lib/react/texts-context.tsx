import { createTextsContext } from "@handijitcom/app-kit/react";
import type { TextsProviderProps } from "@handijitcom/app-kit/react";
import { PARTY_TEXTS } from "@handijitcom/domain-party";
import type { PartyTexts } from "@handijitcom/domain-party";

// The one text pattern of every package (app-kit's `createTextsContext`): a provider lays a
// program's words over the provider above it, and the screens read them with `usePartyTexts`.
const { TextsProvider, useTexts } = createTextsContext(PARTY_TEXTS, {
  name: "PartyTexts",
});

/** Props of `PartyTextsProvider`: the words to replace (`texts`) and the screens below it. */
type PartyTextsProviderProps = TextsProviderProps<PartyTexts>;

/** Gives every screen below it the program's texts, over those of a provider above. */
const PartyTextsProvider = TextsProvider;

/** The texts of the nearest `PartyTextsProvider`, or the defaults. */
const usePartyTexts = (): PartyTexts => useTexts();

export type { PartyTextsProviderProps };
export { PartyTextsProvider, usePartyTexts };
