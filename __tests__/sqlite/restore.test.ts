import { describe, expect, test } from "vitest";

import { isPartyError, validateContact } from "../../lib/index";
import { openStore } from "../support/db";

/** The code, fields and reason of a refusal (a data refusal: its code only). */
const refusal = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    if (isPartyError(error))
      return {
        code: error.code,
        fields: error.fields.map((f) => f.field),
        reason: error.details.reason,
      };
    return { code: (error as { code: string }).code };
  }
  throw new Error("expected a refusal");
};

describe("contacts.restore (regression: a removed card came back only by the undo)", () => {
  test("brings back the card with the accounts, members and bonds its removal took", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const bob = store.contacts.save({ kind: "customer", name: "Bob" });
    const cem = store.contacts.save({ kind: "customer", name: "Cem" });
    const [account] = store.accounts.forContact(ada.id);
    const usd = store.accounts.save({ contactId: ada.id, currency: "USD" });
    const [bobAccount] = store.accounts.forContact(bob.id);
    const member = store.members.save({
      accountId: account!.id,
      contactId: bob.id,
    });
    const onBob = store.members.save({
      accountId: bobAccount!.id,
      contactId: ada.id,
    });
    const guardian = store.links.save({
      contactId: ada.id,
      relatedId: bob.id,
      kind: "guardian",
    });
    const employer = store.links.save({
      contactId: cem.id,
      relatedId: ada.id,
      kind: "employer",
    });
    // Removed before the card: stays removed.
    store.accounts.remove(usd.id, usd.version);

    store.contacts.remove(ada.id, ada.version);
    expect(store.accounts.get(account!.id)).toBeNull();
    expect(store.links.get(guardian.id)).toBeNull();

    const back = store.contacts.restore(ada.id, ada.version + 1);
    expect(back).toMatchObject({ id: ada.id, name: "Ada", version: 3 });
    expect(store.contacts.get(ada.id)).toEqual(back);
    expect(store.accounts.forContact(ada.id).map((a) => a.id)).toEqual([
      account!.id,
    ]);
    expect(store.accounts.get(usd.id)).toBeNull();
    expect(store.members.list(account!.id).map((m) => m.id)).toEqual([
      member.id,
    ]);
    expect(store.members.list(bobAccount!.id).map((m) => m.id)).toEqual([
      onBob.id,
    ]);
    expect(store.links.get(guardian.id)).not.toBeNull();
    expect(store.links.get(employer.id)).not.toBeNull();

    // Removed and brought back again: the same rule holds the second time.
    store.contacts.remove(ada.id, back.version);
    expect(store.contacts.restore(ada.id, back.version + 1).version).toBe(5);
    expect(store.accounts.forContact(ada.id)).toHaveLength(1);
  });

  test("leaves out what has no live other side, and a bond repeated meanwhile", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const bob = store.contacts.save({ kind: "customer", name: "Bob" });
    const cem = store.contacts.save({ kind: "customer", name: "Cem" });
    const [account] = store.accounts.forContact(ada.id);
    const [cemAccount] = store.accounts.forContact(cem.id);
    store.members.save({ accountId: account!.id, contactId: bob.id });
    store.members.save({ accountId: cemAccount!.id, contactId: ada.id });
    const toBob = store.links.save({
      contactId: ada.id,
      relatedId: bob.id,
      kind: "sibling",
    });
    const toCem = store.links.save({
      contactId: ada.id,
      relatedId: cem.id,
      kind: "household",
    });
    store.contacts.remove(ada.id, ada.version);
    store.contacts.remove(bob.id, bob.version);
    store.contacts.remove(cem.id, cem.version);
    store.contacts.restore(cem.id, cem.version + 1);

    store.contacts.restore(ada.id, ada.version + 1);
    expect(store.accounts.forContact(ada.id)).toHaveLength(1);
    // Bob is gone: neither his membership nor his bond comes back.
    expect(store.members.list(account!.id)).toEqual([]);
    expect(store.links.get(toBob.id)).toBeNull();
    // Ada's membership on Cem's account went with Ada and comes back with her.
    expect(store.members.list(cemAccount!.id)).toHaveLength(1);
    expect(store.links.get(toCem.id)).not.toBeNull();
  });

  test("a bond of the same kind that came while the card was away is not doubled", () => {
    const { store, db } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const bob = store.contacts.save({ kind: "customer", name: "Bob" });
    const old = store.links.save({
      contactId: bob.id,
      relatedId: ada.id,
      kind: "sibling",
    });
    store.contacts.remove(ada.id, ada.version);
    // The same bond, live, as a sync from another computer could bring it.
    const twin = "0193a3c4-7e21-7a3b-9c4d-000000000777";
    db.prepare(
      `INSERT INTO party_contact_link (id, version, created_at, updated_at, contact_id, related_id, kind)
       VALUES (?, 1, '2026-11-12T08:00:00.000Z', '2026-11-12T08:00:00.000Z', ?, ?, 'sibling')`
    ).run(twin, bob.id, ada.id);
    store.contacts.restore(ada.id, ada.version + 1);
    expect(store.links.get(old.id)).toBeNull();
    expect(store.links.relatedTo(ada.id).map((l) => l.id)).toEqual([twin]);
  });

  test("data's rules: a live card, a stale version, an unknown id", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    expect(refusal(() => store.contacts.restore(ada.id, ada.version))).toEqual({
      code: "NOT_DELETED",
    });
    store.contacts.remove(ada.id, ada.version);
    expect(refusal(() => store.contacts.restore(ada.id, ada.version))).toEqual({
      code: "VERSION_CONFLICT",
    });
    expect(
      refusal(() =>
        store.contacts.restore(
          "0193a3c4-7e21-7a3b-9c4d-000000000999" as never,
          1
        )
      )
    ).toEqual({ code: "NOT_FOUND", fields: [], reason: "contactNotFound" });
    // A refusal changes nothing.
    expect(store.contacts.get(ada.id)).toBeNull();
  });

  test("refused like a save when its unique fields, group or parent are taken or gone", () => {
    const { store } = openStore();
    const group = store.groups.save({ name: "Bayi" });
    const chain = store.contacts.save({ kind: "customer", name: "Zincir" });
    const ada = store.contacts.save({
      kind: "customer",
      name: "Ada",
      taxNumber: "1000031676",
      groupId: group.id,
      parentId: chain.id,
    });
    store.contacts.remove(ada.id, ada.version);
    store.contacts.remove(chain.id, chain.version);
    store.groups.remove(group.id, group.version);
    const twin = store.contacts.save({
      kind: "customer",
      name: "Ada 2",
      code: ada.code,
      taxNumber: "1000031676",
      openAccount: false,
    });
    expect(
      refusal(() => store.contacts.restore(ada.id, ada.version + 1))
    ).toEqual({
      code: "INVALID",
      fields: ["code", "taxNumber", "groupId", "parentId"],
      reason: "invalid",
    });
    expect(store.contacts.get(ada.id)).toBeNull();
    store.contacts.remove(twin.id, twin.version);
    // An account that took the code of the card's account meanwhile.
    const other = store.contacts.save({ kind: "customer", name: "Ece" });
    const [taken] = store.accounts.forContact(other.id);
    store.accounts.save({
      id: taken!.id,
      version: taken!.version,
      contactId: other.id,
      code: ada.code,
    });
    expect(
      refusal(() => store.contacts.restore(ada.id, ada.version + 1))
    ).toMatchObject({
      code: "INVALID",
      fields: ["groupId", "parentId", "code"],
    });
  });

  test("a duplicate merged into another card stays merged", () => {
    const { store } = openStore();
    const keep = store.contacts.save({ kind: "customer", name: "Ada" });
    const dup = store.contacts.save({ kind: "customer", name: "Ada." });
    store.contacts.merge({
      keepId: keep.id,
      mergeId: dup.id,
      mergeVersion: dup.version,
    });
    const removed = store.contacts.detail(dup.id);
    expect(removed).toBeNull();
    expect(
      refusal(() => store.contacts.restore(dup.id, dup.version + 1))
    ).toEqual({ code: "WRONG_STATUS", fields: [], reason: "contactMerged" });
  });
});

