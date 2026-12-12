import type { DataContext } from "@handijitcom/data/sqlite";

import { createAccountStore } from "./account-store";
import { type PartyStoreOptions, createContext } from "./context";
import { createContactStore } from "./contact-store";
import { type PartyImports, createImports } from "./importer";
import { createLedgerStore } from "./ledger-store";
import { createLinkStore } from "./link-store";
import { createLocationStore } from "./location-store";
import { createReaders } from "./readers";
import type { PartyStore } from "./store-types";

/**
 * The module's store over the host's `@handijitcom/data` context (`createDataContext` in the data
 * process), after `migrateDataTables` and `migratePartySchema` ran. Main records go through
 * data's record store (common columns, the optimistic lock, soft delete, the folded `search`
 * text, the journal), ledger rows are only added, and the derived balances and open items are
 * kept in the same transaction. Every write runs in one transaction, nested in the host's when
 * it has one open. Refusals throw `PartyError` with a Turkish sentence and the fields to correct;
 * a stale `version` throws data's `VERSION_CONFLICT`.
 */
const createPartyStore = (
  context: DataContext,
  options: PartyStoreOptions = {}
): PartyStore & { imports: PartyImports } => {
  const ctx = createContext(context, options);
  const readers = createReaders(ctx);
  const { accounts, members } = createAccountStore(ctx, readers);
  const addresses = createLocationStore(ctx, readers);
  const links = createLinkStore(ctx, readers);
  const store: PartyStore = {
    ...createContactStore(ctx, readers, accounts, { addresses, links }),
    addresses,
    links,
    accounts,
    members,
    ledger: createLedgerStore(ctx, readers),
  };
  return { ...store, imports: createImports(ctx, store) };
};

export { createPartyStore };
