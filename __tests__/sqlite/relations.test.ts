import { describe, expect, test } from "vitest";

import type { AddressId, ContactId, LinkId } from "../../lib/index";
import { isPartyError } from "../../lib/index";
import { openStore } from "../support/db";

const refusal = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    if (isPartyError(error))
      return { code: error.code, fields: error.fields.map((f) => f.field) };
    throw error;
  }
  throw new Error("expected a refusal");
};

const people = () => {
  const opened = openStore();
  const save = (name: string) =>
    opened.store.contacts.save({ kind: "customer", name, entity: "person" });
  return {
    ...opened,
    ayse: save("Ayşe Yılmaz"),
    ali: save("Ali Yılmaz"),
    ece: save("Ece Yılmaz"),
  };
};

describe("bonds between contacts (data contract §7.1)", () => {
  test("a guardian, a sibling and an employer, each side listed with the other's name", () => {
    const { store, ayse, ali, ece } = people();
    const firm = store.contacts.save({ kind: "customer", name: "Ada Gıda" });
    const guardian = store.links.save({
      contactId: ali.id,
      relatedId: ayse.id,
      kind: "guardian",
      notify: true,
      startsOn: "2026-09-01",
    });
    expect(guardian).toMatchObject({
      contactId: ali.id,
      relatedId: ayse.id,
      kind: "guardian",
      notify: true,
      startsOn: "2026-09-01",
      endsOn: null,
      note: "",
      version: 1,
    });
    store.links.save({
      contactId: ece.id,
      relatedId: ayse.id,
      kind: "guardian",
    });
    store.links.save({ contactId: ali.id, relatedId: ece.id, kind: "sibling" });
    store.links.save({
      contactId: ali.id,
      relatedId: firm.id,
      kind: "employer",
      note: " Yarı zamanlı ",
    });
    store.links.save({ contactId: ali.id, relatedId: firm.id, kind: "koc" });
    expect(
      store.links.list(ali.id).map((link) => [link.kind, link.otherName])
    ).toEqual([
      ["guardian", "Ayşe Yılmaz"],
      ["sibling", "Ece Yılmaz"],
      ["employer", "Ada Gıda"],
      ["koc", "Ada Gıda"],
    ]);
    expect(store.links.list(ali.id)[2]).toMatchObject({
      note: "Yarı zamanlı",
      otherCode: firm.code,
    });
    expect(
      store.links.relatedTo(ayse.id).map((link) => link.otherName)
    ).toEqual(["Ali Yılmaz", "Ece Yılmaz"]);
    expect(store.links.get(guardian.id)).toEqual(guardian);
    expect(
      store.links.get("0193a3c4-7e21-7a3b-9c4d-000000000000" as LinkId)
    ).toBeNull();
    expect(store.contacts.detail(ali.id)?.links).toHaveLength(4);
  });

  test("a change keeps what it leaves out; the period narrows a list to a day", () => {
    const { store, ayse, ali } = people();
    const link = store.links.save({
      contactId: ali.id,
      relatedId: ayse.id,
      kind: "pickup",
      notify: true,
      startsOn: "2026-01-01",
      note: "Okul çıkışı",
    });
    const ended = store.links.save({
      id: link.id,
      version: link.version,
      contactId: ali.id,
      relatedId: ayse.id,
      endsOn: "2026-06-30",
    });
    expect(ended).toMatchObject({
      kind: "pickup",
      notify: true,
      startsOn: "2026-01-01",
      endsOn: "2026-06-30",
      note: "Okul çıkışı",
      version: 2,
    });
    expect(store.links.list(ali.id, { asOf: "2026-03-01" })).toHaveLength(1);
    expect(store.links.list(ali.id, { asOf: "2026-07-01" })).toEqual([]);
    expect(store.links.relatedTo(ayse.id, { asOf: "2025-12-31" })).toEqual([]);
    expect(store.links.list(ali.id)).toHaveLength(1);
  });

  test("refuses itself, a second bond of a kind, a bad kind and a period that ends first", () => {
    const { store, ayse, ali } = people();
    expect(
      refusal(() =>
        store.links.save({
          contactId: ali.id,
          relatedId: ali.id,
          kind: "sibling",
        })
      )
    ).toEqual({ code: "INVALID", fields: ["relatedId"] });
    store.links.save({
      contactId: ali.id,
      relatedId: ayse.id,
      kind: "guardian",
    });
    expect(
      refusal(() =>
        store.links.save({
          contactId: ali.id,
          relatedId: ayse.id,
          kind: "guardian",
        })
      )
    ).toEqual({ code: "INVALID", fields: ["relatedId"] });
    expect(
      refusal(() =>
        store.links.save({
          contactId: ali.id,
          relatedId: ayse.id,
          kind: "Veli",
          startsOn: "2026-02-30",
          endsOn: "yarın",
        })
      )
    ).toEqual({ code: "INVALID", fields: ["kind", "startsOn", "endsOn"] });
    expect(
      refusal(() =>
        store.links.save({
          contactId: ali.id,
          relatedId: ayse.id,
          startsOn: "2026-02-01",
          endsOn: "2026-01-31",
        })
      )
    ).toEqual({ code: "INVALID", fields: ["endsOn"] });
    expect(
      refusal(() =>
        store.links.save({
          contactId: ali.id,
          relatedId: "0193a3c4-7e21-7a3b-9c4d-000000000000" as ContactId,
        })
      )
    ).toEqual({ code: "NOT_FOUND", fields: [] });
    expect(
      refusal(() =>
        store.links.save({
          id: "0193a3c4-7e21-7a3b-9c4d-000000000000" as LinkId,
          version: 1,
          contactId: ali.id,
          relatedId: ayse.id,
        })
      )
    ).toEqual({ code: "NOT_FOUND", fields: [] });
    expect(() =>
      store.links.save({
        id: "x" as LinkId,
        contactId: ali.id,
        relatedId: ayse.id,
      })
    ).toThrow(TypeError);
  });

  test("a removed bond frees its kind; removing a card removes its bonds on both sides", () => {
    const { store, ayse, ali, ece } = people();
    const link = store.links.save({
      contactId: ali.id,
      relatedId: ayse.id,
      kind: "guardian",
    });
    store.links.remove(link.id, link.version);
    expect(store.links.list(ali.id)).toEqual([]);
    expect(refusal(() => store.links.remove(link.id, link.version))).toEqual({
      code: "NOT_FOUND",
      fields: [],
    });
    store.links.save({
      contactId: ali.id,
      relatedId: ayse.id,
      kind: "guardian",
    });
    store.links.save({ contactId: ece.id, relatedId: ali.id, kind: "sibling" });
    store.contacts.remove(ali.id, ali.version);
    expect(store.links.relatedTo(ayse.id)).toEqual([]);
    expect(store.links.list(ece.id)).toEqual([]);
  });
});

