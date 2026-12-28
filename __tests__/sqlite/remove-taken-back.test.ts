import { describe, expect, test } from "vitest";

import type { Account } from "../../lib/index";
import { k, openStore, sourceId } from "../support/db";
import { refusal } from "../support/refusals";

// A card opened by mistake can go once everything written to its account was taken back.

const world = () => {
  const { store } = openStore();
  const contact = store.contacts.save({ kind: "customer", name: "Ada" });
  const account = store.accounts.forContact(contact.id)[0] as Account;
  const source = {
    accountId: account.id,
    sourceType: "course.enrolment",
    sourceId: sourceId(1),
  };
  store.ledger.setSourceDebt({
    ...source,
    date: "2026-12-01",
    amount: k(5_000),
  });
  const takeBack = () => store.ledger.removeSourceDebt(source);
  return { store, contact, account, takeBack };
};

describe("removing a card whose movements were taken back", () => {
  test("the card goes with its account, the ledger stays, restore brings both back", () => {
    const { store, contact, account, takeBack } = world();
    const { contacts, accounts, ledger } = store;
    expect(
      refusal(() => contacts.remove(contact.id, contact.version))
    ).toMatchObject({ code: "BLOCKED", reason: "contactHasMovements" });
    takeBack();
    const rows = ledger.movements({ accountId: account.id });
    contacts.remove(contact.id, contact.version);
    expect(contacts.get(contact.id)).toBeNull();
    expect(accounts.get(account.id)).toBeNull();
    contacts.restore(contact.id, contact.version + 1);
    expect(accounts.get(account.id)).not.toBeNull();
    expect(ledger.movements({ accountId: account.id })).toEqual(rows);
  });

  test("the account alone; one movement standing beside those taken back still holds it", () => {
    const { store, account, takeBack } = world();
    const { accounts, ledger } = store;
    takeBack();
    const paid = ledger.post({
      accountId: account.id,
      date: "2026-12-02",
      kind: "collection",
      side: "credit",
      amount: k(100),
    });
    expect(
      refusal(() => accounts.remove(account.id, account.version))
    ).toMatchObject({ code: "BLOCKED", reason: "accountHasMovements" });
    ledger.reverse(paid.id);
    accounts.remove(account.id, account.version);
    expect(accounts.get(account.id)).toBeNull();
  });
});
