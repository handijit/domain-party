import { formatDay } from "@handijitcom/app-kit";
import type { JournalEntry } from "@handijitcom/data/sqlite";
import { PARTY_RECORD_TYPES, partyError } from "@handijitcom/domain-party";
import type {
  AccountId,
  AccountMerge,
  ContactId,
  ContactUnmergeInput,
  ContactUnmergeResult,
  Movement,
} from "@handijitcom/domain-party";

import type { StoreContext } from "./context";
import type { LedgerStore } from "./ledger-store";
import type { Readers } from "./readers";
import {
  type AllocationRow,
  MOVEMENT_SELECT,
  type MovementRow,
  toMovement,
} from "./rows";

/** The audit events of a merge and of its taking back, on the card that went. */
const MERGED = "party.contact.merged";
const UNMERGED = "party.contact.unmerged";
/** Closes what the program wrote by itself (`contacts.derived`). */
const DERIVED = "party.contact.derived";

const PAGE = 1000;

/** What an update wrote, per column `[before, after]`. */
type Changes = Readonly<Record<string, readonly [unknown, unknown]>>;

const changesOf = (entry: JournalEntry): Changes =>
  entry.changes as unknown as Changes;

/** The seqs a merge, or its taking back, wrote: what its event says it began with, and the event. */
type Span = { readonly first: number; readonly last: number };

const spanOf = (entry: JournalEntry): Span => ({
  first: entry.changes["first"] as number,
  last: entry.seq,
});

/** Writes at the end of a merge what `createContactUnmerge` finds it by. */
const noteMerge = (
  ctx: StoreContext,
  { first, fromId, toId }: { first: number; fromId: ContactId; toId: ContactId }
): void => {
  ctx.data.journal.event({
    type: MERGED,
    table: "party_contact",
    rowId: fromId,
    data: { keepId: toId, first },
  });
};

/** Runs a write of the program's own, noted in the journal as nobody's (`contacts.derived`). */
const createDerived =
  ({ data }: StoreContext) =>
  <T>(work: () => T): T =>
    data.transaction(() => {
      const first = data.journal.lastSeq() + 1;
      const answer = work();
      if (data.journal.lastSeq() >= first)
        data.journal.event({
          type: DERIVED,
          table: "party_contact",
          rowId: "derived",
          data: { first },
        });
      return answer;
    });

const isIn =
  (spans: readonly Span[]) =>
  ({ seq }: JournalEntry): boolean =>
    spans.some(({ first, last }) => seq >= first && seq <= last);
const keyOf = ({ rowId, table }: JournalEntry): string => `${table}:${rowId}`;

/** What the last merge the card went with noted of itself; an earlier version's noted nothing. */
const mergeNoteOf = (
  ctx: StoreContext,
  id: ContactId
): JournalEntry | undefined =>
  ctx.data.journal
    .read({ table: "party_contact", rowId: id, limit: Number.MAX_SAFE_INTEGER })
    .findLast(({ changes }) => changes["event"] === MERGED);

/**
 * Takes a merge of two cards back from what the journal says it wrote, newest first: every row that
 * moved, the host's own too, goes back to the card and the account it came from, and what was
 * removed because it repeated comes back. The ledger is only added to: the one movement written in
 * place of two parts of one record is reversed and the two are written again; a devir only goes back
 * to its account. Then both accounts are matched anew, with any exchange difference dated today.
 */
