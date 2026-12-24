import { describe, expect, test } from "vitest";

import type { AccountId, ContactId } from "../../lib/index";
import type { PartyStore, PartyStoreOptions } from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, r, sourceId } from "../support/db";
import { refusal } from "../support/refusals";

// Two cards of one customer merged: the two accounts in one currency become one, the ledger with
// them, and the host moves its own account columns (`onAccountMerge`).

const WORK = "workorder.work_order";

const world = (options: PartyStoreOptions = {}) => {
  const moved: [string, string][] = [];
  const opened = openStore({
    cash: createMemoryCashBridge(),
    onAccountMerge: (from, to) => moved.push([from, to]),
    ...options,
  });
  const card = (name = "Selin Kaya", currency = "TRY") => {
    const contact = opened.store.contacts.save({
      kind: "customer",
      name,
      currency,
    });
    const account = opened.store.accounts.forContact(contact.id)[0] as {
      id: AccountId;
    };
    return { contact, account: account.id };
  };
  return { ...opened, card, moved };
};

const opening = (
  { ledger }: PartyStore,
  accountId: AccountId,
  amount: number,
  more: Record<string, unknown> = {}
) =>
  ledger.setOpeningBalance({
    accountId,
    date: "2026-11-01",
    amount: k(amount),
    ...more,
  });

const work = (
  { ledger }: PartyStore,
  accountId: AccountId,
  source: number,
  amount: number,
  more: Record<string, unknown> = {}
) =>
  ledger.setSourceDebt({
    accountId,
    sourceType: WORK,
    sourceId: sourceId(source),
    date: "2026-11-03",
    amount: k(amount),
    ...more,
  });

const collect = (
  { ledger }: PartyStore,
  accountId: AccountId,
  amount: number
) =>
  ledger.collect({
    accountId,
    date: "2026-11-05",
    amount: k(amount),
    cashAccountId: "kasa",
    method: "Nakit",
    allocate: "oldest",
  });

/** The account's cached figures are what its movements say. */
const expectSound = ({ store, db }: ReturnType<typeof world>): void => {
  expect(store.ledger.rebuildBalances().fixed).toBe(0);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
};

