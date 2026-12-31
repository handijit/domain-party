import { defineReport } from "@handijitcom/report";
import { runReport } from "@handijitcom/report/sqlite";
import { describe, expect, test, vi } from "vitest";

import type { AccountId, DebtorsReportOptions } from "../../lib/index";
import { debtorsReport } from "../../lib/index";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, r, sourceId } from "../support/db";

// Borçlular ve yaşlandırma over the store, run by the report package.

const TODAY = "2026-11-12";

const world = () => {
  const { store, data } = openStore({ cash: createMemoryCashBridge() });
  const account = (name: string, more: Record<string, unknown> = {}) =>
    (
      store.accounts.forContact(
        store.contacts.save({ kind: "customer", name, ...more }).id
      )[0] as { id: AccountId }
    ).id;
  let source = 0;
  const debt = (
    accountId: AccountId,
    amount: number,
    date: string,
    dueOn?: string,
    more: Record<string, unknown> = {}
  ) =>
    store.ledger.setSourceDebt({
      accountId,
      sourceType: "workorder.work_order",
      sourceId: sourceId((source += 1)),
      amount: k(amount),
      date,
      ...(dueOn === undefined ? {} : { dueOn }),
      ...more,
    });
  const ece = account("Ece Yılmaz", { phone: "0532 900 12 34" });
  const can = account("Can Demir", { dueRule: { kind: "days", days: 5 } });
  const ali = account("Ali Kaya");
  debt(ece, 10_000, "2026-07-01", "2026-07-15");
  debt(ece, 20_000, "2026-10-01", "2026-10-01");
  debt(ece, 5_000, "2026-11-10", "2026-12-01");
  debt(can, 7_000, "2026-11-01");
  store.ledger.setOpeningBalance({
    accountId: ali,
    date: "2026-11-01",
    amount: k(1_000),
    side: "credit",
  });
  const run = (
    options: Partial<DebtorsReportOptions> = {},
    filters: Record<string, unknown> = {}
  ) =>
    runReport(
      data.db,
      defineReport(
        debtorsReport({ id: "billing.debtors", today: () => TODAY, ...options })
      ),
      { filters: filters as never }
    );
  return { store, account, debt, ece, can, run };
};

