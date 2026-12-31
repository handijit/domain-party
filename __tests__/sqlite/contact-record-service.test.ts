import { defineTable } from "@handijitcom/data";
import {
  createImportBatchStore,
  importBatchTableSql,
  openDatabase,
} from "@handijitcom/data/node";
import {
  createDataContext,
  createStore,
  migrateDataTables,
} from "@handijitcom/data/sqlite";
import {
  defineRecord,
  serviceRecordOps,
  type RecordServiceImportStep,
  type RecordServiceQuery,
  type RecordServiceRow,
} from "@handijitcom/engine-kit";
import { describe, expect, test } from "vitest";

import type { AccountId, ContactId } from "../../lib/index";
import { contactFields, contactFilters, openItemsOnSql } from "../../lib/index";
import type { ContactRecordServiceOptions } from "../../lib/sqlite";
import {
  contactPersonRecordService,
  contactRecordService,
  createPartyStore,
  migratePartySchema,
  tagRecordService,
} from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { cpuMs } from "../support/cpu";
import { k, openStore, r } from "../support/db";
import { refusal } from "../support/refusals";

const TODAY = "2026-11-12";
const KINDS = {
  person: { entity: "person", accountKind: "person" },
  company: { entity: "company", accountKind: "corporate" },
  supplier: { kind: "supplier" },
} as const;

type Values = Readonly<Record<string, unknown>>;

/** A record service over a fresh store, with the calls a screen makes. */
const open = (
  options: Partial<ContactRecordServiceOptions> = {},
  setup?: (db: ReturnType<typeof openStore>) => void
) => {
  const opened = openStore({ cash: createMemoryCashBridge() });
  setup?.(opened);
  const service = contactRecordService(opened.store, {
    context: opened.data,
    today: () => TODAY,
    keyedBy: "account",
    kinds: KINDS,
    ...options,
  });
  const row = (id: string) => service.get(id) as RecordServiceRow;
  const add = (values: Values) =>
    service.save({ id: null, version: null, values: values as never }, null);
  const change = (id: string, values: Values, version = row(id).version) =>
    service.save({ id, version, values: values as never }, service.get(id));
  const list = (query: Partial<RecordServiceQuery> = {}) =>
    service.list({
      search: "",
      filters: {},
      sort: { field: "name", direction: "asc" },
      offset: 0,
      limit: 50,
      ...query,
    });
  const names = (query: Partial<RecordServiceQuery> = {}) =>
    list(query).rows.map((found) => found["name"]);
  const owe = (accountId: unknown, amount: number, dueOn?: string) =>
    opened.store.ledger.setOpeningBalance({
      accountId: accountId as AccountId,
      date: "2026-11-01",
      amount: k(amount),
      ...(dueOn === undefined ? {} : { dueOn }),
    });
  return { ...opened, service, row, add, change, list, names, owe };
};

// Guard: a kind was read back only from what no other kind had; of two sharing a trait the first
// was shown, and the next save wrote it.
describe("kinds that share a trait", () => {
  test.each([
    [
      "what the card and the account say",
      {
        person: { kind: "customer", entity: "person", accountKind: "person" },
        company: { kind: "customer", entity: "company", accountKind: "person" },
        supplier: { kind: "supplier", entity: "company" },
        carrier: { kind: "supplier", entity: "person" },
      },
    ],
    [
      "a default that another kind names",
      { firm: { kind: "customer" }, person: { entity: "person" } },
    ],
    [
      "one role and more",
      {
        guest: { roles: ["guest"] },
        host: { roles: ["guest", "host"] },
        guide: { roles: ["guest"], entity: "person" },
      },
    ],
  ] as const)("are told apart by %s", (_, kinds) => {
    for (const keyedBy of ["account", "contact"] as const)
      for (const openAccount of keyedBy === "contact"
        ? [true, false]
        : [true]) {
        const { add, change, row, service } = open({
          kinds,
          keyedBy,
          openAccount,
        });
        for (const kind of Object.keys(kinds)) {
          const id = add({ name: kind, kind });
          expect(row(id)["kind"]).toBe(kind);
          change(id, { name: `${kind} 2` });
          expect(row(id)["kind"]).toBe(kind);
          expect(service.find("name", `${kind} 2`)).toEqual([id]);
        }
      }
  });

  test("are refused when nothing tells them apart", () => {
    expect(() =>
      open({ kinds: { firm: {}, dealer: { kind: "customer" } } })
    ).toThrow(/"firm" and "dealer"/);
  });
});

test("finds a record by the card's own fields and by the engine's", () => {
  const w = open({
    keyedBy: "contact",
    extension: {
      from: "",
      finds: {
        city: (value) => ({ sql: "c.city = ?", params: [value] }),
      },
    },
  });
  const values = {
    name: "Işık Ltd",
    code: "M-7",
    person_no: "77",
    tax_number: "1234567890",
    city: "Bursa",
  };
  const id = w.add(values);
  w.add({ name: "Başka" });
  for (const [field, value] of Object.entries(values))
    expect(w.service.find(field, value)).toEqual([id]);
  for (const field of ["person_no", "tax_number", "phone"])
    expect(w.service.find(field, "")).toEqual([]);
  expect(w.service.find("name", "IŞIK LTD")).toEqual([id]);
  const mailed = w.add({ name: "Postalı", email: "Info@Ada.com" });
  for (const email of ["info@ada.com", " İNFO@ADA.COM ", "Info@Ada.com"])
    expect(w.service.find("email", email)).toEqual([mailed]);
  for (const email of ["", "info@ada.co"])
    expect(w.service.find("email", email)).toEqual([]);
  expect(w.service.find("notes", "x")).toBeUndefined();
});