describe("merging two cards", () => {
  test("without the host's hook the card is left with two accounts and owes twice", () => {
    const { store, card } = world({ onAccountMerge: undefined as never });
    const keep = card();
    const gone = card();
    opening(store, keep.account, 50_000);
    opening(store, gone.account, 30_000);
    const result = store.contacts.merge({
      keepId: keep.contact.id,
      mergeId: gone.contact.id,
      mergeVersion: gone.contact.version,
    });
    expect(result.accounts).toEqual([]);
    expect(
      store.accounts.forContact(keep.contact.id).map((row) => row.id)
    ).toEqual([keep.account, gone.account]);
    expect(store.ledger.debtors().rows.map((row) => row.balance)).toEqual([
      50_000, 30_000,
    ]);
  });

  test("with it the accounts become one: one ledger, one debtor, each devir as it was", () => {
    const w = world();
    const { store, card, moved, data } = w;
    const keep = card();
    const gone = card();
    opening(store, keep.account, 50_000, { dueOn: "2026-11-20" });
    opening(store, gone.account, 30_000, {
      date: "2026-10-01",
      dueOn: "2026-11-10",
    });
    work(store, gone.account, 1, 20_000);
    const { movement } = collect(store, gone.account, 40_000);
    const result = store.contacts.merge({
      keepId: keep.contact.id,
      mergeId: gone.contact.id,
      mergeVersion: gone.contact.version,
      reason: "Aynı kişi",
    });
    expect(result.accounts).toEqual([
      { fromId: gone.account, toId: keep.account },
    ]);
    expect(moved).toEqual([[gone.account, keep.account]]);
    expect(
      store.accounts.forContact(keep.contact.id).map((row) => row.id)
    ).toEqual([keep.account]);
    expect(store.ledger.openingBalance(keep.account)).toMatchObject({
      amount: 80_000,
      date: "2026-11-01",
      side: "debit",
    });
    // The payment keeps its id and its match with the work; what the devirs freed closes the oldest.
    expect(
      store.ledger.openDebts({ accountId: keep.account }).map((row) => ({
        open: row.movement.openAmount,
        dueOn: row.dueOn,
      }))
    ).toEqual([
      { open: 50_000, dueOn: "2026-11-20" },
      { open: 10_000, dueOn: null },
    ]);
    expect(
      store.ledger
        .movements({ accountId: keep.account })
        .rows.map((row) => row.id)
    ).toContain(movement.id);
    expect(store.ledger.debtors().rows).toMatchObject([
      { accountId: keep.account, balance: 60_000 },
    ]);
    expect(
      data.db.prepare("SELECT COUNT(*) AS n FROM data_merge_map").get()
    ).toEqual({ n: 2 });
    expectSound(w);
    // The same total leaves both; a correction puts one row in their place.
    const devirs = () =>
      store.ledger
        .accountStatement({ accountId: keep.account })
        .rows.filter(({ kind }) => kind === "opening")
        .map(({ debit }) => debit);
    expect(
      opening(store, keep.account, 80_000, { dueOn: "2026-11-25" }).change
    ).toBe("none");
    expect(devirs().sort()).toEqual([30_000, 50_000]);
    opening(store, keep.account, 10_000, { date: "2026-10-01" });
    expect(store.ledger.balance(keep.account).balance).toBe(-10_000);
    expect(
      refusal(() => store.accounts.restore(gone.account, 99))
    ).toMatchObject({ code: "WRONG_STATUS", reason: "accountMerged" });
  });

  test("a work both accounts pay a part of stays two parts of one debt; an account in another currency moves", () => {
    const w = world();
    const { store, card } = w;
    const keep = card();
    const gone = card();
    const dollars = store.accounts.save({
      contactId: gone.contact.id,
      currency: "USD",
    });
    work(store, keep.account, 1, 10_000, { reference: "IE1" });
    work(store, gone.account, 1, 15_000);
    store.contacts.merge({
      keepId: keep.contact.id,
      mergeId: gone.contact.id,
      mergeVersion: gone.contact.version,
    });
    expect(
      store.ledger
        .sourceDebts({ sourceType: WORK, sourceId: sourceId(1) })
        .map((row) => [row.movement.accountId, row.movement.amount])
    ).toEqual([
      [keep.account, 10_000],
      [keep.account, 15_000],
    ]);
    expect(
      store.ledger.settlements({
        sourceType: WORK,
        sourceIds: [sourceId(1)],
      })
    ).toMatchObject({ amount: 25_000, open: 25_000, rows: [{ paid: 0 }] });
    collect(store, keep.account, 4_000);
    expect(
      store.ledger.settlements({
        sourceType: WORK,
        sourceIds: [sourceId(1)],
      }).rows
    ).toMatchObject([{ paid: 4_000, open: 21_000, lastPaidOn: "2026-11-05" }]);
    collect(store, keep.account, 8_000);
    expect(
      store.ledger.settlements({
        sourceType: WORK,
        sourceIds: [sourceId(1)],
      })
    ).toMatchObject({
      rows: [{ amount: 25_000, paid: 12_000, lastPaidOn: "2026-11-05" }],
    });
    expect(
      store.accounts.forContact(keep.contact.id).map((row) => row.id)
    ).toEqual([keep.account, dollars.id]);
    expectSound(w);
  });

  test("a family's account stays an account of its own", () => {
    const { store, card } = world();
    const keep = card();
    const gone = card();
    const family = store.accounts.save({
      contactId: gone.contact.id,
      kind: "family",
      name: "Kaya ailesi",
    });
    store.contacts.merge({
      keepId: keep.contact.id,
      mergeId: gone.contact.id,
      mergeVersion: gone.contact.version,
    });
    expect(
      store.accounts.forContact(keep.contact.id).map((row) => row.id)
    ).toEqual([keep.account, family.id]);
  });
});

