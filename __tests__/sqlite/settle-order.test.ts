import { describe, expect, test } from "vitest";

import type { AccountId, MovementId, SourceDebtInput } from "../../lib/index";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, sourceId } from "../support/db";

// What a payment closes when nobody chose: what is due before an instalment whose day has not come.

const world = () => {
  const opened = openStore({ cash: createMemoryCashBridge() });
  const { store } = opened;
  opened.setNow("2026-12-28T07:00:00.000Z");
  const { ledger } = store;
  const account = (
    store.accounts.forContact(
      store.contacts.save({ kind: "customer", name: "Ada" }).id
    )[0] as { id: AccountId }
  ).id;
  let next = 0;
  const debt = (
    reference: string,
    amount: number,
    date: string,
    more: Partial<SourceDebtInput> = {}
  ): MovementId => {
    next += 1;
    const { movement } = ledger.setSourceDebt({
      accountId: account,
      sourceType: "clinic.treatment",
      sourceId: sourceId(next),
      date,
      reference,
      amount: k(amount),
      ...more,
    });
    return movement?.id as MovementId;
  };
  const collect = (
    amount: number,
    allocate: "oldest" | { movementId: MovementId; amount: never }[] = "oldest"
  ) =>
    ledger.collect({
      accountId: account,
      date: "2026-12-28",
      amount: k(amount),
      method: "cash",
      allocate,
    } as never);
  const open = () =>
    ledger
      .openDebts({ accountId: account })
      .map(({ movement }) => [movement.reference, movement.openAmount])
      .sort();
  return { ledger, account, debt, collect, open };
};

describe("what a payment closes first", () => {
  test("today's treatment, not next month's instalments", () => {
    const { debt, collect, open } = world();
    debt("Taksit 1", 5_000, "2026-12-01", { dueOn: "2027-01-27" });
    debt("Taksit 2", 5_000, "2026-12-01", { dueOn: "2027-02-27" });
    debt("Kanal", 8_000, "2026-12-28");
    collect(8_000);
    expect(open()).toEqual([
      ["Taksit 1", 5_000],
      ["Taksit 2", 5_000],
    ]);
  });

  test("due and undated debts by age, then the instalments by their day", () => {
    const { debt, collect, open } = world();
    debt("Şubat", 100, "2026-10-01", { dueOn: "2027-02-01" });
    debt("Ocak", 100, "2026-11-01", { dueOn: "2027-01-01" });
    debt("Tarihsiz", 100, "2026-12-02");
    debt("Gecikmiş", 100, "2026-12-01", { dueOn: "2026-12-10" });
    debt("Bugün", 100, "2026-12-03", { dueOn: "2026-12-28" });
    const order: string[] = [];
    let left = open().map(([name]) => String(name));
    while (left.length > 0) {
      collect(100);
      const now = open().map(([name]) => String(name));
      order.push(...left.filter((name) => !now.includes(name)));
      left = now;
    }
    expect(order).toEqual(["Gecikmiş", "Tarihsiz", "Bugün", "Ocak", "Şubat"]);
  });

  test("a debt due in parts stands by its first part still open", () => {
    const { debt, collect, open } = world();
    debt("Paket", 9_000, "2026-11-01", {
      dueParts: [
        { dueOn: "2026-12-01", amount: k(3_000) },
        { dueOn: "2027-01-01", amount: k(6_000) },
      ],
    });
    debt("Seans", 1_000, "2026-12-20");
    // The part of December is due: the package is the older one.
    collect(3_000);
    expect(open()).toEqual([
      ["Paket", 6_000],
      ["Seans", 1_000],
    ]);
    // Its next part is January's: the session comes before it.
    collect(1_000);
    expect(open()).toEqual([["Paket", 6_000]]);
  });

  test("a payment matched before keeps what it closed; only what is new follows the order", () => {
    const { ledger, account, debt, collect, open } = world();
    const instalment = debt("Taksit", 5_000, "2026-12-01", {
      dueOn: "2027-01-27",
    });
    // As it was closed while it was the only debt.
    const { movement } = collect(5_000);
    const before = ledger.allocations(movement.id);
    expect(before.map(({ debitId }) => debitId)).toEqual([instalment]);
    debt("Kanal", 8_000, "2026-12-28");
    ledger.settle(account);
    collect(2_000);
    expect(ledger.allocations(movement.id)).toEqual(before);
    expect(open()).toEqual([["Kanal", 6_000]]);
  });

  test("the debt the user chose is the one closed", () => {
    const { debt, collect, open } = world();
    const instalment = debt("Taksit", 5_000, "2026-12-01", {
      dueOn: "2027-01-27",
    });
    debt("Kanal", 8_000, "2026-12-28");
    collect(5_000, [{ movementId: instalment, amount: k(5_000) as never }]);
    expect(open()).toEqual([["Kanal", 8_000]]);
  });
});
