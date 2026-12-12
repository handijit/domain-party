import { describe, expect, test } from "vitest";

import type { AccountId, ContactId } from "../../lib/index";
import { isPartyError } from "../../lib/index";
import { k, openStore, sourceId } from "../support/db";

const refusal = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    if (isPartyError(error))
      return {
        code: error.code,
        reason: error.details.reason,
        fields: error.fields.map((f) => f.field),
      };
    throw error;
  }
  throw new Error("expected a refusal");
};

const setup = () => {
  const opened = openStore();
  const { store } = opened;
  const ada = store.contacts.save({ kind: "customer", name: "Ada" });
  const bora = store.contacts.save({ kind: "supplier", name: "Bora" });
  const accountOf = (id: ContactId) =>
    store.accounts.forContact(id)[0] as { id: AccountId; version: number };
  return { ...opened, ada, bora, accountOf };
};

describe("accounts", () => {
  test("a new account's code: the contact's, then with the currency, then numbered", () => {
    const { store, ada } = setup();
    expect(store.accounts.forContact(ada.id).map((a) => a.code)).toEqual([
      "C00001",
    ]);
    const usd = store.accounts.save({ contactId: ada.id, currency: "USD" });
    const usd2 = store.accounts.save({ contactId: ada.id, currency: "USD" });
    const usd3 = store.accounts.save({ contactId: ada.id, currency: "USD" });
    expect([usd.code, usd2.code, usd3.code]).toEqual([
      "C00001-USD",
      "C00001-USD-2",
      "C00001-USD-3",
    ]);
    expect(usd.name).toBe("Ada USD");
    // `ensure` finds the oldest account in the currency, or opens one.
    expect(store.accounts.ensure(ada.id, " usd ").id).toBe(usd.id);
    expect(store.accounts.ensure(ada.id).code).toBe("C00001");
    expect(store.accounts.ensure(ada.id, "EUR").code).toBe("C00001-EUR");
  });

  test("lists by contact, currency, status and words, in the contact's order, and pages", () => {
    const { store, ada, bora } = setup();
    store.accounts.save({ contactId: bora.id, currency: "USD" });
    const passive = store.accounts.save({
      contactId: ada.id,
      currency: "EUR",
      status: "passive",
    });
    const codes = (query = {}) =>
      store.accounts.list(query).rows.map((row) => row.code);
    expect(codes()).toEqual(["C00001", "C00002", "C00002-USD"]);
    expect(codes({ contactId: bora.id })).toEqual(["C00002", "C00002-USD"]);
    expect(codes({ currency: "USD" })).toEqual(["C00002-USD"]);
    expect(codes({ status: "passive" })).toEqual([passive.code]);
    expect(codes({ status: "all" })).toHaveLength(4);
    expect(codes({ query: "bora usd" })).toEqual(["C00002-USD"]);
    expect(store.accounts.list({ limit: 1, offset: 1 })).toMatchObject({
      total: 3,
      rows: [{ code: "C00002", contactName: "Bora", balance: 0 }],
    });
    // Past the last page the count still holds.
    expect(store.accounts.list({ offset: 10 })).toEqual({ rows: [], total: 3 });
    expect(store.accounts.list({ query: "zzz" })).toEqual({
      rows: [],
      total: 0,
    });
  });

  test("refuses another contact, a currency with movements, a taken code and a missing responsible", () => {
    const { store, ada, bora, accountOf } = setup();
    const account = accountOf(ada.id);
    store.ledger.post({
      accountId: account.id,
      date: "2026-11-01",
      kind: "invoice",
      side: "debit",
      amount: k(100),
    });
    expect(
      refusal(() =>
        store.accounts.save({
          id: account.id,
          version: account.version,
          contactId: bora.id,
          currency: "USD",
          code: "C00002",
          responsibleId: sourceId(9),
        })
      )
    ).toEqual({
      code: "INVALID",
      reason: "invalid",
      fields: ["contactId", "currency", "code", "responsibleId"],
    });
    const changed = store.accounts.save({
      id: account.id,
      version: account.version,
      contactId: ada.id,
      name: "Ada cari",
      responsibleId: bora.id,
      kind: "corporate",
    });
    expect(changed).toMatchObject({
      name: "Ada cari",
      responsibleId: bora.id,
      kind: "corporate",
      version: 2,
    });
    expect(() =>
      store.accounts.save({ id: account.id, contactId: ada.id })
    ).toThrow(TypeError);
    expect(refusal(() => store.accounts.remove(account.id, 2))).toEqual({
      code: "BLOCKED",
      reason: "accountHasMovements",
      fields: [],
    });
    expect(
      refusal(() =>
        store.accounts.save({ id: sourceId(1), version: 1, contactId: ada.id })
      )
    ).toMatchObject({ code: "NOT_FOUND", reason: "accountNotFound" });
  });

  test("removing an account takes its members with it", () => {
    const { store, ada, bora, accountOf } = setup();
    const account = accountOf(ada.id);
    store.members.save({ accountId: account.id, contactId: bora.id });
    store.accounts.remove(account.id, account.version);
    expect(store.accounts.get(account.id)).toBeNull();
    expect(store.members.ofContact(bora.id)).toEqual([]);
  });
});

