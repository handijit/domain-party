import { runReport } from "@handijitcom/report/sqlite";
import { defineReport } from "@handijitcom/report";
import { describe, expect, test } from "vitest";

import { buildCustomerStatement, openItemsOnSql } from "../../lib/index";
import type { AccountId, SourceDebtInput } from "../../lib/index";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, r, sourceId } from "../support/db";
import { pastDebtors } from "../support/past-debtors";
import { randomOf } from "../support/random";
import { refusal } from "../support/refusals";

// A source's debt changed or removed on a day of its own (`reversedOn`): what was owed on the days
// before stays, the debt keeps its age and its due date.

const WORK = "workorder.work_order";
const NOV = "2026-11-30";

const world = () => {
  const opened = openStore({
    cash: createMemoryCashBridge(),
    onAccountMerge: () => undefined,
  });
  const { store, db } = opened;
  opened.setNow("2027-01-31T07:00:00.000Z");
  const accountOf = (name: string, more: object = {}): AccountId =>
    (
      store.accounts.forContact(
        store.contacts.save({ kind: "customer", name, ...more }).id
      )[0] as { id: AccountId }
    ).id;
  const account = accountOf("Ada", { dueRule: { kind: "days", days: 10 } });
  const { ledger } = store;
  const set = (
    amount: number,
    reversedOn?: string,
    more: Partial<SourceDebtInput> = {}
  ) =>
    ledger.setSourceDebt({
      accountId: account,
      sourceType: WORK,
      sourceId: sourceId(1),
      date: "2026-11-25",
      reference: "İE-1",
      amount: k(amount),
      ...(reversedOn === undefined ? {} : { reversedOn }),
      ...more,
    });
  const pay = (amount: number, date: string) => {
    ledger.post({
      accountId: account,
      date,
      kind: "collection",
      side: "credit",
      amount: k(amount),
    });
    ledger.settle(account);
  };
  const open = (day: string) =>
    db
      .prepare(
        `SELECT account_id, side, date, due_date, open_amount FROM ${openItemsOnSql("?")}
         ORDER BY account_id, side, date, open_amount`
      )
      .all(day)
      .map((row): Record<string, unknown> => ({ ...row }));
  const report = (day: string, dueBy: "agreed" | "terms" = "terms") =>
    runReport(db, defineReport(pastDebtors(day, { dueBy })), {
      limit: 200,
    }).rows.map(({ values }): Record<string, unknown> => ({
      ...values,
      account_id: null,
      contact_id: null,
    }));
  const statement = (to?: string, from?: string) => {
    const { opening, rows, closing } = ledger.accountStatement({
      accountId: account,
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
    });
    return {
      opening,
      closing,
      rows: rows.map(({ date, debit, credit, documentLabel }) => [
        date,
        documentLabel,
        debit - credit,
      ]),
    };
  };
  return {
    ...opened,
    ledger,
    account,
    accountOf,
    set,
    pay,
    open,
    report,
    statement,
  };
};

