import { DataError } from "@handijitcom/data";
import { mergeRecords } from "@handijitcom/data/sqlite";
import { BASE_CURRENCY, mulDiv } from "@handijitcom/decimal";
import type { Kurus, Rate6 } from "@handijitcom/decimal";
import { PARTY_RECORD_TYPES, partyError } from "@handijitcom/domain-party";
import type {
  Account,
  AccountId,
  AccountMergeInput,
  AccountMergeResult,
  Movement,
} from "@handijitcom/domain-party";

import { baseAmountOf } from "./base-amount";
import type { StoreContext } from "./context";
import type { LedgerStore } from "./ledger-store";
import type { Readers } from "./readers";
import { MOVEMENT_SELECT, type MovementRow, toMovement } from "./rows";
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

const signed = (movement: Movement): number =>
  movement.side === "debit" ? movement.amount : -movement.amount;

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
  const { all, get, run, texts, stores } = ctx;

  /**
   * One movement in place of the two both accounts hold of one record they owed a part of: a
   * source is posted once per account. It keeps the earlier day and payment day and adds the
   * amounts by their side.
   */
  const joinMovements = (kept: Movement, gone: Movement): void => {
    const dues = [kept, gone].flatMap((movement) =>
      all<{ id: string; version: number; due_on: string }>(
        "SELECT id, version, due_on FROM party_item_due WHERE movement_id = ? AND deleted_at IS NULL",
        movement.id
      )
    );
    for (const due of dues) stores.itemDue.remove(due.id, due.version);
    core.reverseMovement(kept, {});
    core.reverseMovement(gone, {});
    const total = signed(kept) + signed(gone);
    if (total === 0) return;
    const amount = Math.abs(total) as Kurus;
    const larger = kept.amount >= gone.amount ? kept : gone;
    const isOneSided = kept.side === gone.side;
    const account = requireAccount(kept.accountId);
    // Two debts of a foreign account keep their lira value and take the average rate; a debt
    // against a credit leaves part of the larger one, at its rate.
    const rate = (
      isOneSided && account.currency !== BASE_CURRENCY
        ? kept.rate + mulDiv(gone.rate - kept.rate, gone.amount, amount)
        : larger.rate
    ) as Rate6;
    const inserted = core.insert(
      {
        account,
        date: kept.date < gone.date ? kept.date : gone.date,
        dueDate: kept.dueDate < gone.dueDate ? kept.dueDate : gone.dueDate,
        kind: kept.kind,
        side: total > 0 ? "debit" : "credit",
        amount,
        rate,
        rateDate: larger.rateDate,
        amountBase: isOneSided
          ? ((kept.amountBase + gone.amountBase) as Kurus)
          : baseAmountOf(amount, account.currency, rate),
        sourceType: kept.sourceType,
        sourceId: kept.sourceId,
        reference: kept.reference || gone.reference,
        description: kept.description || gone.description,
      },
      kept.origin
    );
    const dueOn = dues.map((due) => due.due_on).sort()[0];
    if (dueOn !== undefined && total > 0)
      stores.itemDue.insert({
        movement_id: inserted.id,
        account_id: account.id,
        due_on: dueOn,
      });
  };

  /** The live movements of `from` whose source `to` holds a live movement of, with that one. */
  const collisions = (from: AccountId, to: AccountId): [Movement, Movement][] =>
    all<{ kept: string; gone: string }>(
      `SELECT k.id AS kept, m.id AS gone FROM party_movement m
       JOIN party_movement k ON k.account_id = ? AND k.source_type = m.source_type
         AND k.reversal_of IS NULL AND k.reversed_by IS NULL
         AND k.source_id = m.source_id
       WHERE m.account_id = ? AND ${LIVE} ORDER BY m.created_at, m.id`,
      to,
      from
    ).map(({ kept, gone }) => [movementOf(kept), movementOf(gone)]);

  /**
   * Both accounts have a devir: the one that comes over stays the row it was, on its own day, so
   * that a closed month's figures stand and the merge can be taken back after the month was closed.
   * It is its own source from now on, for the account is the source of the other.
   */
  const keepOpening = (from: AccountId, to: AccountId): void => {
    const row = get<{ id: string }>(
      `SELECT m.id FROM party_movement m
       JOIN party_movement k ON k.source_type = m.source_type AND k.source_id = ?2
         AND k.account_id = ?2 AND k.reversal_of IS NULL AND k.reversed_by IS NULL
       WHERE m.source_type = '${PARTY_RECORD_TYPES.account}' AND m.source_id = ?1
         AND m.account_id = ?1 AND ${LIVE}`,
      from,
      to
    );
    if (row === undefined) return;
    run("UPDATE party_movement SET source_id = id WHERE id = ?", row.id);
    ctx.data.journal.append({
      table: "party_movement",
      rowId: row.id,
      op: "update",
      version: null,
      changes: { source_id: [from, row.id] },
    });
  };

  const movementOf = (id: string): Movement =>
    toMovement(
      get<MovementRow>(`${MOVEMENT_SELECT} WHERE m.id = ?`, id) as MovementRow
    );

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
      for (const [kept, gone] of collisions(from.id, keep.id))
        joinMovements(kept, gone);
      keepOpening(from.id, keep.id);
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
