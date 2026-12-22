import { openDatabase } from "@handijitcom/data/node";
import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import { asKurus, asRate6 } from "@handijitcom/decimal";
import { renderDocument } from "@handijitcom/doc-template";
import { describe, expect, test } from "vitest";

import type { CashBridge, Contact } from "../lib/index";
import {
  accountLine,
  statementDocumentData,
  statementTemplate,
} from "../lib/index";
import {
  contactRecordService,
  createPartyStore,
  customerStatement,
  migratePartySchema,
} from "../lib/sqlite";

// The README's examples, as written there, against an in-memory database.

const invoiceId = "0193a3c4-7e21-7a3b-9c4d-2f1e0b9a8c71";

const quickStart = () => {
  const db = openDatabase({
    path: ":memory:",
    migrations: [
      {
        version: 1,
        name: "party",
        up: (raw) => {
          migrateDataTables(raw);
          migratePartySchema(raw);
        },
      },
    ],
  });
  const signedInUserId = "u1";
  const entries: string[] = [];
  const cash: CashBridge = {
    record: (entry) => {
      entries.push(entry.cashAccountId);
      return {
        sourceType: "treasury.movement",
        sourceId: `0193a3c4-7e21-7a3b-9c4d-00000000000${String(entries.length)}`,
      };
    },
    reverse: () => undefined,
  };
  const data = createDataContext(db.raw, {
    transaction: db.transaction,
    actor: () => signedInUserId,
  });
  const party = createPartyStore(data, { cash });
  const ada = party.contacts.save({
    kind: "customer",
    name: "Ada Gıda Ltd. Şti.",
    taxNumber: "1000031676",
    taxOffice: "Kadıköy",
    district: "Kadıköy",
    city: "İstanbul",
    dueRule: { kind: "days", days: 30 },
    creditLimit: asKurus(5_000_000),
  });
  const [account] = party.accounts.forContact(ada.id);
  if (account === undefined) throw new Error("no account");
  party.ledger.post({
    accountId: account.id,
    date: "2026-11-01",
    kind: "invoice",
    side: "debit",
    amount: asKurus(161_940),
    sourceType: "commercialdocument.document",
    sourceId: invoiceId,
    reference: "FAT2026000000042",
  });
  return { db, data, party, ada, account, entries };
};