describe("a record that is an account", () => {
  test("keeps the card, its account's terms and its devir in one save", () => {
    const { row, add, change, store, service } = open({ roles: ["vip"] });
    const id = add({
      name: "Ece Yılmaz",
      kind: "person",
      phone: "0532 900 00 07",
      tax_number: "10000000146",
      e_invoice: true,
      birth_date: "1990-05-01",
      status: "active",
      lifecycle: null,
      credit_limit: 500_000,
      due_days: 30,
      opening_balance: 12_000,
      role_vip: true,
    });
    const saved = row(id);
    expect(saved).toMatchObject({
      id,
      account_id: id,
      kind: "person",
      phone: "+905329000007",
      e_invoice: true,
      birth_date: "1990-05-01",
      role_vip: true,
      currency: "TRY",
      credit_limit: 500_000,
      due_rule: "days",
      due_days: 30,
      balance: 12_000,
      opening_balance: 12_000,
      opening_payable: 0,
      is_debtor: true,
      is_overdue: false,
      is_over_limit: false,
      last_movement: TODAY,
      deleted_at: null,
    });
    expect(Object.keys(saved)).not.toContain("contact_version");
    expect(service.contactOf(id)).toBe(saved["contact_id"]);
    expect(service.idOf(saved["contact_id"] as string)).toBe(id);
    expect(service.idOf("yok")).toBeNull();
    expect(store.accounts.get(id as AccountId)).toMatchObject({
      kind: "person",
      creditLimit: 500_000,
      dueRule: { kind: "days", days: 30 },
    });

    change(id, {
      name: "Ece Şahin",
      role_vip: false,
      due_days: null,
      credit_limit: null,
      phone: null,
      opening_balance: 15_000,
    });
    expect(row(id)).toMatchObject({
      name: "Ece Şahin",
      kind: "person",
      role_vip: false,
      phone: null,
      due_days: null,
      credit_limit: null,
      balance: 15_000,
    });
    // The devir was replaced, on its first day.
    expect(
      store.ledger.accountStatement({ accountId: id as AccountId }).rows
    ).toMatchObject([{ date: TODAY, debit: 15_000 }]);
  });

  test("a changed kind changes the roles and the account's kind it stands for, no other role", () => {
    const { row, add, change, store } = open({
      kinds: {
        guest: { roles: ["guest"], accountKind: "person" },
        agency: { roles: ["agency"], entity: "company" },
      },
    });
    const id = add({ name: "Ece" });
    const contactId = row(id)["contact_id"] as ContactId;
    const contact = store.contacts.get(contactId);
    store.contacts.save({
      id: contactId,
      version: contact?.version as number,
      kind: "customer",
      roles: ["guest", "owner"],
    });
    change(id, { kind: "agency" });
    expect(row(id)["kind"]).toBe("agency");
    expect(store.contacts.get(contactId)).toMatchObject({
      roles: ["agency", "owner"],
      entity: "company",
    });
    expect(store.accounts.get(id as AccountId)?.kind).toBeNull();
    expect(() => change(id, { kind: "yok" })).toThrow(TypeError);
  });

  test("Önceki borcumuz is the devir's other side; the two are not written together", () => {
    const { row, add, change } = open();
    const id = add({
      name: "Ada",
      kind: "supplier",
      opening_balance: 0,
      opening_payable: 40_000,
    });
    expect(row(id)).toMatchObject({
      balance: -40_000,
      opening_balance: 0,
      opening_payable: 40_000,
      is_debtor: false,
    });
    // The empty other side leaves it; its own side takes it back.
    change(id, { opening_balance: null });
    expect(row(id)["opening_payable"]).toBe(40_000);
    change(id, { opening_balance: 5_000 });
    expect(row(id)).toMatchObject({
      opening_balance: 5_000,
      opening_payable: 0,
      balance: 5_000,
    });
    change(id, { opening_balance: null });
    expect(row(id)["balance"]).toBe(0);
    expect(
      refusal(() => change(id, { opening_balance: 100, opening_payable: 100 }))
    ).toMatchObject({ code: "INVALID", fields: ["opening_payable"] });
  });

  describe("a devir corrected on a later day", () => {
    const on = (options: Partial<ContactRecordServiceOptions> = {}) => {
      let today = "2026-12-01";
      const w = open({ today: () => today, ...options });
      const go = (day: string): void => {
        today = day;
        w.setNow(`${day}T07:00:00.000Z`);
      };
      go(today);
      const owed = (day: string) =>
        w.db
          .prepare(
            `SELECT side, date, due_date, open_amount FROM ${openItemsOnSql("?")}`
          )
          .all(day)
          .map((item) => [
            item["side"],
            item["date"],
            item["due_date"],
            item["open_amount"],
          ]);
      const rows = (id: string) =>
        w.store.ledger
          .accountStatement({ accountId: id as AccountId })
          .rows.map(({ date, debit, credit }) => [date, debit - credit]);
      const payOn = (id: string, dueOn: string): void => {
        const [debt] = w.store.ledger.openDebts({ accountId: id as AccountId });
        w.store.ledger.setDue({
          movementId: debt?.movement.id as never,
          dueOn,
        });
      };
      return { ...w, go, owed, rows, payOn };
    };

    test("keeps its own day; the difference is the day's of the correction", () => {
      const w = on();
      const id = w.add({ name: "Ada", opening_balance: 100_000 });
      const [first] = w.owed("2026-12-01") as [unknown[]];
      w.payOn(id, "2026-12-20");
      w.go("2026-12-10");
      w.change(id, { opening_balance: 80_000 });
      expect(w.owed("2026-12-09")).toEqual([first]);
      expect(w.owed("2026-12-10")).toEqual([[...first.slice(0, 3), 80_000]]);
      expect(w.rows(id)).toEqual([
        ["2026-12-01", 100_000],
        ["2026-12-10", -20_000],
      ]);
      expect(
        w.store.ledger.openDebts({ accountId: id as AccountId })
      ).toMatchObject([{ dueOn: "2026-12-20" }]);
      expect(w.store.ledger.openingBalance(id as AccountId)).toMatchObject({
        amount: 80_000,
        date: "2026-12-01",
      });
      // Corrected again: the same day leaves one row, a later one its own; the age stays.
      w.change(id, { opening_balance: 70_000 });
      w.go("2026-12-15");
      w.change(id, { opening_balance: 75_000 });
      expect(w.rows(id)).toEqual([
        ["2026-12-01", 100_000],
        ["2026-12-10", -30_000],
        ["2026-12-15", 5_000],
      ]);
      expect(w.owed("2026-12-15")).toEqual([[...first.slice(0, 3), 75_000]]);
      w.go("2026-12-20");
      w.change(id, { opening_balance: 0 });
      expect(w.owed("2026-12-19")).toEqual([[...first.slice(0, 3), 75_000]]);
      expect(w.owed("2026-12-20")).toEqual([]);
      expect(w.store.ledger.rebuildBalances().fixed).toBe(0);
    });

    test("on its own day it leaves no trace", () => {
      const w = on();
      const id = w.add({ name: "Ada", opening_balance: 100_000 });
      w.change(id, { opening_balance: 80_000 });
      expect(w.rows(id)).toEqual([["2026-12-01", 80_000]]);
    });

    test("to the other side, of the same amount too", () => {
      const w = on();
      const id = w.add({ name: "Ada", opening_balance: 100_000 });
      w.payOn(id, "2026-12-20");
      const before = w.owed("2026-12-09");
      w.go("2026-12-10");
      w.change(id, { opening_balance: 0, opening_payable: 100_000 });
      expect(w.owed("2026-12-09")).toEqual(before);
      expect(w.owed("2026-12-10")).toMatchObject([
        ["credit", "2026-12-01", expect.any(String), 100_000],
      ]);
      expect(w.rows(id)).toEqual([
        ["2026-12-01", 100_000],
        ["2026-12-10", -200_000],
      ]);
      // What we owe has no payment day.
      expect(
        w.db
          .prepare(
            `SELECT 1 FROM party_item_due d JOIN party_movement m ON m.id = d.movement_id
             WHERE d.deleted_at IS NULL AND m.side = 'credit'`
          )
          .all()
      ).toEqual([]);
      w.go("2026-12-12");
      w.change(id, { opening_balance: 50_000, opening_payable: 0 });
      expect(w.rows(id).at(-1)).toEqual(["2026-12-12", 150_000]);
      expect(w.row(id)["balance"]).toBe(50_000);
    });

    test("of a foreign account keeps its rate, and the lira of the days before", () => {
      const w = on({
        currencies: ["TRY", "USD"],
        rateOf: (_, day) => (day === "2026-12-01" ? r(40_000_000) : null),
      });
      const id = w.add({
        name: "Ece",
        currency: "USD",
        opening_balance: 10_000,
      }) as AccountId;
      const at = (asOf: string) => w.store.ledger.balance(id, { asOf });
      const before = at("2026-12-09");
      expect(before).toMatchObject({ balance: 10_000, balanceBase: 400_000 });
      w.go("2026-12-10");
      w.change(id, { opening_balance: 8_000 });
      expect(at("2026-12-09")).toEqual(before);
      expect(at("2026-12-10")).toMatchObject({
        balance: 8_000,
        balanceBase: 320_000,
      });
      expect(w.store.ledger.openingBalance(id)).toMatchObject({
        rate: 40_000_000,
        rateDate: "2026-12-01",
      });
    });
  });

  test("a refusal names the record's own fields and writes nothing", () => {
    const { add, change, row, list } = open();
    const id = add({ name: "Ece" });
    expect(refusal(() => add({ name: "", tax_number: "123" }))).toMatchObject({
      code: "INVALID",
      fields: ["name", "tax_number"],
    });
    expect(refusal(() => change(id, { parent_account: "yok" }))).toMatchObject({
      fields: ["parent_account"],
    });
    expect(refusal(() => change(id, { contact_group: "yok" }))).toMatchObject({
      fields: ["contact_group"],
    });
    expect(refusal(() => change(id, { name: "A" }, 9))).toMatchObject({
      name: "DataError",
      code: "VERSION_CONFLICT",
    });
    expect(refusal(() => change("yok", { name: "A" }, 1))).toMatchObject({
      code: "NOT_FOUND",
      reason: "accountNotFound",
    });
    expect(list().total).toBe(1);
    expect(row(id)["version"]).toBe(1);
  });

  test("an emptied parent and emptied tags are taken off", () => {
    const { add, change, row, store } = open();
    const tag = store.tags.save({ name: "Sadık" });
    const parent = add({ name: "Çınar Holding" });
    const id = add({ name: "Ece", parent_account: parent, tags: [tag.id] });
    expect(row(id)).toMatchObject({ parent_account: parent, tags: [tag.id] });
    change(id, { parent_account: null, tags: null });
    expect(row(id)).toMatchObject({ parent_account: null, tags: [] });
  });

  test("the due rule as a rule: end of month, a day of the month, none", () => {
    const { add, change, row } = open();
    const id = add({ name: "Ece", due_rule: "month-end-plus", due_value: 10 });
    expect(row(id)).toMatchObject({
      due_rule: "month-end-plus",
      due_value: 10,
      due_days: null,
    });
    change(id, { due_rule: "day-of-month" });
    expect(row(id)).toMatchObject({ due_rule: "day-of-month", due_value: 10 });
    change(id, { due_value: 15 });
    expect(row(id)).toMatchObject({ due_rule: "day-of-month", due_value: 15 });
    change(id, { due_rule: null });
    expect(row(id)).toMatchObject({ due_rule: null, due_value: null });
    const without = add({ name: "Can", due_value: 5 });
    expect(row(without)["due_rule"]).toBeNull();
  });

  test("the account's currency is chosen; a foreign devir takes the day's rate", () => {
    const { add, change, row, store } = open({
      currencies: ["TRY", "USD", "EUR"],
      rateOf: (currency) => (currency === "USD" ? r(41_000_000) : null),
    });
    const id = add({ name: "Ece", currency: "USD", opening_balance: 10_000 });
    expect(row(id)).toMatchObject({ currency: "USD", balance: 10_000 });
    change(id, { opening_balance: 20_000 });
    expect(
      store.ledger.findSourceDebt({
        accountId: id as AccountId,
        sourceType: "party.account",
        sourceId: id,
      })
    ).toMatchObject({ amount: 20_000, rate: 41_000_000, rateDate: TODAY });
    change(id, { opening_balance: 0 });
    // An account that was ever moved keeps its currency; an unused one may change it.
    expect(refusal(() => change(id, { currency: "TRY" }))).toMatchObject({
      fields: ["currency"],
    });
    const unused = add({ name: "Ali", currency: "USD" });
    change(unused, { currency: "TRY", opening_balance: 3_000 });
    expect(row(unused)).toMatchObject({ currency: "TRY", balance: 3_000 });
    for (const field of ["opening_balance", "opening_payable"])
      expect(
        refusal(() => add({ name: "Can", currency: "EUR", [field]: 1 }))
      ).toMatchObject({ fields: [field] });
    const silent = open({ currencies: ["TRY", "USD"] });
    expect(
      refusal(() =>
        silent.add({ name: "Can", currency: "USD", opening_balance: 1 })
      )
    ).toMatchObject({ fields: ["opening_balance"] });
  });

  test("removed, it comes back; with a movement it stays; taken back, its devir goes too", () => {
    const { service, add, row, list, store } = open();
    const id = add({ name: "Ece" });
    const removed = service.remove({ id, version: 1 }, row(id));
    expect(removed).toMatchObject({ id, name: "Ece", version: 2 });
    expect(service.get(id)).toBeNull();
    const back = service.restore({ id, version: 2 });
    expect(back).toMatchObject({ id, name: "Ece", deleted_at: null });
    expect(refusal(() => service.restore({ id: "yok", version: 1 }))).toEqual({
      code: "NOT_FOUND",
      reason: "accountNotFound",
    });

    const owing = add({ name: "Can", opening_balance: 5_000 });
    expect(
      refusal(() => service.remove({ id: owing, version: 1 }, row(owing)))
    ).toMatchObject({ code: "BLOCKED" });
    service.undoInsert({ id: owing, version: 1 }, row(owing));
    expect(service.get(owing)).toBeNull();
    expect(list().total).toBe(1);
    expect(store.ledger.receivables().count).toBe(0);
  });

  test("a contact with a family's account first is still its own account's record", () => {
    const { store, service, list } = open();
    const contact = store.contacts.save({
      kind: "customer",
      name: "Ece",
      openAccount: false,
    });
    const family = store.accounts.save({
      contactId: contact.id,
      kind: "family",
    });
    expect(list().rows.map((found) => found.id)).toEqual([family.id]);
    const own = store.accounts.save({ contactId: contact.id });
    expect(service.idOf(contact.id)).toBe(own.id);
    expect(list().rows.map((found) => found.id)).toEqual([own.id]);
  });
});

