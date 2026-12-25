import { defineReport } from "@handijitcom/report";
import { runReport } from "@handijitcom/report/sqlite";
import { describe, expect, test } from "vitest";

import { debtorsReport, duePartsSql, spreadDueParts } from "../../lib/index";
import type {
  AccountId,
  DuePart,
  MovementId,
  SourceDebtInput,
} from "../../lib/index";
import { migratePartySchema, PARTY_SCHEMA_STEPS } from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, sourceId } from "../support/db";
import { randomOf } from "../support/random";
import { refusal } from "../support/refusals";

// A debt due in parts: a payment closes the earliest part, a change of the amount is the last one's.

const WORK = "salon.package_sale";
const START = "2026-10-01";
const TODAY = "2026-11-12";
const JAN = "2027-01-01";

const parts = (...list: [string, number][]): DuePart[] =>
  list.map(([dueOn, amount]) => ({ dueOn, amount: k(amount) }));
const THREE = parts(["2026-11-01", 3_000], ["2026-12-01", 3_000], [JAN, 3_000]);

const world = () => {
  const opened = openStore({
    cash: createMemoryCashBridge(),
    onAccountMerge: () => undefined,
  });
  const { store, db, data } = opened;
  opened.setNow(`${TODAY}T07:00:00.000Z`);
  const { ledger } = store;
  const cardOf = (name: string) =>
    store.contacts.save({ kind: "customer", name });
  const accountOf = (contactId: string): AccountId =>
    (store.accounts.forContact(contactId as never)[0] as { id: AccountId }).id;
  const card = cardOf("Ada");
  const account = accountOf(card.id);
  const set = (amount: number, more: Partial<SourceDebtInput> = {}) =>
    ledger.setSourceDebt({
      accountId: account,
      sourceType: WORK,
      sourceId: sourceId(1),
      date: START,
      amount: k(amount),
      ...more,
    });
  const pay = (amount: number, accountId = account) => {
    const movement = ledger.post({
      accountId,
      date: TODAY,
      kind: "collection",
      side: "credit",
      amount: k(amount),
    });
    ledger.settle(accountId);
    return movement;
  };
  const report = (today: string) =>
    runReport(
      db,
      defineReport(debtorsReport({ id: "d", today: () => today })),
      {
        limit: 200,
      }
    ).rows.map(({ values }) => values);
  /** The late amount and days of an account, said by every reader alike. */
  const late = (today = TODAY, accountId = account) => {
    const { overdueAmount, overdueDays, dueDate } = ledger.accountSummary(
      accountId,
      { today }
    );
    const row = ledger
      .debtors({ today, limit: 2000 })
      .rows.find((debtor) => debtor.accountId === accountId);
    const line = report(today).find(
      (values) => values["contact_id"] === row?.contactId
    );
    if (row !== undefined) {
      expect(row).toMatchObject({ overdueAmount, overdueDays, dueDate });
      expect(line).toMatchObject({ overdue_days: overdueDays, due: dueDate });
      const { late_1, late_2, late_3, late_4 } = line as Record<string, number>;
      expect(
        (late_1 as number) +
          (late_2 as number) +
          (late_3 as number) +
          (late_4 as number)
      ).toBe(overdueAmount);
      expect(
        ledger
          .debtors({ today, overdueOnly: true, limit: 2000 })
          .rows.some((debtor) => debtor.accountId === accountId)
      ).toBe(overdueAmount > 0);
    }
    // The parts the queries read are those of the live rows, whatever wrote them.
    expect(
      db
        .prepare(
          "SELECT movement_id, due_on, amount, after FROM party_due_part ORDER BY 1, 2"
        )
        .all()
    ).toEqual(
      db
        .prepare(
          `SELECT movement_id, value ->> 'dueOn' AS due_on, value ->> 'amount' AS amount,
             value ->> 'after' AS after
           FROM party_item_due, json_each(parts) WHERE deleted_at IS NULL ORDER BY 1, 2`
        )
        .all()
    );
    return [overdueAmount, overdueDays];
  };
  const partsOf = (accountId = account) =>
    ledger
      .openDebts({ accountId, today: TODAY })
      .map((debt) => debt.parts.map(({ dueOn, amount }) => [dueOn, amount]));
  const liveDues = () =>
    (
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM party_item_due WHERE deleted_at IS NULL"
        )
        .get() as { n: number }
    ).n;
  const lastSeq = () => data.journal.lastSeq();
  return {
    ...opened,
    ledger,
    card,
    cardOf,
    account,
    accountOf,
    set,
    pay,
    late,
    report,
    partsOf,
    lastSeq,
    liveDues,
  };
};