describe("a debt changed on a later day", () => {
  test("raised: November keeps 10.000, the difference is December's", () => {
    const w = world();
    w.set(1_000_000);
    const before = [w.open(NOV), w.report(NOV), w.statement(NOV)];
    const { change, movement } = w.set(1_400_000, "2026-12-03");
    expect(change).toBe("changed");
    expect(movement).toMatchObject({
      amount: 1_400_000,
      date: "2026-12-03",
      countsFrom: "2026-11-25",
      dueDate: "2026-12-05",
    });
    expect([w.open(NOV), w.report(NOV), w.statement(NOV)]).toEqual(before);
    expect(w.report("2026-12-02")).toMatchObject([{ balance: 1_000_000 }]);
    expect(w.report("2026-12-03")).toMatchObject([
      { balance: 1_400_000, oldest: "2026-11-25", due: "2026-12-05" },
    ]);
    expect(w.statement()).toEqual({
      opening: 0,
      closing: 1_400_000,
      rows: [
        ["2026-11-25", "İE-1", 1_000_000],
        ["2026-12-03", "İE-1", 400_000],
      ],
    });
    expect(w.statement("2026-12-31", "2026-12-01")).toMatchObject({
      opening: 1_000_000,
      closing: 1_400_000,
    });
    expect(w.ledger.balance(w.account, { asOf: NOV }).balance).toBe(1_000_000);
    expect(w.ledger.accountSummary(w.account).oldestOpenDate).toBe(
      "2026-11-25"
    );
    expect(w.ledger.rebuildBalances().fixed).toBe(0);
    // The same again changes nothing, with or without a day.
    expect(w.set(1_400_000, "2026-12-20").change).toBe("none");
    expect(w.set(1_400_000).change).toBe("none");
  });

  test("lowered, and removed: the days before still owe it", () => {
    const w = world();
    w.set(1_000_000);
    w.set(700_000, "2026-12-03");
    expect(w.statement().rows).toEqual([
      ["2026-11-25", "İE-1", 1_000_000],
      ["2026-12-03", "İE-1", -300_000],
    ]);
    w.ledger.removeSourceDebt({
      accountId: w.account,
      sourceType: WORK,
      sourceId: sourceId(1),
      reversedOn: "2026-12-10",
    });
    expect(w.statement()).toMatchObject({
      closing: 0,
      rows: [{}, {}, ["2026-12-10", "İE-1", -700_000]],
    });
    expect(w.report(NOV)).toMatchObject([{ balance: 1_000_000 }]);
    expect(w.report("2026-12-09")).toMatchObject([{ balance: 700_000 }]);
    expect(w.report("2026-12-10")).toEqual([]);
    // Owed again without a day: it cannot be counted beside what stood until the 10th.
    expect(w.set(500_000).movement?.date).toBe("2026-12-10");
    expect(w.report("2026-12-09")).toMatchObject([{ balance: 700_000 }]);
    expect(w.report("2026-12-10")).toMatchObject([{ balance: 500_000 }]);
    // Set back to what it was that day: nothing happened on it.
    w.set(700_000);
    expect(w.statement().rows).toHaveLength(2);
  });

  test("without a day, or with the debt's own or an earlier one, as if it had always been so", () => {
    for (const day of [undefined, "2026-11-25", "2026-11-01"]) {
      const w = world();
      w.set(1_000_000, "2026-12-20");
      const { movement } = w.set(1_400_000, day);
      expect(movement).toMatchObject({ date: "2026-11-25" });
      expect(movement).not.toHaveProperty("countsFrom");
      expect(w.statement(NOV)).toEqual({
        opening: 0,
        closing: 1_400_000,
        rows: [["2026-11-25", "İE-1", 1_400_000]],
      });
      w.set(0, day);
      expect(w.statement().rows).toEqual([]);
    }
  });

  test("another label is no change of what was owed", () => {
    const w = world();
    w.set(1_000_000);
    expect(
      w.set(1_000_000, "2026-12-03", { reference: "İE-1/A" }).movement?.date
    ).toBe("2026-11-25");
    expect(w.statement().rows).toEqual([["2026-11-25", "İE-1/A", 1_000_000]]);
  });

  test("a payment stays on the debt; the agreed payment day stays with both", () => {
    const w = world();
    w.set(1_000_000, undefined, { dueOn: "2026-11-28" });
    w.pay(400_000, "2026-11-27");
    const before = [w.open(NOV), w.report(NOV, "agreed")];
    w.set(1_400_000, "2026-12-03");
    expect([w.open(NOV), w.report(NOV, "agreed")]).toEqual(before);
    expect(w.report("2026-12-03", "agreed")).toMatchObject([
      { balance: 1_000_000, due: "2026-11-28", overdue_days: 5 },
    ]);
    const [debt] = w.ledger.openDebts({ accountId: w.account });
    expect(debt).toMatchObject({ dueOn: "2026-11-28" });
    // A payment day before the day of the change, not before the debt's own.
    const movementId = debt?.movement.id as never;
    expect(w.ledger.setDue({ movementId, dueOn: "2026-11-26" }).dueOn).toBe(
      "2026-11-26"
    );
    expect(
      refusal(() => w.ledger.setDue({ movementId, dueOn: "2026-11-24" }))
    ).toMatchObject({ code: "INVALID" });
    w.set(0, "2026-12-10");
    expect(w.report(NOV, "agreed")).toEqual(before[1]);
  });

  test("a foreign debt keeps the lira of the month before", () => {
    const w = world();
    const usd = w.accountOf("Zed", { currency: "USD" });
    const usdSet = (amount: number, rate: number, reversedOn?: string) =>
      w.set(amount, reversedOn, {
        accountId: usd,
        rate: r(rate),
        rateDate: "2026-11-25",
      });
    usdSet(10_000, 40_000_000);
    const on = () => w.ledger.balance(usd, { asOf: NOV });
    const before = on();
    usdSet(10_000, 41_000_000, "2026-12-03");
    expect(on()).toEqual(before);
    expect(w.ledger.balance(usd)).toMatchObject({
      balance: 10_000,
      balanceBase: 410_000,
    });
  });

  test("two cards' debts made one: each stood until that day with its own payment day", () => {
    const w = world();
    const other = w.accountOf("Ada Ltd");
    w.set(600_000, undefined, { dueOn: "2026-11-28" });
    w.set(400_000, undefined, { accountId: other, dueOn: "2026-11-26" });
    const { contacts, accounts } = w.store;
    const [keepId, mergeId] = [w.account, other].map(
      (id) => accounts.get(id)?.contactId as never
    ) as [never, never];
    contacts.merge({
      keepId,
      mergeId,
      mergeVersion: contacts.get(mergeId)?.version as number,
    });
    const before = [w.open(NOV), w.report(NOV, "agreed"), w.statement(NOV)];
    expect(before[0]).toHaveLength(2);
    w.set(1_500_000, "2026-12-03");
    expect([w.open(NOV), w.report(NOV, "agreed"), w.statement(NOV)]).toEqual(
      before
    );
    expect(w.report("2026-12-03", "agreed")).toMatchObject([
      { balance: 1_500_000, due: "2026-11-26" },
    ]);
    expect(w.statement().rows.at(-1)).toEqual(["2026-12-03", "İE-1", 500_000]);
  });

  test("every payer on the same day; a wrong day is refused", () => {
    const w = world();
    const insurer = w.accountOf("Güven");
    const source = {
      sourceType: WORK,
      sourceId: sourceId(9),
      date: "2026-11-25",
    };
    w.ledger.setSourceDebts({
      ...source,
      debts: new Map([
        [w.account, k(100)],
        [insurer, k(900)],
      ]),
    });
    const before = w.open(NOV);
    w.ledger.setSourceDebts({
      ...source,
      reversedOn: "2026-12-03",
      debts: new Map([[w.account, k(1_000)]]),
    });
    expect(w.open(NOV)).toEqual(before);
    expect(w.open("2026-12-03")).toMatchObject([
      { account_id: w.account, open_amount: 1_000 },
    ]);
    expect(refusal(() => w.set(5, "03.12.2026"))).toMatchObject({
      code: "INVALID",
      fields: ["reversedOn"],
    });
  });
});