describe("persons.restore and addresses.restore", () => {
  test("bring back a removed person and location on a live card", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const block = store.addresses.save({
      contactId: ada.id,
      label: "A Blok",
      address: "Cad. 1",
    });
    const flat = store.addresses.save({
      contactId: ada.id,
      parentId: block.id,
      label: "Daire 3",
      address: "Cad. 1/3",
    });
    const ayse = store.persons.save({
      contactId: ada.id,
      name: "Ayşe",
      locationId: flat.id,
    });
    store.persons.remove(ayse.id, ayse.version);
    store.addresses.remove(flat.id, flat.version);
    store.addresses.remove(block.id, block.version);

    // The parent first: a flat under a removed building is refused.
    expect(
      refusal(() => store.addresses.restore(flat.id, flat.version + 1))
    ).toEqual({ code: "INVALID", fields: ["parentId"], reason: "invalid" });
    expect(
      refusal(() => store.persons.restore(ayse.id, ayse.version + 1))
    ).toEqual({ code: "INVALID", fields: ["locationId"], reason: "invalid" });
    expect(store.addresses.restore(block.id, block.version + 1)).toMatchObject({
      id: block.id,
      version: 3,
    });
    expect(store.addresses.restore(flat.id, flat.version + 1)).toMatchObject({
      id: flat.id,
      parentId: block.id,
    });
    expect(store.persons.restore(ayse.id, ayse.version + 1)).toMatchObject({
      id: ayse.id,
      locationId: flat.id,
      version: 3,
    });
    expect(store.addresses.list(ada.id).map((a) => a.id)).toEqual([
      block.id,
      flat.id,
    ]);
    expect(store.persons.list(ada.id).map((p) => p.id)).toEqual([ayse.id]);
    // A person without a location.
    const ali = store.persons.save({ contactId: ada.id, name: "Ali" });
    store.persons.remove(ali.id, ali.version);
    expect(store.persons.restore(ali.id, ali.version + 1).locationId).toBe(
      null
    );
  });

  test("data's rules, an unknown id and a removed card", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const depot = store.addresses.save({
      contactId: ada.id,
      label: "Depo",
      address: "Cad. 2",
    });
    const ayse = store.persons.save({ contactId: ada.id, name: "Ayşe" });
    expect(
      refusal(() => store.addresses.restore(depot.id, depot.version))
    ).toEqual({ code: "NOT_DELETED" });
    expect(refusal(() => store.persons.restore(ayse.id, ayse.version))).toEqual(
      { code: "NOT_DELETED" }
    );
    store.addresses.remove(depot.id, depot.version);
    store.persons.remove(ayse.id, ayse.version);
    expect(
      refusal(() => store.addresses.restore(depot.id, depot.version))
    ).toEqual({ code: "VERSION_CONFLICT" });
    expect(refusal(() => store.persons.restore(ayse.id, ayse.version))).toEqual(
      { code: "VERSION_CONFLICT" }
    );
    const unknown = "0193a3c4-7e21-7a3b-9c4d-000000000999" as never;
    expect(refusal(() => store.addresses.restore(unknown, 1))).toMatchObject({
      code: "NOT_FOUND",
      reason: "addressNotFound",
    });
    expect(refusal(() => store.persons.restore(unknown, 1))).toMatchObject({
      code: "NOT_FOUND",
      reason: "personNotFound",
    });
    store.contacts.remove(ada.id, ada.version);
    expect(
      refusal(() => store.addresses.restore(depot.id, depot.version + 1))
    ).toMatchObject({ code: "NOT_FOUND", reason: "contactNotFound" });
    expect(
      refusal(() => store.persons.restore(ayse.id, ayse.version + 1))
    ).toMatchObject({ code: "NOT_FOUND", reason: "contactNotFound" });
    expect(store.addresses.get(depot.id)).toBeNull();
  });
});