describe("the list", () => {
  const shop = () => {
    const w = open({ kinds: KINDS, roles: ["vip"] });
    const { store } = w;
    const group = store.groups.save({ name: "Toptan" });
    const tag = store.tags.save({ name: "Sadık" });
    const parent = w.add({
      name: "Çınar Holding",
      kind: "company",
      city: "İzmir",
    });
    const ece = w.add({
      name: "Ece Yılmaz",
      kind: "person",
      phone: "0532 900 12 34",
      city: "Ankara",
      parent_account: parent,
      contact_group: group.id,
      tags: [tag.id],
      source: "Tavsiye",
      credit_limit: 10_000,
      role_vip: true,
    });
    const ali = w.add({
      name: "Ali Kaya",
      kind: "supplier",
      phone: "0533 111 56 78",
    });
    w.owe(ece, 30_000, "2026-11-05");
    w.owe(parent, 20_000);
    return { ...w, group, tag, parent, ece, ali };
  };

  test("finds by a word's start and by a phone's last four digits", () => {
    const { names } = shop();
    expect(names({ search: "yıl" })).toEqual(["Ece Yılmaz"]);
    expect(names({ search: "1234" })).toEqual(["Ece Yılmaz"]);
    expect(names({ search: "5678" })).toEqual(["Ali Kaya"]);
    expect(names({ search: "234" })).toEqual([]);
    expect(names({ search: "ece 5678" })).toEqual([]);
  });

  test("finds by a phone as it is typed, whole or in part", () => {
    const { names } = shop();
    for (const search of [
      "0533 111 56 78",
      "05331115678",
      "533 111 56 78",
      "+90 (533) 111 56 78",
      "0090 533 1115678",
      "0533 111 5",
      "1115678",
      "0533",
      "05331",
      "Ali 0533",
      "Ali 05331115678",
      "ali 0533 111 56 78",
      "0533 111 56 78 kaya",
      "Kaya 5678",
    ])
      expect(names({ search })).toEqual(["Ali Kaya"]);
    // A short number is a code, not a piece of a phone; a phone nobody has finds nobody.
    expect(names({ search: "11156" })).toEqual([]);
    expect(names({ search: "Ece 0533 111 56 78" })).toEqual([]);
    expect(names({ search: "0533 999 99 99" })).toEqual([]);
  });

  // Guard: a list of people found the day of the last movement by reading every movement they have.
  test("finds the last movement without reading those before it", () => {
    const { add, data, row, store } = open({ keyedBy: "contact" });
    const post = (id: string, date: string, amount = 100) =>
      store.ledger.post({
        accountId: row(id)["account_id"] as AccountId,
        date,
        kind: "collection",
        side: "credit",
        amount: k(amount),
      });
    const [few, many] = [add({ name: "Az" }), add({ name: "Çok" })] as const;
    for (const id of [few, many]) {
      post(id, "2026-01-05");
      expect(row(id)["last_movement"]).toBe("2026-01-05");
      // The one taken back since is not the last.
      store.ledger.reverse(post(id, "2026-03-01").id);
      expect(row(id)["last_movement"]).toBe("2026-01-05");
    }
    // Copies of one movement: posting each would take the test's whole time.
    const { id: copied } = post(many, "2026-02-01");
    const columns = data.db
      .prepare("SELECT name FROM pragma_table_info('party_movement')")
      .all()
      .map((column) => String((column as { name: string }).name));
    data.db
      .prepare(
        `WITH RECURSIVE copy (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM copy WHERE n < 30000)
         INSERT INTO party_movement (${columns.join(", ")})
         SELECT ${columns.map((name) => (name === "id" ? "'7' || printf('%05d', n) || substr(id, 7)" : name)).join(", ")}
         FROM party_movement, copy WHERE id = ?`
      )
      .run(copied);
    const timed = (id: string): number => {
      const started = cpuMs();
      for (let n = 0; n < 50; n += 1)
        expect(row(id)["last_movement"]).not.toBeNull();
      return cpuMs() - started;
    };
    timed(few);
    const fewTook = timed(few);
    expect(row(many)["last_movement"]).toBe("2026-02-01");
    expect(timed(many)).toBeLessThan(fewTook * 5 + 25);
  }, 60_000);

  test("counts late only the parts of a debt past their days", () => {
    const { add, names, row, store } = open();
    const id = add({ name: "Taksitli" });
    store.ledger.setOpeningBalance({
      accountId: id as AccountId,
      date: "2026-01-01",
      amount: k(9_000),
      dueParts: [
        { dueOn: "2026-02-01", amount: k(3_000) },
        { dueOn: "2099-01-01", amount: k(6_000) },
      ],
    });
    const late = () => names({ filters: { overdue: true } as never });
    expect(row(id)).toMatchObject({ balance: 9_000, is_overdue: true });
    expect(late()).toEqual(["Taksitli"]);
    store.ledger.post({
      accountId: id as AccountId,
      date: "2026-02-01",
      kind: "collection",
      side: "credit",
      amount: k(3_000),
    });
    store.ledger.settle(id as AccountId);
    expect(row(id)).toMatchObject({ balance: 6_000, is_overdue: false });
    expect(late()).toEqual([]);
  });

  test("filters by each of the card's own filters", () => {
    const { names, group, tag, parent } = shop();
    const by = (filters: Values) => names({ filters: filters as never });
    expect(by({ kind: ["company", "supplier"] })).toEqual([
      "Ali Kaya",
      "Çınar Holding",
    ]);
    expect(by({ status: ["active"] })).toHaveLength(3);
    expect(by({ lifecycle: ["lead"] })).toEqual([]);
    expect(by({ source: ["Tavsiye"] })).toEqual(["Ece Yılmaz"]);
    expect(by({ parent: [parent] })).toEqual(["Ece Yılmaz"]);
    expect(by({ group: [group.id] })).toEqual(["Ece Yılmaz"]);
    expect(by({ tag: [tag.id] })).toEqual(["Ece Yılmaz"]);
    expect(by({ role: ["vip"] })).toEqual(["Ece Yılmaz"]);
    expect(by({ currency: ["TRY"] })).toHaveLength(3);
    expect(by({ debtor: true })).toEqual(["Çınar Holding", "Ece Yılmaz"]);
    expect(by({ debtor: false })).toEqual(["Ali Kaya"]);
    expect(by({ overdue: true })).toEqual(["Ece Yılmaz"]);
    expect(by({ "over-limit": true })).toEqual(["Ece Yılmaz"]);
    expect(
      by({ "last-movement": { from: "2026-11-01", to: "2026-11-01" } })
    ).toHaveLength(2);
    expect(by({ "last-movement": { from: "2026-11-02" } })).toEqual([]);
    expect(by({ "last-movement": { to: "2026-11-02" } })).toHaveLength(2);
    // A filter that chooses nothing leaves the list whole.
    expect(
      by({
        kind: [],
        role: [],
        tag: [],
        currency: [],
        debtor: null,
        "last-movement": {},
      })
    ).toHaveLength(3);
    expect(by({ "last-movement": null })).toHaveLength(3);
    expect(by({ kind: "person" })).toHaveLength(3);
    expect(() => by({ yok: ["x"] })).toThrow(TypeError);
  });

  test("sorts by its columns, a card without the value last", () => {
    const { names } = shop();
    const by = (field: string, direction: "asc" | "desc" = "asc") =>
      names({ sort: { field, direction } });
    expect(by("name")).toEqual(["Ali Kaya", "Çınar Holding", "Ece Yılmaz"]);
    expect(by("name", "desc")).toEqual([
      "Ece Yılmaz",
      "Çınar Holding",
      "Ali Kaya",
    ]);
    expect(by("city")).toEqual(["Ece Yılmaz", "Çınar Holding", "Ali Kaya"]);
    expect(by("city", "desc")).toEqual([
      "Çınar Holding",
      "Ece Yılmaz",
      "Ali Kaya",
    ]);
    expect(by("phone")[0]).toBe("Ece Yılmaz");
    expect(by("code")).toEqual(["Çınar Holding", "Ece Yılmaz", "Ali Kaya"]);
    expect(by("balance", "desc")).toEqual([
      "Ece Yılmaz",
      "Çınar Holding",
      "Ali Kaya",
    ]);
    expect(by("overdue", "desc")[0]).toBe("Ece Yılmaz");
    expect(by("last_movement").at(-1)).toBe("Ali Kaya");
    expect(by("notes")).toEqual(by("name"));
  });

  test("pages, with the count over every page", () => {
    const { list } = shop();
    const page = list({ offset: 1, limit: 1 });
    expect(page.rows.map((found) => found["name"])).toEqual(["Çınar Holding"]);
    expect(page.total).toBe(3);
  });
});

