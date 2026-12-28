import { describe, expect, test } from "vitest";

import type { AccountId, LedgerService, CashBridge } from "../../lib/index";
import { isPartyError } from "../../lib/index";
import type { PartyStore } from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, r } from "../support/db";

// The cash bridge (data contract §7.2): domain-party owns CashBridge and LedgerService, domain-treasury
// implements the bridge and posts through LedgerService in the same transaction.

const withBridge = (posts: boolean) => {
  const holder: { ledger?: LedgerService } = {};
  const cash = createMemoryCashBridge(
    posts ? { ledger: () => holder.ledger as LedgerService } : {}
  );
  const opened = openStore({ cash });
  holder.ledger = opened.store.ledger;
  const ada = opened.store.contacts.save({
    kind: "customer",
    name: "Ada Ltd.",
  });
  return { ...opened, cash, ada };
};

const tryAccount = (store: PartyStore, contactId: string): AccountId =>
  (store.accounts.forContact(contactId)[0] as { id: AccountId }).id;

describe("collections and payments through the cash bridge", () => {
  test("the questions answered with yes reach the cash module", () => {
    const { store, cash, ada } = withBridge(false);
    const input = {
      accountId: tryAccount(store, ada.id),
      date: "2026-11-10",
      amount: k(1_000),
      cashAccountId: "kasa-1",
    };
    store.ledger.collect({ ...input, accept: ["over_debt"] });
    store.ledger.pay(input);
    expect(cash.entries[0]?.accept).toEqual(["over_debt"]);
    expect(cash.entries[1]).not.toHaveProperty("accept");
  });

  test.each([
    ["the ledger posts", false],
    ["the cash module posts", true],
  ])(
    "a TRY cash desk takes a USD account's collection; reversal and rebuild round trip (%s)",
    (_, posts) => {
      const { store, cash, ada } = withBridge(posts);
      const usd = store.accounts.save({ contactId: ada.id, currency: "USD" });
      const invoice = store.ledger.post({
        accountId: usd.id,
        date: "2026-11-01",
        kind: "invoice",
        side: "debit",
        amount: k(30_000),
        rate: r(34_123_456),
      });
      // 10.500,00 TL into the lira cash desk pays 300,00 USD at 35,000000.
      const result = store.ledger.collect({
        accountId: usd.id,
        date: "2026-11-10",
        amount: k(30_000),
        rate: r(35_000_000),
        rateDate: "2026-11-10",
        cashAccountId: "kasa-1",
        cash: { amount: k(1_050_000), currency: "TRY" },
        method: "Nakit",
        reference: "MAK-1",
      });
      expect(cash.entries).toHaveLength(1);
      expect(cash.entries[0]).toMatchObject({
        direction: "in",
        accountId: usd.id,
        contactId: ada.id,
        cashAccountId: "kasa-1",
        amount: 30_000,
        currency: "USD",
        rate: 35_000_000,
        rateDate: "2026-11-10",
        cash: { amount: 1_050_000, currency: "TRY" },
        method: "Nakit",
        reference: "MAK-1",
      });
      expect(result.cash.sourceType).toBe("treasury.movement");
      expect(result.movement).toMatchObject({
        side: "credit",
        kind: "collection",
        amount: 30_000,
        amountBase: 1_050_000,
        sourceType: "treasury.movement",
        sourceId: result.cash.sourceId,
        openAmount: 0,
      });
      expect(
        store.ledger
          .movements({ accountId: usd.id })
          .rows.filter((m) => m.kind === "collection")
      ).toHaveLength(1);
      const [allocation] = result.allocations;
      expect(allocation).toMatchObject({
        debitId: invoice.id,
        fxDifferenceBase: 26_296,
      });
      expect(store.ledger.balance(usd.id)).toMatchObject({
        balance: 0,
        balanceBase: 0,
      });

      // Reversed through the bridge: the cash side, the allocation and its difference go back.
      const reversal = store.ledger.reverse(result.movement.id, {
        throughCash: true,
        reason: "Yanlış hesap",
      });
      expect(cash.entries[0]?.reversed).toBe(true);
      expect(reversal).toMatchObject({
        reversalOf: result.movement.id,
        description: "Yanlış hesap",
      });
      expect(store.ledger.balance(usd.id)).toMatchObject({
        balance: 30_000,
        balanceBase: 1_023_704,
      });
      expect(store.ledger.get(invoice.id)?.openAmount).toBe(30_000);
      expect(store.ledger.rebuildBalances()).toMatchObject({ fixed: 0 });
    }
  );

  test("a payment is a debit; a manual match list and no match at all", () => {
    const { store, ada } = withBridge(false);
    const account = tryAccount(store, ada.id);
    const bill = store.ledger.post({
      accountId: account,
      date: "2026-11-01",
      kind: "invoice",
      side: "credit",
      amount: k(5_000),
    });
    const paid = store.ledger.pay({
      accountId: account,
      date: "2026-11-02",
      amount: k(2_000),
      cashAccountId: "banka-1",
      allocate: [{ movementId: bill.id, amount: k(1_500) }],
    });
    expect(paid.movement).toMatchObject({ side: "debit", kind: "payment" });
    expect(paid.allocations.map((a) => a.amount)).toEqual([1_500]);
    const advance = store.ledger.collect({
      accountId: account,
      date: "2026-11-03",
      amount: k(700),
      cashAccountId: "kasa-1",
      allocate: "none",
      description: "Avans",
    });
    expect(advance.allocations).toEqual([]);
    expect(advance.movement.openAmount).toBe(700);
  });

  test("a foreign cash side needs its rate; its lira value stands", () => {
    const { store, ada } = withBridge(false);
    const account = tryAccount(store, ada.id);
    try {
      store.ledger.collect({
        accountId: account,
        date: "2026-11-02",
        amount: k(3_500),
        cashAccountId: "usd-kasa",
        cash: { amount: k(100), currency: "USD" },
      });
      throw new Error("expected INVALID");
    } catch (error) {
      expect(isPartyError(error) && error.fields[0]?.field).toBe("cash.rate");
    }
    const taken = store.ledger.collect({
      accountId: account,
      date: "2026-11-02",
      amount: k(3_500),
      cashAccountId: "usd-kasa",
      cash: { amount: k(100), currency: "USD", rate: r(35_000_000) },
    });
    expect(taken.movement.amountBase).toBe(3_500);
  });

  test("a failing cash module undoes the movement; no bridge is a programmer's mistake", () => {
    const cash = createMemoryCashBridge({ failWith: new Error("Kasa kapalı") });
    const { store } = openStore({ cash });
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const account = tryAccount(store, ada.id);
    expect(() =>
      store.ledger.collect({
        accountId: account,
        date: "2026-11-02",
        amount: k(10),
        cashAccountId: "kasa-1",
      })
    ).toThrow("Kasa kapalı");
    expect(store.ledger.movements({ accountId: account }).total).toBe(0);
    const bare = openStore().store;
    const bob = bare.contacts.save({ kind: "customer", name: "Bob" });
    expect(() =>
      bare.ledger.pay({
        accountId: tryAccount(bare, bob.id),
        date: "2026-11-02",
        amount: k(10),
        cashAccountId: "kasa-1",
      })
    ).toThrow(/cash bridge/);
    expect(() =>
      bare.ledger.collect({
        accountId: tryAccount(bare, bob.id),
        date: "2026-11-02",
        amount: k(10),
        cashAccountId: "kasa-1",
      })
    ).toThrow(/ledger.collect/);
  });

  test("a reversal through a bridge without reverse, or of another source, stays in the ledger", () => {
    const records: string[] = [];
    const cash: CashBridge = {
      record: () => {
        records.push("x");
        return {
          sourceType: "treasury.movement",
          sourceId: "0193a3c4-7e21-7a3b-9c4d-000000000001",
        };
      },
    };
    const { store } = openStore({ cash });
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const account = tryAccount(store, ada.id);
    const taken = store.ledger.collect({
      accountId: account,
      date: "2026-11-02",
      amount: k(10),
      cashAccountId: "kasa-1",
    });
    expect(
      store.ledger.reverse(taken.movement.id, { throughCash: true }).reversalOf
    ).toBe(taken.movement.id);
    const invoice = store.ledger.post({
      accountId: account,
      date: "2026-11-02",
      kind: "invoice",
      side: "debit",
      amount: k(10),
    });
    expect(
      store.ledger.reverse(invoice.id, { throughCash: true }).reversalOf
    ).toBe(invoice.id);
  });

  test("a cash module that does not reverse leaves the reversal to the ledger", () => {
    const cash = createMemoryCashBridge();
    const { store } = openStore({ cash });
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const taken = store.ledger.collect({
      accountId: tryAccount(store, ada.id),
      date: "2026-11-02",
      amount: k(10),
      cashAccountId: "kasa-1",
    });
    const reversal = store.ledger.reverse(taken.movement.id, {
      throughCash: true,
      date: "2026-11-03",
    });
    expect(reversal.date).toBe("2026-11-03");
    expect(cash.entries[0]?.reversed).toBe(true);
  });

  test("the cash module hears the movement's own day when that is not over yet", () => {
    const days: string[] = [];
    const memory = createMemoryCashBridge();
    const { store } = openStore({
      cash: {
        ...memory,
        reverse: (input) => {
          days.push(input.date);
          return memory.reverse?.(input);
        },
      },
    });
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const taken = store.ledger.collect({
      accountId: tryAccount(store, ada.id),
      date: "2099-01-05",
      amount: k(10),
      cashAccountId: "kasa-1",
    });
    const { date } = store.ledger.reverse(taken.movement.id, {
      throughCash: true,
    });
    expect([...days, date]).toEqual(["2099-01-05", "2099-01-05"]);
  });
});