describe("a debt due in parts", () => {
  test("only the part past its day is late, and a payment closes the earliest", () => {
    const w = world();
    w.set(9_000, { dueParts: THREE });
    expect(w.late()).toEqual([3_000, 11]);
    const paid = w.pay(1_000);
    expect(w.late()).toEqual([2_000, 11]);
    w.ledger.setSourceDebt({
      accountId: w.account,
      sourceType: WORK,
      sourceId: sourceId(2),
      date: START,
      amount: k(500),
      dueOn: "2026-11-10",
    });
    expect(w.late()).toEqual([2_500, 11]);
    expect(w.late("2027-02-01")).toEqual([8_500, 92]);
    w.ledger.reverse(paid.id);
    expect(w.late()).toEqual([3_500, 11]);
    w.pay(4_000);
    const [debt] = w.ledger.openDebts({ accountId: w.account, today: TODAY });
    expect(debt).toMatchObject({
      dueOn: "2026-12-01",
      overdue: false,
      overdueDays: 0,
      overdueAmount: 0,
      parts: [
        { dueOn: "2026-11-01", openAmount: 0, overdue: false },
        { dueOn: "2026-12-01", openAmount: 2_000, overdue: false },
        { dueOn: JAN, openAmount: 3_000 },
      ],
    });
  });

  test("each part stands in its own column of the report", () => {
    const w = world();
    w.set(9_000, {
      date: "2026-01-01",
      dueParts: parts(
        ["2026-07-01", 1_000],
        ["2026-09-20", 2_000],
        [JAN, 6_000]
      ),
    });
    expect(w.report(TODAY)[0]).toMatchObject({
      balance: 9_000,
      not_due: 6_000,
      late_1: 0,
      late_2: 2_000,
      late_3: 0,
      late_4: 1_000,
      due: "2026-07-01",
    });
  });

  test("set and cleared on the open debt, with its version", () => {
    const w = world();
    const id = w.set(9_000).movement?.id as MovementId;
    const debt = w.ledger.setDue({
      movementId: id,
      // Out of order, one day twice.
      parts: parts([JAN, 1_000], ["2026-11-01", 6_000], [JAN, 2_000]),
    });
    expect(w.partsOf()).toEqual([
      [
        ["2026-11-01", 6_000],
        [JAN, 3_000],
      ],
    ]);
    const seq = w.lastSeq();
    const same = w.ledger.setDue({
      movementId: id,
      parts: parts(["2026-11-01", 6_000], [JAN, 3_000]),
    });
    expect(same.dueVersion).toBe(debt.dueVersion);
    expect(w.lastSeq()).toBe(seq);
    expect(
      refusal(() =>
        w.ledger.setDue({ movementId: id, parts: THREE, version: 99 })
      )
    ).toMatchObject({ code: "VERSION_CONFLICT" });
    expect(w.ledger.setDue({ movementId: id, dueOn: JAN }).parts).toMatchObject(
      [{ dueOn: JAN, amount: 9_000, openAmount: 9_000 }]
    );
    w.ledger.setDue({ movementId: id, parts: THREE });
    expect(w.ledger.setDue({ movementId: id, dueOn: null })).toMatchObject({
      dueOn: null,
      parts: [],
      overdueAmount: 0,
    });
  });

  test("parts that do not make the debt are refused", () => {
    const w = world();
    const id = w.set(9_000).movement?.id as MovementId;
    for (const wrong of [
      [],
      parts(["2026-11-01", 8_999]),
      parts(["2026-11-01", 9_000], [JAN, 0]),
      parts(["2026-09-30", 9_000]),
      parts(["2026-02-30", 9_000]),
    ]) {
      expect(
        refusal(() => w.ledger.setDue({ movementId: id, parts: wrong }))
      ).toMatchObject({ code: "INVALID" });
      expect(refusal(() => w.set(9_000, { dueParts: wrong }))).toMatchObject({
        code: "INVALID",
      });
    }
    expect(() => w.set(9_000, { dueOn: JAN, dueParts: THREE })).toThrow(
      TypeError
    );
    expect(() =>
      w.ledger.setOpeningBalance({
        accountId: w.account,
        date: START,
        amount: k(9_000),
        side: "credit",
        dueParts: THREE,
      })
    ).toThrow(TypeError);
    expect(w.partsOf()).toEqual([[]]);
  });

  test("a changed amount is the last part's; the same debt again writes nothing", () => {
    const w = world();
    w.set(9_000, { dueParts: THREE });
    const seq = w.lastSeq();
    expect(w.set(9_000, { dueParts: THREE }).change).toBe("none");
    expect(w.lastSeq()).toBe(seq);
    w.set(10_000);
    expect(w.partsOf()[0]?.map(([, amount]) => amount)).toEqual([
      3_000, 3_000, 4_000,
    ]);
    w.set(5_000);
    expect(w.partsOf()[0]).toEqual([
      ["2026-11-01", 3_000],
      ["2026-12-01", 2_000],
    ]);
    w.set(2_000);
    expect(w.partsOf()[0]).toEqual([["2026-11-01", 2_000]]);
    // The days of a removed debt go with it.
    w.set(0, { dueParts: THREE });
    expect(w.liveDues()).toBe(0);
  });

  test("changed on a later day, all the parts go on and the debt before keeps its own", () => {
    const w = world();
    const first = w.set(9_000, { dueParts: THREE }).movement?.id;
    const { movement } = w.set(8_000, { reversedOn: TODAY });
    expect(movement).toMatchObject({ date: TODAY, countsFrom: START });
    expect(w.partsOf()[0]?.map(([, amount]) => amount)).toEqual([
      3_000, 3_000, 2_000,
    ]);
    expect(
      w.db
        .prepare("SELECT parts FROM party_item_due WHERE movement_id = ?")
        .get(first as string)
    ).toMatchObject({ parts: expect.stringContaining('"after":6000') });
    expect(w.late()).toEqual([3_000, 11]);
  });

  test("an opening balance in parts, and an opening credit in its place", () => {
    const w = world();
    const opening = {
      accountId: w.account,
      date: START,
      amount: k(9_000),
    } as const;
    w.ledger.setOpeningBalance({ ...opening, dueParts: THREE });
    expect(w.late()).toEqual([3_000, 11]);
    w.ledger.setOpeningBalance({ ...opening, side: "credit" });
    expect(w.liveDues()).toBe(0);
  });

  test("two payers of one record, each in its own parts", () => {
    const w = world();
    const other = w.accountOf(w.cardOf("Efe").id);
    w.ledger.setSourceDebts({
      sourceType: WORK,
      sourceId: sourceId(1),
      date: START,
      debts: new Map([
        [w.account, { amount: k(9_000), dueParts: THREE }],
        [other, { amount: k(100), dueOn: "2026-11-02" }],
      ]),
    });
    expect(w.late()).toEqual([3_000, 11]);
    expect(w.late(TODAY, other)).toEqual([100, 10]);
  });
});

