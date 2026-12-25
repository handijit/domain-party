import { DatabaseSync } from "node:sqlite";

import { isServiceError } from "@handijitcom/data";
import { migrateDataTables, migrateModule } from "@handijitcom/data/sqlite";
import { describe, expect, test } from "vitest";

import type { AccountId, ContactId, Movement } from "../../lib/index";
import { isPartyError } from "../../lib/index";
import type { PartyStore } from "../../lib/sqlite";
import {
  PARTY_MODULE,
  PARTY_SCHEMA_SQL,
  PARTY_SCHEMA_STEPS,
  PARTY_SCHEMA_VERSION,
  partySchemaVersion,
  migratePartySchema,
} from "../../lib/sqlite";
import { k, openStore, sourceId } from "../support/db";

/** The code and fields of a refusal (`PartyError`), or data's error code. */
const refusal = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    if (isPartyError(error))
      return { code: error.code, fields: error.fields.map((f) => f.field) };
    if (isServiceError(error)) return { code: error.code, fields: [] };
    throw error;
  }
  throw new Error("expected a refusal");
};

const person = (store: PartyStore, name: string, patch = {}) =>
  store.contacts.save({ kind: "customer", entity: "person", name, ...patch });

const accountOf = (store: PartyStore, id: ContactId): AccountId =>
  (store.accounts.forContact(id)[0] as { id: AccountId }).id;

const debit = (
  store: PartyStore,
  accountId: AccountId,
  amount: number,
  patch: Record<string, unknown> = {}
): Movement =>
  store.ledger.post({
    accountId,
    date: "2026-11-01",
    kind: "invoice",
    side: "debit",
    amount: k(amount),
    ...patch,
  });

const credit = (
  store: PartyStore,
  accountId: AccountId,
  amount: number,
  patch: Record<string, unknown> = {}
): Movement =>
  store.ledger.post({
    accountId,
    date: "2026-11-05",
    kind: "collection",
    side: "credit",
    amount: k(amount),
    ...patch,
  });

describe("the schema", () => {
  test("the steps make every table with its defaults; a second run changes nothing", () => {
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    expect(partySchemaVersion(db)).toBe(0);
    expect(migratePartySchema(db)).toEqual({ from: 0, to: 10 });
    expect(migratePartySchema(db)).toEqual({ from: 10, to: 10 });
    expect(PARTY_SCHEMA_STEPS).toHaveLength(10);
    expect(PARTY_SCHEMA_STEPS[0]).toBe(PARTY_SCHEMA_SQL);
    expect(PARTY_SCHEMA_VERSION).toBe(10);
    db.exec(
      `INSERT INTO party_contact (id, version, created_at, updated_at, kind, code, code_key, name)
       VALUES ('0193a3c4-7e21-7a3b-9c4d-000000000001', 1, '2026-01-01T00:00:00.000Z',
         '2026-01-01T00:00:00.000Z', 'customer', 'C1', 'c1', 'Ada')`
    );
    expect(
      db
        .prepare(
          "SELECT name, name_sort, tax_profile, language, roles, lifecycle, person_no, card_no, qr_code, birth_date, parts_changes, preferred_channel, source FROM party_contact"
        )
        .get()
    ).toEqual({
      name: "Ada",
      name_sort: "",
      tax_profile: "",
      language: "",
      roles: "[]",
      lifecycle: null,
      person_no: "",
      card_no: "",
      qr_code: "",
      birth_date: null,
      parts_changes: 0,
      preferred_channel: "",
      source: "",
    });
    expect(PARTY_MODULE).toMatchObject({
      name: "party",
      layer: "domain",
      after: [],
    });
    expect(PARTY_MODULE.tables.map((table) => table.name)).toContain(
      "party_schema"
    );
  });

  test("a 1.1 file (version 1) takes the later steps and keeps its cards", () => {
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    expect(
      migrateModule(db, { name: "party", steps: [PARTY_SCHEMA_SQL] })
    ).toEqual({ from: 0, to: 1 });
    db.exec(
      `INSERT INTO party_contact (id, version, created_at, updated_at, kind, code, code_key, name)
       VALUES ('0193a3c4-7e21-7a3b-9c4d-000000000001', 1, '2026-01-01T00:00:00.000Z',
         '2026-01-01T00:00:00.000Z', 'customer', 'C1', 'c1', 'Ada')`
    );
    expect(migratePartySchema(db)).toEqual({ from: 1, to: 10 });
    expect(
      db
        .prepare("SELECT name, preferred_channel, source FROM party_contact")
        .get()
    ).toEqual({ name: "Ada", preferred_channel: "", source: "" });
    expect(() =>
      db.exec("UPDATE party_contact SET preferred_channel = 'fax'")
    ).toThrow(/CHECK/);
  });
});

test("a 1.21 file (version 7) finds the people it has by name", () => {
  const db = new DatabaseSync(":memory:");
  migrateDataTables(db);
  migrateModule(db, { name: "party", steps: PARTY_SCHEMA_STEPS.slice(0, 7) });
  db.exec(
    `INSERT INTO party_contact (id, version, created_at, updated_at, kind, code, code_key, name)
     VALUES ('0193a3c4-7e21-7a3b-9c4d-000000000001', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'customer', 'C1', 'C1', 'Ada');
     INSERT INTO party_contact_person (id, version, created_at, updated_at, contact_id, name)
     VALUES ('0193a3c4-7e21-7a3b-9c4d-000000000002', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '0193a3c4-7e21-7a3b-9c4d-000000000001', 'Işık  Çınar')`
  );
  expect(migratePartySchema(db)).toEqual({ from: 7, to: 10 });
  expect(db.prepare("SELECT name_key FROM party_contact_person").get()).toEqual(
    { name_key: "ISIK CINAR" }
  );
});

