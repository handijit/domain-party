import { DatabaseSync } from "node:sqlite";

import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import type { DataContext, SqlValue } from "@handijitcom/data/sqlite";
import { describe, expect, test } from "vitest";

import { openItemsOnSql, PARTY_DERIVED_EVENTS } from "../../lib/index";
import type { AccountId } from "../../lib/index";
import {
  contactRecordService,
  createPartyStore,
  migratePartySchema,
  PARTY_SCHEMA_STEPS,
} from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore } from "../support/db";

// What a book of 20.000 people reads: the ninth schema step's indexes, and the journal's own noise.

const planOf = (
  db: DatabaseSync,
  sql: string,
  params: readonly SqlValue[] = []
): string[] =>
  db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((row) => String(row["detail"]));

/** The same file, telling what it is asked. */
const listening = (db: DatabaseSync, data: DataContext) => {
  const asked: { sql: string; params: SqlValue[] }[] = [];
  const context = {
    ...data,
    db: {
      exec: (sql: string) => db.exec(sql),
      prepare: (sql: string) => {
        const statement = db.prepare(sql);
        return {
          run: (...params: SqlValue[]) => statement.run(...params),
          get: (...params: SqlValue[]) => {
            asked.push({ sql, params });
            return statement.get(...params);
          },
          all: (...params: SqlValue[]) => {
            asked.push({ sql, params });
            return statement.all(...params);
          },
        };
      },
    },
  } as unknown as DataContext;
  return { asked, context };
};

describe("the ninth step", () => {
  // Guard: each search looked up every card twice, in the order of the names.
  test("the people's list is searched and counted from its own index", () => {
    const { db, data, store } = openStore();
    for (const name of ["Ece Şahin", "Can Demir"])
      store.contacts.save({ kind: "customer", name, phone: "0532 123 45 67" });
    const { asked, context } = listening(db, data);
    const service = contactRecordService(createPartyStore(context), {
      context,
      today: () => "2026-11-12",
      keyedBy: "contact",
      kinds: { person: { entity: "person" } },
    });
    const page = service.list({
      search: "şahin",
      filters: {},
      sort: { field: "name", direction: "asc" },
      offset: 0,
      limit: 50,
    } as never);
    expect(page).toMatchObject({ total: 1, rows: [{ name: "Ece Şahin" }] });
    const searches = asked.filter(({ sql }) => sql.includes("c.search) LIKE"));
    expect(searches).toHaveLength(2);
    for (const { sql, params } of searches)
      expect(
        planOf(db, sql, params).filter((step) => step.startsWith("SCAN c "))
      ).toEqual([
        expect.stringContaining("INDEX party_contact_list_idx") as string,
      ]);
  });

  test("what was taken back is found by its index", () => {
    const { db } = openStore();
    expect(
      planOf(db, `SELECT * FROM ${openItemsOnSql("?")}`, ["2026-11-12"]).filter(
        (step) => step.includes("party_movement_reversal_idx")
      )
    ).toHaveLength(1);
  });

  test("a 1.23.2 file (version 8) takes it with its cards in their order", () => {
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    for (const step of PARTY_SCHEMA_STEPS.slice(0, 8))
      if (typeof step === "string") db.exec(step);
      else step(db);
    db.exec(
      "CREATE TABLE party_schema (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL); INSERT INTO party_schema VALUES (1, 8)"
    );
    const store = createPartyStore(createDataContext(db));
    for (const name of ["Şule", "Ada", "Zeki"])
      store.contacts.save({ kind: "customer", name });
    expect(migratePartySchema(db)).toEqual({ from: 8, to: 10 });
    expect(store.contacts.list().rows.map(({ name }) => name)).toEqual([
      "Ada",
      "Şule",
      "Zeki",
    ]);
  });
});

describe("the tenth step", () => {
  // Guard: a due list sorted every open item (188.400 of them) to show its first page.
  test("a 1.23.4 file (version 9) with its debts lists them in the order of their days", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    migrateDataTables(db);
    for (const step of PARTY_SCHEMA_STEPS.slice(0, 9))
      if (typeof step === "string") db.exec(step);
      else step(db);
    db.exec(
      "CREATE TABLE party_schema (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL); INSERT INTO party_schema VALUES (1, 9)"
    );
    const store = createPartyStore(createDataContext(db));
    const { id } = store.contacts.save({ kind: "customer", name: "Ada" });
    const { id: accountId } = store.accounts.forContact(id)[0] as {
      id: AccountId;
    };
    const owe = (dueDate: string) =>
      store.ledger.post({
        accountId,
        kind: "invoice",
        side: "debit",
        date: "2026-11-01",
        dueDate,
        amount: k(100),
      });
    for (const day of ["2026-12-03", "2026-11-20"]) owe(day);
    expect(migratePartySchema(db)).toEqual({ from: 9, to: 10 });
    owe("2026-11-30");
    const next = `SELECT o.due_date FROM party_open_item o WHERE o.kind <> 'collection'
      AND o.side = 'debit' ORDER BY o.due_date, o.movement_id LIMIT 100`;
    expect(planOf(db, next)).toEqual([
      "SCAN o USING COVERING INDEX party_open_item_due_idx",
    ]);
    expect(
      db
        .prepare(next)
        .all()
        .map((row) => row["due_date"])
    ).toEqual(["2026-11-20", "2026-11-30", "2026-12-03"]);
  });
});

test("the events the store writes by itself are told apart from what the user did", () => {
  const { store, data } = openStore({
    cash: createMemoryCashBridge(),
    onAccountMerge: () => undefined,
  });
  const { contacts, accounts, ledger } = store;
  const card = (name: string) => contacts.save({ kind: "customer", name });
  const [ada, twin] = [card("Ada"), card("Ada Ak")];
  const { id: accountId } = accounts.forContact(ada.id)[0] as { id: AccountId };
  const told = (work: () => unknown): string[] => {
    const after = data.journal.lastSeq();
    work();
    return data.journal
      .read({ after })
      .filter(
        ({ op, changes }) =>
          op !== "event" ||
          !PARTY_DERIVED_EVENTS.some((type) => type === changes["event"])
      )
      .map(({ op, table, changes }) =>
        op === "event" ? String(changes["event"]) : `${table} ${op}`
      );
  };
  expect(
    told(() => {
      ledger.post({
        accountId,
        date: "2026-11-01",
        kind: "invoice",
        side: "debit",
        amount: k(1_000),
      });
      ledger.collect({
        accountId,
        date: "2026-11-05",
        amount: k(1_000),
        cashAccountId: "kasa",
      } as never);
      ledger.settle(accountId);
    })
  ).not.toContain("party.account.settled");
  // The account's own limit and due day, and a merge, are the user's.
  const account = accounts.get(accountId) as { version: number };
  expect(
    told(() =>
      accounts.save({
        id: accountId,
        version: account.version,
        contactId: ada.id,
        creditLimit: k(500_000),
        dueRule: { kind: "days", days: 30 },
      } as never)
    )
  ).toEqual(["party_account update"]);
  expect(
    told(() =>
      contacts.merge({
        keepId: ada.id,
        mergeId: twin.id,
        mergeVersion: twin.version,
      })
    )
  ).toEqual(
    expect.arrayContaining(["party.contact.merged", "party_contact delete"])
  );
});
