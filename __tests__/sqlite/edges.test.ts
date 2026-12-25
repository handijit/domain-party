import { DatabaseSync } from "node:sqlite";

import {
  migrateDataTables,
  savepointTransaction,
} from "@handijitcom/data/sqlite";
import { describe, expect, test, vi } from "vitest";

import type { AccountId, LedgerService } from "../../lib/index";
import {
  isPartyError,
  PARTY_TEXTS,
  parseContactKind,
  partyError,
} from "../../lib/index";
import { migratePartySchema, partySchemaVersion } from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, r, sourceId } from "../support/db";

const reasonOf = (work: () => unknown): unknown => {
  try {
    work();
  } catch (error) {
    if (isPartyError(error)) return error.details.reason;
    throw error;
  }
  throw new Error("expected a refusal");
};

describe("the schema", () => {
  test("migrates inside the host's transaction", () => {
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    expect(
      migratePartySchema(db, { transaction: savepointTransaction(db) })
    ).toEqual({ from: 0, to: 10 });
    expect(partySchemaVersion(db)).toBe(10);
  });
});

describe("contacts and places", () => {
  test("a day-of-month rule is saved with its day", () => {
    const { store } = openStore();
    const ada = store.contacts.save({
      kind: "customer",
      name: "Ada",
      dueRule: { kind: "day-of-month", day: 15 },
    });
    expect(store.contacts.get(ada.id)?.dueRule).toEqual({
      kind: "day-of-month",
      day: 15,
    });
    expect(store.accounts.forContact(ada.id)[0]?.dueRule).toEqual({
      kind: "day-of-month",
      day: 15,
    });
  });

  test("findOrCreate without a code, number or title makes nothing", () => {
    const { store } = openStore();
    expect(
      reasonOf(() => store.contacts.findOrCreate({ kind: "customer" }))
    ).toBe("invalid");
  });

  test("a location with its person stays until the person moves (E2)", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const site = store.addresses.save({
      contactId: ada.id,
      label: "Fabrika",
      address: "OSB 1",
      kind: "workplace",
    });
    const person = store.persons.save({
      contactId: ada.id,
      name: "Bora",
      locationId: site.id,
    });
    expect(person.locationId).toBe(site.id);
    expect(reasonOf(() => store.addresses.remove(site.id, site.version))).toBe(
      "addressHasPersons"
    );
    store.persons.save({
      id: person.id,
      version: person.version,
      contactId: ada.id,
      name: "Bora",
      locationId: null,
    });
    store.addresses.remove(site.id, site.version);
    expect(store.addresses.list(ada.id)).toEqual([]);
  });

  test("parent accounts and bonds of the fleet and corporate kinds (E2)", () => {
    const { store } = openStore();
    const holding = store.contacts.save({ kind: "customer", name: "Holding" });
    const branch = store.contacts.save({
      kind: "customer",
      name: "Şube",
      parentId: holding.id,
      parentKind: "corporate",
    });
    expect(branch.parentKind).toBe("corporate");
    const link = store.links.save({
      contactId: branch.id,
      relatedId: holding.id,
      kind: "fleet",
    });
    expect(store.links.list(branch.id).map((row) => row.kind)).toEqual([
      link.kind,
    ]);
    const fleet = store.accounts.save({ contactId: holding.id, kind: "fleet" });
    expect(fleet.kind).toBe("fleet");
    expect(store.contacts.subAccounts(holding.id).map((c) => c.id)).toEqual([
      branch.id,
    ]);
  });

  test("a promise without an amount is kept by nothing", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    store.notes.add({
      contactId: ada.id,
      text: "Arayacak",
      promiseDate: "2026-11-20",
    });
    expect(store.notes.promises({ asOf: "2026-11-25" })).toMatchObject([
      { amount: 0, paid: 0, status: "broken" },
    ]);
  });

  test("words that name a kind", () => {
    expect(
      [
        "Müşteri ve tedarikçi",
        "TEDARİKÇİ",
        "her ikisi",
        "Alıcı",
        "Personel",
        "x",
        "",
      ].map(parseContactKind)
    ).toEqual([
      "both",
      "supplier",
      "both",
      "customer",
      "employee",
      "other",
      null,
    ]);
  });
});

