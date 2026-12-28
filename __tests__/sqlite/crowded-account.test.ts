import type { DatabaseSync } from "node:sqlite";

import type { DataContext, SqlValue } from "@handijitcom/data/sqlite";
import { describe, expect, test } from "vitest";

import type { AccountId } from "../../lib/index";
import { createPartyStore } from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { cpuMs } from "../support/cpu";
import { k, openStore, sourceId } from "../support/db";

// One account with thousands of open debts: a rental company's customer and the tolls passed on.

const TOLL = "rental.hgs";

/** An account of `count` open debts, and how long posting them took. */
const crowded = (count: number) => {
  const world = openStore({ cash: createMemoryCashBridge() });
  const { data, store } = world;
  const contact = store.contacts.save({ kind: "customer", name: "Ada" });
  const { id: accountId } = store.accounts.forContact(contact.id)[0] as {
    id: AccountId;
  };
  const toll = (index: number, amount = 100, ledger = store.ledger) =>
    ledger.setSourceDebt({
      accountId,
      sourceType: TOLL,
      sourceId: sourceId(index),
      amount: k(amount),
      date: "2026-11-02",
    });
  const started = cpuMs();
  data.transaction(() => {
    for (let index = 1; index <= count; index += 1) toll(index);
  });
  return { ...world, accountId, toll, took: cpuMs() - started };
};

/** The plans of the reads `work` makes, the statements holding `part` only. */
const plansOf = (
  db: DatabaseSync,
  data: DataContext,
  part: string,
  work: (ledger: ReturnType<typeof createPartyStore>["ledger"]) => unknown
): string[][] => {
  const asked: { sql: string; params: SqlValue[] }[] = [];
  const context = {
    ...data,
    db: {
      exec: (sql: string) => db.exec(sql),
      prepare: (sql: string) => {
        const statement = db.prepare(sql);
        const heard =
          <T>(read: (...params: SqlValue[]) => T) =>
          (...params: SqlValue[]): T => {
            asked.push({ sql, params });
            return read.apply(statement, params);
          };
        return {
          run: heard(statement.run),
          get: heard(statement.get),
          all: heard(statement.all),
        };
      },
    },
  } as unknown as DataContext;
  work(createPartyStore(context, { cash: createMemoryCashBridge() }).ledger);
  return asked
    .filter(({ sql }) => sql.includes(part))
    .map(({ sql, params }) =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...params)
        .map((row) => String(row["detail"]))
    );
};

const BY_SIDE = expect.stringContaining(
  "party_open_item_late_idx (account_id=? AND side=?)"
) as string;

describe("an account of many open debts", () => {
  // Guard: every new debt looked for open credits among all the open debts.
  test("a new debt looks for its credits by their side", () => {
    const { db, data, toll } = crowded(3);
    const plans = plansOf(db, data, "o.side = ?", (ledger) =>
      toll(4, 100, ledger)
    );
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) expect(plan).toContainEqual(BY_SIDE);
  });

  // Guard: a bare MAX(date) read every movement of the account.
  test("the day a source is free from is found by the source", () => {
    const { db, data, toll } = crowded(3);
    const plans = plansOf(db, data, "MAX(+date)", (ledger) =>
      toll(4, 100, ledger)
    );
    expect(plans).toEqual([
      [
        expect.stringContaining(
          "party_movement_source_any_idx (source_type=? AND source_id=? AND account_id=?)"
        ),
      ],
    ]);
  });

  test.each(["auto", "oldest"] as const)(
    "a payment matched %s reads the open debts by their side",
    (allocate) => {
      const { db, data, accountId } = crowded(3);
      const plans = plansOf(db, data, "o.side = ?", (ledger) =>
        ledger.collect({
          accountId,
          date: "2026-11-05",
          amount: k(150),
          cashAccountId: "kasa",
          allocate,
        } as never)
      );
      expect(plans.length).toBeGreaterThan(0);
      for (const plan of plans) expect(plan).toContainEqual(BY_SIDE);
    }
  );

  // 1.23.3 took a square of the count: 18 seconds for these ten thousand, now about two.
  test("ten thousand debts grow with their count, not its square", () => {
    const { took: small } = crowded(2_000);
    const { took: large, store, accountId } = crowded(10_000);
    expect(store.ledger.openItems({ accountId, side: "debit" })).toHaveLength(
      10_000
    );
    expect(large).toBeLessThan(small * 10 + 500);
  }, 900_000);
});