describe("parent accounts (servis X8)", () => {
  test("a chain's branches, their ancestors and the card's parent", () => {
    const { store } = openStore();
    const chain = store.contacts.save({ kind: "customer", name: "Zincir AŞ" });
    const region = store.contacts.save({
      kind: "customer",
      name: "Bölge Müdürlüğü",
      parentId: chain.id,
      parentKind: "chain",
    });
    const izmir = store.contacts.save({
      kind: "customer",
      name: "Şube İzmir",
      parentId: region.id,
    });
    const ankara = store.contacts.save({
      kind: "customer",
      name: "Şube Ankara",
      parentId: region.id,
      parentKind: "corporate",
    });
    expect(izmir).toMatchObject({ parentId: region.id, parentKind: "other" });
    expect(
      store.contacts.subAccounts(region.id).map((contact) => contact.name)
    ).toEqual(["Şube Ankara", "Şube İzmir"]);
    expect(
      store.contacts.ancestors(ankara.id).map((contact) => contact.name)
    ).toEqual(["Zincir AŞ", "Bölge Müdürlüğü"]);
    expect(store.contacts.ancestors(chain.id)).toEqual([]);
    expect(store.contacts.detail(izmir.id)?.parent).toEqual({
      id: region.id,
      code: region.code,
      name: "Bölge Müdürlüğü",
    });
    expect(store.contacts.detail(chain.id)?.parent).toBeNull();
  });

  test("refuses a missing parent and a cycle; a parent with branches stays", () => {
    const { store } = openStore();
    const chain = store.contacts.save({ kind: "customer", name: "Zincir" });
    const branch = store.contacts.save({
      kind: "customer",
      name: "Şube",
      parentId: chain.id,
    });
    expect(
      refusal(() =>
        store.contacts.save({
          kind: "customer",
          name: "Yeni",
          parentId: "0193a3c4-7e21-7a3b-9c4d-000000000000" as ContactId,
        })
      )
    ).toEqual({ code: "INVALID", fields: ["parentId"] });
    for (const parentId of [chain.id, branch.id])
      expect(
        refusal(() =>
          store.contacts.save({
            id: chain.id,
            version: chain.version,
            kind: "customer",
            parentId,
          })
        )
      ).toEqual({ code: "INVALID", fields: ["parentId"] });
    expect(
      refusal(() => store.contacts.remove(chain.id, chain.version))
    ).toEqual({ code: "BLOCKED", fields: [] });
    const moved = store.contacts.save({
      id: branch.id,
      version: branch.version,
      kind: "customer",
      parentId: null,
    });
    expect(moved).toMatchObject({ parentId: null, parentKind: null });
    store.contacts.remove(chain.id, chain.version);
    expect(store.contacts.get(chain.id)).toBeNull();
  });
});