describe("a movement taken back on a later day (`reverse`), and written again (`post`)", () => {
  const RENT = { sourceType: "billingschedule.accrual" };

  test("both show on their days, and the new one keeps the debt's age", () => {
    const w = world();
    const wrong = w.ledger.post({
      ...RENT,
      sourceId: sourceId(1),
      accountId: w.account,
      date: "2026-12-01",
      dueDate: "2026-12-05",
      kind: "invoice",
      side: "debit",
      amount: k(3_000_000),
    });
    const before = [w.open("2026-12-11"), w.statement("2026-12-11")];
    w.ledger.reverse(wrong.id, { date: "2026-12-12" });
    const right = w.ledger.post({
      ...RENT,
      sourceId: sourceId(2),
      accountId: w.account,
      date: "2026-12-12",
      countsFrom: "2026-12-01",
      dueDate: "2026-12-05",
      kind: "invoice",
      side: "debit",
      amount: k(1_200_000),
    });
    expect(right).toMatchObject({
      date: "2026-12-12",
      countsFrom: "2026-12-01",
    });
    expect([w.open("2026-12-11"), w.statement("2026-12-11")]).toEqual(before);
    expect(w.open("2026-12-12")).toMatchObject([
      { date: "2026-12-01", due_date: "2026-12-05", open_amount: 1_200_000 },
    ]);
    expect(
      w.statement().rows.map(([date, , amount]) => [date, amount])
    ).toEqual([
      ["2026-12-01", 3_000_000],
      ["2026-12-12", -3_000_000],
      ["2026-12-12", 1_200_000],
    ]);
    expect(w.statement()).toMatchObject({ closing: 1_200_000 });
    expect(w.ledger.rebuildBalances().fixed).toBe(0);
  });

  test("a collection cancelled later is told from its receipt on the statement", () => {
    const w = world();
    const { id } = w.ledger.post({
      accountId: w.account,
      date: "2026-12-01",
      kind: "collection",
      side: "credit",
      reference: "TH-7",
      amount: k(5_000),
    });
    w.ledger.reverse(id, { date: "2026-12-12" });
    const { rows } = buildCustomerStatement(
      w.ledger.accountStatement({ accountId: w.account })
    );
    expect(rows.map(({ date, label }) => [date, label])).toEqual([
      ["2026-12-01", "Tahsilat TH-7"],
      ["2026-12-12", "Tahsilat iptali TH-7"],
    ]);
  });

  test("on its own day it never was: neither row shows", () => {
    for (const date of [undefined, "2026-12-01"]) {
      const w = world();
      const { id } = w.ledger.post({
        accountId: w.account,
        date: "2026-12-01",
        kind: "invoice",
        side: "debit",
        amount: k(5_000),
      });
      w.ledger.reverse(id, date === undefined ? {} : { date });
      expect(w.statement()).toEqual({ opening: 0, closing: 0, rows: [] });
    }
  });

  test("counts from its own day at the latest", () => {
    const w = world();
    const post = (countsFrom: string) =>
      w.ledger.post({
        accountId: w.account,
        date: "2026-12-12",
        countsFrom,
        kind: "invoice",
        side: "debit",
        amount: k(5_000),
      });
    for (const day of ["2026-12-13", "2026-02-30"])
      expect(refusal(() => post(day))).toEqual({
        code: "INVALID",
        reason: "invalid",
        fields: ["countsFrom"],
      });
    expect(post("2026-12-12").countsFrom).toBeUndefined();
  });
});

