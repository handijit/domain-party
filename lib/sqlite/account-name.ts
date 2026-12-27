import {
  defaultAccountName,
  followedAccountName,
} from "@handijitcom/domain-party";
import type {
  Account,
  AccountId,
  Contact,
  ContactId,
} from "@handijitcom/domain-party";
import type { JournalEntry } from "@handijitcom/data/sqlite";

import type { StoreContext } from "./context";

/** The account kinds that are somebody's own: a family's, a household's and a unit's are not. */
const SHARED_KINDS: ReadonlySet<string> = new Set([
  "family",
  "household",
  "unit",
]);

const isOwnAccount = ({ kind }: Pick<Account, "kind">): boolean =>
  !SHARED_KINDS.has(kind ?? "");

/** What an entry wrote over the row's name: `[before, after]`, or undefined. */
const renameOf = ({
  changes,
  op,
}: JournalEntry): readonly [string, string] | undefined =>
  op === "update"
    ? (changes["name"] as unknown as readonly [string, string] | undefined)
    : undefined;

/** What the names are read and written with: a store's context, or a migration step's. */
type AccountNamesContext = Pick<StoreContext, "all" | "data"> & {
  stores: Pick<StoreContext["stores"], "account">;
};

type AccountNames = {
  /** Gives the own accounts among these that are called `from` the name they have under `to`. */
  follow: (accounts: readonly Account[], from: string, to: string) => void;
  /**
   * What the account was called at `version`, when all that was written since is its card's name:
   * a form opened before the card was renamed holds nothing stale but that. Null otherwise.
   */
  nameAt: (
    account: Account,
    contact: Contact,
    version: number
  ) => string | null;
  /** An account that came back was away while its card was renamed: it takes the name it missed. */
  catchUp: (account: Account, contact: Contact) => void;
  /**
   * Before a merge is taken back: an account that came over and has since followed the card that
   * stayed is called again as the merge (`last`: its last seq) left it.
   */
  unfollow: (id: AccountId, kept: Contact, last: number) => void;
  /** Calls every live own account as its card is, whatever it was called; answers how many it changed. */
  align: () => number;
  /**
   * Once, as an earlier version's file is taken over: an own account still called as its card was
   * when the account was last named, by what the journal says, is called as the card is now. What
   * the journal does not prove was given on purpose, and stays.
   */
  repair: () => void;
};

/**
 * The names of accounts beside their cards'. An account opened without a name is called as its
 * card is and keeps following it; one with a name of its own, a family's, a household's and a
 * unit's never do. Each name is written by the record store, so the version, the search text and
 * the journal move with it.
 */