describe("the location tree (servis X8)", () => {
  test("a building with its flats, listed depth first, as a tree too", () => {
    const { store } = openStore();
    const site = store.contacts.save({
      kind: "customer",
      name: "Güneş Sitesi",
    });
    const block = store.addresses.save({
      contactId: site.id,
      label: "B Blok",
      address: "Atatürk Cd. 10",
      neighborhood: " Bostanlı ",
      district: "Karşıyaka",
      city: "İzmir",
      region: "Kuzey",
      coordinates: "38.4561, 27.0985",
      accessNote: "Kapı kodu 1234",
    });
    expect(block).toMatchObject({
      parentId: null,
      neighborhood: "Bostanlı",
      region: "Kuzey",
      coordinates: "38.4561,27.0985",
      accessNote: "Kapı kodu 1234",
      country: "TR",
    });
    const office = store.addresses.save({
      contactId: site.id,
      label: "Yönetim",
      address: "Atatürk Cd. 12",
    });
    const flat = store.addresses.save({
      contactId: site.id,
      parentId: block.id,
      label: "Daire 12",
      address: "Atatürk Cd. 10/12",
    });
    expect(
      store.addresses.list(site.id).map((address) => address.label)
    ).toEqual(["B Blok", "Daire 12", "Yönetim"]);
    expect(
      store.addresses
        .tree(site.id)
        .map((node) => [
          node.row.label,
          node.children.map((child) => [child.row.label, child.depth]),
        ])
    ).toEqual([
      ["B Blok", [["Daire 12", 1]]],
      ["Yönetim", []],
    ]);
    expect(store.addresses.get(flat.id)).toMatchObject({
      id: flat.id,
      contactId: site.id,
      parentId: block.id,
      label: "Daire 12",
    });
    expect(
      store.addresses.get("0193a3c4-7e21-7a3b-9c4d-2f1e0b9a8c79")
    ).toBeNull();
    expect(store.contacts.detail(site.id)?.addresses.map((a) => a.id)).toEqual([
      block.id,
      flat.id,
      office.id,
    ]);
  });

  test("refuses a parent of another card, a cycle and bad coordinates; a location with flats stays", () => {
    const { store } = openStore();
    const site = store.contacts.save({ kind: "customer", name: "Site" });
    const other = store.contacts.save({ kind: "customer", name: "Başka" });
    const elsewhere = store.addresses.save({
      contactId: other.id,
      label: "Depo",
      address: "Tuzla",
    });
    const block = store.addresses.save({
      contactId: site.id,
      label: "A Blok",
      address: "Cd. 1",
    });
    const flat = store.addresses.save({
      contactId: site.id,
      parentId: block.id,
      label: "Daire 1",
      address: "Cd. 1/1",
    });
    expect(
      refusal(() =>
        store.addresses.save({
          contactId: site.id,
          parentId: elsewhere.id,
          label: "X",
          address: " ",
          coordinates: "kuzey",
        })
      )
    ).toEqual({
      code: "INVALID",
      fields: ["address", "coordinates", "parentId"],
    });
    expect(
      refusal(() =>
        store.addresses.save({
          contactId: site.id,
          parentId: "0193a3c4-7e21-7a3b-9c4d-000000000000" as AddressId,
          label: "X",
          address: "Y",
        })
      )
    ).toEqual({ code: "INVALID", fields: ["parentId"] });
    for (const parentId of [block.id, flat.id])
      expect(
        refusal(() =>
          store.addresses.save({
            id: block.id,
            version: block.version,
            contactId: site.id,
            parentId,
            label: "A Blok",
            address: "Cd. 1",
          })
        )
      ).toEqual({ code: "INVALID", fields: ["parentId"] });
    expect(
      refusal(() =>
        store.addresses.save({
          id: elsewhere.id,
          version: elsewhere.version,
          contactId: site.id,
          label: "Depo",
          address: "Tuzla",
        })
      )
    ).toEqual({ code: "NOT_FOUND", fields: [] });
    expect(
      refusal(() => store.addresses.remove(block.id, block.version))
    ).toEqual({ code: "BLOCKED", fields: [] });
    store.addresses.remove(flat.id, flat.version);
    store.addresses.remove(block.id, block.version);
    expect(store.addresses.get(block.id)).toBeNull();
    expect(store.addresses.list(site.id)).toEqual([]);
    expect(
      refusal(() => store.addresses.remove(block.id, block.version))
    ).toEqual({ code: "NOT_FOUND", fields: [] });
  });
});