describe("a record that is a contact", () => {
  const CURRENCIES = ["TRY", "HAS-G", "USD"];

  test("has its accounts' amounts by currency, a devir in each", () => {
    const { add, change, row, store, list, names, service } = open({
      keyedBy: "contact",
      currencies: CURRENCIES,
      rateOf: () => r(41_000_000),
    });
    const id = add({
      name: "Ece Yılmaz",
      opening_balance: 10_000,
      // Gold is kept to the milligram: 1,250 g at the field's four digits.
      opening_balance_has_g: 12_500,
    });
    expect(row(id)).toMatchObject({
      id,
      contact_id: id,
      balance: 10_000,
      balance_has_g: 12_500,
      balance_usd: 0,
      opening_balance_has_g: 12_500,
      opening_payable_usd: 0,
    });
    expect(store.accounts.forContact(id as ContactId)).toHaveLength(2);
    change(id, { opening_payable_usd: 5_000 });
    expect(row(id)).toMatchObject({ balance_usd: -5_000, balance: 10_000 });
    expect(
      refusal(() => change(id, { opening_balance_has_g: 12_505 }))
    ).toMatchObject({ fields: ["opening_balance_has_g"] });
    add({ name: "Ali Kaya" });
    expect(
      names({ sort: { field: "balance_has_g", direction: "desc" } })
    ).toEqual(["Ece Yılmaz", "Ali Kaya"]);
    expect(
      list({ filters: { currency: ["USD"] } }).rows.map((found) => found.id)
    ).toEqual([id]);
    expect(service.idOf(id)).toBe(id);
    expect(service.contactOf(id)).toBe(id);
    expect(refusal(() => service.contactOf("yok"))).toMatchObject({
      reason: "contactNotFound",
    });
  });

  test("a card without an account lists; an empty devir opens none", () => {
    const { add, change, row, store, service } = open({
      keyedBy: "contact",
      openAccount: false,
    });
    const parent = add({ name: "Çınar" });
    const id = add({
      name: "Ece",
      opening_balance: 0,
      credit_limit: 9_000,
      parent_account: parent,
    });
    expect(row(id)).toMatchObject({
      account_id: null,
      balance: 0,
      currency: "TRY",
      credit_limit: 9_000,
      parent_account: parent,
      last_movement: null,
    });
    expect(store.accounts.forContact(id as ContactId)).toEqual([]);
    change(id, { opening_balance: 4_000 });
    const account = row(id)["account_id"];
    expect(row(id)).toMatchObject({ balance: 4_000, credit_limit: 9_000 });
    expect(store.accounts.forContact(id as ContactId)).toHaveLength(1);
    expect(account).not.toBeNull();
    service.undoInsert({ id, version: row(id).version }, row(id));
    expect(service.get(id)).toBeNull();

    const other = add({ name: "Can" });
    service.remove({ id: other, version: 1 }, row(other));
    expect(service.restore({ id: other, version: 2 })).toMatchObject({
      id: other,
      account_id: null,
    });
    expect(
      refusal(() => service.restore({ id: "yok", version: 1 }))
    ).toMatchObject({ code: "NOT_FOUND" });
  });
});