describe("accounts.merge", () => {
  /** A contact with two accounts in the currency. */
  const pair = (currency = "TRY") => {
    const w = world();
    const { contact, account } = w.card("Selin Kaya", currency);
    const second = w.store.accounts.save({ contactId: contact.id, currency });
    return { ...w, contact, keep: account, gone: second.id };
  };
  const merge = (
    { store, keep, gone }: ReturnType<typeof pair>,
    more: Record<string, unknown> = {}
  ) =>
    store.accounts.merge({
      keepId: keep,
      mergeId: gone,
      mergeVersion: 1,
      ...more,
    });

  /** One record's part on an account: a debt, or a credit the host posted. */
  const part = (
    store: PartyStore,
    accountId: AccountId,
    amount: number,
    { side = "debit", ...more }: Record<string, unknown> = {}
  ) =>
    side === "debit"
      ? work(store, accountId, 7, amount, { date: "2026-11-01", ...more })
      : store.ledger.post({
          accountId,
          date: "2026-11-01",
          kind: "charge",
          side: "credit",
          amount: k(amount),
          sourceType: WORK,
          sourceId: sourceId(7),
        });

  test("a record's debt here and credit there leave the difference on the larger one's side", () => {
    const owed = pair();
    part(owed.store, owed.gone, 25_000, { side: "credit" });
    part(owed.store, owed.keep, 10_000, { dueOn: "2026-12-01" });
    const { account, moved } = merge(owed);
    expect(account.id).toBe(owed.keep);
    expect(moved["party_movement.account_id"]).toBeGreaterThan(0);
    expect(owed.store.ledger.balance(owed.keep).balance).toBe(-15_000);
    expectSound(owed);

    const owing = pair();
    part(owing.store, owing.gone, 10_000, { side: "credit" });
    part(owing.store, owing.keep, 25_000, {
      date: "2026-10-20",
      dueOn: "2026-12-01",
    });
    merge(owing);
    expect(
      owing.store.ledger.openDebts({ accountId: owing.keep })
    ).toMatchObject([
      {
        dueOn: "2026-12-01",
        movement: { openAmount: 15_000, date: "2026-10-20" },
      },
    ]);
    expectSound(owing);

    const even = pair();
    part(even.store, even.gone, 10_000, { side: "credit" });
    part(even.store, even.keep, 10_000);
    merge(even);
    expect(even.store.ledger.balance(even.keep).balance).toBe(0);
    expect(
      even.store.ledger
        .accountStatement({ accountId: even.keep })
        .rows.map(({ credit, debit }) => debit - credit)
        .sort()
    ).toEqual([-10_000, 10_000]);
    expectSound(even);
  });

  test("devirs of both sides are one balance, set again as one", () => {
    const { store, ...w } = pair();
    opening(store, w.keep, 25_000);
    opening(store, w.gone, 10_000, { side: "credit" });
    merge({ store, ...w });
    expect(store.ledger.openingBalance(w.keep)).toMatchObject({
      amount: 15_000,
      side: "debit",
    });
    expect(opening(store, w.keep, 15_000, { dueOn: "2026-12-01" }).change).toBe(
      "none"
    );
    expect(store.ledger.openDebts({ accountId: w.keep })).toMatchObject([
      { dueOn: "2026-12-01", movement: { openAmount: 15_000 } },
    ]);
    expect(
      opening(store, w.keep, 5_000, { side: "credit" }).movement
    ).toMatchObject({ amount: 5_000, side: "credit" });
    expect(store.ledger.balance(w.keep).balance).toBe(-5_000);
    expectSound({ store, ...w });

    const owing = pair();
    opening(owing.store, owing.keep, 10_000);
    opening(owing.store, owing.gone, 25_000, { side: "credit" });
    merge(owing);
    expect(owing.store.ledger.openingBalance(owing.keep)).toMatchObject({
      amount: 15_000,
      side: "credit",
    });
    expect(owing.store.ledger.openingBalance(owing.gone)).toBeNull();
  });

  test("two debts in a foreign currency keep their lira value", () => {
    const w = pair("USD");
    part(w.store, w.keep, 10_000, {
      rate: r(40_000_000),
      rateDate: "2026-11-01",
    });
    part(w.store, w.gone, 30_000, {
      rate: r(44_000_000),
      rateDate: "2026-11-02",
    });
    merge(w);
    expect(
      w.store.ledger.findSourceDebt({
        accountId: w.keep,
        sourceType: WORK,
        sourceId: sourceId(7),
      })
    ).toMatchObject({
      amount: 40_000,
      rate: r(43_000_000),
      rateDate: "2026-11-01",
      amountBase: 1_720_000,
    });
    // The same total at another rate is a correction.
    expect(
      work(w.store, w.keep, 7, 40_000, {
        date: "2026-11-01",
        rate: r(41_000_000),
        rateDate: "2026-11-01",
      }).change
    ).toBe("changed");
    expectSound(w);
  });

  test("the members come over; one the kept account has, or its owner, does not repeat", () => {
    const w = pair();
    const { store, keep, gone, contact, card } = w;
    const both = card("Can Kaya").contact.id;
    const only = card("Ece Kaya").contact.id;
    const other = card("Ali Kaya");
    store.members.save({ accountId: keep, contactId: both, role: "payer" });
    for (const contactId of [both, only])
      store.members.save({ accountId: gone, contactId, role: "payer" });
    merge(w);
    const members = (id: AccountId): ContactId[] =>
      store.members.list(id).map((member) => member.contactId);
    expect(members(keep).sort()).toEqual([both, only].sort());
    // The owner of the kept account is a member of the other card's account before the merge.
    store.members.save({
      accountId: other.account,
      contactId: contact.id,
      role: "payer",
    });
    store.contacts.merge({
      keepId: contact.id,
      mergeId: other.contact.id,
      mergeVersion: other.contact.version,
    });
    expect(members(keep).sort()).toEqual([both, only].sort());
  });

  test("without the host's hook it is a TypeError", () => {
    const without = openStore();
    const contact = without.store.contacts.save({
      kind: "customer",
      name: "Ada",
    });
    const [first] = without.store.accounts.forContact(contact.id);
    const second = without.store.accounts.save({ contactId: contact.id });
    expect(() =>
      without.store.accounts.merge({
        keepId: first?.id as AccountId,
        mergeId: second.id,
        mergeVersion: 1,
      })
    ).toThrow(TypeError);
  });

  test("the host's hook runs in the same transaction: its failure undoes the merge", () => {
    const { store, card } = world({
      onAccountMerge: () => {
        throw new Error("host");
      },
    });
    const { contact, account } = card();
    const second = store.accounts.save({ contactId: contact.id });
    opening(store, second.id, 5_000);
    expect(() =>
      store.accounts.merge({
        keepId: account,
        mergeId: second.id,
        mergeVersion: 1,
      })
    ).toThrow("host");
    expect(store.ledger.balance(second.id).balance).toBe(5_000);
    expect(store.accounts.forContact(contact.id)).toHaveLength(2);
  });

  test("refuses the same account, a stale one, another card's and another currency's", () => {
    const w = pair();
    const { store, contact, keep } = w;
    expect(refusal(() => merge(w, { mergeId: keep }))).toMatchObject({
      reason: "accountMergeSelf",
    });
    expect(refusal(() => merge(w, { mergeVersion: 7 }))).toMatchObject({
      code: "VERSION_CONFLICT",
    });
    expect(
      refusal(() => merge(w, { mergeId: w.card("Ali").account }))
    ).toMatchObject({ reason: "accountMergeContact" });
    const dollars = store.accounts.save({
      contactId: contact.id,
      currency: "USD",
    });
    expect(refusal(() => merge(w, { mergeId: dollars.id }))).toMatchObject({
      reason: "accountMergeCurrency",
    });
  });
});