describe("the ledger's edges", () => {
  const setup = () => {
    const opened = openStore();
    const ada = opened.store.contacts.save({ kind: "customer", name: "Ada" });
    const account = (
      opened.store.accounts.forContact(ada.id)[0] as { id: AccountId }
    ).id;
    return { ...opened, ada, account };
  };

  test("auto-allocation spends the open credits oldest first", () => {
    const { store, account } = setup();
    const post = (side: "debit" | "credit", date: string, amount: number) =>
      store.ledger.post({
        accountId: account,
        date,
        kind: side === "debit" ? "invoice" : "collection",
        side,
        amount: k(amount),
      });
    const latest = post("credit", "2026-11-05", 300);
    const older = post("credit", "2026-11-02", 300);
    const twin = post("credit", "2026-11-02", 100);
    post("debit", "2026-11-01", 500);
    const matched = store.ledger.autoAllocate(account);
    expect(matched.map((m) => [m.creditId, m.amount])).toEqual([
      [older.id, 300],
      [twin.id, 100],
      [latest.id, 100],
    ]);
    expect(store.ledger.balance(account).balance).toBe(-200);
  });

  test("an item a return closed is not a paid item; payment figures check their options", () => {
    const { store, account } = setup();
    const invoice = store.ledger.post({
      accountId: account,
      date: "2026-10-01",
      kind: "invoice",
      side: "debit",
      amount: k(100),
    });
    const back = store.ledger.post({
      accountId: account,
      date: "2026-10-05",
      kind: "return",
      side: "credit",
      amount: k(100),
    });
    store.ledger.allocate(invoice.id, back.id);
    expect(store.ledger.paymentStats(account).closedCount).toBe(0);
    expect(() => store.ledger.paymentStats(account, { minClosed: -1 })).toThrow(
      RangeError
    );
    expect(() => store.ledger.paymentStats(account, { kinds: [] })).toThrow(
      RangeError
    );
  });

  test("the last close is the latest, whatever the order the items come in", () => {
    const { store, account } = setup();
    const paid = (due: string, on: string) => {
      const owed = store.ledger.post({
        accountId: account,
        date: due,
        dueDate: due,
        kind: "invoice",
        side: "debit",
        amount: k(100),
      });
      const money = store.ledger.post({
        accountId: account,
        date: on,
        kind: "collection",
        side: "credit",
        amount: k(100),
      });
      store.ledger.allocate(owed.id, money.id);
    };
    paid("2026-10-01", "2026-10-20");
    paid("2026-09-01", "2026-09-10");
    expect(store.ledger.paymentStats(account).lastClosedOn).toBe("2026-10-20");
  });
});

describe("the in-memory cash bridge", () => {
  test("posts a foreign cash side at its rate and reverses through the ledger", () => {
    const holder: { ledger?: LedgerService } = {};
    const cash = createMemoryCashBridge({
      ledger: () => holder.ledger as LedgerService,
    });
    const { store } = openStore({ cash });
    holder.ledger = store.ledger;
    const ada = store.contacts.save({
      kind: "customer",
      name: "Ada",
      currency: "USD",
    });
    const usd = (store.accounts.forContact(ada.id)[0] as { id: AccountId }).id;
    const result = store.ledger.collect({
      accountId: usd,
      date: "2026-11-10",
      amount: k(1_000),
      rate: r(35_000_000),
      cashAccountId: "banka-eur",
      cash: { amount: k(1_000), currency: "EUR", rate: r(35_000_000) },
    });
    expect(result.movement.amountBase).toBe(35_000);
    const tl = store.ledger.collect({
      accountId: usd,
      date: "2026-11-10",
      amount: k(100),
      rate: r(35_000_000),
      cashAccountId: "kasa",
      cash: { amount: k(3_500), currency: "TRY" },
    });
    expect(tl.movement.amountBase).toBe(3_500);
    store.ledger.reverse(result.movement.id, { throughCash: true });
    expect(cash.entries.map((entry) => entry.reversed)).toEqual([true, false]);
    expect(() =>
      cash.reverse?.({
        sourceType: "treasury.movement",
        sourceId: sourceId(1),
        movementId: sourceId(2),
        date: "2026-11-10",
        reason: "",
      })
    ).toThrow(/no entry/);
  });

  test("refuses every entry with the error it was given; without a ledger it only records", () => {
    const failing = createMemoryCashBridge({
      failWith: new Error("kasa kapalı"),
    });
    const { store } = openStore({ cash: failing });
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const account = (store.accounts.forContact(ada.id)[0] as { id: AccountId })
      .id;
    expect(() =>
      store.ledger.collect({
        accountId: account,
        date: "2026-11-10",
        amount: k(100),
        cashAccountId: "kasa",
      })
    ).toThrow("kasa kapalı");
    const quiet = createMemoryCashBridge();
    const record = quiet.record({
      direction: "out",
      accountId: account,
      contactId: ada.id,
      cashAccountId: "kasa",
      date: "2026-11-10",
      amount: k(5),
      currency: "TRY",
      rate: r(1_000_000),
      rateDate: null,
      cash: null,
      method: "",
      reference: "",
      description: "",
    } as never);
    quiet.reverse?.({
      ...record,
      movementId: sourceId(1),
      date: "2026-11-11",
      reason: "",
    });
    expect(quiet.entries[0]?.reversed).toBe(true);
  });
});