describe("the person card", () => {
  test("keeps the roles, lifecycle, numbers and birth date, and finds them", () => {
    const { store } = openStore();
    const ece = person(store, "Ece Kaya", {
      roles: ["member", "guardian"],
      lifecycle: "candidate",
      personNo: "U-17",
      cardNo: "K0042",
      qrCode: "hj:42",
      birthDate: "1990-04-23",
      taxProfile: "consumer",
      language: "tr",
    });
    expect(store.contacts.get(ece.id)).toMatchObject({
      roles: ["member", "guardian"],
      lifecycle: "candidate",
      status: "active",
      personNo: "U-17",
      cardNo: "K0042",
      qrCode: "hj:42",
      birthDate: "1990-04-23",
      taxProfile: "consumer",
      language: "tr",
    });
    // The person and card numbers are in the search text.
    expect(
      store.contacts.list({ query: "u 17" }).rows.map((row) => row.id)
    ).toEqual([ece.id]);
    expect(
      store.contacts.list({ query: "k0042" }).rows.map((row) => row.id)
    ).toEqual([ece.id]);
    expect(store.contacts.findByCard(" K0042 ")?.id).toBe(ece.id);
    expect(store.contacts.findByCard("hj:42")?.id).toBe(ece.id);
    expect(store.contacts.findByCard("K0043")).toBeNull();
    expect(store.contacts.findByCard("  ")).toBeNull();
    const left = store.contacts.save({
      id: ece.id,
      version: ece.version,
      kind: "customer",
      lifecycle: "left",
    });
    expect(left).toMatchObject({ lifecycle: "left", status: "passive" });
  });

  // Guard: the question left out the condition of the partial indexes and read every contact.
  test("a used number is found by its index", () => {
    const { store, db } = openStore();
    const plans: string[] = [];
    const prepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      if (/^SELECT name FROM party_contact WHERE/.test(sql))
        plans.push(
          ...(
            prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]
          ).map(({ detail }) => detail)
        );
      return prepare(sql);
    };
    person(store, "Ece", { personNo: "U-17", cardNo: "K1", qrCode: "Q1" });
    expect(plans).toEqual([
      expect.stringContaining("party_contact_person_no_idx (person_no_key=?)"),
      expect.stringContaining("party_contact_card_idx (card_no=?)"),
      expect.stringContaining("party_contact_qr_idx (qr_code=?)"),
    ]);
  });

  test("person and card numbers and QR codes are unique among live cards", () => {
    const { store } = openStore();
    const ece = person(store, "Ece", {
      personNo: "U-17",
      cardNo: "K1",
      qrCode: "Q1",
    });
    expect(
      refusal(() =>
        person(store, "Can", { personNo: "u-17", cardNo: "K1", qrCode: "Q1" })
      )
    ).toEqual({
      code: "INVALID",
      fields: ["personNo", "cardNo", "qrCode"],
    });
    // The card itself keeps its numbers on a change.
    expect(
      store.contacts.save({
        id: ece.id,
        version: ece.version,
        kind: "customer",
        personNo: "U-17",
      }).personNo
    ).toBe("U-17");
    // A deleted card frees them.
    const saved = store.contacts.get(ece.id);
    store.contacts.remove(ece.id, saved?.version as number);
    expect(
      person(store, "Can", { personNo: "u-17", cardNo: "K1", qrCode: "Q1" })
        .personNo
    ).toBe("u-17");
  });

  test("lists by role, lifecycle, birth year, balance, overdue and quiet cards", () => {
    const { store } = openStore();
    const ece = person(store, "Ece", {
      roles: ["member"],
      lifecycle: "active",
      birthDate: "2012-05-01",
    });
    const can = person(store, "Can", {
      roles: ["guardian", "member"],
      lifecycle: "frozen",
      birthDate: "1985-05-01",
    });
    const ada = person(store, "Ada", { roles: ["donor"] });
    const ids = (query: Parameters<PartyStore["contacts"]["list"]>[0]) =>
      store.contacts
        .list(query)
        .rows.map((row) => row.name)
        .sort();
    expect(ids({ role: "member" })).toEqual(["Can", "Ece"]);
    expect(ids({ role: "guardian" })).toEqual(["Can"]);
    expect(ids({ lifecycle: "frozen" })).toEqual(["Can"]);
    expect(ids({ birthYear: 2012 })).toEqual(["Ece"]);
    expect(ids({ birthYear: 1999 })).toEqual([]);
    // Ece owes 100 overdue; Can is owed 50; Ada is settled.
    debit(store, accountOf(store, ece.id), 100, { dueDate: "2026-11-11" });
    credit(store, accountOf(store, can.id), 50);
    debit(store, accountOf(store, ada.id), 30, {
      date: "2026-01-10",
      dueDate: "2026-11-12",
    });
    credit(store, accountOf(store, ada.id), 30, { date: "2026-01-10" });
    expect(ids({ balance: "nonzero" })).toEqual(["Can", "Ece"]);
    expect(ids({ balance: "debit" })).toEqual(["Ece"]);
    expect(ids({ balance: "credit" })).toEqual(["Can"]);
    // Due on today (12 November) is not overdue; Can's collection never is.
    expect(ids({ overdue: true })).toEqual(["Ece"]);
    expect(ids({ inactiveSince: "2026-11-01" })).toEqual(["Ada"]);
    expect(ids({ inactiveSince: "2026-01-11" })).toEqual(["Ada"]);
    expect(ids({ inactiveSince: "2026-01-10" })).toEqual([]);
  });

  test("suggests duplicates by person number and by name with birth date, in priority", () => {
    const { store } = openStore();
    const ece = person(store, "Ece Kaya", {
      personNo: "U-17",
      birthDate: "2012-05-01",
    });
    const twin = person(store, "Ece Kaya", {
      email: "ece@ornek.com",
      birthDate: "2012-05-02",
    });
    const suggestions = store.contacts.suggestDuplicates({
      name: "ECE KAYA",
      birthDate: "2012-05-01",
      personNo: "u-17",
      email: "ece@ornek.com",
    });
    expect(suggestions.map((s) => [s.contact.id, s.reasons])).toEqual([
      [ece.id, ["personNo", "nameBirthDate", "name"]],
      [twin.id, ["email", "name"]],
    ]);
    // Without a person number the twin has as many reasons; priority puts the birth date first.
    const query = {
      name: "Ece Kaya",
      birthDate: "2012-05-01",
      email: "ece@ornek.com",
    };
    expect(
      store.contacts.suggestDuplicates(query).map((s) => s.reasons)
    ).toEqual([
      ["nameBirthDate", "name"],
      ["email", "name"],
    ]);
    expect(
      store.contacts
        .suggestDuplicates({ ...query, order: "priority" })
        .map((s) => s.contact.id)
    ).toEqual([ece.id, twin.id]);
    const strong = person(store, "Başka", { personNo: "X9" });
    expect(
      store.contacts
        .suggestDuplicates({
          personNo: "X9",
          name: "Ece Kaya",
          email: "ece@ornek.com",
          order: "priority",
        })
        .map((s) => s.contact.id)
    ).toEqual([strong.id, twin.id, ece.id]);
    // A birth date that is not a day adds no reason.
    expect(
      store.contacts
        .suggestDuplicates({ name: "Ece Kaya", birthDate: "2012-13-01" })
        .every((s) => !s.reasons.includes("nameBirthDate"))
    ).toBe(true);
  });
});

