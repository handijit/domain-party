import { sortKeyTr } from "@handijitcom/tr";
import { describe, expect, test } from "vitest";

import type { Contact } from "../../lib/index";
import { isPartyError } from "../../lib/index";
import { k, openStore, sourceId } from "../support/db";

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

const dataCode = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    return (error as { code: string }).code;
  }
  throw new Error("expected a refusal");
};

describe("contacts", () => {
  test("a new card gets the next code, its E.164 phone, search text and a TRY account", () => {
    const { store, db } = openStore();
    expect(store.contacts.peekCode()).toBe("C00001");
    const ada = store.contacts.save({
      kind: "customer",
      name: " Ada Gıda Ltd. Şti. ",
      taxNumber: "1000031676",
      phone: "0532 123 45 67",
      city: "İstanbul",
      discountRate: 1250 as never,
    });
    expect(ada).toMatchObject({
      code: "C00001",
      name: "Ada Gıda Ltd. Şti.",
      phoneE164: "+905321234567",
      currency: "TRY",
      version: 1,
      discountRate: 1250,
      eInvoiceCheckedAt: null,
      tagIds: [],
    });
    expect(ada.createdAt).toMatch(/^2026-11-12T07:00:00\.00\dZ$/);
    expect(store.contacts.peekCode()).toBe("C00002");
    const row = db
      .prepare(
        "SELECT search, name_sort, code_sort, city_sort, code_key FROM party_contact"
      )
      .get() as Record<string, string>;
    expect(row).toEqual({
      search:
        "ada gida ltd sti c00001 1000031676 0532 123 45 67 905321234567 istanbul",
      name_sort: sortKeyTr("Ada Gıda Ltd. Şti."),
      code_sort: sortKeyTr("C00001"),
      city_sort: sortKeyTr("İstanbul"),
      code_key: "C00001",
    });
    expect(store.accounts.forContact(ada.id)).toMatchObject([
      { code: "C00001", name: "Ada Gıda Ltd. Şti.", currency: "TRY" },
    ]);
  });

  test("a foreign number has no E.164 form; openAccount false opens none; codes skip a taken one", () => {
    const { store } = openStore({ codes: { prefix: "M", width: 3 } });
    store.contacts.save({ kind: "customer", name: "Elle", code: "m002" });
    const bob = store.contacts.save({
      kind: "supplier",
      name: "Bob",
      phone: "+44 20 7946 0958",
      openAccount: false,
    });
    expect(bob.phoneE164).toBe("");
    expect(store.accounts.forContact(bob.id)).toEqual([]);
    const next = store.contacts.save({ kind: "customer", name: "Cem" });
    expect([bob.code, next.code]).toEqual(["M001", "M003"]);
  });

  test("a change needs the version and keeps the code; a stale one is refused", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    expect(() => store.contacts.save({ id: ada.id, kind: "customer" })).toThrow(
      /version/
    );
    const changed = store.contacts.save({
      id: ada.id,
      version: ada.version,
      kind: "both",
      city: "Ankara",
    });
    expect(changed).toMatchObject({
      code: ada.code,
      name: "Ada",
      kind: "both",
      city: "Ankara",
      version: 2,
    });
    expect(
      dataCode(() =>
        store.contacts.save({ id: ada.id, version: 1, kind: "customer" })
      )
    ).toBe("VERSION_CONFLICT");
    // A change opens no second account.
    expect(store.accounts.forContact(ada.id)).toHaveLength(1);
  });

  test("refuses a taken code, a taken tax number, a missing group or tag, folded", () => {
    const { store } = openStore();
    store.contacts.save({
      kind: "customer",
      name: "Işık",
      code: "IŞIK",
      taxNumber: "1000031676",
    });
    expect(
      refusal(() =>
        store.contacts.save({
          kind: "customer",
          name: "Başka",
          code: "ışık",
          taxNumber: "1000031676",
          groupId: sourceId(1),
          tagIds: [sourceId(2)],
        })
      )
    ).toEqual({
      code: "INVALID",
      fields: ["code", "taxNumber", "groupId", "tagIds"],
    });
    expect(
      refusal(() => store.contacts.save({ kind: "customer", name: "" }))
    ).toEqual({ code: "INVALID", fields: ["name"] });
    // The unknown buyer's TCKN and a second number with uniqueness off are allowed.
    store.contacts.save({
      kind: "customer",
      name: "A",
      taxNumber: "11111111111",
    });
    store.contacts.save({
      kind: "customer",
      name: "B",
      taxNumber: "11111111111",
    });
    const relaxed = openStore({ uniqueTaxNumber: false }).store;
    relaxed.contacts.save({
      kind: "customer",
      name: "A",
      taxNumber: "1000031676",
    });
    relaxed.contacts.save({
      kind: "customer",
      name: "B",
      taxNumber: "1000031676",
    });
  });

  test("tags and a group on a card; replacing the tags", () => {
    const { store } = openStore();
    const vip = store.tags.save({ name: "VIP", tone: "info" });
    const late = store.tags.save({ name: "Geç öder" });
    const group = store.groups.save({ name: "Bayi" });
    const ada = store.contacts.save({
      kind: "customer",
      name: "Ada",
      groupId: group.id,
      tagIds: [vip.id, late.id, vip.id],
    });
    expect(ada.groupId).toBe(group.id);
    expect(ada.tagIds).toEqual([late.id, vip.id]);
    const again = store.contacts.save({
      id: ada.id,
      version: ada.version,
      kind: "customer",
      tagIds: [vip.id],
    });
    expect(again.tagIds).toEqual([vip.id]);
    expect(store.contacts.list({ tagId: vip.id }).total).toBe(1);
    expect(store.contacts.list({ tagId: late.id }).total).toBe(0);
    expect(store.contacts.list({ groupId: group.id }).total).toBe(1);
  });

  test("the list searches folded words, filters and sorts", () => {
    const { store } = openStore();
    const ada = store.contacts.save({
      kind: "customer",
      name: "Şişe Cam",
      city: "İzmir",
    });
    store.contacts.save({ kind: "supplier", name: "Bora", city: "Ankara" });
    store.contacts.save({ kind: "both", name: "Ceren", city: "Bursa" });
    store.contacts.save({ kind: "employee", name: "Deniz", status: "passive" });
    const account = store.accounts.forContact(ada.id)[0] as { id: string };
    store.ledger.post({
      accountId: account.id,
      date: "2026-11-01",
      kind: "invoice",
      side: "debit",
      amount: k(5_000),
    });
    expect(
      store.contacts.list({ query: "SISE izm" }).rows.map((c) => c.name)
    ).toEqual(["Şişe Cam"]);
    expect(store.contacts.list().rows.map((c) => c.name)).toEqual([
      "Bora",
      "Ceren",
      "Şişe Cam",
    ]);
    expect(store.contacts.list({ kind: "customer" }).total).toBe(2);
    expect(store.contacts.list({ kind: "supplier" }).total).toBe(2);
    expect(store.contacts.list({ kind: "employee", status: "all" }).total).toBe(
      1
    );
    expect(store.contacts.list({ status: "passive" }).rows[0]?.name).toBe(
      "Deniz"
    );
    expect(
      store.contacts.list({ sort: "balance", direction: "desc" }).rows[0]
    ).toMatchObject({ name: "Şişe Cam", balanceBase: 5_000 });
    expect(store.contacts.list({ sort: "city" }).rows[0]?.city).toBe("Ankara");
    expect(store.contacts.list({ sort: "code", limit: 1 }).rows).toHaveLength(
      1
    );
    expect(store.contacts.list({ sort: "createdAt", offset: 2 }).total).toBe(3);
    expect(store.contacts.list({ query: "yok" })).toEqual({
      rows: [],
      total: 0,
    });
  });

  test("detail brings the people, addresses and accounts", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    store.persons.save({ contactId: ada.id, name: "Ayşe" });
    store.addresses.save({
      contactId: ada.id,
      label: "Depo",
      address: "Tuzla",
    });
    expect(store.contacts.detail(ada.id)).toMatchObject({
      persons: [{ name: "Ayşe" }],
      addresses: [{ label: "Depo" }],
      accounts: [{ currency: "TRY" }],
    });
    expect(store.contacts.detail(sourceId(1))).toBeNull();
    expect(store.contacts.get(sourceId(1))).toBeNull();
  });

  test("remove soft-deletes a card, its accounts and its memberships, unless in use", () => {
    let blockedId: string | null = null;
    const { store } = openStore({
      isContactInUse: (id) =>
        id === blockedId ? "Belgede kullanılıyor." : null,
    });
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const bob = store.contacts.save({ kind: "customer", name: "Bob" });
    const blocked = store.contacts.save({ kind: "customer", name: "Cem" });
    blockedId = blocked.id;
    const account = store.accounts.forContact(ada.id)[0] as { id: string };
    store.members.save({ accountId: account.id, contactId: bob.id });
    store.contacts.remove(bob.id, bob.version);
    expect(store.members.list(account.id)).toEqual([]);
    store.contacts.remove(ada.id, ada.version);
    expect(store.contacts.get(ada.id)).toBeNull();
    expect(store.accounts.get(account.id)).toBeNull();
    // Its code can be used again.
    expect(
      store.contacts.save({ kind: "customer", name: "X", code: ada.code }).code
    ).toBe(ada.code);
    expect(
      refusal(() => store.contacts.remove(blocked.id, blocked.version))
    ).toEqual({
      code: "BLOCKED",
      fields: [],
    });
    expect(refusal(() => store.contacts.remove(ada.id, 2))).toEqual({
      code: "NOT_FOUND",
      fields: [],
    });
  });

  test("finding by tax number, by phone (caller recognition) and duplicates", () => {
    const { store } = openStore();
    const ada = store.contacts.save({
      kind: "customer",
      name: "Ada Ltd.",
      taxNumber: "1000031676",
      phone: "0532 123 45 67",
      email: "Muhasebe@Ada.com.tr",
    });
    const bora = store.contacts.save({ kind: "supplier", name: "Bora" });
    const person = store.persons.save({
      contactId: bora.id,
      name: "Ayşe",
      phone: "+90 (532) 123 45 67",
    });
    expect(
      store.contacts.findByTaxNumber(" 1000 031676 ").map((c) => c.id)
    ).toEqual([ada.id]);
    expect(store.contacts.findByTaxNumber(" ")).toEqual([]);
    const matches = store.contacts.findByPhone("05321234567");
    expect(matches.map((m) => [m.contact.id, m.person?.id ?? null])).toEqual([
      [ada.id, null],
      [bora.id, person.id],
    ]);
    expect(store.contacts.findByPhone("12")).toEqual([]);
    const owner = (name?: string, exceptId?: typeof ada.id) => {
      const found = store.contacts.phoneOwner("0532 123 45 67", {
        ...(name === undefined ? {} : { name }),
        ...(exceptId === undefined ? {} : { exceptId }),
      });
      return found && [found.contact.id, found.sameName];
    };
    // Another name, or none, is to be asked; the card's own name, or its person's, is not.
    expect(owner("Ayşe Yılmaz")).toEqual([ada.id, false]);
    expect(owner()).toEqual([ada.id, false]);
    expect(owner(ada.name.toUpperCase())).toEqual([ada.id, true]);
    expect(owner(person.name)).toEqual([bora.id, true]);
    expect(owner(bora.name, ada.id)).toEqual([bora.id, true]);
    expect(store.contacts.phoneOwner("0532 999 99 99")).toBeNull();
    const suggestions = store.contacts.suggestDuplicates({
      name: "ADA LTD.",
      taxNumber: "1000031676",
      phone: "0532 123 45 67",
      email: "muhasebe@ada.com.tr",
    });
    expect(suggestions.map((s) => [s.contact.name, s.reasons])).toEqual([
      ["Ada Ltd.", ["taxNumber", "phone", "email", "name"]],
      ["Bora", ["phone"]],
    ]);
    expect(
      store.contacts.suggestDuplicates({ name: "Ada Ltd.", excludeId: ada.id })
    ).toEqual([]);
    expect(
      store.contacts.suggestDuplicates({ taxNumber: "11111111111" })
    ).toEqual([]);
    expect(store.contacts.suggestDuplicates({})).toEqual([]);
  });

  test("findOrCreate names a card by code, tax number or title, else makes one", () => {
    const { store } = openStore();
    const ada = store.contacts.save({
      kind: "customer",
      name: "Ada Ltd.",
      taxNumber: "1000031676",
    });
    expect(
      store.contacts.findOrCreate({ kind: "customer", code: "c00001" })
    ).toMatchObject({
      created: false,
      contact: { id: ada.id },
    });
    expect(
      store.contacts.findOrCreate({ kind: "customer", taxNumber: "1000031676" })
        .contact.id
    ).toBe(ada.id);
    expect(
      store.contacts.findOrCreate({ kind: "customer", name: "ADA LTD." })
        .contact.id
    ).toBe(ada.id);
    const made = store.contacts.findOrCreate({
      kind: "customer",
      name: "Yeni",
      taxNumber: "11111111111",
    });
    expect(made.created).toBe(true);
    expect(made.contact.name).toBe("Yeni");
  });

  test("records a taxpayer lookup", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const looked = store.contacts.setEInvoiceStatus(ada.id, {
      status: "einvoice",
      alias: "urn:mail:defaultpk@ada.com.tr",
      despatchAlias: "urn:mail:irsaliye@ada.com.tr",
    });
    expect(looked).toMatchObject({
      eInvoiceStatus: "einvoice",
      eInvoiceAlias: "urn:mail:defaultpk@ada.com.tr",
      despatchAlias: "urn:mail:irsaliye@ada.com.tr",
      version: 2,
    });
    expect(looked.eInvoiceCheckedAt).toMatch(/Z$/);
    expect(
      store.contacts.setEInvoiceStatus(ada.id, { status: "earchive" })
    ).toMatchObject({
      eInvoiceStatus: "earchive",
      eInvoiceAlias: "urn:mail:defaultpk@ada.com.tr",
    });
    expect(
      refusal(() =>
        store.contacts.setEInvoiceStatus(ada.id, {
          status: "einvoice",
          alias: "x",
          despatchAlias: "y",
        })
      )
    ).toEqual({ code: "INVALID", fields: ["eInvoiceAlias", "despatchAlias"] });
    expect(
      store.contacts.setEInvoiceStatus(ada.id, { status: "unknown", alias: "" })
        .eInvoiceAlias
    ).toBe("");
  });
});