describe("members", () => {
  test("adds, changes, lists and removes a member; refuses the owner, a twin, bad roles and days", () => {
    const { store, ada, bora, accountOf } = setup();
    const cem = store.contacts.save({ kind: "customer", name: "Cem" });
    const account = accountOf(ada.id);
    const member = store.members.save({
      accountId: account.id,
      contactId: bora.id,
      startsOn: "2026-01-01",
    });
    expect(member).toMatchObject({
      role: "family",
      startsOn: "2026-01-01",
      endsOn: null,
    });
    expect(store.members.ofContact(bora.id).map((m) => m.id)).toEqual([
      member.id,
    ]);
    const changed = store.members.save({
      id: member.id,
      version: member.version,
      accountId: account.id,
      contactId: bora.id,
      role: "guarantor",
    });
    expect(changed).toMatchObject({
      role: "guarantor",
      startsOn: "2026-01-01",
    });
    expect(
      refusal(() =>
        store.members.save({
          accountId: account.id,
          contactId: ada.id,
          role: "Bad Role",
          startsOn: "2026-13-01",
          endsOn: "2026-02-30",
        })
      )
    ).toMatchObject({
      code: "INVALID",
      fields: ["contactId", "role", "startsOn", "endsOn"],
    });
    expect(
      refusal(() =>
        store.members.save({
          accountId: account.id,
          contactId: cem.id,
          startsOn: "2026-05-01",
          endsOn: "2026-04-01",
        })
      ).fields
    ).toEqual(["endsOn"]);
    expect(
      refusal(() =>
        store.members.save({ accountId: account.id, contactId: bora.id })
      ).fields
    ).toEqual(["contactId"]);
    expect(
      refusal(() =>
        store.members.save({
          id: sourceId(3),
          version: 1,
          accountId: account.id,
          contactId: cem.id,
        })
      )
    ).toMatchObject({ code: "NOT_FOUND", reason: "memberNotFound" });
    store.members.remove(changed.id, changed.version);
    expect(store.members.list(account.id)).toEqual([]);
    expect(
      refusal(() => store.members.remove(changed.id, changed.version))
    ).toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("regressions", () => {
  test("a list sorted by balance or creation counts its rows past the last page", () => {
    const { store } = setup();
    for (const sort of ["balance", "createdAt", "name"] as const)
      expect(store.contacts.list({ sort, offset: 10 })).toEqual({
        rows: [],
        total: 2,
      });
    expect(store.contacts.list({ query: "zzz", offset: 10 })).toEqual({
      rows: [],
      total: 0,
    });
  });

  test("a change of the tags alone moves the card's version", () => {
    const { store, ada } = setup();
    const vip = store.tags.save({ name: "VIP" });
    const tagged = store.contacts.save({
      id: ada.id,
      version: ada.version,
      kind: "customer",
      tagIds: [vip.id],
    });
    expect(tagged.version).toBe(ada.version + 1);
    expect(tagged.tagIds).toEqual([vip.id]);
    // The same tags again change nothing.
    expect(
      store.contacts.save({
        id: ada.id,
        version: tagged.version,
        kind: "customer",
        tagIds: [vip.id],
      }).version
    ).toBe(tagged.version);
    const untagged = store.contacts.save({
      id: ada.id,
      version: tagged.version,
      kind: "customer",
      tagIds: [],
    });
    expect(untagged.version).toBe(tagged.version + 1);
    // A screen still holding the old version is refused.
    expect(() =>
      store.contacts.save({
        id: ada.id,
        version: tagged.version,
        kind: "customer",
        tagIds: [vip.id],
      })
    ).toThrow(expect.objectContaining({ code: "VERSION_CONFLICT" }));
  });
});
