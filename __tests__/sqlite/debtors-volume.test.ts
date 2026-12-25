import { defineReport } from "@handijitcom/report";
import { runReport } from "@handijitcom/report/sqlite";
import { expect, test } from "vitest";

import type { AccountId } from "../../lib/index";
import { debtorsReport } from "../../lib/index";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, sourceId } from "../support/db";

const TODAY = "2026-11-12";
/** `PEOPLE=20000 LIMIT_MS=60000 npx vitest run __tests__/sqlite/debtors-volume.test.ts` says how long a large book takes. */
const PEOPLE = Number(process.env["PEOPLE"] ?? 2000);
const MONTHS = 6;
const LIMIT_MS = Number(process.env["LIMIT_MS"] ?? 1000);

const DEBT = 1_000;
/** The open debt of a book in instalments: ten days, nine of them past. */
const INSTALMENTS = Array.from({ length: 10 }, (_, index) => ({
  dueOn: `2026-${String(7 + Math.floor(index / 2)).padStart(2, "0")}-${index % 2 === 0 ? "05" : "20"}`,
  amount: k(DEBT / 10),
}));

// Guard: the report rebuilt today from the whole history (`openItemsOnSql`) and took 6.6 seconds to
// open with 20,000 people.
test.each([
  ["due on one day", {}, DEBT],
  ["due in ten parts", { dueParts: INSTALMENTS }, 900],
] as const)(
  "the debtors report opens fast in a large book %s, and never reads the history",
  { timeout: 900_000 },
  (name, due, late) => {
    const { store, data } = openStore({ cash: createMemoryCashBridge() });
    let writing = 0;
    data.transaction(() => {
      let source = 0;
      for (let n = 0; n < PEOPLE; n += 1) {
        const { id: accountId } = store.accounts.forContact(
          store.contacts.save({
            kind: "customer",
            name: `Müşteri ${String(n)}`,
          }).id
        )[0] as { id: AccountId };
        for (let month = 1; month <= MONTHS; month += 1) {
          const day = `2026-0${String(month)}-05`;
          const from = performance.now();
          store.ledger.setSourceDebt({
            accountId,
            sourceType: "workorder.work_order",
            sourceId: sourceId((source += 1)),
            amount: k(1_000),
            date: day,
            ...("dueParts" in due && month === MONTHS ? due : { dueOn: day }),
          });
          writing += performance.now() - from;
          // The last month is left open.
          if (month < MONTHS)
            store.ledger.collect({
              accountId,
              date: day,
              amount: k(1_000),
              cashAccountId: "kasa",
              method: "Nakit",
            } as never);
        }
      }
    });
    const report = debtorsReport({ id: "debtors", today: () => TODAY });
    const started = performance.now();
    const { total, totals } = runReport(data.db, defineReport(report));
    const ms = performance.now() - started;
    expect(total).toBe(PEOPLE);
    expect(totals?.["balance"]).toMatchObject({ value: PEOPLE * 1_000 });
    expect(ms, "ms to open").toBeLessThan(LIMIT_MS);

    // The list of the screen, its late amounts with it.
    const listed = performance.now();
    const page = store.ledger.debtors({ today: TODAY, sort: "overdue" });
    const listMs = performance.now() - listed;
    process.stdout.write(
      `${name}: debts written in ${writing.toFixed(0)} ms, debtors: ${listMs.toFixed(0)} ms, report: ${ms.toFixed(0)} ms\n`
    );
    expect(page).toMatchObject({ total: PEOPLE });
    expect(page.rows[0]).toMatchObject({ overdueAmount: late });
    expect(listMs, "ms to list").toBeLessThan(LIMIT_MS);

    const { source } = report;
    const { sql, params = [] } = (source as Exclude<typeof source, string>)({});
    const plan = data.db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...(params as string[]))
      .map((step) => (step as { detail: string }).detail)
      .join("\n");
    expect(plan).toContain("party_open_item_late_idx");
    expect(plan).not.toMatch(/party_(movement|allocation)/);
  }
);