describe("merging a duplicate", () => {
  const twins = () => {
    const opened = openStore();
    const { store } = opened;
    const group = store.groups.save({ name: "Site" });
    const tagA = store.tags.save({ name: "VIP" });
    const tagB = store.tags.save({ name: "Riskli" });
    const keep = store.contacts.save({
      kind: "customer",
      name: "Ada Ltd.",
      tagIds: [tagA.id],
    });
    const gone = store.contacts.save({
      kind: "customer",
      name: "ADA LTD",
      groupId: group.id,
      tagIds: [tagA.id, tagB.id],
    });
    const other = store.contacts.save({ kind: "customer", name: "Bora" });
    return { ...opened, keep, gone, other, tagA, tagB };
  };

  test("moves the ledger, people, places, notes, tags, bonds and members over", () => {
    const calls: string[][] = [];
    const opened = openStore({
      onContactMerge: (from, to) => calls.push([from, to]),
    });
    const { store, db } = opened;
    const tagA = store.tags.save({ name: "VIP" });
    const tagB = store.tags.save({ name: "Riskli" });
    const keep = store.contacts.save({
      kind: "customer",
      name: "Ada Ltd.",
      tagIds: [tagA.id],
    });
    const gone = store.contacts.save({
      kind: "customer",
      name: "ADA LTD",
      tagIds: [tagA.id, tagB.id],
    });
    const other = store.contacts.save({ kind: "customer", name: "Bora" });
    const branch = store.contacts.save({
      kind: "customer",
      name: "Şube",
      parentId: gone.id,
      parentKind: "chain",
    });
    const goneAccount = accountOf(store, gone.id);
    const keepAccount = accountOf(store, keep.id);
    const otherAccount = accountOf(store, other.id);
    debit(store, goneAccount, 500);
    store.persons.save({ contactId: gone.id, name: "Yetkili" });
    store.addresses.save({ contactId: gone.id, label: "Depo", address: "X" });
    store.notes.add({ contactId: gone.id, text: "Aradı" });
    // Bonds: one between the two, one the card that stays already has, one to move.
    store.links.save({
      contactId: gone.id,
      relatedId: keep.id,
      kind: "sibling",
    });
    store.links.save({
      contactId: keep.id,
      relatedId: other.id,
      kind: "employer",
    });
    store.links.save({
      contactId: gone.id,
      relatedId: other.id,
      kind: "employer",
    });
    store.links.save({
      contactId: other.id,
      relatedId: gone.id,
      kind: "guardian",
    });
    // Members: the duplicate in the stayer's account (would be its owner), the stayer in the
    // duplicate's, both in Bora's (would repeat), the duplicate as the responsible of Bora's.
    store.members.save({ accountId: keepAccount, contactId: gone.id });
    store.members.save({ accountId: goneAccount, contactId: keep.id });
    store.members.save({ accountId: otherAccount, contactId: keep.id });
    store.members.save({ accountId: otherAccount, contactId: gone.id });
    const bora = store.accounts.get(otherAccount);
    store.accounts.save({
      id: otherAccount,
      version: bora?.version as number,
      contactId: other.id,
      responsibleId: gone.id,
    });
    const before = store.contacts.get(gone.id);
    const { contact, moved } = store.contacts.merge({
      keepId: keep.id,
      mergeId: gone.id,
      mergeVersion: before?.version as number,
      reason: "Mükerrer kayıt",
    });
    expect(calls).toEqual([[gone.id, keep.id]]);
    expect(contact.id).toBe(keep.id);
    expect(contact.tagIds.sort()).toEqual([tagA.id, tagB.id].sort());
    expect(store.contacts.get(gone.id)).toBeNull();
    expect(moved).toMatchObject({
      "party_account.contact_id": 1,
      "party_contact_person.contact_id": 1,
      "party_contact_address.contact_id": 1,
      "party_note.contact_id": 1,
      "party_contact.parent_id": 1,
      "party_account.responsible_id": 1,
    });
    const detail = store.contacts.detail(keep.id);
    expect(detail?.accounts.map((a) => a.id).sort()).toEqual(
      [keepAccount, goneAccount].sort()
    );
    expect(detail?.persons.map((p) => p.name)).toEqual(["Yetkili"]);
    expect(detail?.addresses.map((a) => a.label)).toEqual(["Depo"]);
    expect(store.notes.list(keep.id).map((n) => n.text)).toEqual(["Aradı"]);
    expect(store.links.list(keep.id).map((l) => [l.kind, l.relatedId])).toEqual(
      [["employer", other.id]]
    );
    expect(
      store.links.relatedTo(keep.id).map((l) => [l.kind, l.contactId])
    ).toEqual([["guardian", other.id]]);
    expect(store.members.list(keepAccount)).toEqual([]);
    expect(store.members.list(goneAccount)).toEqual([]);
    expect(store.members.list(otherAccount).map((m) => m.contactId)).toEqual([
      keep.id,
    ]);
    expect(store.accounts.get(otherAccount)?.responsibleId).toBe(keep.id);
    expect(store.contacts.get(branch.id)?.parentId).toBe(keep.id);
    expect(
      store.ledger.contactBalances(keep.id).map((b) => b.balance)
    ).toContain(500);
    expect(
      db
        .prepare(
          "SELECT table_name, old_id, new_id FROM data_merge_map WHERE deleted_at IS NULL"
        )
        .all()
    ).toEqual([
      { table_name: "party_contact", old_id: gone.id, new_id: keep.id },
    ]);
  });

  test("refuses itself, a stale version and a card below the duplicate", () => {
    const { store, keep, gone } = twins();
    expect(
      refusal(() =>
        store.contacts.merge({
          keepId: keep.id,
          mergeId: keep.id,
          mergeVersion: keep.version,
        })
      )
    ).toEqual({ code: "INVALID", fields: [] });
    expect(
      refusal(() =>
        store.contacts.merge({
          keepId: keep.id,
          mergeId: gone.id,
          mergeVersion: gone.version - 1,
        })
      )
    ).toEqual({ code: "VERSION_CONFLICT", fields: [] });
    const child = store.contacts.save({
      kind: "customer",
      name: "Alt",
      parentId: gone.id,
    });
    const fresh = store.contacts.get(gone.id);
    expect(
      refusal(() =>
        store.contacts.merge({
          keepId: child.id,
          mergeId: gone.id,
          mergeVersion: fresh?.version as number,
        })
      )
    ).toEqual({ code: "BLOCKED", fields: [] });
    expect(
      refusal(() =>
        store.contacts.merge({
          keepId: keep.id,
          mergeId: "0193a3c4-7e21-7a3b-9c4d-000000000999",
          mergeVersion: 1,
        })
      ).code
    ).toBe("NOT_FOUND");
  });

  test("the duplicate's group card stays as the stayer's own fields", () => {
    const { store, keep, gone } = twins();
    const { contact } = store.contacts.merge({
      keepId: keep.id,
      mergeId: gone.id,
      mergeVersion: gone.version,
    });
    expect(contact.groupId).toBeNull();
    expect(contact.name).toBe("Ada Ltd.");
  });
});

