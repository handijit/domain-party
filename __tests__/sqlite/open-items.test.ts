import { DatabaseSync } from "node:sqlite";

import { migrateDataTables, migrateModule } from "@handijitcom/data/sqlite";
import { describe, expect, test } from "vitest";

import { SETTLING_KINDS, UNDUE_KINDS } from "../../lib/index";
import type { AccountId, MovementId } from "../../lib/index";
import {
  createPartyStore,
  migratePartySchema,
  PARTY_SCHEMA_STEPS,
  PARTY_SCHEMA_VERSION,
} from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, sourceId } from "../support/db";
import { randomOf } from "../support/random";

// An open item carries its movement's side, days and kind, so that what is owed and what is late
// is read from it alone: after every write they are the movement's own.

/** What the open items should be, read from the movements and the matches alone. */
const FROM_SOURCE = `SELECT * FROM (SELECT m.id AS movement_id, m.account_id, m.currency,
    m.amount - COALESCE((SELECT SUM(al.amount) FROM party_allocation al
      WHERE (al.debit_id = m.id OR al.credit_id = m.id)
        AND al.reversal_of IS NULL AND al.reversed_by IS NULL), 0) AS open_amount,
    m.side, COALESCE(m.counts_from, m.date) AS date, m.due_date, m.kind
  FROM party_movement m WHERE m.reversal_of IS NULL AND m.reversed_by IS NULL)
  WHERE open_amount > 0 ORDER BY movement_id`;

const stored = (db: DatabaseSync) =>
  db.prepare("SELECT * FROM party_open_item ORDER BY movement_id").all();

const checkOpenItems = (db: DatabaseSync): void => {
  expect(stored(db)).toEqual(db.prepare(FROM_SOURCE).all());
};

/** What is late on a day, added up by hand from the movements and the days given by hand. */
const checkOverdue = (
  { db, store }: Pick<ReturnType<typeof openStore>, "db" | "store">,
  accounts: readonly AccountId[],
  today: string
): number => {
  const agreed = new Map(
    db
      .prepare(
        "SELECT movement_id, due_on FROM party_item_due WHERE deleted_at IS NULL"
      )
      .all()
      .map((row) => [row["movement_id"], row["due_on"] as string])
  );
  const items = db
    .prepare(FROM_SOURCE)
    .all()
    .filter(({ side }) => side === "debit");
  const undue: readonly unknown[] = UNDUE_KINDS;
  const lateOf = (account: AccountId, dueBy: "agreed" | "terms"): number => {
    let sum = 0;
    for (const item of items) {
      const own = undue.includes(item["kind"]) ? null : item["due_date"];
      const due =
        agreed.get(item["movement_id"]) ?? (dueBy === "terms" ? own : null);
      if (item["account_id"] === account && typeof due === "string")
        sum += due < today ? (item["open_amount"] as number) : 0;
    }
    return sum;
  };
  for (const account of accounts) {
    const { overdueAmount, overdueDays } = store.ledger.accountSummary(
      account,
      { today }
    );
    expect(overdueAmount).toBe(lateOf(account, "agreed"));
    expect(overdueAmount > 0).toBe(overdueDays > 0);
  }
  let seen = 0;
  for (const dueBy of ["agreed", "terms"] as const)
    for (const row of store.ledger.debtors({ today, dueBy }).rows) {
      expect(row.overdueAmount).toBe(lateOf(row.accountId, dueBy));
      expect(row.overdueAmount > 0).toBe(row.overdueDays > 0);
      // A part of what is owed is late, and the rest is not.
      if (row.overdueAmount > 0 && row.overdueAmount < row.balance) seen += 1;
    }
  return seen;
};

const WORK = "workorder.work_order";

const world = () => {
  const opened = openStore({
    cash: createMemoryCashBridge(),
    onAccountMerge: () => undefined,
  });
  const contact = opened.store.contacts.save({
    kind: "customer",
    name: "Selin Kaya",
  });
  const first = opened.store.accounts.forContact(contact.id)[0] as {
    id: AccountId;
  };
  const second = opened.store.accounts.save({
    contactId: contact.id,
    currency: "TRY",
  });
  const debt = (
    accountId: AccountId,
    source: number,
    amount: number,
    date = "2026-11-03"
  ) =>
    opened.store.ledger.setSourceDebt({
      accountId,
      sourceType: WORK,
      sourceId: sourceId(source),
      date,
      amount: k(amount),
    });
  return { ...opened, contact, first: first.id, second: second.id, debt };
};