describe("people and addresses", () => {
  test("save, change with the version, list and soft-delete a person", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const ayse = store.persons.save({
      contactId: ada.id,
      name: " Ayşe ",
      title: "Muhasebe",
      phone: "0216 000 00 00",
      email: "ayse@ada.com.tr",
      preferredChannel: "whatsapp",
      isReconciliation: true,
      isInvoice: true,
      notes: "sabah",
    });
    expect(ayse).toMatchObject({
      name: "Ayşe",
      phoneE164: "+902160000000",
      preferredChannel: "whatsapp",
      isReconciliation: true,
      isInvoice: true,
    });
    const changed = store.persons.save({
      id: ayse.id,
      version: ayse.version,
      contactId: ada.id,
      name: "Ayşe K.",
    });
    expect(changed).toMatchObject({
      name: "Ayşe K.",
      isInvoice: false,
      version: 2,
    });
    expect(store.persons.list(ada.id)).toHaveLength(1);
    expect(() =>
      store.persons.save({ id: ayse.id, contactId: ada.id, name: "x" })
    ).toThrow(/version/);
    const other = store.contacts.save({ kind: "customer", name: "Bob" });
    expect(
      refusal(() =>
        store.persons.save({
          id: ayse.id,
          version: 2,
          contactId: other.id,
          name: "x",
        })
      )
    ).toEqual({ code: "NOT_FOUND", fields: [] });
    expect(
      refusal(() => store.persons.save({ contactId: ada.id, name: " " }))
    ).toEqual({ code: "INVALID", fields: ["name"] });
    expect(
      refusal(() =>
        store.persons.save({ contactId: ada.id, name: "x", email: "x@" })
      )
    ).toEqual({ code: "INVALID", fields: ["email"] });
    store.persons.remove(ayse.id, 2);
    expect(store.persons.list(ada.id)).toEqual([]);
    expect(refusal(() => store.persons.remove(ayse.id, 3))).toEqual({
      code: "NOT_FOUND",
      fields: [],
    });
  });

  test("save, change, list and soft-delete an address", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const depot = store.addresses.save({
      contactId: ada.id,
      label: " Depo ",
      address: " Tuzla ",
      district: "Tuzla",
      city: "İstanbul",
      country: "tr",
      postalCode: "34940",
      isDelivery: true,
      isInvoice: true,
    });
    expect(depot).toMatchObject({
      label: "Depo",
      address: "Tuzla",
      country: "TR",
      isDelivery: true,
      isInvoice: true,
    });
    const changed = store.addresses.save({
      id: depot.id,
      version: depot.version,
      contactId: ada.id,
      label: "Merkez",
      address: "Kadıköy",
    });
    expect(changed).toMatchObject({
      label: "Merkez",
      country: "TR",
      isDelivery: false,
    });
    expect(
      refusal(() =>
        store.addresses.save({ contactId: ada.id, label: "", address: " " })
      )
    ).toEqual({ code: "INVALID", fields: ["address"] });
    expect(
      refusal(() =>
        store.addresses.save({
          id: sourceId(1),
          version: 1,
          contactId: ada.id,
          label: "",
          address: "x",
        })
      )
    ).toEqual({ code: "NOT_FOUND", fields: [] });
    store.addresses.remove(depot.id, changed.version);
    expect(store.addresses.list(ada.id)).toEqual([]);
  });
});

