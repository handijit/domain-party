import { describe, expect, test } from "vitest";

import type { AccountId, MovementId } from "../../lib/index";
import { customerStatement } from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, sourceId } from "../support/db";

// The statement asked with `cancelled`: why somebody is owed money is on it, not only the money.

const TYPE = "clinic.treatment";

const world = () => {
  const opened = openStore({ cash: createMemoryCashBridge() });
  const { store, db } = opened;
  opened.setNow("2026-12-28T07:00:00.000Z");
  const { ledger } = store;
  const account = (
    store.accounts.forContact(
      store.contacts.save({ kind: "customer", name: "Ada" }).id
    )[0] as { id: AccountId }
  ).id;
  const set = (id: number, amount: number, date: string, reversedOn?: string) =>
    ledger.setSourceDebt({
      accountId: account,
      sourceType: TYPE,
      sourceId: sourceId(id),
      date,
      reference: `T-${String(id)}`,
      amount: k(amount),
      ...(reversedOn === undefined ? {} : { reversedOn }),
    }).movement?.id as MovementId;
  const remove = (id: number, reversedOn?: string) =>
    ledger.removeSourceDebt({
      accountId: account,
      sourceType: TYPE,
      sourceId: sourceId(id),
      ...(reversedOn === undefined ? {} : { reversedOn }),
    });
  const pay = (amount: number, date: string): MovementId =>
    ledger.post({
      accountId: account,
      date,
      kind: "collection",
      side: "credit",
      amount: k(amount),
    }).id;
  const read = (
    cancelled: boolean,
    range: { from?: string; to?: string } = {}
  ) => {
    const { opening, closing, rows } = ledger.accountStatement({
      accountId: account,
      cancelled,
      ...range,
    });
    // Every balance follows from the one before it.
    let balance: number = opening;
    for (const row of rows) {
      balance += row.debit - row.credit;
      expect(row.runningBalance).toBe(balance);
    }
    expect(closing).toBe(balance);
    return {
      opening,
      closing,
      rows: rows.map((row) => [
        row.date,
        row.documentLabel,
        row.debit - row.credit,
        ...(row.isCancelled === true ? ["cancelled"] : []),
        ...(row.isReversal === true ? ["reversal"] : []),
      ]),
    };
  };
  return { db, ledger, account, set, remove, pay, read };
};

describe("a statement with what was cancelled", () => {
  test("a cancelled debt and its cancelling are two rows; without the option as before", () => {
    const { set, remove, pay, read, ledger, account } = world();
    set(1, 2_250, "2026-12-01");
    pay(1_000, "2026-12-02");
    remove(1);
    const plain = {
      opening: 0,
      closing: -1_000,
      rows: [["2026-12-02", "Tahsilat", -1_000]],
    };
    expect(read(false)).toEqual(plain);
    expect(ledger.accountStatement({ accountId: account }).rows).toHaveLength(
      1
    );
    expect(read(true)).toEqual({
      opening: 0,
      closing: -1_000,
      rows: [
        ["2026-12-01", "T-1", 2_250, "cancelled"],
        ["2026-12-01", "T-1", -2_250, "reversal"],
        ["2026-12-02", "Tahsilat", -1_000],
      ],
    });
  });

  test("a changed amount shows once, and only the last amount of a cancelled one", () => {
    const { set, remove, read } = world();
    set(1, 1_000, "2026-12-01");
    set(1, 1_500, "2026-12-01");
    set(2, 700, "2026-12-03");
    set(2, 900, "2026-12-03");
    remove(2);
    expect(read(true).rows).toEqual([
      ["2026-12-01", "T-1", 1_500],
      ["2026-12-03", "T-2", 900, "cancelled"],
      ["2026-12-03", "T-2", -900, "reversal"],
    ]);
  });

  test("one cancelled on a later day is told by its own two rows, once", () => {
    const { set, remove, read } = world();
    set(1, 1_000, "2026-11-10");
    remove(1, "2026-12-05");
    const days = [
      ["2026-11-10", "T-1", 1_000],
      ["2026-12-05", "T-1", -1_000, "reversal"],
    ];
    expect(read(false).rows).toEqual(days);
    expect(read(true).rows).toEqual([
      [...(days[0] ?? []), "cancelled"],
      days[1],
    ]);
    expect(read(true, { from: "2026-12-01" })).toMatchObject({
      opening: 1_000,
      closing: 0,
    });
  });

  test("one of an older file, whose two rows stand on both sides of the first day", () => {
    const { db, set, remove, read } = world();
    set(1, 1_000, "2026-11-10");
    remove(1, "2026-12-05");
    // Files of before the day was kept with a reversal.
    db.exec(
      "UPDATE party_movement SET counts_from = NULL WHERE reversal_of IS NOT NULL"
    );
    expect(read(false).rows).toEqual([]);
    expect(read(true)).toEqual({
      opening: 0,
      closing: 0,
      rows: [
        ["2026-11-10", "T-1", 1_000, "cancelled"],
        ["2026-12-05", "T-1", -1_000, "reversal"],
      ],
    });
    expect(read(true, { from: "2026-12-01" })).toEqual({
      opening: 1_000,
      closing: 0,
      rows: [["2026-12-05", "T-1", -1_000, "reversal"]],
    });
    expect(read(true, { to: "2026-11-30" })).toMatchObject({
      opening: 0,
      closing: 1_000,
    });
  });

  test("a movement of no record is one by itself; the customer's rows carry the marks", () => {
    const { ledger, account, set, remove, pay, read } = world();
    ledger.reverse(pay(300, "2026-12-04"), { date: "2026-12-04" });
    pay(200, "2026-12-04");
    set(1, 500, "2026-12-05");
    remove(1);
    expect(read(true).rows).toHaveLength(5);
    const rowsOf = (cancelled?: boolean) =>
      customerStatement({ ledger }, account, {
        from: "2026-12-01",
        ...(cancelled === undefined ? {} : { cancelled }),
      }).rows;
    expect(
      rowsOf(true).map(({ isCancelled, isReversal, balance }) => [
        isCancelled ?? false,
        isReversal ?? false,
        balance,
      ])
    ).toEqual([
      [true, false, -300],
      [false, true, 0],
      [false, false, -200],
      [true, false, 300],
      [false, true, -200],
    ]);
    expect(rowsOf()).toHaveLength(1);
    expect(rowsOf()[0]).not.toHaveProperty("isCancelled");
  });
});
