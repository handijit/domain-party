import { createImportPipeline } from "@handijitcom/data";
import {
  createImportBatchStore,
  importBatchTableSql,
  openDatabase,
} from "@handijitcom/data/node";
import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import { describe, expect, test } from "vitest";

import type {
  ImportRow,
  PartyImportRequest,
  PartyUndoEntry,
} from "../../lib/sqlite";
import { createPartyStore, migratePartySchema } from "../../lib/sqlite";
import { openStore } from "../support/db";

const VKN = "1000031676";

const request = (
  kind: string,
  onExisting?: "skip" | "update",
  firstRowNumber?: number
): PartyImportRequest => ({
  kind,
  fileName: "cariler.xlsx",
  ...(onExisting === undefined ? {} : { onExisting }),
  ...(firstRowNumber === undefined ? {} : { firstRowNumber }),
});

describe("contact import", () => {
  test("writes the rows, makes the groups and tags it names, and undoes", () => {
    const { store } = openStore();
    const rows: ImportRow[] = [
      {
        code: "ADA",
        name: "Ada Ltd.",
        kind: "Müşteri",
        taxNumber: "100 003 1676",
        taxOffice: "Kadıköy",
        email: "muhasebe@ada.com.tr",
        city: "İstanbul",
        district: "Kadıköy",
        dueDays: 30,
        creditLimit: 5000.5,
        group: "Bayi",
        tags: "VIP, Geç öder",
        country: "tr",
        currency: "usd",
        eInvoiceAlias: "urn:mail:defaultpk@ada.com.tr",
      },
      {
        name: "Bora Tedarik",
        kind: "tedarikçi",
        phone: 5321112233,
        tags: "vip",
      },
    ];
    const { report, undo } = store.imports.contacts.process(
      request("contacts"),
      rows,
      true
    );
    expect(report).toMatchObject({
      createCount: 2,
      errorCount: 0,
      warningCount: 0,
      skipCount: 0,
    });
    const ada = store.contacts.findByTaxNumber(VKN)[0];
    expect(ada).toMatchObject({
      code: "ADA",
      kind: "customer",
      currency: "USD",
      dueRule: { kind: "days", days: 30 },
      creditLimit: 500_050,
      eInvoiceAlias: "urn:mail:defaultpk@ada.com.tr",
    });
    expect(store.groups.list().map((group) => group.name)).toEqual(["Bayi"]);
    expect(store.tags.list().map((tag) => tag.name)).toEqual([
      "Geç öder",
      "VIP",
    ]);
    expect(store.contacts.list({ query: "bora" }).rows[0]).toMatchObject({
      kind: "supplier",
      phone: "5321112233",
      tagIds: [store.tags.list()[1]?.id],
    });
    expect(undo.map((entry) => entry.table)).toEqual([
      "party_contact",
      "party_contact",
    ]);
    for (const entry of undo)
      expect(store.imports.contacts.undo(entry)).toEqual({
        done: 1,
        skipped: [],
      });
    expect(store.contacts.list().total).toBe(0);
    // Undoing again finds nothing to do.
    expect(store.imports.contacts.undo(undo[0] as never)).toEqual({
      done: 0,
      skipped: [],
    });
  });

  test("skips or updates a contact on file; an update is undone to the card before", () => {
    const { store } = openStore();
    const ada = store.contacts.save({
      kind: "customer",
      name: "Ada Ltd.",
      code: "ADA",
      city: "İzmir",
      tagIds: [store.tags.save({ name: "Eski" }).id],
    });
    const rows: ImportRow[] = [
      {
        code: "ada",
        name: "Ada Ltd.",
        city: "Ankara",
        tags: "Yeni",
        group: "Bayi",
      },
    ];
    expect(
      store.imports.contacts.process(request("contacts"), rows, true).report
        .skipCount
    ).toBe(1);
    const { report, undo } = store.imports.contacts.process(
      request("contacts", "update"),
      rows,
      true
    );
    expect(report.updateCount).toBe(1);
    const updated = store.contacts.get(ada.id);
    expect(updated).toMatchObject({ city: "Ankara", kind: "customer" });
    expect(updated?.tagIds).toHaveLength(2);
    expect(store.imports.contacts.undo(undo[0] as never)).toEqual({
      done: 1,
      skipped: [],
    });
    expect(store.contacts.get(ada.id)?.city).toBe("İzmir");
    // Found by tax number and by title as well.
    store.contacts.save({ kind: "supplier", name: "Bora", taxNumber: VKN });
    expect(
      store.imports.contacts.process(
        request("contacts"),
        [{ name: "Başka", taxNumber: VKN }, { name: "BORA" }],
        true
      ).report.skipCount
    ).toBe(2);
  });

  test("warns about what it leaves empty and reports the store's refusals at their row", () => {
    const { store } = openStore();
    store.contacts.save({ kind: "customer", name: "Var", code: "VAR" });
    const { report } = store.imports.contacts.process(
      request("contacts", "skip", 5),
      [
        {
          name: "Ada",
          taxNumber: "1234567891",
          email: "yanlış",
          eInvoiceAlias: "pk@ada",
          despatchAlias: "urn:mail:ok@ada.com.tr",
        },
        { name: "" },
        { name: "Cem", iban: "TR00", currency: "XYZ", creditLimit: "abc" },
        { name: "Deniz", country: "DE", taxNumber: "DE123" },
      ],
      true
    );
    expect(
      report.issues.map((issue) => [issue.row, issue.field, issue.severity])
    ).toEqual([
      [5, "taxNumber", "warning"],
      [5, "email", "warning"],
      [5, "eInvoiceAlias", "warning"],
      [6, "name", "error"],
      [7, "iban", "error"],
      [7, "currency", "error"],
      [7, "creditLimit", "error"],
    ]);
    expect(report).toMatchObject({
      createCount: 2,
      errorCount: 4,
      warningCount: 3,
    });
  });

  test("an undo of a contact whose account moved since is skipped with a reason", () => {
    const { store } = openStore();
    const { undo } = store.imports.contacts.process(
      request("contacts"),
      [{ name: "Ada" }],
      true
    );
    const ada = store.contacts.list().rows[0];
    store.ledger.post({
      accountId: store.accounts.forContact(ada?.id as string)[0]?.id as string,
      date: "2026-11-01",
      kind: "invoice",
      side: "debit",
      amount: 10 as never,
    });
    expect(store.imports.contacts.undo(undo[0] as never)).toEqual({
      done: 0,
      skipped: [
        { id: ada?.id, reason: "“Ada” carisinin hareketi var; silinmedi." },
      ],
    });
  });

  test("a programmer's mistake is not a row's error", () => {
    const { store } = openStore();
    expect(() =>
      store.imports.contacts.process(
        request("contacts"),
        [{ name: "Ada", kind: 5 as never }],
        true
      )
    ).not.toThrow();
    const broken = openStore({
      isContactInUse: () => {
        throw new RangeError("boom");
      },
    }).store;
    const { undo } = broken.imports.contacts.process(
      request("contacts"),
      [{ name: "Ada" }],
      true
    );
    expect(() => broken.imports.contacts.undo(undo[0] as never)).toThrow(
      "boom"
    );
  });
});