describe("merged customers", () => {
  const merged = () => {
    const w = world();
    const gone = w.cardOf("Ada Yılmaz");
    const goneAccount = w.accountOf(gone.id);
    w.set(9_000, { dueParts: THREE });
    w.ledger.setSourceDebt({
      accountId: goneAccount,
      sourceType: WORK,
      sourceId: sourceId(1),
      date: START,
      amount: k(4_000),
      dueParts: parts(["2026-11-05", 1_000], ["2027-02-01", 3_000]),
    });
    w.pay(500, goneAccount);
    const before = [w.late(), w.late(TODAY, goneAccount)];
    w.store.contacts.merge({
      keepId: w.card.id,
      mergeId: gone.id,
      mergeVersion: gone.version,
    } as never);
    return { ...w, gone, goneAccount, before };
  };

  test("the parts move with their debts, and come back when it is taken back", () => {
    const w = merged();
    // 3.000 + 1.000 past their days, 500 paid.
    expect(w.late()).toEqual([3_500, 11]);
    w.store.contacts.unmerge({ mergeId: w.gone.id } as never);
    expect([w.late(), w.late(TODAY, w.goneAccount)]).toEqual(w.before);
  });

  test("set again as one debt, the parts of both go on", () => {
    const w = merged();
    w.set(13_500);
    expect(w.partsOf()).toEqual([
      [
        ["2026-11-01", 3_000],
        ["2026-11-05", 1_000],
        ["2026-12-01", 3_000],
        [JAN, 3_000],
        ["2027-02-01", 3_500],
      ],
    ]);
  });

  test("the same total again gives each debt the earliest days left", () => {
    const w = merged();
    w.set(13_000, {
      dueParts: parts(["2026-11-01", 10_000], [JAN, 3_000]),
    });
    expect(w.late()).toEqual([9_500, 11]);
    expect(
      w
        .partsOf()
        .flat()
        .reduce((sum, [, amount]) => sum + (amount as number), 0)
    ).toBe(13_000);
    w.set(13_000, { dueOn: null });
    expect(w.late()).toEqual([0, 0]);
  });

  test("a debt due on one day joins one due in parts", () => {
    const w = world();
    const gone = w.cardOf("Ada Yılmaz");
    w.set(9_000, { dueParts: THREE });
    w.ledger.setSourceDebt({
      accountId: w.accountOf(gone.id),
      sourceType: WORK,
      sourceId: sourceId(1),
      date: START,
      amount: k(1_000),
      dueOn: "2026-11-01",
    });
    w.store.contacts.merge({
      keepId: w.card.id,
      mergeId: gone.id,
      mergeVersion: gone.version,
    } as never);
    w.set(10_500);
    expect(w.partsOf()[0]?.map(([, amount]) => amount)).toEqual([
      4_000, 3_000, 3_500,
    ]);
  });

  test("what the debts hold over the total falls on the first day", () => {
    expect(
      spreadDueParts(parts(["2026-11-01", 10], [JAN, 5]), [12, 8])
    ).toEqual([parts(["2026-11-01", 12]), parts(["2026-11-01", 3], [JAN, 5])]);
  });
});