describe("contact people and locations", () => {
  test("a person may answer for one of the contact's locations", () => {
    const { store } = openStore();
    const site = store.contacts.save({ kind: "customer", name: "Site" });
    const other = store.contacts.save({ kind: "customer", name: "Başka" });
    const block = store.addresses.save({
      contactId: site.id,
      label: "A Blok",
      address: "Cad. 1",
      kind: "building",
    });
    const flat = store.addresses.save({
      contactId: site.id,
      parentId: block.id,
      label: "Daire 3",
      address: "Cad. 1/3",
      kind: "flat",
    });
    expect([block.kind, flat.kind]).toEqual(["building", "flat"]);
    expect(
      refusal(() =>
        store.addresses.save({
          contactId: site.id,
          label: "X",
          address: "Y",
          kind: "Bina",
        })
      )
    ).toEqual({ code: "INVALID", fields: ["kind"] });
    const elsewhere = store.addresses.save({
      contactId: other.id,
      label: "Z",
      address: "Z",
    });
    expect(elsewhere.kind).toBe("");
    const manager = store.persons.save({
      contactId: site.id,
      name: "Yönetici",
      title: "Bina sorumlusu",
      locationId: block.id,
    });
    expect(manager.locationId).toBe(block.id);
    expect(
      refusal(() =>
        store.persons.save({
          contactId: site.id,
          name: "X",
          locationId: elsewhere.id,
        })
      )
    ).toEqual({ code: "INVALID", fields: ["locationId"] });
    expect(store.contacts.findByPhone("0532 000 00 00")).toEqual([]);
  });

  test("hands a role over: the old period ends the day before, the new one inherits", () => {
    const { store } = openStore();
    const site = store.contacts.save({ kind: "customer", name: "Site" });
    const block = store.addresses.save({
      contactId: site.id,
      label: "A Blok",
      address: "Cad. 1",
    });
    const old = store.persons.save({
      contactId: site.id,
      name: "Eski Yönetici",
      title: "Yönetici",
      isReconciliation: true,
      preferredChannel: "email",
      locationId: block.id,
      startsOn: "2025-01-01",
    });
    const { ended, person: next } = store.persons.replace(old.id, old.version, {
      name: "Yeni Yönetici",
      phone: "0532 111 22 33",
      on: "2026-11-01",
    });
    expect(ended).toMatchObject({ id: old.id, endsOn: "2026-10-31" });
    expect(next).toMatchObject({
      contactId: site.id,
      name: "Yeni Yönetici",
      title: "Yönetici",
      isReconciliation: true,
      preferredChannel: "email",
      locationId: block.id,
      startsOn: "2026-11-01",
      endsOn: null,
    });
    expect(
      store.persons.list(site.id, { asOf: "2026-10-31" }).map((p) => p.name)
    ).toEqual(["Eski Yönetici"]);
    expect(
      store.persons.list(site.id, { asOf: "2026-11-01" }).map((p) => p.name)
    ).toEqual(["Yeni Yönetici"]);
    // The new person's own title wins; the day after a start is the earliest hand-over.
    const third = store.persons.replace(next.id, next.version, {
      name: "Üçüncü",
      title: "Müdür",
      on: "2026-11-02",
    });
    expect(third.person.title).toBe("Müdür");
    expect(third.ended.endsOn).toBe("2026-11-01");
  });

  test("refuses a hand-over on or before the start, after the end, or on a stale person", () => {
    const { store } = openStore();
    const site = store.contacts.save({ kind: "customer", name: "Site" });
    const old = store.persons.save({
      contactId: site.id,
      name: "Eski",
      startsOn: "2026-01-10",
      endsOn: "2026-06-30",
    });
    expect(
      refusal(() =>
        store.persons.replace(old.id, old.version, {
          name: "Yeni",
          on: "2026-01-10",
        })
      )
    ).toEqual({ code: "INVALID", fields: ["on"] });
    expect(
      refusal(() =>
        store.persons.replace(old.id, old.version, {
          name: "Yeni",
          on: "2026-07-01",
        })
      )
    ).toEqual({ code: "WRONG_STATUS", fields: [] });
    expect(
      refusal(() =>
        store.persons.replace(old.id, old.version, {
          name: "Yeni",
          on: "2026-02-30",
        })
      )
    ).toEqual({ code: "INVALID", fields: ["on"] });
    // The last day of the period is still a hand-over day.
    expect(
      store.persons.replace(old.id, old.version, {
        name: "Son",
        on: "2026-06-30",
      }).ended.endsOn
    ).toBe("2026-06-29");
    // A stale version writes nothing: the new person is taken back too.
    const fresh = store.persons.save({ contactId: site.id, name: "Taze" });
    expect(
      refusal(() =>
        store.persons.replace(fresh.id, fresh.version + 5, {
          name: "Olmaz",
          on: "2026-11-01",
        })
      ).code
    ).toBe("VERSION_CONFLICT");
    expect(store.persons.list(site.id).map((p) => p.name)).not.toContain(
      "Olmaz"
    );
    expect(
      refusal(() =>
        store.persons.replace("0193a3c4-7e21-7a3b-9c4d-000000000777", 1, {
          name: "X",
          on: "2026-11-01",
        })
      ).code
    ).toBe("NOT_FOUND");
  });

  test("bonds for the parent account's kinds, the host's own after the texts' kinds", () => {
    const { store } = openStore();
    const flat = store.contacts.save({ kind: "customer", name: "Daire" });
    const firm = store.contacts.save({ kind: "customer", name: "Yönetim" });
    const dealer = store.contacts.save({ kind: "customer", name: "Bayi" });
    store.links.save({ contactId: flat.id, relatedId: firm.id, kind: "koc" });
    store.links.save({ contactId: flat.id, relatedId: firm.id, kind: "other" });
    store.links.save({
      contactId: flat.id,
      relatedId: firm.id,
      kind: "site_management",
    });
    store.links.save({
      contactId: flat.id,
      relatedId: dealer.id,
      kind: "corporate",
    });
    store.links.save({
      contactId: flat.id,
      relatedId: firm.id,
      kind: "guardian",
    });
    expect(store.links.list(flat.id).map((l) => l.kind)).toEqual([
      "guardian",
      "site_management",
      "corporate",
      "other",
      "koc",
    ]);
  });
});