const createAccountNames = ({
  all,
  data,
  stores,
}: AccountNamesContext): AccountNames => {
  const entriesOf = (table: string, rowId: string): JournalEntry[] =>
    data.journal.read({ table, rowId, limit: Number.MAX_SAFE_INTEGER });

  const follow = (
    accounts: readonly Account[],
    from: string,
    to: string
  ): void => {
    for (const account of accounts) {
      if (!isOwnAccount(account)) continue;
      const name = followedAccountName(account, from, to);
      if (name !== null)
        stores.account.update(account.id, account.version, { name });
    }
  };

  /** Whether an entry only made the account follow its card: a rename, its undo, `alignNames`. */
  const followsOf = (
    account: Pick<Account, "currency">,
    contact: Pick<Contact, "id" | "name">
  ): ((entry: JournalEntry) => boolean) => {
    const names = new Set([contact.name]);
    for (const entry of entriesOf("party_contact", contact.id))
      for (const name of renameOf(entry) ?? []) names.add(name);
    return (entry) => {
      const after = renameOf(entry)?.[1];
      return (
        after !== undefined &&
        Object.keys(entry.changes).length === 1 &&
        [...names].some(
          (name) =>
            followedAccountName({ ...account, name: after }, name, name) !==
            null
        )
      );
    };
  };

  const nameAt = (
    account: Account,
    contact: Contact,
    version: number
  ): string | null => {
    if (version >= account.version) return null;
    const since = entriesOf("party_account", account.id).filter(
      (entry) => entry.version !== null && entry.version > version
    );
    return since.length === account.version - version &&
      since.every(followsOf(account, contact))
      ? (renameOf(since[0] as JournalEntry) as readonly [string, string])[0]
      : null;
  };

  const catchUp = (account: Account, contact: Contact): void => {
    const removal = entriesOf("party_account", account.id).findLast(
      ({ op }) => op === "delete"
    )?.seq;
    const missed = entriesOf("party_contact", contact.id).find(
      (entry) =>
        removal !== undefined &&
        entry.seq > removal &&
        renameOf(entry) !== undefined
    );
    if (missed !== undefined)
      follow(
        [account],
        (renameOf(missed) as readonly [string, string])[0],
        contact.name
      );
  };

  const unfollow = (id: AccountId, kept: Contact, last: number): void => {
    const row = stores.account.get(id) as
      { name: string; currency: string; version: number } | undefined;
    if (row === undefined) return;
    const since = entriesOf("party_account", id).filter(
      (entry) => entry.seq > last && renameOf(entry) !== undefined
    );
    if (since.length > 0 && since.every(followsOf(row, kept)))
      stores.account.update(id, row.version, {
        name: (
          renameOf(since[0] as JournalEntry) as readonly [string, string]
        )[0],
      });
  };

  /** Every name the journal says a row had, in order. */
  const namesWritten = (
    table: string,
    rowId: string
  ): { seq: number; before: string | null; after: string }[] =>
    entriesOf(table, rowId).flatMap(({ changes, seq }) => {
      // An event may carry a `name` of its own, which is no pair.
      const pair = changes["name"] as unknown;
      return Array.isArray(pair)
        ? [{ seq, before: pair[0] as string | null, after: pair[1] as string }]
        : [];
    });

  /** The live own accounts that are not called as their cards are. */
  const apart = (): (Pick<Account, "id" | "version" | "currency" | "name"> & {
    contact_id: ContactId;
    card: string;
    card_version: number;
  })[] =>
    all<
      Pick<Account, "id" | "version" | "kind" | "currency" | "name"> & {
        contact_id: ContactId;
        card: string;
        card_version: number;
      }
    >(
      `SELECT a.id, a.version, a.kind, a.name, a.currency, a.contact_id, c.name AS card,
              c.version AS card_version
         FROM party_account a JOIN party_contact c ON c.id = a.contact_id
        WHERE a.deleted_at IS NULL AND c.deleted_at IS NULL AND a.name <> c.name
        ORDER BY a.id`
    ).filter(
      (row) =>
        isOwnAccount(row) &&
        followedAccountName(row, row.card, row.card) === null
    );

  const align = (): number =>
    data.transaction(() => {
      const rows = apart();
      for (const { card, currency, id, version } of rows)
        stores.account.update(id, version, {
          name: defaultAccountName(card, currency),
        });
      return rows.length;
    });

  const repair = (): void => {
    for (const row of apart()) {
      // A card never written again was never renamed: its journal is not read for that.
      if (row.card_version === 1) continue;
      const writes = namesWritten("party_contact", row.contact_id);
      const [first] = writes;
      if (first === undefined) continue;
      // An account the journal never named (a file taken over) was named with the card's first.
      const at = namesWritten("party_account", row.id).at(-1)?.seq ?? 0;
      const then =
        writes.findLast(({ seq }) => seq <= at)?.after ??
        first.before ??
        first.after;
      const name = followedAccountName(row, then, row.card);
      if (name !== null) stores.account.update(row.id, row.version, { name });
    }
  };

  return { align, catchUp, follow, nameAt, repair, unfollow };
};

export type { AccountNames };
export { createAccountNames, isOwnAccount };