test("a file of the version before keeps its payment days", () => {
  const w = world();
  w.set(9_000, { dueOn: "2026-11-01" });
  const before = [w.late(), w.partsOf()];
  // The table as version 10 had it.
  for (const event of ["insert", "update", "delete"])
    w.db.exec(`DROP TRIGGER party_due_part_${event}`);
  w.db.exec("DROP TABLE party_due_part");
  w.db.exec("ALTER TABLE party_item_due DROP COLUMN parts");
  w.db.exec(
    `UPDATE party_schema SET version = ${String(PARTY_SCHEMA_STEPS.length - 1)}`
  );
  expect(migratePartySchema(w.db)).toEqual({ from: 10, to: 11 });
  expect([w.late(), w.partsOf()]).toEqual(before);
  w.set(9_000, { dueParts: THREE });
  expect(w.late()).toEqual([3_000, 11]);
});

test("a host's own query reads the parts", () => {
  const w = world();
  w.set(9_000, { dueParts: THREE });
  w.pay(3_500);
  const { day, join, open } = duePartsSql("terms");
  expect(
    w.db
      .prepare(
        `SELECT ${day} AS day, ${open} AS open FROM party_open_item o
         LEFT JOIN party_item_due d ON d.movement_id = o.movement_id AND d.deleted_at IS NULL
         ${join} WHERE ${open} > 0 ORDER BY 1`
      )
      .all()
      .map((row) => ({ ...row }))
  ).toEqual([
    { day: "2026-12-01", open: 2_500 },
    { day: JAN, open: 3_000 },
  ]);
});