describe("accounts", () => {
  test("keep a kind and a responsible person who exists", () => {
    const { store } = openStore();
    const family = store.contacts.save({
      kind: "customer",
      name: "Kaya ailesi",
    });
    const mother = person(store, "Ayşe Kaya");
    const saved = store.accounts.save({
      contactId: family.id,
      currency: "USD",
      kind: "family",
      responsibleId: mother.id,
    });
    expect(saved).toMatchObject({ kind: "family", responsibleId: mother.id });
    expect(
      refusal(() =>
        store.accounts.save({
          contactId: family.id,
          currency: "EUR",
          responsibleId: "0193a3c4-7e21-7a3b-9c4d-000000000555",
        })
      )
    ).toEqual({ code: "INVALID", fields: ["responsibleId"] });
    expect(
      refusal(() =>
        store.accounts.save({
          contactId: family.id,
          currency: "EUR",
          kind: "club" as never,
        })
      )
    ).toEqual({ code: "INVALID", fields: ["kind"] });
    expect(store.accounts.forContact(family.id)[0]?.kind).toBeNull();
  });
});

describe("notes and payment promises", () => {
  test("a talk keeps its channel and outcome; a private note shows with its permission", () => {
    const granted = new Set<string>();
    const { store } = openStore({ hasPermission: (key) => granted.has(key) });
    const ece = person(store, "Ece");
    store.notes.add({
      contactId: ece.id,
      text: "Veliyle görüşüldü",
      channel: "phone",
      outcome: " Kayıt yenilenecek ",
    });
    store.notes.add({
      contactId: ece.id,
      text: "Rehberlik notu",
      permission: " people.guidance ",
    });
    expect(store.notes.list(ece.id).map((n) => n.text)).toEqual([
      "Veliyle görüşüldü",
    ]);
    expect(store.notes.list(ece.id)[0]).toMatchObject({
      channel: "phone",
      outcome: "Kayıt yenilenecek",
      permission: "",
    });
    granted.add("people.guidance");
    expect(
      store.notes
        .list(ece.id)
        .map((n) => n.permission)
        .sort()
    ).toEqual(["", "people.guidance"].sort());
    expect(
      refusal(() =>
        store.notes.add({
          contactId: ece.id,
          text: "x",
          channel: "fax" as never,
        })
      )
    ).toEqual({ code: "INVALID", fields: ["channel"] });
    for (const permission of ["People.Guidance", "a..b", `p${"x".repeat(80)}`])
      expect(
        refusal(() =>
          store.notes.add({ contactId: ece.id, text: "x", permission })
        )
      ).toEqual({ code: "INVALID", fields: ["permission"] });
    // Without a hasPermission option nobody sees a private note.
    const plain = openStore().store;
    const can = person(plain, "Can");
    plain.notes.add({ contactId: can.id, text: "Gizli", permission: "x" });
    expect(plain.notes.list(can.id)).toEqual([]);
    expect(plain.notes.promises()).toEqual([]);
  });

  test("a promise is kept by the collections from its day through its promise day", () => {
    // Notes are written at 12 November 2026, 10:00 in Istanbul.
    const { store } = openStore();
    const ece = person(store, "Ece");
    const can = person(store, "Can");
    const account = accountOf(store, ece.id);
    const kept = store.notes.add({
      contactId: ece.id,
      text: "Cuma ödeyecek",
      promiseDate: "2026-11-20",
      promiseAmount: k(1_000),
    });
    store.notes.add({
      contactId: ece.id,
      text: "Ay sonu",
      promiseDate: "2026-11-30",
      promiseAmount: k(5_000),
    });
    store.notes.add({
      contactId: can.id,
      text: "Geçen hafta",
      promiseDate: "2026-11-12",
      promiseAmount: k(10),
    });
    store.notes.add({
      contactId: ece.id,
      text: "Dolar",
      promiseDate: "2026-11-20",
      promiseAmount: k(100),
      currency: "USD",
    });
    // Before the note's day: does not count. On the note's day and the promise day: counts.
    credit(store, account, 400, { date: "2026-11-11" });
    credit(store, account, 600, { date: "2026-11-12" });
    credit(store, account, 400, { date: "2026-11-20" });
    // A cheque counts, an import close does not, a reversed collection does not.
    credit(store, account, 1, { date: "2026-11-13", kind: "cheque" });
    credit(store, account, 7, { date: "2026-11-13", kind: "import_close" });
    const wrong = credit(store, account, 9_000, { date: "2026-11-14" });
    store.ledger.reverse(wrong.id);
    const rows = store.notes.promises({ asOf: "2026-11-25" });
    expect(
      rows.map((row) => [row.text, row.paid, row.status, row.contactName])
    ).toEqual([
      ["Geçen hafta", 0, "broken", "Can"],
      ["Cuma ödeyecek", 1_001, "kept", "Ece"],
      ["Dolar", 0, "broken", "Ece"],
      ["Ay sonu", 1_001, "pending", "Ece"],
    ]);
    expect(rows[1]).toMatchObject({ id: kept.id, amount: 1_000 });
    expect(
      store.notes
        .promises({ asOf: "2026-11-25", status: "pending" })
        .map((row) => row.text)
    ).toEqual(["Ay sonu"]);
    expect(
      store.notes
        .promises({ contactId: can.id, from: "2026-11-12", to: "2026-11-12" })
        .map((row) => [row.text, row.status])
    ).toEqual([["Geçen hafta", "pending"]]);
    expect(
      store.notes
        .promises({ from: "2026-11-13", to: "2026-11-25", kinds: ["cheque"] })
        .map((row) => [row.text, row.paid])
    ).toEqual([
      ["Cuma ödeyecek", 0],
      ["Dolar", 0],
    ]);
    // Judged before the note was written: nothing paid yet.
    expect(
      store.notes.promises({ asOf: "2026-11-11" }).map((row) => row.paid)
    ).toEqual([0, 0, 0, 0]);
  });
});

