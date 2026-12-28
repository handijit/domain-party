import { formatDay } from "@handijitcom/app-kit";
import { searchText } from "@handijitcom/data";
import type { JournalEntry } from "@handijitcom/data/sqlite";
import { PARTY_DERIVED_EVENTS, partyError } from "@handijitcom/domain-party";
import type {
  AccountId,
  AccountMerge,
  AllocationId,
  ContactId,
  ContactUnmergeInput,
  ContactUnmergeResult,
} from "@handijitcom/domain-party";

import type { AccountNames } from "./account-name";
import type { StoreContext } from "./context";
import type { LedgerStore } from "./ledger-store";
import type { Readers } from "./readers";
import { PARTY_TABLES } from "./tables";

/** The audit events of a merge and of its taking back, on the card that went. */
const MERGED = "party.contact.merged";
const UNMERGED = "party.contact.unmerged";
/** Closes what the program wrote by itself (`contacts.derived`). */
const [, CONTACT_DERIVED] = PARTY_DERIVED_EVENTS;

const PAGE = 1000;

/** The `search` of a row whose values went back, as the record store writes it; none if it stays. */
const searchBack = (
  columns: readonly string[],
  row: Readonly<Record<string, unknown>>,
  back: Readonly<Record<string, unknown>>
): { readonly search?: string } => {
  if (!columns.some((column) => Object.hasOwn(back, column))) return {};
  const after = { ...row, ...back };
  return {
    search: searchText(
      ...columns.map((column) => after[column] as string | null)
    ),
  };
};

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
          type: CONTACT_DERIVED,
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
 * removed because it repeated comes back. No movement is written again: each goes back to its
 * account, on its own day. Then both accounts are matched anew, any exchange difference dated today.
 */
const createContactUnmerge = (
  ctx: StoreContext,
  { requireContact }: Readers,
  { ledger, core }: LedgerStore,
  names: AccountNames,
  /** Refuses when another live card holds what the card that comes back had (its code, its tax number). */
  requireFree: (id: ContactId) => void
): ((input: ContactUnmergeInput) => ContactUnmergeResult) => {
  const { get, texts } = ctx;
  const { db, journal } = ctx.data;
  const writeDerived = createDerived(ctx);
  // The columns each table folds into its `search`, which the journal leaves out.
  const searched = new Map(
    [...Object.values(PARTY_TABLES), ...ctx.tables].map(({ name, search }) => [
      name,
      search,
    ])
  );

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
   * Answers what the program wrote by itself since for the two cards and the rows that moved (`moved`, by `keyOf`).
   */
  const refuseLater = (
    span: Span,
    cards: readonly unknown[],
    moved: ReadonlySet<string>
  ): JournalEntry[] => {
    // Another merge into the same card that was taken back since left nothing behind.
    const undone: Span[] = [];
    const own: Span[] = [];
    const takenBack = new Set<number>();
    for (const entry of read(span.last)) {
      if (entry.op !== "event") continue;
      if (entry.changes["event"] === CONTACT_DERIVED) own.push(spanOf(entry));
      if (entry.changes["event"] !== UNMERGED) continue;
      undone.push(spanOf(entry), entry.changes["merge"] as unknown as Span);
      for (const seq of entry.changes["derived"] as number[])
        takenBack.add(seq);
    }
    /** Whether a movement was written since and taken back since: the account owes as it did. */
    const isCancelled = (id: string): boolean => {
      const row = get<{ reversal_of: string | null; reversed_by: string }>(
        "SELECT reversal_of, reversed_by FROM party_movement WHERE id = ? AND (reversal_of IS NOT NULL OR reversed_by IS NOT NULL)",
        id
      );
      return (
        row !== undefined &&
        journal
          .read({
            table: "party_movement",
            rowId: row.reversal_of ?? id,
            after: span.last,
          })
          .some(({ op }) => op === "insert")
      );
    };
    /** Such a movement, or what was written with it: its matches, its line of the till. */
    const isWithdrawn = (entry: JournalEntry): boolean =>
      (entry.table === "party_movement"
        ? [entry.rowId]
        : Object.values(changesOf(entry)).map((pair) => pair[1])
      ).some((value) => typeof value === "string" && isCancelled(value));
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
      } else if (
        !isUndone(entry) &&
        (isNamed || opened.has(keyOf(entry))) &&
        !isWithdrawn(entry)
      ) {
        later = entry;
        break;
      }
    }
    if (later === undefined) return derived;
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
    const back = Object.fromEntries(
      names.map((name) => [name, changes[name]?.[0] ?? null])
    );
    const written = {
      ...back,
      ...searchBack(searched.get(table) ?? [], row, back),
      ...(isVersioned ? { version, updated_at: now } : {}),
    };
    const set = Object.keys(written).map((name) => `${name} = ?`);
    const values = Object.values(written) as (string | number | null)[];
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
      const derived = refuseLater(
        span,
        [
          keepId,
          mergeId,
          ...accounts.flatMap(({ fromId, toId }) => [fromId, toId]),
        ],
        new Set(entries.map(keyOf))
      );

      requireFree(mergeId);
      const kept = requireContact(keepId);
      for (const id of new Set(
        entries
          .filter(
            ({ changes, table }) =>
              table === "party_account" && Object.hasOwn(changes, "contact_id")
          )
          .map(({ rowId }) => rowId as AccountId)
      ))
        names.unfollow(id, kept, span.last);
      for (const entry of derived.toReversed()) putBack(entry, reason);

      // The matches the merge made.
      for (const { op, rowId, table } of entries)
        if (table === "party_allocation" && op === "insert")
          core.unallocate(rowId as AllocationId, ctx.today());
      for (const entry of entries.toReversed()) {
        const { op, table } = entry;
        // The ledger is only added to: a match was undone above by its opposite.
        const isWritten =
          op === "insert" &&
          (table === "party_movement" || table === "party_allocation");
        if (op !== "event" && !isWritten) putBack(entry, reason);
      }
      const touched = accounts.flatMap(({ fromId, toId }) => [toId, fromId]);
      if (touched.length > 0) ledger.rebuildBalances(touched);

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