// The sum done by hand after every step: a payment closes the oldest debt, and of it the earliest day.
test.each(Array.from({ length: 12 }, (_, seed) => seed))(
  "random debts in parts, world %i",
  (seed) => {
    const random = randomOf(9_100 + seed);
    const w = world();
    type Debt = { amount: number; plan: [string, number][] };
    const debts = new Map<number, Debt>();
    const paid: { id: MovementId; amount: number }[] = [];
    const day = () =>
      `2026-${String(10 + random.int(3))}-${String(1 + random.int(28)).padStart(2, "0")}`;
    const cut = (amount: number): [string, number][] => {
      const byDay = new Map<string, number>();
      let left = amount;
      while (left > 0) {
        const take = random.chance(0.3) ? left : 1 + random.int(left);
        const on = day();
        byDay.set(on, (byDay.get(on) ?? 0) + take);
        left -= take;
      }
      return [...byDay].sort(([a], [b]) => (a < b ? -1 : 1));
    };
    const refit = (debt: Debt, amount: number): void => {
      let more = amount - debt.amount;
      debt.amount = amount;
      while (more !== 0 && debt.plan.length > 0) {
        const last = debt.plan.at(-1) as [string, number];
        last[1] += more;
        if (last[1] > 0) return;
        more = last[1];
        debt.plan.pop();
      }
    };
    for (let step = 0; step < 60; step += 1) {
      const n = 1 + random.int(5);
      const debt = debts.get(n);
      const write = (amount: number, more: Partial<SourceDebtInput> = {}) =>
        w.set(amount, {
          sourceId: sourceId(n),
          ...(random.chance(0.4) ? { reversedOn: TODAY } : {}),
          ...more,
        });
      const act = random.int(10);
      if (debt === undefined || act < 2) {
        const amount = 1 + random.int(9_000);
        const plan = cut(amount);
        write(amount, { dueParts: parts(...plan) });
        debts.set(n, { amount, plan });
      } else if (act < 5) {
        const amount = 1 + random.int(9_000);
        write(amount);
        refit(debt, amount);
      } else if (act === 5) {
        write(0);
        debts.delete(n);
      } else if (act < 9 || paid.length === 0) {
        const amount = 1 + random.int(4_000);
        paid.push({ id: w.pay(amount).id, amount });
      } else {
        const [gone] = paid.splice(random.int(paid.length), 1);
        w.ledger.reverse(gone?.id as MovementId);
      }

      // By hand, from what the ledger itself says is open of each debt.
      const today = random.pick([TODAY, "2026-10-15", "2026-12-20"]);
      const open = w.ledger.openDebts({ accountId: w.account, today });
      let expected = 0;
      let first: string | null = null;
      for (const { movement, parts: written } of open) {
        const own = [...debts].find(
          ([key]) => sourceId(key) === movement.sourceId
        )?.[1] as Debt;
        expect(written.map(({ amount, dueOn }) => [dueOn, amount])).toEqual(
          own.plan
        );
        let closed = movement.amount - movement.openAmount;
        for (const [on, amount] of own.plan) {
          const rest = Math.max(0, amount - closed);
          closed = Math.max(0, closed - amount);
          if (rest === 0) continue;
          if (first === null || on < first) first = on;
          if (on < today) expected += rest;
        }
      }
      const debt_ = [...debts.values()].reduce((sum, d) => sum + d.amount, 0);
      const credit = paid.reduce((sum, { amount }) => sum + amount, 0);
      expect(open.reduce((sum, d) => sum + d.movement.openAmount, 0)).toBe(
        Math.max(0, debt_ - credit)
      );
      expect(w.late(today)[0]).toBe(expected);
      expect(w.ledger.accountSummary(w.account, { today }).dueDate).toBe(first);
    }
  }
);