const createContactUnmerge = (
  ctx: StoreContext,
  { requireAccount, requireContact }: Readers,
  { ledger, core }: LedgerStore,
  /** Refuses when another live card holds what the card that comes back had (its code, its tax number). */
  requireFree: (id: ContactId) => void
): ((input: ContactUnmergeInput) => ContactUnmergeResult) => {
  const { all, get, texts, stores } = ctx;
  const { db, journal } = ctx.data;
  const writeDerived = createDerived(ctx);

  const read = function* (after: number, upTo = Infinity) {
    let from = after;
    for (;;) {
      const page = journal.read({ after: from, limit: PAGE });
      for (const entry of page) {
        if (entry.seq > upTo) return;
        yield entry;
      }
      if (page.length < PAGE) return;
      from = (page.at(-1) as JournalEntry).seq;
    }
  };

  /** The merge the card went with; one of a version that did not write it cannot be found. */
  const mergeOf = (id: ContactId): { keepId: ContactId; span: Span } => {
    const goneTo = get<{ new_id: string }>(
      "SELECT new_id FROM data_merge_map WHERE table_name = 'party_contact' AND old_id = ? AND deleted_at IS NULL",
      id
    );
    if (goneTo === undefined) throw partyError(texts, "unmergeNotMerged");
    const event = mergeNoteOf(ctx, id);
    if (event === undefined) throw partyError(texts, "unmergeUnknown");
    return { keepId: goneTo.new_id as ContactId, span: spanOf(event) };
  };

  /**
   * Refuses once the user wrote anything for the card that stayed: whose it is nobody can tell.
   * Answers the movements a later merge's taking back wrote again, by the id each had, and what the
   * program wrote by itself since for the two cards and the rows that moved (`moved`, by `keyOf`).
   */
  const refuseLater = (
    span: Span,
    cards: readonly unknown[],
    moved: ReadonlySet<string>
  ): { again: ReadonlyMap<string, string>; derived: JournalEntry[] } => {
    // Another merge into the same card that was taken back since left nothing behind.
    const undone: Span[] = [];
    const own: Span[] = [];
    const takenBack = new Set<number>();
    const again = new Map<string, string>();
    for (const entry of read(span.last)) {
      if (entry.op !== "event") continue;
      if (entry.changes["event"] === DERIVED) own.push(spanOf(entry));
      if (entry.changes["event"] !== UNMERGED) continue;
      undone.push(spanOf(entry), entry.changes["merge"] as unknown as Span);
      for (const seq of entry.changes["derived"] as number[])
        takenBack.add(seq);
      for (const [was, is] of entry.changes["again"] as [string, string][])
        again.set(was, is);
    }
    const isOwn = isIn(own);
    const isUndone = isIn(undone);
    const names = new Set(cards);
    const opened = new Set<string>();
    const derived: JournalEntry[] = [];
    let later: JournalEntry | undefined;
    for (const entry of read(span.last)) {
      if (entry.op === "event" || takenBack.has(entry.seq)) continue;
      const isNamed = Object.values(changesOf(entry)).some(
        (pair) => Array.isArray(pair) && pair.some((value) => names.has(value))
      );
      // The ledger is only added to: what is owed is never the program's to take away.
      if (isOwn(entry) && !entry.table.startsWith("party_")) {
        if (!isNamed && !moved.has(keyOf(entry)) && !opened.has(keyOf(entry)))
          continue;
        derived.push(entry);
        if (entry.op === "insert") {
          opened.add(keyOf(entry));
          names.add(entry.rowId);
        }
      } else if (!isUndone(entry) && (isNamed || opened.has(keyOf(entry)))) {
        later = entry;
        break;
      }
    }
    if (later === undefined) return { again, derived };
    const { movement, note, record } = texts.unmerge;
    throw partyError(texts, "unmergeLater", {
      what:
        later.table === "party_movement"
          ? movement
          : later.table === "party_note"
            ? note
            : record,
      day: formatDay(ctx.dayOf(later.at)),
    });
  };

  /** Writes the values an entry found back over the ones it left, if they still stand. */
  const putBack = (entry: JournalEntry, reason: string | null): void => {
    const { op, rowId, table } = entry;
    const now = ctx.now();
    const changes: Changes =
      op === "insert" ? { deleted_at: [now, null] } : changesOf(entry);
    const names = Object.keys(changes);
    if (names.length === 0) return;
    const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(rowId) as
      Record<string, unknown> | undefined;
    if (
      row === undefined ||
      names.some(
        (name) =>
          !Object.hasOwn(row, name) ||
          (row[name] ?? null) !== (changes[name]?.[1] ?? null)
      )
    )
      throw partyError(texts, "unmergeChanged");
    const isVersioned = entry.version !== null;
    const version = isVersioned ? (row["version"] as number) + 1 : null;
    const set = [
      ...names.map((name) => `${name} = ?`),
      ...(isVersioned ? ["version = ?", "updated_at = ?"] : []),
    ];
    const values = [
      ...names.map((name) => changes[name]?.[0] ?? null),
      ...(isVersioned ? [version, now] : []),
    ] as (string | number | null)[];
    try {
      db.prepare(`UPDATE ${table} SET ${set.join(", ")} WHERE id = ?`).run(
        ...values,
        rowId
      );
    } catch {
      // Another live row has taken its place meanwhile (a unique key).
      throw partyError(texts, "unmergeTaken");
    }
    journal.append({
      table,
      rowId,
      op: op === "insert" ? "delete" : op === "delete" ? "restore" : "update",
      version,
      changes: Object.fromEntries(
        names.map((name) => [name, [changes[name]?.[1], changes[name]?.[0]]])
      ),
      reason,
    });
  };

  const movementOf = (id: string): Movement =>
    toMovement(
      get<MovementRow>(`${MOVEMENT_SELECT} WHERE m.id = ?`, id) as MovementRow
    );
  const isDifference = (movement: Movement): boolean =>
    movement.sourceType === PARTY_RECORD_TYPES.fxDifference;

  /** Writes a movement the merge had joined with another again, as it was, with its payment day. */
  const writeAgain = (was: Movement, dueOn: string | undefined): string => {
    const again = core.insert(
      {
        account: requireAccount(was.accountId),
        date: was.date,
        dueDate: was.dueDate,
        kind: was.kind,
        side: was.side,
        amount: was.amount,
        rate: was.rate,
        rateDate: was.rateDate,
        amountBase: was.amountBase,
        sourceType: was.sourceType,
        sourceId: was.sourceId,
        reference: was.reference,
        description: was.description,
      },
      was.origin
    );
    if (dueOn !== undefined)
      stores.itemDue.insert({
        movement_id: again.id,
        account_id: again.accountId,
        due_on: dueOn,
      });
    return again.id;
  };

  /** A movement's id and those of what was written again in its place, oldest first. */
  const chainOf = (
    first: string,
    again: ReadonlyMap<string, string>
  ): readonly string[] => {
    const next = again.get(first);
    return next === undefined ? [first] : [first, ...chainOf(next, again)];
  };

  /**
   * What a later merge and its taking back wrote for a movement goes where the movement goes: its
   * reversal, and the one that stands for it now.
   */
  const follow = (
    entry: JournalEntry,
    again: ReadonlyMap<string, string>,
    /** The rows the merge wrote itself, as JSON: each goes back by its own entry. */
    own: string
  ): void => {
    if (again.size === 0) return;
    const chain = JSON.stringify(chainOf(entry.rowId, again));
    const written = `SELECT id FROM party_movement
      WHERE id IN (SELECT value FROM json_each(?1))
        OR id IN (SELECT reversed_by FROM party_movement WHERE id IN (SELECT value FROM json_each(?1)))`;
    for (const [column, [was, is]] of Object.entries(changesOf(entry)))
      for (const [table, key] of [
        ["party_movement", "id"],
        ["party_item_due", "movement_id"],
      ] as const) {
        if (table === "party_item_due" && column !== "account_id") continue;
        for (const { id } of all<{ id: string }>(
          `SELECT id FROM ${table} WHERE ${key} IN (${written}) AND ${column} = ?2
             AND id NOT IN (SELECT value FROM json_each(?3))`,
          chain,
          is as string,
          own
        )) {
          ctx.run(
            `UPDATE ${table} SET ${column} = ? WHERE id = ?`,
            was as string,
            id
          );
          journal.append({
            table,
            rowId: id,
            op: "update",
            version: null,
            changes: { [column]: [is, was] },
          });
        }
      }
  };

  return ({ mergeId, reason = null }) =>
    ctx.transaction(() => {
      const first = journal.lastSeq() + 1;
      const { keepId, span } = mergeOf(mergeId);
      const entries = [...read(span.first - 1, span.last)];
      const accounts: AccountMerge[] = entries
        .filter(
          ({ changes, op, table }) =>
            op === "insert" &&
            table === "data_merge_map" &&
            (changes as unknown as Changes)["table_name"]?.[1] ===
              "party_account"
        )
        .map((entry) => ({
          fromId: changesOf(entry)["old_id"]?.[1] as AccountId,
          toId: changesOf(entry)["new_id"]?.[1] as AccountId,
        }));
      const { again: later, derived } = refuseLater(
        span,
        [
          keepId,
          mergeId,
          ...accounts.flatMap(({ fromId, toId }) => [fromId, toId]),
        ],
        new Set(entries.map(keyOf))
      );

      requireFree(mergeId);
      for (const entry of derived.toReversed()) putBack(entry, reason);

      const of = (table: string, op: JournalEntry["op"]): JournalEntry[] =>
        entries.filter((entry) => entry.table === table && entry.op === op);
      // The matches the merge made, then the one movement that stands for two.
      for (const { rowId } of of("party_allocation", "insert")) {
        const row = get<AllocationRow>(
          "SELECT * FROM party_allocation WHERE id = ? AND reversal_of IS NULL AND reversed_by IS NULL",
          rowId
        );
        if (row !== undefined) core.unallocate(row.id as never, ctx.today());
      }
      for (const { rowId } of of("party_movement", "insert")) {
        const movement = movementOf(chainOf(rowId, later).at(-1) as string);
        if (
          movement.reversalOf === null &&
          movement.reversedBy === null &&
          !isDifference(movement)
        ) {
          for (const due of all<{ id: string; version: number }>(
            "SELECT id, version FROM party_item_due WHERE movement_id = ? AND deleted_at IS NULL",
            movement.id
          ))
            stores.itemDue.remove(due.id, due.version);
          core.reverseMovement(movement, {});
        }
      }

      const own = JSON.stringify(entries.map(({ rowId }) => rowId));
      for (const entry of entries.toReversed()) {
        const { op, table } = entry;
        const isLedger =
          table === "party_movement" || table === "party_allocation";
        if (
          op === "event" ||
          // Only added to: undone above, by their own opposites.
          (isLedger && (op === "insert" || "reversed_by" in entry.changes)) ||
          // Goes and is written anew with the movement it belongs to.
          (table === "party_item_due" && op !== "update")
        )
          continue;
        putBack(entry, reason);
        if (table === "party_movement") follow(entry, later, own);
      }
      const touched = accounts.flatMap(({ fromId, toId }) => [toId, fromId]);
      // A match that now joins the two accounts, one made since among them.
      for (const { id } of all<{ id: string }>(
        `SELECT al.id FROM party_allocation al
           JOIN party_movement d ON d.id = al.debit_id JOIN party_movement c ON c.id = al.credit_id
           WHERE al.account_id IN (SELECT value FROM json_each(?)) AND d.account_id <> c.account_id
             AND al.reversal_of IS NULL AND al.reversed_by IS NULL`,
        JSON.stringify(touched)
      ))
        core.unallocate(id as never, ctx.today());
      if (touched.length > 0) ledger.rebuildBalances(touched);

      const dues = new Map(
        of("party_item_due", "delete").map(({ rowId }) => {
          const due = get<{ movement_id: string; due_on: string }>(
            "SELECT movement_id, due_on FROM party_item_due WHERE id = ?",
            rowId
          ) as { movement_id: string; due_on: string };
          return [due.movement_id, due.due_on];
        })
      );
      const again: [string, string][] = [];
      for (const { rowId } of of("party_movement", "update").filter(
        ({ changes }) => "reversed_by" in changes
      )) {
        const was = movementOf(rowId);
        if (!isDifference(was))
          again.push([was.id, writeAgain(was, dues.get(was.id))]);
      }
      for (const account of touched)
        core.settleAccount(account, undefined, ctx.today());
      writeDerived(() => ctx.onContactUnmerge(mergeId, keepId));
      journal.event({
        type: UNMERGED,
        table: "party_contact",
        rowId: mergeId,
        data: {
          keepId,
          first,
          merge: span,
          again,
          derived: derived.map(({ seq }) => seq),
        },
        reason,
      });
      return {
        contact: requireContact(mergeId),
        kept: requireContact(keepId),
        accounts,
      };
    });
};

export { createContactUnmerge, createDerived, mergeNoteOf, noteMerge };