describe("the ledger's wave 1 calls", () => {
  const setup = () => {
    const opened = openStore();
    const ada = opened.store.contacts.save({ kind: "customer", name: "Ada" });
    return { ...opened, ada, account: accountOf(opened.store, ada.id) };
  };

  test("an import close settles on its date and is never overdue", () => {
    const { store, account } = setup();
    const close = credit(store, account, 300, {
      kind: "import_close",
      date: "2026-01-10",
    });
    expect(close.dueDate).toBe("2026-01-10");
    expect(store.ledger.dueItems({ accountId: account }).total).toBe(0);
    expect(store.ledger.aging({ side: "credit" })).toEqual([]);
  });

  test("auto allocation closes overdue items first, and leaves an advance when asked", () => {
    const { store, account } = setup();
    const future = debit(store, account, 100, { dueDate: "2026-12-01" });
    const late = debit(store, account, 50, {
      kind: "due_difference",
      dueDate: "2026-11-01",
    });
    const pay = credit(store, account, 120);
    expect(
      store.ledger.previewAllocation(account, k(120), {
        kindPriority: ["invoice"],
        overdueFirst: true,
      })
    ).toEqual({
      targets: [
        { movementId: late.id, amount: 50 },
        { movementId: future.id, amount: 70 },
      ],
      left: 0,
      open: 150,
    });
    expect(
      store.ledger.previewAllocation(account, k(120), {
        overpayment: "advance",
        asOf: "2026-11-12",
      })
    ).toEqual({
      targets: [{ movementId: late.id, amount: 50 }],
      left: 70,
      open: 150,
    });
    expect(
      store.ledger.previewAllocation(account, k(10), { side: "credit" })
    ).toEqual({
      targets: [{ movementId: pay.id, amount: 10 }],
      left: 0,
      open: 120,
    });
    const made = store.ledger.autoAllocate(account, {
      overpayment: "advance",
    });
    expect(made.map((a) => [a.debitId, a.amount])).toEqual([[late.id, 50]]);
    expect(store.ledger.get(pay.id)?.openAmount).toBe(70);
    expect(
      refusal(() => store.ledger.previewAllocation(account, k(0)))
    ).toEqual({ code: "INVALID", fields: ["amount"] });
    expect(
      refusal(() =>
        store.ledger.autoAllocate(account, { overdueFirst: true, asOf: "x" })
      )
    ).toEqual({ code: "INVALID", fields: ["asOf"] });
  });

  test("reallocate takes a movement's matches back and makes the user's own", () => {
    const { store, account } = setup();
    const first = debit(store, account, 100, { dueDate: "2026-11-01" });
    const second = debit(store, account, 100, { dueDate: "2026-11-05" });
    const pay = store.ledger.collect;
    void pay;
    const money = credit(store, account, 100);
    store.ledger.autoAllocate(account);
    expect(store.ledger.get(first.id)?.openAmount).toBe(0);
    const manual = store.ledger.reallocate(money.id, [
      { movementId: second.id, amount: k(60) },
    ]);
    expect(manual.map((a) => [a.debitId, a.amount])).toEqual([[second.id, 60]]);
    expect(store.ledger.get(first.id)?.openAmount).toBe(100);
    expect(store.ledger.get(money.id)?.openAmount).toBe(40);
    const byRule = store.ledger.reallocate(money.id, {
      kindPriority: [],
    });
    expect(byRule.map((a) => [a.debitId, a.amount])).toEqual([[first.id, 100]]);
    // From the debit's side too.
    expect(
      store.ledger
        .reallocate(first.id, [{ movementId: money.id, amount: k(30) }])
        .map((a) => a.amount)
    ).toEqual([30]);
    store.ledger.reverse(second.id);
    expect(refusal(() => store.ledger.reallocate(second.id, []))).toEqual({
      code: "WRONG_STATUS",
      fields: [],
    });
  });

  test("settlements tell how much of each source is paid", () => {
    const { store, account } = setup();
    const one = debit(store, account, 1_000, {
      sourceType: "billingschedule.accrual",
      sourceId: sourceId(1),
      date: "2026-10-01",
    });
    debit(store, account, 500, {
      sourceType: "billingschedule.accrual",
      sourceId: sourceId(2),
      date: "2026-10-01",
    });
    const gone = debit(store, account, 70, {
      sourceType: "billingschedule.accrual",
      sourceId: sourceId(3),
    });
    store.ledger.reverse(gone.id);
    const pay = credit(store, account, 1_200, { date: "2026-11-03" });
    store.ledger.autoAllocate(account, { movementId: pay.id });
    const result = store.ledger.settlements({
      sourceType: "billingschedule.accrual",
      sourceIds: [
        sourceId(2),
        sourceId(1),
        sourceId(3),
        sourceId(2),
        sourceId(4),
      ],
    });
    expect(result).toMatchObject({
      rows: [
        {
          sourceId: sourceId(2),
          movementId: expect.any(String),
          accountId: account,
          side: "debit",
          amount: 500,
          paid: 200,
          open: 300,
          lastPaidOn: "2026-11-03",
        },
        {
          sourceId: sourceId(1),
          movementId: one.id,
          accountId: account,
          side: "debit",
          amount: 1_000,
          paid: 1_000,
          open: 0,
          lastPaidOn: "2026-11-03",
        },
      ],
      amount: 1_500,
      paid: 1_200,
      open: 300,
    });
    expect(
      store.ledger.settlements({ sourceType: "x.y", sourceIds: [] })
    ).toMatchObject({ rows: [], amount: 0, paid: 0, open: 0 });
    expect(() =>
      store.ledger.settlements({ sourceType: "accrual", sourceIds: [] })
    ).toThrow(TypeError);
    expect(() =>
      store.ledger.settlements({
        sourceType: "x.y",
        sourceIds: Array.from({ length: 5_001 }, (_, i) => String(i)),
      })
    ).toThrow(RangeError);
  });
});