describe("README", () => {
  test("quick start: a card with its account, an invoice, its balance and statement", () => {
    const { party, ada, account } = quickStart();
    expect(ada.code).toBe("C00001");
    expect(account).toMatchObject({ currency: "TRY", creditLimit: 5_000_000 });
    expect(
      party.ledger.balance(account.id, { asOf: "2026-11-12" })
    ).toMatchObject({
      currency: "TRY",
      balance: 161_940,
      overdueDebit: 0,
    });
    const statement = party.ledger.statement({
      accountId: account.id,
      from: "2026-11-01",
    });
    expect(statement).toMatchObject({ opening: 0, closing: 161_940 });
    expect(statement.lines).toHaveLength(1);
    expect(statement.lines[0]?.movement.createdBy).toBe("u1");
  });

  test("the cash module", () => {
    const { party, account, entries } = quickStart();
    const { movement, allocations } = party.ledger.collect({
      accountId: account.id,
      date: "2026-11-20",
      amount: asKurus(100_000),
      cashAccountId: "kasa-1",
      method: "Nakit",
    });
    expect(movement.sourceType).toBe("treasury.movement");
    expect(allocations).toHaveLength(1);
    expect(entries).toEqual(["kasa-1"]);
    expect(party.ledger.balance(account.id).balance).toBe(61_940);
    party.ledger.reverse(movement.id, {
      throughCash: true,
      reason: "Yanlış hesap",
    });
    expect(party.ledger.balance(account.id).balance).toBe(161_940);
  });

  test("customer account (cari)", () => {
    const { party, account } = quickStart();
    const accountId = account.id;
    const workOrder = { id: "0193a3c4-7e21-7a3b-9c4d-2f1e0b9a8c72" };
    party.ledger.setSourceDebt({
      accountId,
      sourceType: "workorder.work_order",
      sourceId: workOrder.id,
      amount: asKurus(90_000),
      date: "2026-11-02",
      reference: "İE-000123",
    });
    party.ledger.setOpeningBalance({
      accountId,
      date: "2026-11-01",
      amount: asKurus(50_000),
    });
    const { movement } = party.ledger.collect({
      accountId,
      date: "2026-11-03",
      amount: asKurus(40_000),
      cashAccountId: "kasa-1",
      allocate: "oldest",
    });
    expect(movement.openAmount).toBe(0);
    const movementId = party.ledger.findSourceDebt({
      accountId,
      sourceType: "workorder.work_order",
      sourceId: workOrder.id,
    })?.id as NonNullable<Parameters<typeof party.ledger.get>[0]>;
    party.ledger.setDue({ movementId, dueOn: "2026-11-13" });
    expect(
      party.ledger.accountSummary(accountId, { today: "2026-11-14" })
    ).toMatchObject({
      balance: 261_940,
      oldestOpenDate: "2026-11-01",
      dueDate: "2026-11-13",
      overdueDays: 1,
    });
  });

  test("another currency", () => {
    const { party, ada } = quickStart();
    const usdAccount = party.accounts.save({
      contactId: ada.id,
      currency: "USD",
    });
    const taken = party.ledger.collect({
      accountId: usdAccount.id,
      date: "2026-11-10",
      amount: asKurus(30_000),
      rate: asRate6(35_000_000),
      rateDate: "2026-11-10",
      cashAccountId: "kasa-1",
      cash: { amount: asKurus(1_050_000), currency: "TRY" },
    });
    expect(taken.movement).toMatchObject({
      currency: "USD",
      amountBase: 1_050_000,
    });
  });

  test("caller recognition and duplicates", () => {
    const { party, ada } = quickStart();
    party.contacts.save({
      id: ada.id,
      version: ada.version,
      kind: "customer",
      phone: "0532 123 45 67",
    });
    expect(party.contacts.findByPhone("0532 123 45 67")[0]?.contact.id).toBe(
      ada.id
    );
    expect(
      party.contacts.suggestDuplicates({ name: "ADA GIDA LTD. ŞTİ." })[0]
        ?.reasons
    ).toEqual(["name"]);
  });

  test("importing contacts", () => {
    const { party } = quickStart();
    const { report, undo } = party.imports.contacts.process(
      { kind: "contacts", fileName: "cariler.xlsx", onExisting: "update" },
      [
        { taxNumber: "1000031676", name: "Ada Gıda Ltd. Şti.", phone: "0216" },
        { name: "Bora" },
      ],
      true
    );
    expect(report).toMatchObject({
      createCount: 1,
      updateCount: 1,
      errorCount: 0,
    });
    for (const entry of undo) party.imports.contacts.undo(entry);
    expect(party.contacts.list().total).toBe(1);
  });

  test("printing a statement", () => {
    const { party, ada, account } = quickStart();
    const template = statementTemplate(); // installed with the program's other templates
    const printed = renderDocument(
      template.source,
      statementDocumentData({
        statement: party.ledger.statement({ accountId: account.id }),
        contact: party.contacts.get(ada.id) as Contact,
        account,
        company: { name: "Han Ticaret" }, // the program's data_company
        printedOn: "2026-11-12",
        isReconciliation: true,
      }),
      { title: `Ekstre ${account.code}`, stylesheet: "" }
    );
    expect(printed.html).toContain("1.619,40 TL Borçlu");
    expect(printed.html).toContain("<title>Ekstre C00001</title>");
  });

  test("the e-invoice registration of a contact", () => {
    const { party, ada } = quickStart();
    party.contacts.setEInvoiceStatus(ada.id, {
      status: "einvoice",
      alias: "urn:mail:defaultpk@ada.com.tr",
    });
    expect(party.contacts.get(ada.id)?.eInvoiceStatus).toBe("einvoice");
  });
});

describe("README: the card's record, the statement and the merge", () => {
  test("a record over the card with its account", () => {
    const { data, party, account } = quickStart();
    const customers = contactRecordService(party, {
      context: data,
      today: () => "2026-11-12",
      keyedBy: "account",
      kinds: {
        person: { entity: "person", accountKind: "person" },
        company: { entity: "company", accountKind: "corporate" },
      },
    });
    expect(customers.get(account.id)).toMatchObject({
      name: "Ada Gıda Ltd. Şti.",
      kind: "company",
      balance: 161_940,
    });
  });

  test("the customer's statement and a document's account line", () => {
    const { party, account } = quickStart();
    const statement = customerStatement({ ledger: party.ledger }, account.id);
    expect(
      accountLine(statement, { document: asKurus(161_940), own: [invoiceId] })
    ).toMatchObject({
      previous: "–",
      document: "1.619,40 TL",
      paid: null,
      total: "1.619,40 TL borçlu",
    });
  });
});