describe("contact people over time (servis X8)", () => {
  test("keeps who held the role when, and lists those in it on a day", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const old = store.persons.save({
      contactId: ada.id,
      name: "Ayşe",
      startsOn: "2024-01-01",
      endsOn: "2026-06-30",
    });
    store.persons.save({
      contactId: ada.id,
      name: "Mehmet",
      startsOn: "2026-07-01",
    });
    expect(old).toMatchObject({ startsOn: "2024-01-01", endsOn: "2026-06-30" });
    expect(store.persons.list(ada.id).map((person) => person.name)).toEqual([
      "Ayşe",
      "Mehmet",
    ]);
    expect(
      store.persons.list(ada.id, { asOf: "2026-11-12" }).map((p) => p.name)
    ).toEqual(["Mehmet"]);
    expect(
      store.persons.list(ada.id, { asOf: "2025-01-01" }).map((p) => p.name)
    ).toEqual(["Ayşe"]);
  });

  test("refuses a day that does not exist and an end before the start", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    expect(
      refusal(() =>
        store.persons.save({
          contactId: ada.id,
          name: " ",
          email: "yok",
          startsOn: "2026-13-01",
        })
      )
    ).toEqual({ code: "INVALID", fields: ["name", "email", "startsOn"] });
    expect(
      refusal(() =>
        store.persons.save({
          contactId: ada.id,
          name: "Ayşe",
          startsOn: "2026-02-01",
          endsOn: "2026-01-01",
        })
      )
    ).toEqual({ code: "INVALID", fields: ["endsOn"] });
  });
});

describe("what a bond allows", () => {
  test("who may be told, may consent, pays and is reached first; unset is no", () => {
    const { store } = openStore();
    const card = (name: string) =>
      store.contacts.save({ kind: "customer", name }).id;
    const child = card("Deniz Kaya");
    const mother = card("Selin Kaya");
    const saved = store.links.save({
      contactId: child,
      relatedId: mother,
      kind: "guardian",
      canBeInformed: true,
      canConsent: true,
    });
    expect(saved).toMatchObject({
      canBeInformed: true,
      canConsent: true,
      isPayer: false,
      isPrimary: false,
    });
    const changed = store.links.save({
      id: saved.id,
      version: saved.version,
      contactId: child,
      relatedId: mother,
      kind: "guardian",
      canConsent: false,
      isPayer: true,
      isPrimary: true,
    });
    expect(changed).toMatchObject({
      canBeInformed: true,
      canConsent: false,
      isPayer: true,
      isPrimary: true,
    });
    expect(store.links.list(child)).toMatchObject([{ isPayer: true }]);
  });
});