test("a contact's record the engine no longer finds is not restored", () => {
  const { service } = open({
    keyedBy: "contact",
    extension: { from: "", contactOf: () => null },
  });
  expect(
    refusal(() => service.restore({ id: "yok", version: 1 }))
  ).toMatchObject({ reason: "contactNotFound" });
});

describe("every account a record", () => {
  test("a family's and a flat's account beside the contact's own", () => {
    const w = open({
      accounts: "all",
      kinds: {
        person: { entity: "person", accountKind: "person" },
        family: { accountKind: "family" },
        unit: { accountKind: "unit" },
      },
    });
    const { add, change, row, names, store, service, owe } = w;
    const own = add({
      name: "Ece Yılmaz",
      kind: "person",
      phone: "0532 900 12 34",
    });
    const contact = row(own)["contact_id"] as ContactId;
    const flat = add({
      name: "Daire 12",
      kind: "unit",
      contact,
      phone: null,
      opening_balance: 7_000,
    });
    expect(row(flat)).toMatchObject({
      name: "Daire 12",
      kind: "unit",
      contact_id: contact,
      phone: "+905329001234",
      balance: 7_000,
    });
    expect(row(own)).toMatchObject({
      name: "Ece Yılmaz",
      kind: "person",
      balance: 0,
    });
    expect(names()).toHaveLength(2);
    expect(names({ search: "daire" })).toEqual(["Daire 12"]);
    expect(service.idOf(contact)).toBe(own);

    change(flat, { name: "Daire 14" });
    expect(store.contacts.get(contact)?.name).toBe("Ece Yılmaz");
    expect(row(flat)["name"]).toBe("Daire 14");
    change(own, { name: "Ece Şahin" });
    expect(row(own)["name"]).toBe("Ece Şahin");

    // The flat handed over: its own account opens for the new owner, the debt stays where it is.
    const next = add({ name: "Can Demir", kind: "person" });
    const again = add({
      name: "Daire 14",
      kind: "unit",
      contact: row(next)["contact_id"],
    });
    expect(row(again)["balance"]).toBe(0);
    expect(row(flat)["balance"]).toBe(7_000);

    // Removing one account of several leaves the card and its others.
    const removed = service.remove(
      { id: again, version: row(again).version },
      row(again)
    );
    expect(service.get(next)).not.toBeNull();
    const back = service.restore({
      id: again,
      version: (removed as RecordServiceRow).version,
    });
    expect(back).toMatchObject({ id: again, name: "Daire 14" });
    service.undoInsert({ id: flat, version: row(flat).version }, row(flat));
    expect(service.get(flat)).toBeNull();
    expect(service.get(own)).not.toBeNull();
    // The last account goes with its card.
    const last = service.remove(
      { id: own, version: row(own).version },
      row(own)
    );
    expect(store.contacts.get(contact)).toBeNull();
    expect(
      service.restore({ id: own, version: (last as RecordServiceRow).version })
    ).toMatchObject({ id: own });
    expect(
      refusal(() => add({ name: "Daire 1", kind: "unit", contact: "yok" }))
    ).toMatchObject({ code: "INVALID", fields: ["contact"] });
    owe(own, 1);
    expect(names({ filters: { debtor: true } })).toEqual(["Ece Şahin"]);
  });

  test("a family's account that is the contact's only one names the card too", () => {
    const { add, change, row, store } = open({
      accounts: "all",
      kinds: {
        person: { accountKind: "person" },
        family: { accountKind: "family" },
      },
    });
    const id = add({ name: "Kaya ailesi", kind: "family" });
    change(id, { name: "Kaya ve Demir" });
    expect(row(id)["name"]).toBe("Kaya ve Demir");
    expect(store.contacts.get(row(id)["contact_id"] as ContactId)?.name).toBe(
      "Kaya ve Demir"
    );
  });
});