describe("payment behaviour", () => {
  /** An invoice due on `due`, paid in full on `paid`. */
  const paidInvoice = (
    store: PartyStore,
    account: AccountId,
    due: string,
    paid: string,
    amount = 100
  ): void => {
    const owed = debit(store, account, amount, { date: due, dueDate: due });
    const money = credit(store, account, amount, { date: paid });
    store.ledger.allocate(owed.id, money.id);
  };

  test("the closed items of 12 months: count, median, trend, last close", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const account = accountOf(store, ada.id);
    // Earlier half: 10 and 20 days late; later half: 30 and 40; one outside the window.
    paidInvoice(store, account, "2025-01-01", "2025-11-12");
    paidInvoice(store, account, "2025-12-01", "2025-12-11");
    paidInvoice(store, account, "2026-01-01", "2026-01-21");
    paidInvoice(store, account, "2026-06-01", "2026-07-01");
    paidInvoice(store, account, "2026-09-01", "2026-10-11", 300);
    // A partly paid invoice is not closed; an advance is not an item.
    const open = debit(store, account, 100, { date: "2026-10-01" });
    const part = credit(store, account, 40, { date: "2026-10-05" });
    store.ledger.allocate(open.id, part.id);
    const stats = store.ledger.paymentStats(account);
    expect(stats).toMatchObject({
      closedCount: 4,
      medianDelayDays: 25,
      trendDays: 20,
      lastClosedOn: "2026-10-11",
      group: null,
    });
    expect(stats.averageDelayDays).not.toBeNull();
    // Another day or window is computed, not cached.
    expect(
      store.ledger.paymentStats(account, { asOf: "2026-06-30" })
    ).toMatchObject({
      closedCount: 3,
      medianDelayDays: 20,
      trendDays: -142.5,
      lastClosedOn: "2026-01-21",
    });
    expect(store.ledger.paymentStats(account, { months: 24 })).toMatchObject({
      closedCount: 5,
      medianDelayDays: 30,
    });
  });

  test("today's figures are cached, dropped on every ledger write and rebuilt", () => {
    const { store, db } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const account = accountOf(store, ada.id);
    const cached = () =>
      db.prepare("SELECT * FROM party_payment_stat").all() as {
        closed_count: number;
        as_of: string;
      }[];
    expect(cached()).toEqual([]);
    store.ledger.paymentStats(account);
    expect(cached()).toMatchObject([{ closed_count: 0, as_of: "2026-11-12" }]);
    paidInvoice(store, account, "2026-10-01", "2026-10-11");
    expect(cached()).toEqual([]);
    expect(store.ledger.paymentStats(account).closedCount).toBe(1);
    expect(cached()).toMatchObject([{ closed_count: 1 }]);
    // A cached row is read back as it is.
    db.exec(
      "UPDATE party_payment_stat SET closed_count = 9, median_delay_tenths = 15"
    );
    expect(store.ledger.paymentStats(account)).toMatchObject({
      closedCount: 9,
      medianDelayDays: 1.5,
    });
    expect(store.ledger.rebuildPaymentStats([account])).toEqual({
      checked: 1,
      fixed: 1,
    });
    expect(store.ledger.rebuildPaymentStats()).toEqual({
      checked: 1,
      fixed: 0,
    });
    expect(store.ledger.paymentStats(account).closedCount).toBe(1);
    // Yesterday's row is stale: computed afresh.
    db.exec(
      "UPDATE party_payment_stat SET as_of = '2026-11-11', closed_count = 7"
    );
    expect(store.ledger.paymentStats(account).closedCount).toBe(1);
    // A rebuild of the balances drops the cache; a deleted account's row goes on a full rebuild.
    store.ledger.rebuildBalances([account]);
    expect(cached()).toEqual([]);
    const bora = store.contacts.save({ kind: "customer", name: "Bora" });
    const boraAccount = accountOf(store, bora.id);
    store.ledger.paymentStats(boraAccount);
    const row = store.accounts.get(boraAccount);
    store.accounts.remove(boraAccount, row?.version as number);
    expect(store.ledger.rebuildPaymentStats()).toEqual({
      checked: 1,
      fixed: 1,
    });
    expect(cached()).toHaveLength(1);
  });

  test("an account that closed too few falls back on its group", () => {
    const { store } = openStore();
    const group = store.groups.save({ name: "Bayiler" });
    const ada = store.contacts.save({
      kind: "customer",
      name: "Ada",
      groupId: group.id,
    });
    const bora = store.contacts.save({
      kind: "customer",
      name: "Bora",
      groupId: group.id,
    });
    const cem = store.contacts.save({ kind: "customer", name: "Cem" });
    paidInvoice(store, accountOf(store, ada.id), "2026-10-01", "2026-10-03");
    paidInvoice(store, accountOf(store, bora.id), "2026-10-01", "2026-10-09");
    paidInvoice(
      store,
      accountOf(store, bora.id),
      "2026-10-01",
      "2026-10-21",
      300
    );
    const rows = store.ledger.paymentStatsMany({
      accountIds: [accountOf(store, bora.id), accountOf(store, ada.id)],
    });
    expect(rows.map((row) => row.accountId)).toEqual([
      accountOf(store, bora.id),
      accountOf(store, ada.id),
    ]);
    expect(rows[1]?.group).toEqual({
      groupId: group.id,
      closedCount: 3,
      medianDelayDays: 8,
      // (2·100 + 8·100 + 20·300) / 500.
      averageDelayDays: 14,
    });
    expect(rows[0]?.group).toEqual(rows[1]?.group);
    // At the threshold the account's own figures stand.
    expect(
      store.ledger.paymentStats(accountOf(store, bora.id), { minClosed: 2 })
        .group
    ).toBeNull();
    expect(
      store.ledger.paymentStats(accountOf(store, ada.id), { minClosed: 0 })
        .group
    ).toBeNull();
    // Without a group there is nothing to fall back on.
    expect(
      store.ledger.paymentStats(accountOf(store, cem.id)).group
    ).toBeNull();
    expect(store.ledger.paymentStatsMany().map((row) => row.accountId)).toEqual(
      [
        accountOf(store, ada.id),
        accountOf(store, bora.id),
        accountOf(store, cem.id),
      ]
    );
  });

  test("refuses a window, a threshold, a day or an account it cannot read", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const account = accountOf(store, ada.id);
    for (const months of [0, 3, 122, 1.5])
      expect(() => store.ledger.paymentStats(account, { months })).toThrow(
        RangeError
      );
    expect(store.ledger.paymentStats(account, { months: 2 }).closedCount).toBe(
      0
    );
    expect(
      store.ledger.paymentStats(account, { months: 120 }).closedCount
    ).toBe(0);
    expect(() => store.ledger.paymentStats(account, { minClosed: -1 })).toThrow(
      RangeError
    );
    expect(
      refusal(() => store.ledger.paymentStats(account, { asOf: "2026-02-30" }))
    ).toEqual({ code: "INVALID", fields: ["asOf"] });
    const missing = "0193a3c4-7e21-7a3b-9c4d-000000000444";
    expect(refusal(() => store.ledger.paymentStats(missing)).code).toBe(
      "NOT_FOUND"
    );
    expect(
      refusal(() => store.ledger.paymentStatsMany({ accountIds: [missing] }))
        .code
    ).toBe("NOT_FOUND");
  });
});