describe("the card's preferred channel and source (servis 4.2, Hesap)", () => {
  test("saved, kept when left out, searched by nothing new, checked", () => {
    const { store } = openStore();
    const ada = store.contacts.save({
      kind: "customer",
      name: "Ada",
      preferredChannel: "whatsapp",
      source: "  Tavsiye ",
    });
    expect(ada).toMatchObject({
      preferredChannel: "whatsapp",
      source: "Tavsiye",
    });
    const renamed = store.contacts.save({
      id: ada.id,
      version: ada.version,
      kind: "customer",
      name: "Ada Ltd.",
    });
    expect(renamed).toMatchObject({
      preferredChannel: "whatsapp",
      source: "Tavsiye",
    });
    const plain = store.contacts.save({ kind: "customer", name: "Bob" });
    expect(plain).toMatchObject({ preferredChannel: "", source: "" });
    expect(
      refusal(() =>
        store.contacts.save({
          kind: "customer",
          name: "Cem",
          preferredChannel: "fax" as never,
          source: "x".repeat(101),
        })
      )
    ).toEqual({
      code: "INVALID",
      fields: ["preferredChannel", "source"],
      reason: "invalid",
    });
    expect(
      validateContact({ kind: "customer", name: "Cem" }).contact
    ).toMatchObject({ preferredChannel: "", source: "" });
  });
});