describe("the engine's own row beside the card", () => {
  const CLIENT = defineTable({
    name: "salon_client",
    prefix: "salon_",
    class: "main",
    columns: {
      contact_id: { type: "text", references: "party_contact" },
      client_no: { type: "integer" },
      warn: { type: "integer" },
    },
    description: "A salon's own fields of a client.",
  });
  const withClients = (keys: { id?: string } = {}) => {
    let clients: ReturnType<typeof createStore>;
    const asked: unknown[] = [];
    const w = open({}, ({ data }) => {
      data.db.exec(
        `CREATE TABLE salon_client (id TEXT PRIMARY KEY, version INTEGER NOT NULL,
             created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
             contact_id TEXT NOT NULL REFERENCES party_contact (id), client_no INTEGER NOT NULL,
             warn INTEGER NOT NULL DEFAULT 0, search TEXT NOT NULL DEFAULT '')`
      );
      clients = createStore(data, CLIENT);
    });
    const clientOf = (contactId: string, isRemoved = false) =>
      w.data.db
        .prepare(
          `SELECT id, version, contact_id FROM salon_client WHERE contact_id = ? AND deleted_at IS ${isRemoved ? "NOT " : ""}NULL`
        )
        .get(contactId) as { id: string; version: number };
    const service = contactRecordService(w.store, {
      context: w.data,
      today: () => TODAY,
      keyedBy: "account",
      kinds: { person: {} },
      extension: {
        select: "s.client_no AS client_no, s.warn AS warn",
        from: "JOIN salon_client s ON s.contact_id = c.id AND s.deleted_at IS NULL",
        version: "s.version",
        search: "s.client_no",
        read: (found) => ({ warn: found["warn"] === 1 }),
        save: ({ contactId, accountId }, { values }, previous) => {
          asked.push([contactId, accountId, previous === null]);
          const given = {
            client_no: values["client_no"] ?? previous?.["client_no"] ?? 0,
            warn: values["warn"] === true ? 1 : 0,
          } as never;
          if (previous === null)
            clients.insert({
              contact_id: contactId,
              ...(given as object),
            } as never);
          else {
            const client = clientOf(contactId);
            clients.update(client.id, client.version, given);
          }
        },
        remove: ({ contactId }) => {
          const client = clientOf(contactId);
          clients.remove(client.id, client.version);
        },
        restore: ({ contactId, accountId, id }) => {
          asked.push(["restore", accountId === id || keys.id !== undefined]);
          const client = clientOf(contactId, true);
          clients.restore(client.id, client.version);
        },
        filters: {
          warned: (value) =>
            typeof value === "boolean"
              ? { sql: value ? "s.warn = 1" : "s.warn = 0", params: [] }
              : null,
        },
        sorts: { client_no: "s.client_no" },
        ...(keys.id === undefined
          ? {}
          : {
              id: keys.id,
              contactOf: (id: string) =>
                (
                  w.data.db
                    .prepare("SELECT contact_id FROM salon_client WHERE id = ?")
                    .get(id) as { contact_id: ContactId } | undefined
                )?.contact_id ?? null,
            }),
      },
    });
    return { ...w, service, asked };
  };
  const query = {
    search: "",
    filters: {},
    sort: { field: "client_no", direction: "desc" },
    offset: 0,
    limit: 10,
  } as const;

  test("is read, written, removed, restored, filtered, sorted and searched with it", () => {
    const { service, asked } = withClients();
    const add = (name: string, client_no: number, warn = false) =>
      service.save(
        { id: null, version: null, values: { name, client_no, warn } },
        null
      );
    const ece = add("Ece", 101, true);
    add("Can", 102);
    expect(asked[0]).toMatchObject([expect.any(String), ece, true]);
    const row = service.get(ece) as RecordServiceRow;
    expect(row).toMatchObject({ client_no: 101, warn: true, version: 2 });
    // A change of the engine's row alone is a new version of the record.
    service.save({ id: ece, version: 2, values: { client_no: 201 } }, row);
    const changed = service.get(ece) as RecordServiceRow;
    expect(changed).toMatchObject({ client_no: 201, warn: false });
    expect(changed.version).toBeGreaterThan(2);
    expect(
      refusal(() =>
        service.save({ id: ece, version: 2, values: { client_no: 1 } }, row)
      )
    ).toMatchObject({ code: "VERSION_CONFLICT" });
    const names = (more: object) =>
      service.list({ ...query, ...more }).rows.map((found) => found["name"]);
    expect(names({})).toEqual(["Ece", "Can"]);
    expect(names({ search: "102" })).toEqual(["Can"]);
    expect(names({ filters: { warned: true } })).toEqual([]);
    expect(names({ filters: { warned: null } })).toHaveLength(2);
    const removed = service.remove(
      { id: ece, version: changed.version },
      changed
    ) as RecordServiceRow;
    expect(service.get(ece)).toBeNull();
    expect(
      service.restore({ id: ece, version: removed.version })
    ).toMatchObject({ client_no: 201, name: "Ece" });
  });

  test("the record may go by the engine's own id", () => {
    const { service } = withClients({ id: "s.id" });
    const id = service.save(
      { id: null, version: null, values: { name: "Ece", client_no: 7 } },
      null
    );
    const row = service.get(id) as RecordServiceRow;
    expect(id).not.toBe(row["account_id"]);
    expect(service.idOf(row["contact_id"] as string)).toBe(id);
    const removed = service.remove({ id, version: row.version }, row);
    expect(
      service.restore({ id, version: (removed as RecordServiceRow).version })
    ).toMatchObject({ id, client_no: 7 });
    expect(
      refusal(() => service.restore({ id: "yok", version: 1 }))
    ).toMatchObject({ code: "NOT_FOUND" });
  });

  test("a save that leaves the joined row out is the engine's mistake", () => {
    const { store, data } = withClients();
    const service = contactRecordService(store, {
      context: data,
      today: () => TODAY,
      keyedBy: "account",
      kinds: { person: {} },
      extension: {
        from: "JOIN salon_client s ON s.contact_id = c.id AND s.deleted_at IS NULL",
      },
    });
    expect(() =>
      service.save({ id: null, version: null, values: { name: "Ece" } }, null)
    ).toThrow("extension.save");
    expect(store.contacts.list().total).toBe(0);
  });
});

