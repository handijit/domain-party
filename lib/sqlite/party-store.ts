import type { DataContext } from "@handijitcom/data/sqlite";

import { partyError } from "@handijitcom/domain-party";

import { createAccountMerge } from "./account-merge";
import { createAccountNames } from "./account-name";
import { createAccountStore } from "./account-store";
import { type PartyStoreOptions, createContext } from "./context";
import { createContactStore } from "./contact-store";
import { type PartyImports, createImports } from "./importer";
import { createLedgerRemoval } from "./ledger-removal";
import { createLedgerStore } from "./ledger-store";
import { createLinkStore } from "./link-store";
import { createLocationStore } from "./location-store";
import { createOpeningUndo } from "./opening-undo";
import { createReaders } from "./readers";
import type { AccountsApi, PartyStore } from "./store-types";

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
  const ledgers = createLedgerStore(ctx, readers);
  const names = createAccountNames(ctx);
  const {
    accounts: base,
    members,
    dropAccount,
  } = createAccountStore(ctx, readers, names);
  const clearOpening = createOpeningUndo(ctx, ledgers.ledger);
  const accounts: AccountsApi = {
    ...base,
    undoInsert: (id, version) =>
      ctx.transaction(() => {
        readers.requireAccount(id);
        if (!clearOpening(id))
          throw partyError(ctx.texts, "accountHasMovements");
        dropAccount(id, version);
      }),
    merge: createAccountMerge(ctx, readers, ledgers),
  };
  const addresses = createLocationStore(ctx, readers);
  const links = createLinkStore(ctx, readers);
  const store: PartyStore = {
    ...createContactStore(ctx, readers, accounts, {
      addresses,
      links,
      dropAccount,
      clearOpening,
      ledgers,
      names,
    }),
    addresses,
    links,
    accounts,
    members,
    ledger: ledgers.ledger,
    removeLedger: createLedgerRemoval(ctx, ledgers.ledger),
  };
  return { ...store, imports: createImports(ctx, store) };
};

export { createPartyStore };
