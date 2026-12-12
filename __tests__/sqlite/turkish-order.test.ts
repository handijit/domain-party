import { describe, expect, test } from "vitest";

import { k, openStore } from "../support/db";

// Data contract §8.3: lists are in Turkish alphabetical order (`tr.compareTurkish`). Folded
// keys merge Ç/C, Ğ/G, I/İ, Ö/O, Ş/S and Ü/U, and plain text puts "Ç" after "Z", so each
// sample below orders differently under either.
const NAMES = [
  "Şahin",
  "Su",
  "Ömer",
  "Ozan",
  "İnci",
  "Ilgın",
  "Çelik",
  "Cem",
  "Can",
];
const TURKISH = [
  "Can",
  "Cem",
  "Çelik",
  "Ilgın",
  "İnci",
  "Ozan",
  "Ömer",
  "Su",
  "Şahin",
];

const seeded = () => {
  const opened = openStore();
  const contacts = NAMES.map((name) =>
    opened.store.contacts.save({ kind: "customer", name })
  );
  return { ...opened, contacts };
};

describe("Turkish order (data contract §8.3)", () => {
  test("the contact list sorts names in Turkish, both ways, and pages that order", () => {
    const { store } = seeded();
    const names = (query = {}) =>
      store.contacts.list(query).rows.map((contact) => contact.name);
    expect(names()).toEqual(TURKISH);
    expect(names({ sort: "name", direction: "desc" })).toEqual(
      [...TURKISH].reverse()
    );
    expect(store.contacts.list({ limit: 3, offset: 3 })).toMatchObject({
      total: 9,
      rows: [{ name: "Ilgın" }, { name: "İnci" }, { name: "Ozan" }],
    });
    expect(names({ query: "ce" })).toEqual(["Cem", "Çelik"]);
    expect(store.contacts.list({ query: "zzz" })).toEqual({
      total: 0,
      rows: [],
    });
  });

  test("cities and codes sort in Turkish too, names breaking ties", () => {
    const { store } = openStore();
    const save = (name: string, city: string, code: string) =>
      store.contacts.save({ kind: "customer", name, city, code });
    save("Bora", "Zonguldak", "D1");
    save("Ada", "Çorum", "Ç1");
    save("Cem", "Cide", "C2");
    save("Efe", "Çorum", "Ş1");
    expect(
      store.contacts.list({ sort: "city" }).rows.map((c) => [c.city, c.name])
    ).toEqual([
      ["Cide", "Cem"],
      ["Çorum", "Ada"],
      ["Çorum", "Efe"],
      ["Zonguldak", "Bora"],
    ]);
    expect(
      store.contacts.list({ sort: "code" }).rows.map((c) => c.code)
    ).toEqual(["C2", "Ç1", "D1", "Ş1"]);
    expect(
      store.contacts
        .list({ sort: "city", direction: "desc" })
        .rows.map((c) => c.city)
    ).toEqual(["Zonguldak", "Çorum", "Çorum", "Cide"]);
  });

  test("the account list, the balance report and aging follow the contact's name", () => {
    const { store, contacts } = seeded();
    const accountOf = (index: number) =>
      store.accounts.forContact(contacts[index]?.id as never)[0] as unknown as {
        id: never;
      };
    expect(store.accounts.list().rows.map((a) => a.contactName)).toEqual(
      TURKISH
    );
    expect(
      store.accounts
        .list({ limit: 2, offset: 7 })
        .rows.map((a) => a.contactName)
    ).toEqual(["Su", "Şahin"]);
    for (let index = 0; index < contacts.length; index += 1)
      store.ledger.post({
        accountId: accountOf(index).id,
        date: "2026-10-01",
        kind: "invoice",
        side: "debit",
        amount: k(1_000 + index),
      });
    const nameOf = new Map(
      contacts.map((contact) => [contact.id as string, contact.name])
    );
    expect(
      store.ledger.balanceReport().map((row) => nameOf.get(row.contactId))
    ).toEqual(TURKISH);
    expect(
      store.ledger.aging().map((row) => nameOf.get(row.contactId))
    ).toEqual(TURKISH);
  });

  test("tags and groups list in Turkish, and a card's tags in that order", () => {
    const { store } = openStore();
    const tags = ["Şube", "Sabit", "Çek", "Cari"].map((name) =>
      store.tags.save({ name })
    );
    expect(store.tags.list().map((tag) => tag.name)).toEqual([
      "Cari",
      "Çek",
      "Sabit",
      "Şube",
    ]);
    for (const name of ["Ömür", "Ova", "İç", "Isparta"])
      store.groups.save({ name });
    expect(store.groups.list().map((group) => group.name)).toEqual([
      "Isparta",
      "İç",
      "Ova",
      "Ömür",
    ]);
    const card = store.contacts.save({
      kind: "customer",
      name: "Ada",
      tagIds: tags.map((tag) => tag.id),
    });
    const byId = new Map(tags.map((tag) => [tag.id as string, tag.name]));
    expect(card.tagIds.map((id) => byId.get(id))).toEqual([
      "Cari",
      "Çek",
      "Sabit",
      "Şube",
    ]);
  });

  test("lookups by a number and duplicate suggestions name contacts in Turkish order", () => {
    const { store } = openStore({ uniqueTaxNumber: false });
    const phone = "0532 123 45 67";
    for (const name of ["Çelik", "Cem", "Su"])
      store.contacts.save({
        kind: "customer",
        name,
        phone,
        taxNumber: "1000031676",
      });
    store.contacts.save({
      kind: "customer",
      name: "Can",
      phone,
      taxNumber: "1000031676",
      status: "passive",
    });
    expect(
      store.contacts.findByTaxNumber("1000031676").map((c) => c.name)
    ).toEqual(["Cem", "Çelik", "Su", "Can"]);
    expect(
      store.contacts.findByPhone(phone).map((match) => match.contact.name)
    ).toEqual(["Cem", "Çelik", "Su", "Can"]);
    expect(
      store.contacts
        .suggestDuplicates({ phone })
        .map((suggestion) => suggestion.contact.name)
    ).toEqual(["Can", "Cem", "Çelik", "Su"]);
  });

  test("people found by a number follow their contact's status and name", () => {
    const { store } = openStore();
    const phone = "0532 765 43 21";
    for (const name of ["Ömer", "Ozan"]) {
      const card = store.contacts.save({ kind: "customer", name });
      store.persons.save({
        contactId: card.id,
        name: `${name} yetkili`,
        phone,
      });
    }
    expect(
      store.contacts.findByPhone(phone).map((match) => match.person?.name)
    ).toEqual(["Ozan yetkili", "Ömer yetkili"]);
  });
});