describe("the options", () => {
  test.each([
    ["keyedBy", { keyedBy: "card" }],
    ["every contact", { keyedBy: "contact", accounts: "all" }],
    ["no currency", { currencies: [] }],
    ["mixed decimals", { currencies: ["TRY", "HAS-G"] }],
    ["no kind", { kinds: {} }],
    ["an id without its card", { extension: { from: "", id: "s.id" } }],
    [
      "every account under another id",
      {
        accounts: "all",
        extension: { from: "", id: "s.id", contactOf: () => null },
      },
    ],
  ])("%s is a TypeError", (_name, options) => {
    expect(() => open(options as never)).toThrow(TypeError);
  });

  test("today must answer a day", () => {
    const { list } = open({ today: () => "bugün" });
    expect(() => list()).toThrow(TypeError);
  });

  test("a kind only one trait tells apart is told by it", () => {
    const { add, row } = open({ kinds: { customer: {} } });
    expect(row(add({ name: "Ece" }))["kind"]).toBe("customer");
    const quoted = open({
      kinds: { "vet's": { entity: "person" }, firm: { entity: "company" } },
    });
    expect(quoted.row(quoted.add({ name: "Ece" }))["kind"]).toBe("vet's");
    expect(quoted.row(quoted.add({ name: "Ada", kind: "firm" }))["kind"]).toBe(
      "firm"
    );
  });
});

describe("under engine-kit's record operations", () => {
  const RECORD = defineRecord({
    id: "account",
    module: "party",
    class: "main",
    channel: "party.account",
    terms: { one: "account", many: "account.plural" },
    fields: contactFields({
      kinds: [
        { value: "person", label: "Bireysel" },
        { value: "company", label: "Kurumsal" },
      ],
      opening: "both",
      terms: "days",
      parent: "account",
      tags: "tag",
    }),
    title: "name",
    list: {
      columns: [{ field: "name" }, { field: "balance", sortable: true }],
      defaultSort: { field: "name", direction: "asc" },
      filters: contactFilters([
        "kind",
        "tag",
        "debtor",
        "overdue",
        "last-movement",
      ]),
    },
    import: { key: "name", duplicates: ["phone", "tax_number"] },
    export: { columns: ["name", "kind", "phone", "opening_balance"] },
  });

  const openOps = () => {
    const db = openDatabase({
      path: ":memory:",
      migrations: [
        {
          version: 1,
          name: "party",
          up: (raw) => {
            migrateDataTables(raw);
            migratePartySchema(raw);
            raw.exec(importBatchTableSql());
          },
        },
      ],
    });
    const data = createDataContext(db.raw, { transaction: db.transaction });
    const store = createPartyStore(data, { cash: createMemoryCashBridge() });
    const service = contactRecordService(store, {
      context: data,
      today: () => TODAY,
      keyedBy: "account",
      kinds: { person: { entity: "person" }, company: { entity: "company" } },
    });
    const ops = serviceRecordOps(RECORD, service, {
      track: (_label, work) => data.transaction(work),
      transaction: (work) => data.transaction(work),
      batches: createImportBatchStore<RecordServiceImportStep>(db),
      refs: () => undefined,
    });
    const call = <T>(action: string, input?: unknown): T =>
      ops[`party.account:${action}`]?.(input) as T;
    const load = (...rows: string[][]) =>
      call<{ ok: boolean; report: Record<string, unknown> }>("import-commit", {
        fileName: "musteriler.xlsx",
        rows,
        mapping: { name: 0, phone: 1, opening_balance: 2 },
      });
    return { store, service, call, load };
  };
  const listed = (
    call: ReturnType<typeof openOps>["call"],
    query: object = {}
  ) => call<{ rows: RecordServiceRow[] }>("list", query).rows;

  test("saves, lists, sorts and filters through the channels", () => {
    const { call } = openOps();
    const saved = call<{ ok: boolean }>("save", {
      name: "Ece",
      kind: "person",
      opening_balance: 5_000,
    });
    expect(saved.ok).toBe(true);
    call("save", { name: "Ada", kind: "company" });
    expect(
      listed(call, { sort: { field: "balance", direction: "desc" } }).map(
        (row) => row["name"]
      )
    ).toEqual(["Ece", "Ada"]);
    expect(
      listed(call, { filters: { debtor: true } }).map((row) => row["name"])
    ).toEqual(["Ece"]);
  });

  test("an import's undo takes a new customer back with the devir, and a changed devir too", () => {
    const { call, load, store } = openOps();
    expect(load(["Ece", "0532 900 12 34", "150"]).ok).toBe(true);
    const [ece] = listed(call);
    expect(ece).toMatchObject({ balance: 15_000, phone: "+905329001234" });
    expect(load(["Ece", "0532 900 12 34", "250"], ["Can", "", "10"]).ok).toBe(
      true
    );
    expect(listed(call)).toHaveLength(2);
    expect(call("import-undo", 2)).toEqual({ ok: true, done: 2, skipped: [] });
    expect(listed(call)).toMatchObject([{ name: "Ece", balance: 15_000 }]);
    // Sold to since: the customer stays, with the reason.
    store.ledger.collect({
      accountId: ece?.id as AccountId,
      date: TODAY,
      amount: k(1_000),
      cashAccountId: "kasa",
      method: "Nakit",
    });
    expect(call("import-undo", 1)).toMatchObject({
      done: 0,
      skipped: [{ reason: expect.stringMatching(/hareket/i) as string }],
    });
  });
});