describe("the debtors report", () => {
  test("a phone that is no Turkish number is written as it was typed", () => {
    const { run, account, debt } = world();
    debt(account("Hans", { phone: "+49 30 1234" }), 1_000, "2026-11-01");
    const { rows } = run();
    expect(
      rows.find(({ values }) => values["name"] === "Hans")?.values["phone"]
    ).toBe("+49 30 1234");
  });

  test("splits each balance by how late it is; its rows are the ledger's debtors", () => {
    const { run, store } = world();
    const { rows, total, totals } = run();
    expect(rows.map(({ values }) => values)).toMatchObject([
      {
        name: "Ece Yılmaz",
        phone: "0532 900 12 34",
        balance: 35_000,
        not_due: 5_000,
        late_1: 0,
        late_2: 20_000,
        late_3: 0,
        late_4: 10_000,
        unapplied: 0,
        oldest: "2026-07-01",
        due: "2026-07-15",
        overdue_days: 120,
      },
      {
        name: "Can Demir",
        balance: 7_000,
        not_due: 7_000,
        due: null,
        overdue_days: 0,
      },
    ]);
    expect(total).toBe(2);
    expect(totals?.["balance"]).toMatchObject({ value: 42_000, mixed: false });
    expect(
      store.ledger
        .debtors({ today: TODAY })
        .rows.map((row) => [row.accountId, row.balance, row.overdueDays])
    ).toEqual(
      rows.map(({ key, values }) => [
        key,
        values["balance"],
        values["overdue_days"],
      ])
    );
  });

  test("filters by name and phone, by being late, by another day and by the account's terms", () => {
    const { run } = world();
    const names = (...args: Parameters<typeof run>) =>
      run(...args).rows.map(({ values }) => values["name"]);
    expect(names({}, { search: "yıl" })).toEqual(["Ece Yılmaz"]);
    expect(names({}, { overdue_only: true })).toEqual(["Ece Yılmaz"]);
    expect(
      names({ today: () => "2026-07-01" }, { overdue_only: true })
    ).toEqual([]);
    expect(names({ dueBy: "terms" }, { overdue_only: true })).toEqual([
      "Ece Yılmaz",
      "Can Demir",
    ]);
  });

  test("a payment not matched yet is shown beside the split", () => {
    const { run, store, can } = world();
    store.ledger.collect({
      accountId: can,
      date: TODAY,
      amount: k(2_000),
      cashAccountId: "kasa",
      method: "Nakit",
      allocate: "none",
    } as never);
    const values = run().rows[1]?.values;
    expect(values).toMatchObject({ balance: 5_000 });
    expect(
      (values?.["not_due"] as number) - (values?.["unapplied"] as number)
    ).toBe(5_000);
  });

  test("a debt and a payment dated ahead count today, as in the ledger's debtors", () => {
    const { run, store, account, debt, ece, can } = world();
    const ahead = "2026-12-20";
    const collect = (accountId: AccountId, amount: number, allocate?: "none") =>
      store.ledger.collect({
        accountId,
        date: ahead,
        amount: k(amount),
        cashAccountId: "kasa",
        method: "Nakit",
        ...(allocate === undefined ? {} : { allocate }),
      } as never);
    // Owes only what is dated ahead.
    const deniz = account("Deniz Ak");
    debt(deniz, 3_000, ahead, "2027-01-05");
    // Paid in full by a payment dated ahead: owes nothing.
    const efe = account("Efe Koç");
    debt(efe, 4_000, "2026-09-01", "2026-09-10");
    collect(efe, 4_000);
    // Paid in part ahead, matched and not.
    collect(ece, 10_000);
    collect(can, 2_000, "none");
    const { rows } = run();
    expect(
      rows.map(({ values }) => [values["name"], values["balance"]])
    ).toEqual([
      ["Ece Yılmaz", 25_000],
      ["Can Demir", 5_000],
      ["Deniz Ak", 3_000],
    ]);
    for (const dueBy of ["agreed", "terms"] as const)
      expect(
        run({ dueBy }).rows.map(({ key, values }) => [
          key,
          values["balance"],
          values["oldest"],
          values["due"],
          values["overdue_days"],
        ])
      ).toEqual(
        store.ledger
          .debtors({ today: TODAY, dueBy })
          .rows.map((row) => [
            row.accountId,
            row.balance,
            row.oldestOpenDate,
            row.dueDate,
            row.overdueDays,
          ])
      );
  });

  test("more currencies are told apart and never added up", () => {
    const { run, account, debt } = world();
    const usd = account("Zed Ltd.", { currency: "USD" });
    debt(usd, 9_000, "2026-11-01", undefined, {
      rate: r(41_000_000),
      rateDate: "2026-11-01",
    });
    expect(run().total).toBe(2);
    const both = run({ currencies: ["TRY", "USD"], partyLabel: "Danışan" });
    expect(both.total).toBe(3);
    expect(both.totals?.["balance"]).toMatchObject({
      value: null,
      mixed: true,
    });
    expect(
      run({ currencies: ["TRY", "USD"] }, { currency: "USD" }).rows.map(
        ({ values }) => values["currency"]
      )
    ).toEqual(["USD"]);
    expect(both.rows.map(({ values }) => values["currency_label"])).toEqual(
      expect.arrayContaining(["TL", "USD"])
    );
  });

  test("the program's own id, group, permission and aging columns", () => {
    const report = debtorsReport({
      id: "billing.debtors",
      group: "Müşteriler",
      restricted: "billing.view",
      partyLabel: "Danışan",
      limits: [7],
    });
    expect(report).toMatchObject({
      id: "billing.debtors",
      group: "Müşteriler",
      restricted: "billing.view",
    });
    expect(report.columns.map(({ label }) => label)).toEqual(
      expect.arrayContaining(["Danışan", "1–7 gün gecikmiş", "7 günden fazla"])
    );
    expect(() => debtorsReport({ id: "a", limits: [30, 10] })).toThrow(
      RangeError
    );
    expect(() => debtorsReport({ id: "a", currencies: [] })).toThrow(
      RangeError
    );
    expect(() => debtorsReport({ id: "a", currencies: ["x'"] })).toThrow(
      RangeError
    );
  });
});

test("says how things stand today in Turkey, and asks for no day", () => {
  vi.useFakeTimers({
    now: new Date("2026-12-31T21:30:00.000Z"),
    toFake: ["Date"],
  });
  try {
    const definition = debtorsReport({ id: "debtors" });
    expect(definition.filters?.map(({ key }) => key)).toEqual([
      "search",
      "overdue_only",
    ]);
    // Half past midnight there: already the new year.
    const { source } = definition;
    expect(typeof source === "function" && source({}).params).toEqual([
      "2027-01-01",
    ]);
  } finally {
    vi.useRealTimers();
  }
});
