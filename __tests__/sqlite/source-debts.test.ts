import type { Kurus } from "@handijitcom/decimal";
import { describe, expect, test } from "vitest";

import type { AccountId } from "../../lib/index";
import { dueDaySql } from "../../lib/index";
import { customerStatement } from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, sourceId } from "../support/db";
import { refusal } from "../support/refusals";

// A source several accounts pay (a work order's customer and insurer), what is owed to the company,
// an account's open debt by group, and the customer's statement over the store.

const WORK = "workorder.work_order";
const TODAY = "2026-11-12";

const setup = () => {
  const { store } = openStore({ cash: createMemoryCashBridge() });
  const accountOf = (name: string, more: Record<string, unknown> = {}) =>
    (
      store.accounts.forContact(
        store.contacts.save({ kind: "customer", name, ...more }).id
      )[0] as { id: AccountId }
    ).id;
  return { store, accountOf };
};

describe("setSourceDebts", () => {
  test("sets every payer's share; one no longer paying owes nothing for it", () => {
    const { store, accountOf } = setup();
    const { ledger } = store;
    const customer = accountOf("Ece Yılmaz");
    const insurer = accountOf("Güven Sigorta");
    const fleet = accountOf("Ada Filo");
    const source = {
      sourceType: WORK,
      sourceId: sourceId(1),
      date: "2026-11-02",
      reference: "IE000001",
    };
    const first = ledger.setSourceDebts({
      ...source,
      debts: new Map<AccountId, Kurus>([
        [customer, k(10_000)],
        [insurer, k(40_000)],
      ]),
    });
    expect([...first].map(([id, { change }]) => [id, change])).toEqual([
      [customer, "created"],
      [insurer, "created"],
    ]);
    const second = ledger.setSourceDebts({
      ...source,
      debts: new Map([
        [customer, k(10_000)],
        [fleet, { amount: k(45_000), dueOn: "2026-12-01" } as never],
      ]),
    });
    expect([...second].map(([id, { change }]) => [id, change])).toEqual([
      [customer, "none"],
      [fleet, "created"],
      [insurer, "removed"],
    ]);
    expect(
      ledger
        .sourceDebts(source)
        .map(({ movement, dueOn }) => [
          movement.accountId,
          movement.amount,
          movement.reference,
          dueOn,
        ])
    ).toEqual([
      [customer, 10_000, "IE000001", null],
      [fleet, 45_000, "IE000001", "2026-12-01"],
    ]);
    expect(ledger.balance(insurer).balance).toBe(0);
  });

  test("one refused share writes none of them", () => {
    const { store, accountOf } = setup();
    const customer = accountOf("Ece Yılmaz");
    expect(
      refusal(() =>
        store.ledger.setSourceDebts({
          sourceType: WORK,
          sourceId: sourceId(1),
          date: "2026-11-02",
          debts: new Map([
            [customer, k(10_000)],
            [sourceId<AccountId>(77), k(1)],
          ]),
        })
      )
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(store.ledger.balance(customer).balance).toBe(0);
  });
});

describe("what is owed", () => {
  const owing = () => {
    const { store, accountOf } = setup();
    const { ledger } = store;
    const late = accountOf("Ece Yılmaz");
    const agreed = accountOf("Can Demir", {
      dueRule: { kind: "days", days: 5 },
    });
    const credit = accountOf("Ali Kaya");
    ledger.setOpeningBalance({
      accountId: late,
      date: "2026-11-01",
      amount: k(30_000),
      dueOn: "2026-11-10",
    });
    ledger.setSourceDebt({
      accountId: late,
      sourceType: WORK,
      sourceId: sourceId(1),
      amount: k(5_000),
      date: "2026-11-11",
    });
    ledger.setSourceDebt({
      accountId: agreed,
      sourceType: WORK,
      sourceId: sourceId(2),
      amount: k(8_000),
      date: "2026-11-02",
    });
    ledger.setOpeningBalance({
      accountId: credit,
      date: "2026-11-01",
      amount: k(9_000),
      side: "credit",
    });
    return { store, late, agreed };
  };

  test("receivables: the accounts that owe, and those of them past a payment day", () => {
    const { store, agreed } = owing();
    expect(store.ledger.receivables({ today: TODAY })).toEqual({
      count: 2,
      amount: 43_000,
      overdue: { count: 1, amount: 35_000 },
    });
    // A program whose debts fall due by the account's terms counts their days.
    expect(
      store.ledger.receivables({ today: TODAY, dueBy: "terms" })
    ).toMatchObject({ overdue: { count: 2, amount: 43_000 } });
    expect(store.ledger.receivables({ currency: "USD" })).toEqual({
      count: 0,
      amount: 0,
      overdue: { count: 0, amount: 0 },
    });
    expect(
      store.ledger
        .debtors({ today: TODAY, dueBy: "terms", overdueOnly: true })
        .rows.map((row) => [row.name, row.dueDate, row.overdueDays])
    ).toEqual([
      ["Ece Yılmaz", "2026-11-10", 2],
      ["Can Demir", "2026-11-07", 5],
    ]);
    expect(
      store.ledger
        .debtors({ today: TODAY })
        .rows.find((row) => row.accountId === agreed)?.dueDate
    ).toBeNull();
    expect(() => dueDaySql("late" as never)).toThrow(RangeError);
  });

  test("openByGroup splits the open debt by the host's own question", () => {
    const { store, late } = owing();
    expect(
      store.ledger.openByGroup(late, ({ movement }) =>
        movement.kind === "opening" ? "opening" : "workshop"
      )
    ).toEqual({ opening: 30_000, workshop: 5_000 });
  });

  test("a devir that turns to our debt drops the payment day it had", () => {
    const { store, late } = owing();
    store.ledger.setOpeningBalance({
      accountId: late,
      date: "2026-11-01",
      amount: k(1_000),
      side: "credit",
    });
    expect(store.ledger.accountSummary(late).dueDate).toBeNull();
    store.ledger.setOpeningBalance({
      accountId: late,
      date: "2026-11-01",
      amount: k(1_000),
    });
    expect(store.ledger.accountSummary(late).dueDate).toBeNull();
  });
});

describe("customerStatement over the store", () => {
  test("names the rows by the host's sources and places its documents", () => {
    const { store, accountOf } = setup();
    const { ledger } = store;
    const accountId = accountOf("Ece Yılmaz");
    ledger.setSourceDebt({
      accountId,
      sourceType: WORK,
      sourceId: sourceId(1),
      amount: k(8_000),
      date: "2026-11-02",
      reference: "IE000001",
    });
    const asked: unknown[] = [];
    const statement = customerStatement(
      {
        ledger,
        sources: new Map([
          [
            WORK,
            (id, row) => ({
              document: "workOrder",
              documentId: id,
              number: row.documentLabel,
              label: `İş emri ${row.documentLabel}`,
            }),
          ],
        ]),
        documents: (id, range) => {
          asked.push([id, range]);
          return [
            {
              id: "f1",
              date: "2026-11-02",
              postedAt: "2999-01-01T00:00:00.000Z",
              document: "invoice",
              documentId: "f1",
              number: "FAT1",
              label: "Fatura FAT1",
            },
          ];
        },
      },
      accountId,
      { from: "2026-11-01" }
    );
    expect(asked).toEqual([[accountId, { from: "2026-11-01" }]]);
    expect(
      statement.rows.map((row) => [row.label, row.debit, row.balance])
    ).toEqual([
      ["İş emri IE000001", 8_000, 8_000],
      ["Fatura FAT1", 0, 8_000],
    ]);
    expect(customerStatement({ ledger }, accountId).rows).toMatchObject([
      { document: "movement", number: "IE000001" },
    ]);
  });
});
