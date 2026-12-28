import { mergeTexts } from "@handijitcom/app-kit";
import { buildCustomerStatement, PARTY_TEXTS } from "@handijitcom/domain-party";
import type {
  AccountId,
  CustomerStatement,
  PartyTextOverrides,
  StatementDocument,
  StatementSources,
} from "@handijitcom/domain-party";

import type { LedgerApi } from "./store-types";

/** The days a statement is asked for, both included; an end left out is open. */
type StatementRange = { readonly from?: string; readonly to?: string };

/** The days, and whether what was cancelled for good is shown with its cancelling. */
type CustomerStatementQuery = StatementRange & { readonly cancelled?: boolean };

/** What `customerStatement` reads. */
type CustomerStatementSourcesInput = {
  readonly ledger: Pick<LedgerApi, "accountStatement">;
  /** How each source type names its documents; a row of another is named by its kind. */
  readonly sources?: StatementSources;
  /** The account's documents without an amount (invoices of work already in debt). */
  readonly documents?: (
    accountId: AccountId,
    range: StatementRange
  ) => readonly StatementDocument[];
  readonly texts?: PartyTextOverrides;
};

/**
 * The customer's statement (Hesap): the balance before `from`, every live movement named by its
 * source and the host's documents of no amount, in their order, each with what is owed after it.
 * `accountLine`, `accountStatementData` and `accountStatementFile` read it.
 */
const customerStatement = (
  { ledger, sources, documents, texts }: CustomerStatementSourcesInput,
  accountId: AccountId,
  { cancelled = false, ...range }: CustomerStatementQuery = {}
): CustomerStatement =>
  buildCustomerStatement(
    ledger.accountStatement({ accountId, cancelled, ...range }),
    {
      cancelled,
      ...(sources === undefined ? {} : { sources }),
      documents: documents?.(accountId, range) ?? [],
      texts: mergeTexts(PARTY_TEXTS, texts),
    }
  );

export type {
  CustomerStatementQuery,
  CustomerStatementSourcesInput,
  StatementRange,
};
export { customerStatement };