describe("tags, groups and notes", () => {
  test("tags: folded unique names, renaming, removal takes them off the cards", () => {
    const { store } = openStore();
    const tag = store.tags.save({ name: "İade" });
    expect(tag.tone).toBe("neutral");
    expect(refusal(() => store.tags.save({ name: "iade" }))).toEqual({
      code: "INVALID",
      fields: ["name"],
    });
    expect(refusal(() => store.tags.save({ name: " " }))).toEqual({
      code: "INVALID",
      fields: ["name"],
    });
    const renamed = store.tags.save({
      id: tag.id,
      version: tag.version,
      name: "İADE",
      tone: "danger",
    });
    expect(renamed).toMatchObject({ name: "İADE", tone: "danger", version: 2 });
    const ada = store.contacts.save({
      kind: "customer",
      name: "Ada",
      tagIds: [tag.id],
    });
    store.tags.remove(tag.id, renamed.version);
    expect(store.tags.list()).toEqual([]);
    expect(store.contacts.get(ada.id)?.tagIds).toEqual([]);
    expect(refusal(() => store.tags.remove(tag.id, 3))).toEqual({
      code: "NOT_FOUND",
      fields: [],
    });
    expect(
      refusal(() => store.tags.save({ id: tag.id, version: 3, name: "x" }))
    ).toEqual({ code: "NOT_FOUND", fields: [] });
    // A removed tag's name can be used again.
    expect(store.tags.save({ name: "iade" }).name).toBe("iade");
  });

  test("groups: listing in folded order, refused removal while in use", () => {
    const { store } = openStore();
    const b = store.groups.save({ name: "Perakende" });
    const a = store.groups.save({ name: "Bayi" });
    expect(store.groups.list().map((g) => g.name)).toEqual([
      "Bayi",
      "Perakende",
    ]);
    expect(refusal(() => store.groups.save({ name: "bayi" }))).toEqual({
      code: "INVALID",
      fields: ["name"],
    });
    expect(refusal(() => store.groups.save({ name: "" }))).toEqual({
      code: "INVALID",
      fields: ["name"],
    });
    expect(
      store.groups.save({ id: a.id, version: 1, name: "Bayi " }).version
    ).toBe(1);
    store.contacts.save({ kind: "customer", name: "Ada", groupId: b.id });
    expect(refusal(() => store.groups.remove(b.id, 1))).toEqual({
      code: "BLOCKED",
      fields: [],
    });
    store.groups.remove(a.id, 1);
    expect(refusal(() => store.groups.remove(a.id, 2))).toEqual({
      code: "NOT_FOUND",
      fields: [],
    });
  });

  test("notes: newest first, a promise in a currency, the author", () => {
    const { store } = openStore({}, { actor: "u7" });
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const first = store.notes.add({ contactId: ada.id, text: " Aradı " });
    const second = store.notes.add({
      contactId: ada.id,
      text: "Söz verdi",
      promiseDate: "2026-11-20",
      promiseAmount: k(50_000),
      currency: "usd",
      userId: null,
    });
    expect(first).toMatchObject({
      text: "Aradı",
      userId: "u7",
      currency: "TRY",
    });
    expect(second).toMatchObject({
      promiseDate: "2026-11-20",
      promiseAmount: 50_000,
      currency: "USD",
      userId: null,
    });
    expect(store.notes.list(ada.id).map((n) => n.id)).toEqual([
      second.id,
      first.id,
    ]);
    expect(
      refusal(() => store.notes.add({ contactId: ada.id, text: "" }))
    ).toEqual({ code: "INVALID", fields: ["text"] });
    expect(
      refusal(() =>
        store.notes.add({
          contactId: ada.id,
          text: "x",
          promiseDate: "2026-02-30",
        })
      )
    ).toEqual({ code: "INVALID", fields: ["promiseDate"] });
    expect(
      refusal(() =>
        store.notes.add({ contactId: ada.id, text: "x", promiseAmount: k(0) })
      )
    ).toEqual({ code: "INVALID", fields: ["promiseDate"] });
    expect(
      refusal(() =>
        store.notes.add({ contactId: ada.id, text: "x", currency: "XYZ" })
      )
    ).toEqual({ code: "INVALID", fields: ["currency"] });
    expect(
      refusal(() => store.notes.add({ contactId: sourceId(1), text: "x" }))
    ).toEqual({
      code: "NOT_FOUND",
      fields: [],
    });
    store.notes.remove(first.id, first.version);
    expect(store.notes.list(ada.id)).toHaveLength(1);
    expect(refusal(() => store.notes.remove(first.id, 2))).toEqual({
      code: "NOT_FOUND",
      fields: [],
    });
  });
});

