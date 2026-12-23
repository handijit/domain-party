import { describe, expect, test } from "vitest";

import type { AccountId, Movement, MovementId } from "../../lib/index";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, r, sourceId } from "../support/db";

// A removed customer's or vehicle's debts leave the ledger: every debt that stays is as paid as it was.

const world = (currency = "TRY") => {
  const { store, db, data } = openStore({ cash: createMemoryCashBridge() });
  const contact = store.contacts.save({
    kind: "customer",
    name: "Selin Kaya",
    currency,
  });
  const account = store.accounts.forContact(contact.id)[0]?.id as AccountId;
  const { ledger } = store;
  const debt = (n: number, amount: number, more = {}): Movement =>
    ledger.post({
      accountId: account,
      date: "2026-11-03",
      kind: "invoice",
      side: "debit",
      amount: k(amount),
      sourceType: "workorder.work_order",
      sourceId: sourceId(n),
      ...more,
    });
  const credit = (amount: number, kind = "collection", more = {}): Movement =>
    ledger.post({
      accountId: account,
      date: "2026-11-05",
      kind,
      side: "credit",
      amount: k(amount),
      ...more,
    });
  const read = (id: MovementId): Movement => ledger.get(id) as Movement;
  const count = (table: string): number =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  /** The derived tables say what the movements say, no row is left alone and the chain is whole. */
  const expectSound = (): void => {
    expect(ledger.rebuildBalances().fixed).toBe(0);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(data.journal.verify().ok).toBe(true);
  };
  return {
    store,
    db,
    data,
    ledger,
    contact,
    account,
    debt,
    credit,
    read,
    count,
    expectSound,
  };
};