test("guard: a day reads the same whatever is set after it", () => {
  type World = ReturnType<typeof world>;
  type Event = { day: string; run: (w: World) => void };
  const story = (seed: number): Event[] => {
    const { int, chance } = randomOf(seed);
    let at = 0;
    return Array.from({ length: 30 }, (): Event => {
      at += int(3);
      const day = new Date(Date.UTC(2026, 9, 1 + at))
        .toISOString()
        .slice(0, 10);
      const amount = int(6) * 10_000;
      const which = int(3);
      if (chance(0.3))
        return {
          day,
          run: (w) => {
            w.pay(amount + 10_000, day);
          },
        };
      return {
        day,
        run: (w) => {
          w.set(amount, day, {
            sourceId: sourceId(which + 1),
            reference: `İE-${String(which)}`,
            // Its first day is the day it was first set on.
            date:
              (firsts.get(w) ?? new Map<number, string>()).get(which) ?? day,
          });
          const mine = firsts.get(w) ?? new Map<number, string>();
          if (!mine.has(which) && amount > 0) mine.set(which, day);
          firsts.set(w, mine);
        },
      };
    });
  };
  const firsts = new Map<World, Map<number, string>>();
  const tell = (events: readonly Event[]): World => {
    const w = world();
    for (const { run } of events) run(w);
    return w;
  };
  const read = (w: World, day: string) => ({
    open: w.open(day).map((row) => ({ ...row, account_id: null })),
    report: w.report(day),
    statement: w.statement(day),
  });
  for (let seed = 1; seed <= 2; seed += 1) {
    const events = story(seed);
    const whole = tell(events);
    expect(whole.ledger.rebuildBalances().fixed).toBe(0);
    for (const day of new Set(events.map((event) => event.day)))
      expect(read(whole, day), `${String(seed)}, ${day}`).toEqual(
        read(tell(events.filter((event) => event.day <= day)), day)
      );
  }
}, 60_000);