describe("what falls due on no day", () => {
  test.each(UNDUE_KINDS)("%s: open, and late in no reading", (kind) => {
    const { store, contact, first } = world();
    const { id } = store.ledger.post({
      accountId: first,
      date: "2026-01-05",
      dueDate: "2026-01-05",
      kind,
      side: "debit",
      amount: k(100),
    });
    const today = "2026-11-20";
    const late = () => ({
      contacts: store.contacts.list({ overdue: true }).total,
      balance: store.ledger.balance(first).overdueDebit,
      aging: store.ledger.aging({ asOf: today }).length,
      items: store.ledger.dueItems({ asOf: today }).total,
      debtors: store.ledger.debtors({
        today,
        dueBy: "terms",
        overdueOnly: true,
      }).total,
      owed: store.ledger.receivables({ today, dueBy: "terms" }),
    });
    expect(late()).toMatchObject({
      contacts: 0,
      balance: 0,
      aging: 0,
      items: 0,
      debtors: 0,
    });
    expect(store.ledger.debtors({ today, dueBy: "terms" }).rows).toMatchObject([
      { contactId: contact.id, dueDate: null },
    ]);
    // A day given by hand is a promise, whatever the kind.
    store.ledger.setDue({ movementId: id, dueOn: "2026-11-10" });
    expect(late()).toMatchObject({ debtors: 1 });
  });

  test("a paper and a return still settle nothing by themselves", () => {
    expect(UNDUE_KINDS).toEqual([
      ...SETTLING_KINDS,
      "cheque",
      "note",
      "return",
    ]);
  });
});

describe("an open item's own side, days and kind", () => {
  test("follow a debt that is set again, lowered, reversed and removed", () => {
    const { db, store, first, debt } = world();
    debt(first, 1, 1000);
    checkOpenItems(db);
    expect(stored(db)).toMatchObject([{ side: "debit", date: "2026-11-03" }]);
    debt(first, 1, 1500, "2026-10-01");
    checkOpenItems(db);
    expect(stored(db)).toMatchObject([
      { open_amount: 1500, date: "2026-10-01" },
    ]);
    const posted = store.ledger.post({
      accountId: first,
      kind: "invoice",
      side: "debit",
      date: "2026-11-05",
      dueDate: "2026-12-05",
      amount: k(700),
    });
    checkOpenItems(db);
    store.ledger.reverse(posted.id);
    checkOpenItems(db);
    store.ledger.removeSourceDebt({
      accountId: first,
      sourceType: WORK,
      sourceId: sourceId(1),
    });
    expect(stored(db)).toEqual([]);
  });

  test("a payment day set or cleared is read beside them", () => {
    const { db, store, first, debt } = world();
    const { movement } = debt(first, 1, 1000);
    const id = (movement as { id: MovementId }).id;
    const lateOn = (today: string) =>
      store.ledger.receivables({ today }).overdue.count;
    store.ledger.setDue({ movementId: id, dueOn: "2026-11-20" });
    checkOpenItems(db);
    expect([lateOn("2026-11-20"), lateOn("2026-11-21")]).toEqual([0, 1]);
    store.ledger.setDue({ movementId: id, dueOn: null });
    checkOpenItems(db);
    expect(lateOn("2027-11-21")).toBe(0);
  });

  test("move with the ledger of a merged account", () => {
    const { db, store, first, second, debt } = world();
    debt(first, 1, 1000);
    debt(second, 1, 400, "2026-10-01");
    debt(second, 2, 300);
    const { version } = store.accounts.get(second) as { version: number };
    store.accounts.merge({
      keepId: first,
      mergeId: second,
      mergeVersion: version,
    });
    checkOpenItems(db);
    expect(
      stored(db).map((row) => [row["account_id"], row["open_amount"]])
    ).toEqual(
      expect.arrayContaining([
        [first, 1000],
        [first, 400],
        [first, 300],
      ])
    );
  });

  test("a column that went wrong is counted and written again by the rebuild", () => {
    const { db, store, first, debt } = world();
    debt(first, 1, 1000);
    db.exec(
      "UPDATE party_open_item SET due_date = '2020-01-01', kind = 'transfer'"
    );
    expect(store.ledger.rebuildBalances()).toMatchObject({ fixed: 1 });
    checkOpenItems(db);
    expect(store.ledger.rebuildBalances()).toMatchObject({ fixed: 0 });
  });

  test(
    "hold in random ledgers, and what is late adds up",
    { timeout: 60_000 },
    () => {
      let partly = 0;
      for (let seed = 1; seed <= 20; seed += 1) {
        const { db, store, first, second, debt } = world();
        const { int, pick, chance } = randomOf(seed);
        const day = (): string =>
          `2026-${pick(["09", "10", "11"])}-${String(1 + int(12)).padStart(2, "0")}`;
        const live = () =>
          db
            .prepare(
              "SELECT id, account_id FROM party_movement WHERE reversal_of IS NULL AND reversed_by IS NULL"
            )
            .all() as { id: MovementId; account_id: AccountId }[];
        const steps: (() => unknown)[] = [
          () => debt(pick([first, second]), 1 + int(6), int(9) * 100, day()),
          () =>
            store.ledger.collect({
              accountId: pick([first, second]),
              amount: k(100 + int(900)),
              cashAccountId: sourceId(900),
              date: day(),
            }),
          () =>
            store.ledger.setOpeningBalance({
              accountId: pick([first, second]),
              date: day(),
              amount: k(int(5) * 100),
              side: pick(["debit", "credit"]),
            }),
          () => store.ledger.settle(pick([first, second])),
          () => {
            const open = store.ledger.openDebts({ accountId: first });
            if (open.length === 0) return;
            store.ledger.setDue({
              movementId: pick(open).movement.id,
              dueOn: chance(0.3) ? null : day().replace("2026", "2027"),
            });
          },
          () => {
            const movements = live();
            if (movements.length > 0) store.ledger.reverse(pick(movements).id);
          },
        ];
        for (let step = 0; step < 40; step += 1) {
          pick(steps)();
          checkOpenItems(db);
          partly += checkOverdue(
            { db, store },
            [first, second],
            pick(["2026-10-07", "2026-11-13", "2027-10-07"])
          );
        }
        const { version } = store.accounts.get(second) as { version: number };
        store.accounts.merge({
          keepId: first,
          mergeId: second,
          mergeVersion: version,
        });
        checkOpenItems(db);
        partly += checkOverdue({ db, store }, [first], "2027-10-07");
        expect(store.ledger.rebuildBalances()).toMatchObject({ fixed: 0 });
      }
      // What the rows above are for: part of a debt late, the rest not.
      expect(partly).toBeGreaterThan(50);
    }
  );
});