describe("taking an account or a card back", () => {
  test("an account just opened goes with its devir; restored it is empty, with its members", () => {
    const w = world();
    const { store, card } = w;
    const { contact } = card();
    const member = card("Can Kaya").contact.id;
    const account = store.accounts.save({
      contactId: contact.id,
      kind: "family",
    });
    store.members.save({
      accountId: account.id,
      contactId: member,
      role: "payer",
    });
    opening(store, account.id, 12_000);
    expect(refusal(() => store.accounts.remove(account.id, 1))).toMatchObject({
      reason: "accountHasMovements",
    });
    expect(
      refusal(() => store.accounts.undoInsert(account.id, 9))
    ).toMatchObject({ code: "VERSION_CONFLICT" });
    store.accounts.undoInsert(account.id, 1);
    expect(store.accounts.get(account.id)).toBeNull();
    expect(refusal(() => store.accounts.restore(account.id, 1))).toMatchObject({
      code: "VERSION_CONFLICT",
    });
    const back = store.accounts.restore(account.id, 2);
    expect(back).toMatchObject({ id: account.id, kind: "family" });
    expect(store.ledger.balance(account.id).balance).toBe(0);
    expect(store.members.list(account.id).map((row) => row.contactId)).toEqual([
      member,
    ]);
    expect(refusal(() => store.accounts.restore(account.id, 3))).toMatchObject({
      code: "NOT_DELETED",
    });
    expectSound(w);
  });

  test("used since, it stays", () => {
    const { store, card } = world();
    const { contact, account } = card();
    opening(store, account, 12_000);
    collect(store, account, 2_000);
    expect(
      refusal(() => store.contacts.undoInsert(contact.id, contact.version))
    ).toMatchObject({ code: "BLOCKED", reason: "contactHasMovements" });
    expect(refusal(() => store.accounts.undoInsert(account, 1))).toMatchObject({
      code: "BLOCKED",
      reason: "accountHasMovements",
    });
    expect(store.ledger.balance(account).balance).toBe(10_000);
  });

  test("a card just added goes with its account and devir; an unknown one is not found", () => {
    const w = world();
    const { store, card } = w;
    const { contact, account } = card();
    opening(store, account, 12_000);
    expect(
      refusal(() => store.contacts.undoInsert(contact.id, 9))
    ).toMatchObject({ code: "VERSION_CONFLICT" });
    store.contacts.undoInsert(contact.id, contact.version);
    expect(store.contacts.get(contact.id)).toBeNull();
    expect(store.ledger.debtors().total).toBe(0);
    expect(
      refusal(() => store.contacts.undoInsert(sourceId(9), 1))
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(refusal(() => store.accounts.restore(sourceId(9), 1))).toMatchObject(
      { code: "NOT_FOUND" }
    );
    expectSound(w);
  });

  test("a restored account whose code another took, or whose card is gone, is refused", () => {
    const { store, card } = world();
    const { contact } = card();
    const first = store.accounts.save({ contactId: contact.id, code: "K-1" });
    store.accounts.remove(first.id, 1);
    store.accounts.save({ contactId: contact.id, code: "K-1" });
    expect(refusal(() => store.accounts.restore(first.id, 2))).toMatchObject({
      code: "INVALID",
      fields: ["code"],
    });
    const other = card("Ali");
    const second = store.accounts.save({ contactId: other.contact.id });
    store.accounts.remove(second.id, 1);
    store.contacts.remove(other.contact.id, other.contact.version);
    expect(refusal(() => store.accounts.restore(second.id, 2))).toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