describe("a card's people and tags", () => {
  const people = () => {
    const w = open();
    const persons = contactPersonRecordService(w.store, {
      context: w.data,
      contacts: w.service,
    });
    const account = w.add({ name: "Çınar Oto" });
    const add = (values: Values) =>
      persons.save({ id: null, version: null, values: values as never }, null);
    const list = (query: Partial<RecordServiceQuery> = {}) =>
      persons.list({
        search: "",
        filters: {},
        sort: { field: "name", direction: "asc" },
        offset: 0,
        limit: 50,
        ...query,
      });
    return { ...w, persons, account, addPerson: add, listPersons: list };
  };

  test("a phone that is no Turkish number is kept and shown as it was typed", () => {
    const { row, add, addPerson, listPersons } = people();
    const card = add({ name: "Hans", phone: "+49 30 1234" });
    expect(row(card as string)["phone"]).toBe("+49 30 1234");
    addPerson({ account: card, name: "Greta", phone: "0850 12" });
    expect(listPersons().rows).toMatchObject([
      { name: "Greta", phone: "0850 12" },
    ]);
  });

  test("people are kept under the card's record, in Turkish order", () => {
    const { persons, account, addPerson, listPersons, add } = people();
    const zeki = addPerson({ account, name: "Zeki", phone: "0532 900 12 34" });
    addPerson({
      account,
      name: "Çağla",
      title: "Muhasebe",
      starts_on: "2026-01-01",
    });
    addPerson({ account, name: "Can" });
    addPerson({ account, name: "Can" });
    const names = (query: Partial<RecordServiceQuery> = {}) =>
      listPersons(query).rows.map((row) => row["name"]);
    expect(names()).toEqual(["Can", "Can", "Çağla", "Zeki"]);
    expect(names({ sort: { field: "name", direction: "desc" } })).toEqual([
      "Zeki",
      "Çağla",
      "Can",
      "Can",
    ]);
    expect(names({ sort: { field: "title", direction: "desc" } })[0]).toBe(
      "Can"
    );
    expect(names({ search: "1234" })).toEqual(["Zeki"]);
    expect(names({ filters: { account: [account] } })).toHaveLength(4);
    expect(names({ filters: { account: [] } })).toHaveLength(4);
    expect(names({ filters: { account: ["yok"] } })).toEqual([]);
    expect(names({ filters: { account: [add({ name: "Ada" })] } })).toEqual([]);
    expect(listPersons({ offset: 1, limit: 1 })).toMatchObject({
      total: 4,
      rows: [{ name: "Can", account }],
    });
    persons.save(
      { id: zeki, version: 1, values: { title: "Usta" } },
      persons.get(zeki)
    );
    expect(persons.get(zeki)).toMatchObject({
      account,
      title: "Usta",
      phone: "+905329001234",
      ends_on: null,
      deleted_at: null,
    });
    expect(persons.get("yok")).toBeNull();
    expect(
      refusal(() => addPerson({ account: "yok", name: "Ali" }))
    ).toMatchObject({ code: "NOT_FOUND" });
  });

  test("a person is found by name, phone and e-mail over an index", () => {
    const { persons, account, addPerson, add, service, db } = people();
    const ece = addPerson({
      account,
      name: "Işık  Çınar",
      phone: "0532 900 12 34",
      email: "Isik@Ada.com",
    });
    addPerson({ account, name: "Başka" });
    const other = add({ name: "Kapanan" });
    addPerson({ account: other, name: "Işık Çınar", email: "x@y.com" });
    for (const [field, value] of [
      ["name", " ISIK çınar "],
      ["phone", "+905329001234"],
      ["email", "ISIK@ada.com"],
    ] as const)
      expect(persons.find(field, value)).toContain(ece);
    expect(persons.find("name", "Işık Çınar")).toHaveLength(2);
    // A card that is gone takes its people with it.
    service.remove(
      { id: other, version: service.get(other)?.version as number },
      service.get(other) as RecordServiceRow
    );
    expect(persons.find("name", "Işık Çınar")).toEqual([ece]);
    for (const field of ["phone", "email"])
      expect(persons.find(field, "")).toEqual([]);
    expect(persons.find("title", "x")).toBeUndefined();
    for (const [clause, index] of [
      ["name_key = 'X'", "party_contact_person_name_idx"],
      [
        "lower(email) IN ('a', 'b') AND email <> ''",
        "party_contact_person_email_idx",
      ],
    ])
      expect(
        JSON.stringify(
          db
            .prepare(
              `EXPLAIN QUERY PLAN SELECT id FROM party_contact_person WHERE deleted_at IS NULL AND ${clause as string}`
            )
            .all()
        )
      ).toContain(index);
  });

  test("one whose role ended stays; another goes and comes back", () => {
    const { persons, account, addPerson } = people();
    const ended = addPerson({ account, name: "Zeki", ends_on: "2026-10-01" });
    const row = persons.get(ended) as RecordServiceRow;
    expect(
      refusal(() => persons.remove({ id: ended, version: 1 }, row))
    ).toEqual({ code: "WRONG_STATUS", reason: "personEnded" });
    const id = addPerson({ account, name: "Can" });
    persons.remove({ id, version: 1 }, persons.get(id) as RecordServiceRow);
    expect(persons.get(id)).toBeNull();
    expect(persons.restore({ id, version: 2 })).toMatchObject({ name: "Can" });
  });

  test("tags are a list of their own", () => {
    const { store, data } = open();
    const tags = tagRecordService(store, { context: data });
    const add = (values: Values) =>
      tags.save({ id: null, version: null, values: values as never }, null);
    const id = add({ name: "Çok borçlu", tone: "danger" });
    add({ name: "Zor" });
    add({ name: "Düzenli" });
    const names = (search = "", direction: "asc" | "desc" = "asc") =>
      tags
        .list({
          search,
          filters: {},
          sort: { field: "name", direction },
          offset: 0,
          limit: 10,
        })
        .rows.map((row) => row["name"]);
    expect(names()).toEqual(["Çok borçlu", "Düzenli", "Zor"]);
    expect(names("", "desc")).toEqual(["Zor", "Düzenli", "Çok borçlu"]);
    expect(names("borç")).toEqual(["Çok borçlu"]);
    tags.save({ id, version: 1, values: { name: "Borçlu" } }, tags.get(id));
    expect(tags.get(id)).toMatchObject({ name: "Borçlu", tone: "danger" });
    tags.remove({ id, version: 2 }, tags.get(id) as RecordServiceRow);
    expect(tags.get(id)).toBeNull();
    expect(tags.restore).toBeUndefined();
  });
});