describe("removeLedger", () => {
  test("a payment keeps what it paid of another debt and what it paid of none", () => {
    const w = world();
    const going = w.debt(1, 30_000);
    const staying = w.debt(2, 50_000);
    const payment = w.credit(100_000);
    w.ledger.allocate(going.id, payment.id);
    w.ledger.allocate(staying.id, payment.id);

    w.store.removeLedger({ movementIds: [going.id], reason: "Araç silindi" });

    expect(w.ledger.get(going.id)).toBeNull();
    expect(w.read(staying.id).openAmount).toBe(0);
    expect(w.read(payment.id)).toMatchObject({
      amount: 70_000,
      amountBase: 70_000,
      openAmount: 20_000,
    });
    expect(w.ledger.balance(w.account).balance).toBe(-20_000);
    w.expectSound();
  });

  test("a payment made for it alone goes, with a match taken back before", () => {
    const w = world();
    const going = w.debt(1, 30_000);
    const staying = w.debt(2, 30_000);
    const payment = w.credit(30_000);
    const wrong = w.ledger.allocate(staying.id, payment.id);
    w.ledger.unallocate(wrong.id);
    w.ledger.allocate(going.id, payment.id);

    w.store.removeLedger({ movementIds: [going.id] });

    expect(w.ledger.get(payment.id)).toBeNull();
    expect(w.count("party_allocation")).toBe(0);
    expect(w.read(staying.id).openAmount).toBe(30_000);
    w.expectSound();
  });

  test("a refund goes with the credit it paid back; a debt that credit closed stays closed", () => {
    const w = world();
    const returned = w.credit(40_000, "return", {
      sourceType: "commercialdocument.document",
      sourceId: sourceId(9),
    });
    const refund = w.ledger.post({
      accountId: w.account,
      date: "2026-11-06",
      kind: "payment",
      side: "debit",
      amount: k(15_000),
    });
    const staying = w.debt(2, 10_000);
    const later = w.debt(3, 5_000);
    w.ledger.allocate(refund.id, returned.id);
    w.ledger.allocate(staying.id, returned.id);
    w.ledger.allocate(later.id, returned.id);

    w.store.removeLedger({ movementIds: [returned.id] });

    expect(w.ledger.get(refund.id)).toBeNull();
    expect(w.read(staying.id).openAmount).toBe(0);
    expect(w.read(later.id).openAmount).toBe(0);
    expect(w.read(returned.id)).toMatchObject({
      amount: 15_000,
      sourceType: null,
      sourceId: null,
    });
    expect(w.ledger.balance(w.account).balance).toBe(0);
    w.expectSound();
  });

  test("a debt set again goes with every movement it ever had and its payment day", () => {
    const w = world();
    const set = (amount: number) =>
      w.ledger.setSourceDebt({
        accountId: w.account,
        sourceType: "workorder.work_order",
        sourceId: sourceId(1),
        date: "2026-11-03",
        amount: k(amount),
        dueOn: "2026-12-01",
      });
    set(10_000);
    set(20_000);
    const live = w.ledger.findSourceDebt({
      accountId: w.account,
      sourceType: "workorder.work_order",
      sourceId: sourceId(1),
    }) as Movement;
    const first = w.db
      .prepare("SELECT id FROM party_movement WHERE reversed_by IS NOT NULL")
      .get() as { id: MovementId };

    // Naming the first alone takes its reversal; the live one is named too.
    w.store.removeLedger({ movementIds: [first.id, live.id] });

    expect(w.count("party_movement")).toBe(0);
    expect(w.count("party_item_due")).toBe(0);
    w.expectSound();
  });

  test("a foreign account loses the exchange difference with the match that made it", () => {
    const w = world("USD");
    const going = w.debt(1, 1_000, { rate: r(35_000_000) });
    const staying = w.debt(2, 1_000, { rate: r(35_000_000) });
    const payment = w.credit(2_000, "collection", { rate: r(36_000_000) });
    w.ledger.allocate(going.id, payment.id);
    w.ledger.allocate(staying.id, payment.id);
    expect(w.count("party_movement")).toBe(5);

    w.store.removeLedger({ movementIds: [going.id] });

    expect(w.count("party_movement")).toBe(3);
    expect(w.read(payment.id)).toMatchObject({
      amount: 1_000,
      amountBase: 36_000,
      openAmount: 0,
    });
    expect(w.ledger.balance(w.account)).toMatchObject({
      balance: 0,
      balanceBase: 0,
    });
    w.expectSound();
  });

  test("an account goes whole, and the other accounts are not touched", () => {
    const w = world();
    const other = w.store.contacts.save({ kind: "customer", name: "Ali Kaya" });
    const theirs = w.store.accounts.forContact(other.id)[0]?.id as AccountId;
    const kept = w.debt(5, 7_000, { accountId: theirs });
    w.ledger.allocate(w.debt(1, 30_000).id, w.credit(50_000).id);
    w.store.members.save({
      accountId: w.account,
      contactId: other.id,
      role: "payer",
    });

    w.store.removeLedger({ movementIds: [], accountIds: [w.account] });

    expect(w.count("party_movement")).toBe(1);
    expect(w.read(kept.id).openAmount).toBe(7_000);
    expect(w.count("party_account_member")).toBe(0);
    expect(w.count("party_balance")).toBe(1);
    w.db.prepare("DELETE FROM party_account WHERE id = ?").run(w.account);
    w.expectSound();
  });

  test("a refusal inside leaves the ledger as it was", () => {
    const w = world();
    const going = w.debt(1, 30_000);
    const payment = w.credit(50_000);
    w.ledger.allocate(going.id, payment.id);
    w.db.exec(
      "CREATE TRIGGER stop BEFORE DELETE ON party_movement BEGIN SELECT RAISE(ABORT, 'kesildi'); END"
    );
    expect(() => {
      w.store.removeLedger({ movementIds: [going.id] });
    }).toThrow("kesildi");
    expect(w.read(payment.id).amount).toBe(50_000);
    expect(w.read(going.id).openAmount).toBe(0);
    w.expectSound();
  });
});