describe("the sixth step", () => {
  test("fills the open items already stored from their movements", () => {
    const { db: full, store, first, second, debt } = world();
    debt(first, 1, 1000);
    debt(second, 2, 500, "2026-10-01");
    store.ledger.post({
      accountId: first,
      kind: "collection",
      side: "credit",
      date: "2026-11-04",
      amount: k(250),
    });
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    migrateDataTables(db);
    migrateModule(db, {
      name: "party",
      steps: PARTY_SCHEMA_STEPS.slice(0, 5),
    });
    for (const table of [
      "party_contact",
      "party_account",
      "party_movement",
      "party_allocation",
      "party_balance",
      "party_open_item",
    ]) {
      const columns = (
        db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
      ).map(({ name }) => name);
      const insert = db.prepare(
        `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
      );
      for (const row of full.prepare(`SELECT * FROM ${table}`).all())
        insert.run(...columns.map((name) => row[name] as string));
    }
    expect(migratePartySchema(db)).toEqual({
      from: 5,
      to: PARTY_SCHEMA_VERSION,
    });
    expect(stored(db)).toEqual(stored(full));
    checkOpenItems(db);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  test("what is late is read from the open items' index alone", () => {
    const { db } = world();
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT o.account_id, SUM(o.open_amount), MIN(o.date) FROM party_open_item o
         WHERE o.side = 'debit' AND o.due_date < '2026-01-01' AND o.kind <> 'collection' GROUP BY o.account_id`
      )
      .all()
      .map((row) => row["detail"]);
    expect(plan).toEqual([
      "SCAN o USING COVERING INDEX party_open_item_late_idx",
    ]);
  });

  // Guard: a list of 20.000 contacts read every account for each of them.
  test("the contact list finds a contact's accounts by their index", () => {
    const { db, data } = world();
    const asked: string[] = [];
    const store = createPartyStore({
      ...data,
      db: {
        exec: (sql: string) => db.exec(sql),
        prepare: (sql: string) => {
          asked.push(sql);
          return db.prepare(sql);
        },
      },
    } as typeof data);
    store.contacts.list({
      balance: "debit",
      overdue: true,
      inactiveSince: "2026-01-01",
    });
    const list = asked.find((sql) => sql.includes("balance_base")) as string;
    const scans = db
      .prepare(`EXPLAIN QUERY PLAN ${list}`)
      .all()
      .map((row) => String(row["detail"]))
      // A subquery's own rows are no table.
      .filter((detail) => /^SCAN (?!\()/.test(detail));
    expect(scans).toHaveLength(1);
    expect(scans[0]).toMatch(/^SCAN c\b/);
  });

  // Guard: a partial index is used only by a query that says its condition, so a card saved or an
  // imported row read every contact to find a phone or a tax number.
  test("a contact is found by its keys from their indexes", () => {
    const { db, data } = world();
    const asked: string[] = [];
    const { contacts } = createPartyStore(
      {
        ...data,
        db: {
          exec: (sql: string) => db.exec(sql),
          prepare: (sql: string) => {
            asked.push(sql);
            return db.prepare(sql);
          },
        },
      } as typeof data,
      { uniqueTaxNumber: true }
    );
    const card = {
      name: "Ayşe Demir",
      phone: "0532 123 45 67",
      taxNumber: "10000000146",
    };
    contacts.save({ kind: "customer", ...card });
    contacts.findByTaxNumber(card.taxNumber);
    contacts.findByPhone(card.phone);
    contacts.findByCard("K-1");
    contacts.suggestDuplicates({ ...card, personNo: "12" });
    const keyed = [...new Set(asked)].filter(
      (sql) =>
        /\b(tax_number|phone_e164|person_no_key|card_no|qr_code) = \?(?=.*(FROM|deleted_at))/s.test(
          sql
        ) && sql.trimStart().startsWith("SELECT")
    );
    expect(keyed.length).toBeGreaterThanOrEqual(8);
    const scans = keyed.flatMap((sql) =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((row) => String(row["detail"]))
        .filter((detail) => /^SCAN (?!\()/.test(detail))
    );
    expect(scans).toEqual([]);
  });
});

describe("a movement taken back", () => {
  const pay = (
    { store, first }: ReturnType<typeof world>,
    source: number,
    amount: number
  ) =>
    store.ledger.post({
      accountId: first,
      sourceType: "treasury.movement",
      sourceId: sourceId(source),
      date: "2026-11-04",
      kind: "collection",
      side: "credit",
      amount: k(amount),
    });
  const openOf = ({ store, first }: ReturnType<typeof world>) =>
    store.ledger
      .openItems({ accountId: first })
      .map(({ openAmount, side }) => [side, openAmount]);

  test("leaves its debt to the account's other payment", () => {
    const opened = world();
    const { db, debt, first, store } = opened;
    debt(first, 1, 10_000);
    const a = pay(opened, 11, 10_000);
    store.ledger.settle(first);
    const b = pay(opened, 12, 5_000);
    expect(openOf(opened)).toEqual([["credit", 5_000]]);

    store.ledger.reverse(a.id);
    // 100 owed, 50 paid: 50 is open, not 100 beside an advance of 50.
    expect(openOf(opened)).toEqual([["debit", 5_000]]);
    expect(store.ledger.get(b.id)?.openAmount).toBe(0);
    expect(store.ledger.balance(first).balance).toBe(5_000);
    // The host that settles by itself finds nothing left.
    expect(store.ledger.settle(first)).toEqual([]);
    checkOpenItems(db);
  });

  test("puts the payment of a debt taken back on the next debt", () => {
    const opened = world();
    const { db, debt, first, store } = opened;
    const { movement } = debt(first, 1, 10_000);
    pay(opened, 11, 10_000);
    store.ledger.settle(first);
    debt(first, 2, 8_000);
    store.ledger.reverse(movement!.id);
    expect(openOf(opened)).toEqual([["credit", 2_000]]);
    checkOpenItems(db);
  });

  test("touches nothing it had not closed, and nothing at all when the host matches again", () => {
    const opened = world();
    const { db, debt, first, store } = opened;
    pay(opened, 10, 3_000);
    const kept = pay(opened, 11, 4_000);
    store.ledger.reverse(kept.id);
    const old = store.ledger.post({
      accountId: first,
      sourceType: WORK,
      sourceId: sourceId(9),
      date: "2026-11-01",
      kind: "charge",
      side: "debit",
      amount: k(2_000),
    });
    const loose = pay(opened, 12, 1_000);
    // Neither side was matched by the one taken back: both stay as the host left them.
    store.ledger.reverse(loose.id);
    expect(openOf(opened)).toEqual([
      ["debit", 2_000],
      ["credit", 3_000],
    ]);
    store.ledger.settle(first);
    const paid = store.ledger.allocations(old.id)[0]!;
    pay(opened, 13, 2_000);
    store.ledger.reverse(paid.creditId, { settle: false });
    expect(openOf(opened)).toContainEqual(["debit", 2_000]);
    debt(first, 3, 0);
    checkOpenItems(db);
  });
});
