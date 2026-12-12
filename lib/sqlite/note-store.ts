import { isCalendarDate } from "@handijitcom/data";
import type { SqlValue } from "@handijitcom/data/sqlite";
import type { Kurus } from "@handijitcom/decimal";
import { partyError, NOTE_CHANNELS } from "@handijitcom/domain-party";
import type {
  ContactId,
  ContactNote,
  NoteId,
  PromiseQuery,
  PromiseRow,
  PromiseStatus,
} from "@handijitcom/domain-party";
import { isCurrencyCode } from "@handijitcom/tr-codes";

import { invalid } from "./account-store";
import type { StoreContext } from "./context";
import type { Readers } from "./readers";
import { type NoteRow, toNote } from "./rows";
import type { NoteInput, NotesApi } from "./store-types";

/** A permission key as `access` names one: dotted lower-case words (`people.guidance`). */
const PERMISSION = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;

/** The credit kinds that pay toward a promise unless the query names its own. */
const PAYING_KINDS: readonly string[] = [
  "collection",
  "cheque",
  "note",
  "transfer",
];

/**
 * Where a promise stands on `asOf`: kept once `paid` reaches the amount (any payment, for a
 * promise without one), broken when its day passed short of that, pending until then.
 */
const promiseStatusOf = (
  amount: number,
  paid: number,
  promiseDate: string,
  asOf: string
): PromiseStatus =>
  paid >= Math.max(amount, 1)
    ? "kept"
    : asOf > promiseDate
      ? "broken"
      : "pending";

/** Dated notes and talks on a contact, payment promises among them, and who may see each. */
const createNoteStore = (ctx: StoreContext, readers: Readers): NotesApi => {
  const { get, all, texts, stores } = ctx;
  const errors = texts.errors;

  /** Whether the signed-in user may see the note (a guidance note needs its permission). */
  const visible = (row: NoteRow): boolean =>
    row.permission === "" || ctx.hasPermission(row.permission);

  const list = (contactId: ContactId): ContactNote[] =>
    all<NoteRow>(
      "SELECT * FROM party_note WHERE contact_id = ? AND deleted_at IS NULL ORDER BY at DESC, id DESC",
      contactId
    )
      .filter(visible)
      .map(toNote);

  const add = (input: NoteInput): ContactNote =>
    ctx.transaction(() => {
      const contact = readers.requireContact(input.contactId);
      const text = input.text.trim();
      if (text === "")
        throw invalid([{ field: "text", message: errors.noteRequired }]);
      const promiseDate = input.promiseDate ?? null;
      const promiseAmount = input.promiseAmount ?? null;
      if (
        (promiseDate !== null && !isCalendarDate(promiseDate)) ||
        (promiseAmount !== null &&
          !(Number.isSafeInteger(promiseAmount) && promiseAmount > 0))
      )
        throw invalid([
          { field: "promiseDate", message: errors.promiseInvalid },
        ]);
      const currency = (input.currency ?? contact.currency)
        .trim()
        .toUpperCase();
      if (!isCurrencyCode(currency))
        throw invalid([{ field: "currency", message: errors.currencyInvalid }]);
      const channel = input.channel ?? "";
      if (!NOTE_CHANNELS.includes(channel))
        throw invalid([
          { field: "channel", message: errors.noteChannelInvalid },
        ]);
      const permission = (input.permission ?? "").trim();
      if (
        permission !== "" &&
        !(permission.length <= 80 && PERMISSION.test(permission))
      )
        throw invalid([
          { field: "permission", message: errors.permissionInvalid },
        ]);
      return toNote(
        stores.note.insert({
          contact_id: contact.id,
          at: ctx.now(),
          user_id: input.userId === undefined ? ctx.actor() : input.userId,
          text,
          promise_date: promiseDate,
          promise_amount: promiseAmount,
          currency,
          channel,
          outcome: (input.outcome ?? "").trim(),
          permission,
        }) as NoteRow
      );
    });

  const remove = (id: NoteId, version: number): void =>
    ctx.transaction(() => {
      if (
        get(
          "SELECT 1 AS found FROM party_note WHERE id = ? AND deleted_at IS NULL",
          id
        ) === undefined
      )
        throw partyError(texts, "noteNotFound");
      stores.note.remove(id, version);
    });

  const promises = (query: PromiseQuery = {}): PromiseRow[] => {
    const asOf = query.asOf ?? ctx.today();
    const kinds = JSON.stringify(query.kinds ?? PAYING_KINDS);
    const where = [
      "n.deleted_at IS NULL",
      "n.promise_date IS NOT NULL",
      "c.deleted_at IS NULL",
    ];
    const params: SqlValue[] = [];
    const add = (condition: string, value: SqlValue): void => {
      where.push(condition);
      params.push(value);
    };
    if (query.contactId !== undefined) add("n.contact_id = ?", query.contactId);
    if (query.from !== undefined) add("n.promise_date >= ?", query.from);
    if (query.to !== undefined) add("n.promise_date <= ?", query.to);
    const rows = all<NoteRow & { contact_code: string; contact_name: string }>(
      `SELECT n.*, c.code AS contact_code, c.name AS contact_name
       FROM party_note n JOIN party_contact c ON c.id = n.contact_id
       WHERE ${where.join(" AND ")} ORDER BY n.promise_date, n.at, n.id`,
      ...params
    );
    return rows
      .filter(visible)
      .map((row): PromiseRow => {
        const promiseDate = row.promise_date as string;
        const from = ctx.dayOf(row.at);
        const to = promiseDate < asOf ? promiseDate : asOf;
        // The live credits of the paying kinds on the contact's accounts in the promise's
        // currency, from the day the promise was given through its day.
        const paid =
          to < from
            ? 0
            : (
                get<{ total: number }>(
                  `SELECT COALESCE(SUM(m.amount), 0) AS total FROM party_movement m
                   JOIN party_account a ON a.id = m.account_id
                   WHERE a.contact_id = ? AND m.currency = ? AND m.side = 'credit'
                     AND m.reversal_of IS NULL AND m.reversed_by IS NULL
                     AND m.kind IN (SELECT value FROM json_each(?))
                     AND m.date >= ? AND m.date <= ?`,
                  row.contact_id,
                  row.currency,
                  kinds,
                  from,
                  to
                ) as { total: number }
              ).total;
        const amount = row.promise_amount ?? 0;
        return {
          ...toNote(row),
          contactCode: row.contact_code,
          contactName: row.contact_name,
          amount: amount as Kurus,
          paid: paid as Kurus,
          status: promiseStatusOf(amount, paid, promiseDate, asOf),
        };
      })
      .filter(
        (row) => query.status === undefined || row.status === query.status
      );
  };

  return { list, add, remove, promises };
};

export { createNoteStore, promiseStatusOf };
