import type { TableDefinition } from "@handijitcom/data";
import { purgeRecord } from "@handijitcom/data/sqlite";
import type { AccountId, MovementId } from "@handijitcom/domain-party";

import type { StoreContext } from "./context";
import { PAYING_CREDIT_KINDS } from "./ledger-store";
import type { LedgerApi } from "./store-types";
import { PARTY_TABLES } from "./tables";

/** What a removal takes out of the ledger. */
type RemoveLedgerInput = {
  /** The debts and credits that go. */
  readonly movementIds: readonly MovementId[];
  /** The accounts that go whole: all their movements and members go. The host removes the rows. */
  readonly accountIds?: readonly AccountId[];
  readonly reason?: string | null;
};

/** A live match with one side going, as the side that stays sees it. */
type Match = {
  gone: string;
  kept: string;
  kept_side: "debit" | "credit";
  kept_kind: string;
  amount: number;
  gone_base: number;
  kept_base: number;
};

const IN = "IN (SELECT value FROM json_each(?1))";
const list = (ids: Iterable<string>): string => JSON.stringify([...ids]);

/**
 * Takes a removed customer's or vehicle's debts out of the ledger (program-docs ORTAK.md
 * section 7), with nothing written against them. A payment loses only the part that was matched
 * with what goes: what it paid of another debt, and what it paid of none, stays, so no debt that
 * stays opens or closes. A credit that goes (a returned item) keeps the part that closed such a
 * debt, without its source. Balances, open items and payment figures follow. No undo takes it back.
 */
const createLedgerRemoval =
  (
    { all, data, now, run, transaction }: StoreContext,
    { rebuildBalances }: Pick<LedgerApi, "rebuildBalances">
  ): ((input: RemoveLedgerInput) => void) =>
  ({ movementIds, accountIds = [], reason = null }) =>
    transaction(() => {
      // Reversals and matches name each other: they are checked once all of them are gone.
      run("PRAGMA defer_foreign_keys = ON");
      const idsOf = (sql: string, ids: Iterable<string>): string[] =>
        all<{ id: string }>(sql, list(ids)).map(({ id }) => id);
      const purge = (table: TableDefinition, ids: Iterable<string>): void => {
        for (const id of ids) purgeRecord(data, { table, id, reason });
      };

      /** A movement goes with its reversal, and a reversal with what it took back. */
      const withReversals = (ids: Iterable<string>): string[] =>
        idsOf(
          `WITH RECURSIVE pair (id) AS (
             SELECT id FROM party_movement WHERE id ${IN}
             UNION
             SELECT m.id FROM pair p JOIN party_movement m ON m.id IN (
               SELECT reversal_of FROM party_movement WHERE id = p.id
               UNION SELECT reversed_by FROM party_movement WHERE id = p.id)
           ) SELECT id FROM pair`,
          ids
        );
      const gone = new Set(
        withReversals([
          ...movementIds,
          ...idsOf(
            `SELECT id FROM party_movement WHERE account_id ${IN}`,
            accountIds
          ),
        ])
      );

      /** What a movement that stays has from now on. */
      const left = new Map<string, { amount: number; base: number }>();
      const sourceless: string[] = [];
      for (const match of all<Match>(
        `SELECT g.id AS gone, k.id AS kept, k.side AS kept_side, k.kind AS kept_kind, al.amount,
           CASE g.side WHEN 'debit' THEN al.debit_base ELSE al.credit_base END AS gone_base,
           CASE k.side WHEN 'debit' THEN al.debit_base ELSE al.credit_base END AS kept_base
         FROM party_allocation al
         JOIN party_movement g ON g.id IN (al.debit_id, al.credit_id) AND g.id ${IN}
         JOIN party_movement k ON k.id IN (al.debit_id, al.credit_id) AND k.id NOT ${IN}
         WHERE al.reversal_of IS NULL AND al.reversed_by IS NULL ORDER BY al.created_at, al.id`,
        list(gone)
      )) {
        const isOwed =
          match.kept_side === "debit" &&
          !PAYING_CREDIT_KINDS.includes(match.kept_kind);
        if (isOwed) {
          // The debt stays closed by what closed it.
          const part = left.get(match.gone) ?? { amount: 0, base: 0 };
          left.set(match.gone, {
            amount: part.amount + match.amount,
            base: part.base + match.gone_base,
          });
          continue;
        }
        const part =
          left.get(match.kept) ??
          (all<{ amount: number; base: number }>(
            "SELECT amount, amount_base AS base FROM party_movement WHERE id = ?",
            match.kept
          )[0] as { amount: number; base: number });
        left.set(match.kept, {
          amount: part.amount - match.amount,
          base: part.base - match.kept_base,
        });
      }
      for (const [id, { amount }] of left) {
        if (gone.delete(id)) sourceless.push(id);
        if (amount > 0) continue;
        left.delete(id);
        gone.add(id);
      }

      // The matches of what goes, those taken back too, and the exchange differences they made.
      const matches = idsOf(
        `SELECT id FROM party_allocation WHERE debit_id ${IN} OR credit_id ${IN}`,
        gone
      );
      for (const id of withReversals(
        idsOf(
          `SELECT id FROM party_movement WHERE origin = 'fx_difference' AND source_id ${IN}`,
          matches
        )
      ))
        gone.add(id);
      const accounts = new Set([
        ...accountIds,
        ...idsOf(
          `SELECT DISTINCT account_id AS id FROM party_movement WHERE id ${IN}`,
          [...gone, ...left.keys()]
        ),
      ]);

      for (const [id, { amount, base }] of left) {
        const isSourceless = sourceless.includes(id);
        run(
          `UPDATE party_movement SET amount = ?, amount_base = ?,
             ${isSourceless ? "source_type = NULL, source_id = NULL," : ""}
             version = version + 1, updated_at = ? WHERE id = ?`,
          amount,
          base,
          now(),
          id
        );
        // A `purge` entry, not an update: no undo takes it back.
        data.journal.append({
          table: "party_movement",
          rowId: id,
          op: "purge",
          version: null,
          changes: {
            detached: [
              "amount",
              "amount_base",
              ...(isSourceless ? ["source_type", "source_id"] : []),
            ],
          },
          reason,
        });
      }
      purge(
        PARTY_TABLES.itemDue,
        idsOf(`SELECT id FROM party_item_due WHERE movement_id ${IN}`, gone)
      );
      purge(PARTY_TABLES.allocation, matches);
      purge(PARTY_TABLES.movement, gone);
      purge(
        PARTY_TABLES.member,
        idsOf(
          `SELECT id FROM party_account_member WHERE account_id ${IN}`,
          accountIds
        )
      );
      rebuildBalances([...accounts] as AccountId[]);
    });

export type { RemoveLedgerInput };
export { createLedgerRemoval };
