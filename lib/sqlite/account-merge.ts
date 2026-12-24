import { DataError } from "@handijitcom/data";
import { mergeRecords } from "@handijitcom/data/sqlite";
import { PARTY_RECORD_TYPES, partyError } from "@handijitcom/domain-party";
import type {
  Account,
  AccountId,
  AccountMergeInput,
  AccountMergeResult,
} from "@handijitcom/domain-party";

import type { StoreContext } from "./context";
import type { LedgerStore } from "./ledger-store";
import type { Readers } from "./readers";
import { PARTY_TABLES } from "./tables";

/** The account kinds that are somebody's own: a family's, a household's and a unit's are not. */
const SHARED_KINDS: ReadonlySet<string> = new Set([
  "family",
  "household",
  "unit",
]);

/**
 * The columns of the module's own tables that name an account, as `mergeRecords` moves them. A
 * movement keeps its id, so what names a movement (a cash record, an allocation) stays right.
 */
const ACCOUNT_REFERENCES = [
  { table: "party_movement", column: "account_id" },
  // The devir is posted with its account as the source.
  {
    table: "party_movement",
    column: "source_id",
    typeColumn: "source_type",
    type: PARTY_RECORD_TYPES.account,
  },
  { table: "party_allocation", column: "account_id" },
  { table: "party_item_due", column: "account_id" },
  { table: "party_account_member", column: "account_id" },
] as const;

const LIVE = "m.reversal_of IS NULL AND m.reversed_by IS NULL";

/** The accounts of a card a merge may join: its oldest own account in each currency. */
const mainAccounts = (
  accounts: readonly Account[]
): ReadonlyMap<string, Account> => {
  const byCurrency = new Map<string, Account>();
  for (const account of accounts)
    if (
      !SHARED_KINDS.has(account.kind ?? "") &&
      !byCurrency.has(account.currency)
    )
      byCurrency.set(account.currency, account);
  return byCurrency;
};

/**
 * Merges two accounts of one contact in one currency into one: the ledger moves over as it is
 * (no movement is written again, so a cash record's link to its movement still holds), then the
 * account is settled oldest first.
 */
const createAccountMerge = (
  ctx: StoreContext,
  { requireAccount }: Readers,
  { ledger, core }: LedgerStore
): ((input: AccountMergeInput) => AccountMergeResult) => {
  const { all, run, texts, stores } = ctx;

  /**
   * Both accounts hold a live movement of one source (each its devir, or a part of one record's
   * debt): the one that comes over stays the row it was, on its own day, marked as a part. So a
   * closed month's figures stand, and the merge can be taken back after the month was closed.
   */
  const keepParts = (from: AccountId, to: AccountId): void => {
    for (const { id } of all<{ id: string }>(
      `SELECT m.id FROM party_movement m
       JOIN party_movement k ON k.account_id = ?2 AND k.source_type = m.source_type
         AND k.source_id = CASE WHEN m.source_type = '${PARTY_RECORD_TYPES.account}'
           AND m.source_id = ?1 THEN ?2 ELSE m.source_id END
         AND k.part_id IS NULL AND k.reversal_of IS NULL AND k.reversed_by IS NULL
       WHERE m.account_id = ?1 AND m.part_id IS NULL AND ${LIVE} ORDER BY m.id`,
      from,
      to
    )) {
      run("UPDATE party_movement SET part_id = id WHERE id = ?", id);
      ctx.data.journal.append({
        table: "party_movement",
        rowId: id,
        op: "update",
        version: null,
        changes: { part_id: [null, id] },
      });
    }
  };

  return (input) =>
    ctx.transaction(() => {
      const onAccountMerge = ctx.onAccountMerge;
      if (onAccountMerge === undefined)
        throw new TypeError(
          "accounts.merge: pass createPartyStore's onAccountMerge, which moves the account columns of the other modules"
        );
      const { keepId, mergeId, reason = null } = input;
      if (keepId === mergeId) throw partyError(texts, "accountMergeSelf");
      const keep = requireAccount(keepId);
      const from = requireAccount(mergeId);
      if (from.version !== input.mergeVersion)
        throw new DataError(
          texts.errors.accountMergeStale,
          "VERSION_CONFLICT",
          {
            details: { currentVersion: from.version },
          }
        );
      if (keep.contactId !== from.contactId)
        throw partyError(texts, "accountMergeContact");
      if (keep.currency !== from.currency)
        throw partyError(texts, "accountMergeCurrency");
      keepParts(from.id, keep.id);
      // A member who owns the kept account, or is its member already.
      for (const row of all<{ id: string; version: number }>(
        `SELECT id, version FROM party_account_member
         WHERE account_id = ? AND deleted_at IS NULL AND (contact_id = ? OR contact_id IN (
           SELECT contact_id FROM party_account_member WHERE account_id = ? AND deleted_at IS NULL))`,
        from.id,
        keep.contactId,
        keep.id
      ))
        stores.member.remove(row.id, row.version);
      const moved = mergeRecords(ctx.data, {
        table: PARTY_TABLES.account,
        fromId: from.id,
        toId: keep.id,
        references: ACCOUNT_REFERENCES,
        reason,
      });
      for (const table of [
        "party_open_item",
        "party_balance",
        "party_payment_stat",
      ])
        run(`DELETE FROM ${table} WHERE account_id = ?`, from.id);
      ledger.rebuildBalances([keep.id]);
      core.settleAccount(keep.id, undefined, ctx.today());
      onAccountMerge(from.id, keep.id);
      return { account: requireAccount(keep.id), moved };
    });
};

export { createAccountMerge, mainAccounts };