describe("a note changed", () => {
  test("its text and its promise, one at a time, checked and journaled as when it was added", () => {
    const { store, db } = openStore({}, { actor: "u7" });
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const note = store.notes.add({
      contactId: ada.id,
      text: "Söz verdi",
      promiseDate: "2026-11-20",
      promiseAmount: k(50_000),
    });
    const moved = store.notes.update(note.id, note.version, {
      promiseDate: "2026-12-01",
    });
    expect(moved).toMatchObject({
      text: "Söz verdi",
      promiseDate: "2026-12-01",
      promiseAmount: 50_000,
      at: note.at,
      version: note.version + 1,
    });
    // What the page read before is older now.
    expect(() =>
      store.notes.update(note.id, note.version, { text: "x" })
    ).toThrow(expect.objectContaining({ code: "VERSION_CONFLICT" }));
    const said = store.notes.update(note.id, moved.version, {
      text: " Aradı ",
      promiseAmount: null,
    });
    expect(said).toMatchObject({ text: "Aradı", promiseAmount: null });
    expect(store.notes.list(ada.id)).toEqual([said]);
    for (const [change, field] of [
      [{ text: " " }, "text"],
      [{ promiseDate: "2026-02-30" }, "promiseDate"],
      [{ promiseAmount: k(0) }, "promiseDate"],
    ] as const)
      expect(
        refusal(() => store.notes.update(note.id, said.version, change))
      ).toEqual({ code: "INVALID", fields: [field] });
    expect(
      db
        .prepare(
          "SELECT op, actor_user_id FROM data_journal WHERE row_id = ? ORDER BY seq"
        )
        .all(note.id)
    ).toEqual(
      ["insert", "update", "update"].map((op) => ({ op, actor_user_id: "u7" }))
    );
    store.notes.remove(note.id, said.version);
    expect(
      refusal(() => store.notes.update(note.id, said.version + 1, {})).code
    ).toBe("NOT_FOUND");
  });

  test("not by one who may not see it", () => {
    const { store } = openStore({ hasPermission: () => false });
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const note = store.notes.add({
      contactId: ada.id,
      text: "Görüşme",
      permission: "people.guidance",
    });
    expect(
      refusal(() => store.notes.update(note.id, note.version, { text: "x" }))
        .code
    ).toBe("NOT_FOUND");
  });
});

describe("the journal", () => {
  test("every write of a card is journaled with its actor", () => {
    const { store, db } = openStore({}, { actor: "u3" });
    const ada: Contact = store.contacts.save({ kind: "customer", name: "Ada" });
    const rows = db
      .prepare(
        "SELECT table_name, op, actor_user_id FROM data_journal WHERE row_id = ? ORDER BY seq"
      )
      .all(ada.id);
    expect(rows).toEqual([
      { table_name: "party_contact", op: "insert", actor_user_id: "u3" },
    ]);
  });
});