describe("the contact import's person columns", () => {
  test("reads the person and card numbers, birth date and roles, and finds by person number", () => {
    const { store } = openStore();
    const first = store.imports.contacts.process(
      { kind: "contacts", fileName: "uyeler.xlsx", onExisting: "update" },
      [
        {
          name: "Ece Kaya",
          personNo: "U-17",
          cardNo: "K1",
          birthDate: "23.04.2012",
          roles: "Member, guardian; ?",
        },
        { name: "Can", birthDate: "yarın" },
      ],
      true
    );
    expect(first.report.createCount).toBe(2);
    expect(
      first.report.issues.map((issue) => [
        issue.row,
        issue.field,
        issue.severity,
      ])
    ).toEqual([
      [2, "roles", "warning"],
      [3, "birthDate", "warning"],
    ]);
    const ece = store.contacts.list({ query: "ece" }).rows[0];
    expect(ece).toMatchObject({
      personNo: "U-17",
      cardNo: "K1",
      birthDate: "2012-04-23",
      roles: ["member", "guardian"],
    });
    expect(store.contacts.list({ query: "can" }).rows[0]?.birthDate).toBeNull();
    // A second file names her by person number under another title, adding a role.
    const second = store.imports.contacts.process(
      { kind: "contacts", fileName: "uyeler2.xlsx", onExisting: "update" },
      [{ name: "Ece K.", personNo: "u-17", roles: "student" }],
      true
    );
    expect(second.report.updateCount).toBe(1);
    expect(store.contacts.get(ece?.id as ContactId)).toMatchObject({
      name: "Ece K.",
      roles: ["member", "guardian", "student"],
    });
  });
});