describe("opening balance import", () => {
  const withContacts = () => {
    const opened = openStore();
    const ada = opened.store.contacts.save({
      kind: "customer",
      name: "Ada Ltd.",
      code: "ADA",
      taxNumber: VKN,
    });
    return { ...opened, ada };
  };

  test("posts openings to the contact's account in their currency, opening one if needed", () => {
    const { store, ada } = withContacts();
    const { report, undo } = store.imports.openings.process(
      request("openings"),
      [
        {
          code: "ADA",
          amount: "1.250,50",
          date: "01.01.2026",
          dueDate: "2026-02-01",
        },
        { taxNumber: VKN, amount: -300, side: "", description: "Avans" },
        {
          name: "ADA LTD.",
          amount: 100,
          side: "alacak",
          currency: "usd",
          rate: 40.5,
        },
        {
          code: "ADA",
          amount: "75",
          side: "Borçlu",
          currency: "EUR",
          rate: "41,25",
        },
      ],
      true
    );
    expect(report).toMatchObject({ createCount: 4, errorCount: 0 });
    const accounts = store.accounts.forContact(ada.id);
    expect(accounts.map((account) => account.currency)).toEqual([
      "TRY",
      "USD",
      "EUR",
    ]);
    const tryMoves = store.ledger.movements({
      accountId: accounts[0]?.id as string,
    }).rows;
    expect(
      tryMoves.map((m) => [m.side, m.amount, m.date, m.dueDate, m.kind])
    ).toEqual([
      ["credit", 30_000, "2026-11-12", "2026-11-12", "opening"],
      ["debit", 125_050, "2026-01-01", "2026-02-01", "opening"],
    ]);
    expect(
      store.ledger.movements({ accountId: accounts[1]?.id as string }).rows[0]
    ).toMatchObject({
      side: "credit",
      amount: 10_000,
      rate: 40_500_000,
      amountBase: 405_000,
    });
    expect(
      store.ledger.movements({ accountId: accounts[2]?.id as string }).rows[0]
    ).toMatchObject({ side: "debit", amount: 7_500, rate: 41_250_000 });
    // Undo reverses each opening; a second undo says it is already reversed.
    expect(store.imports.openings.undo(undo[0] as never)).toEqual({
      done: 1,
      skipped: [],
    });
    expect(store.ledger.balance(accounts[0]?.id as string).balance).toBe(
      -30_000
    );
    expect(store.imports.openings.undo(undo[0] as never)).toEqual({
      done: 0,
      skipped: [
        { id: undo[0]?.id, reason: "Açılış hareketi zaten geri alınmış." },
      ],
    });
    expect(
      store.imports.openings.undo({
        table: "party_movement",
        id: "0193a3c4-7e21-7a3b-9c4d-000000000001",
      })
    ).toEqual({ done: 0, skipped: [] });
  });

  test("reports every unreadable cell of a row and writes none of it", () => {
    const { store } = withContacts();
    const { report } = store.imports.openings.process(
      request("openings"),
      [
        {},
        {
          code: "YOK",
          amount: 0,
          side: "belki",
          currency: "X1",
          rate: "sıfır",
          date: "dün",
          dueDate: "x",
        },
        { code: "ADA", amount: "abc", rate: -1 },
        { code: "ADA", currency: "USD", amount: 5 },
      ],
      true
    );
    expect(report.issues.map((issue) => [issue.row, issue.field])).toEqual([
      [2, "code"],
      [3, "code"],
      [3, "currency"],
      [3, "side"],
      [3, "amount"],
      [3, "rate"],
      [3, "date"],
      [3, "dueDate"],
      [4, "amount"],
      [4, "rate"],
      [5, "rate"],
    ]);
    expect(report.createCount).toBe(0);
  });
});

describe("the import pipeline", () => {
  test("takes the contact import's steps, keyed by UUIDv7, and undoes a batch", () => {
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
    const party = createPartyStore(
      createDataContext(db.raw, { transaction: db.transaction })
    );
    const pipeline = createImportPipeline({
      db,
      process: party.imports.contacts.process,
      undo: party.imports.contacts.undo,
      batches: createImportBatchStore<PartyUndoEntry>(db),
    });
    const request = { kind: "contacts", fileName: "cariler.xlsx" };
    expect(pipeline.preview(request, [{ name: "Ada" }])).toMatchObject({
      createCount: 1,
    });
    expect(party.contacts.list().total).toBe(0);
    const committed = pipeline.commit(request, [
      { name: "Ada" },
      { name: "Bora" },
    ]);
    expect(committed).toMatchObject({ ok: true });
    expect(party.contacts.list().total).toBe(2);
    expect(pipeline.undoBatch(1)).toEqual({ done: 2, skipped: [] });
    expect(party.contacts.list().total).toBe(0);
  });
});