describe("the imports' edges", () => {
  const request = (kind: string) => ({ kind, fileName: "a.xlsx" });

  test("names a missing contact by its code, number or title; a currency left empty is lira", () => {
    const { store } = openStore();
    const { report } = store.imports.openings.process(
      request("openings"),
      [
        { code: "X1", amount: "10" },
        { taxNumber: "1000031676", amount: "10" },
        { name: "Yok", amount: "10" },
      ],
      true
    );
    expect(report.issues.map((issue) => issue.message)).toEqual([
      "“X1” carisi bulunamadı; önce cari listesini aktarın.",
      "“1000031676” carisi bulunamadı; önce cari listesini aktarın.",
      "“Yok” carisi bulunamadı; önce cari listesini aktarın.",
    ]);
  });

  test("a refusal without fields lands on the row; anything else is the program's mistake", () => {
    const { store } = openStore({ kinds: [] });
    const ada = store.contacts.save({
      kind: "customer",
      name: "Ada",
      creditLimit: k(1),
      riskAction: "block",
    });
    const account = (store.accounts.forContact(ada.id)[0] as { id: AccountId })
      .id;
    const posted = store.ledger.post({
      accountId: account,
      date: "2026-11-01",
      kind: "invoice",
      side: "debit",
      amount: k(5),
      sourceType: "commercialdocument.document",
      sourceId: sourceId(1),
    });
    expect(posted.amount).toBe(5);
    const { report } = store.imports.contacts.process(
      { ...request("contacts"), onExisting: "update" },
      [{ code: ada.code, name: "Ada", currency: "USD" }],
      true
    );
    expect(report.issues).toEqual([]);
    const broken = openStore({
      isContactInUse: () => {
        throw new RangeError("boom");
      },
    }).store;
    broken.contacts.save({ kind: "customer", name: "Ada" });
    const { undo } = broken.imports.contacts.process(
      request("contacts"),
      [{ name: "Bora" }],
      true
    );
    expect(() => broken.imports.contacts.undo(undo[0] as never)).toThrow(
      RangeError
    );
  });
});

describe("more regressions", () => {
  test("a movement whose due date would pass the calendar's end is a date to correct", () => {
    const { store } = openStore();
    const ada = store.contacts.save({
      kind: "customer",
      name: "Ada",
      dueRule: { kind: "days", days: 30 },
    });
    const account = (store.accounts.forContact(ada.id)[0] as { id: AccountId })
      .id;
    const post = () =>
      store.ledger.post({
        accountId: account,
        date: "9999-12-20",
        kind: "invoice",
        side: "debit",
        amount: k(5),
      });
    expect(reasonOf(post)).toBe("invalid");
    // An opening in a sheet is the same row error, not a stopped import.
    const { report } = store.imports.openings.process(
      { kind: "openings", fileName: "a.xlsx" },
      [{ code: ada.code, amount: "10", date: "20.12.9999" }],
      true
    );
    expect(report.issues).toMatchObject([{ field: "date", severity: "error" }]);
  });

  test("an import stops on what is not a refusal", () => {
    const { store } = openStore();
    vi.spyOn(store.contacts, "save").mockImplementation(() => {
      throw new RangeError("boom");
    });
    expect(() =>
      store.imports.contacts.process(
        { kind: "contacts", fileName: "a.xlsx" },
        [{ name: "Bora" }],
        true
      )
    ).toThrow(RangeError);
  });
});

describe("the in-memory cash bridge, paying out", () => {
  test("a payment posts a debit; a cash side without a rate counts at one", () => {
    const holder: { ledger?: LedgerService } = {};
    const cash = createMemoryCashBridge({
      ledger: () => holder.ledger as LedgerService,
    });
    const { store } = openStore({ cash });
    holder.ledger = store.ledger;
    const bora = store.contacts.save({ kind: "supplier", name: "Bora" });
    const account = (store.accounts.forContact(bora.id)[0] as { id: AccountId })
      .id;
    const paid = store.ledger.pay({
      accountId: account,
      date: "2026-11-10",
      amount: k(500),
      cashAccountId: "kasa",
    });
    expect(paid.movement).toMatchObject({
      side: "debit",
      kind: "payment",
      amountBase: 500,
    });
    // Called on its own, as a cash module would be, with a side the ledger did not check.
    cash.record({
      direction: "out",
      accountId: account,
      contactId: bora.id,
      cashAccountId: "kasa",
      date: "2026-11-10",
      amount: k(500),
      currency: "TRY",
      rate: r(1_000_000),
      rateDate: null,
      cash: { amount: k(500), currency: "EUR" },
      method: "",
      reference: "",
      description: "",
    } as never);
    expect(store.ledger.balance(account).balance).toBe(1_000);
  });
});

describe("an import's refusal without fields", () => {
  test("lands on its row with the sentence", () => {
    const { store } = openStore();
    vi.spyOn(store.contacts, "save").mockImplementation(() => {
      throw partyError(PARTY_TEXTS, "contactNotFound");
    });
    const { report } = store.imports.contacts.process(
      { kind: "contacts", fileName: "a.xlsx" },
      [{ name: "Bora" }],
      true
    );
    expect(report.issues).toMatchObject([
      {
        row: 2,
        field: "",
        message: "Cari bulunamadı; silinmiş olabilir.",
        severity: "error",
      },
    ]);
  });
});
