import type { Kurus } from "@handijitcom/decimal";
import { renderDocument } from "@handijitcom/doc-template";
import { describe, expect, test } from "vitest";

import type {
  AccountStatement,
  AccountStatementRow,
  StatementDocument,
} from "../../lib/index";
import {
  ACCOUNT_LINE_PARTIAL,
  ACCOUNT_STATEMENT_TEMPLATE_KEY,
  accountLine,
  accountLinePartial,
  accountStatementData,
  accountStatementFile,
  accountStatementTemplate,
  balanceInWords,
  buildCustomerStatement,
  PARTY_TEXTS,
  statementRowDetail,
} from "../../lib/index";
import { k } from "../support/db";

/** 02.11.2026 as a spreadsheet's day. */
const DAY = new Date("2026-11-02T00:00:00.000Z");

const row = (patch: Partial<AccountStatementRow>): AccountStatementRow => ({
  id: "m1" as AccountStatementRow["id"],
  date: "2026-11-02",
  kind: "charge",
  documentType: "workorder.work_order",
  documentId: "w1",
  documentLabel: "IE000001",
  debit: k(10_000),
  credit: k(0),
  runningBalance: k(10_000),
  postedAt: "2026-11-02T08:00:00.000Z",
  ...patch,
});

const statementOf = (
  rows: AccountStatementRow[],
  patch: Partial<AccountStatement> = {}
): AccountStatement => ({
  accountId: "a1" as AccountStatement["accountId"],
  currency: "TRY",
  from: null,
  to: null,
  opening: k(0),
  rows,
  debitTotal: k(rows.reduce((sum, { debit }) => sum + debit, 0)),
  creditTotal: k(rows.reduce((sum, { credit }) => sum + credit, 0)),
  closing: rows.at(-1)?.runningBalance ?? k(0),
  ...patch,
});

const invoice = (
  patch: Partial<StatementDocument> = {}
): StatementDocument => ({
  id: "f1",
  date: "2026-11-02",
  postedAt: "2026-11-02T09:00:00.000Z",
  document: "invoice",
  documentId: "f1",
  number: "FAT1",
  label: "Fatura FAT1",
  ...patch,
});

describe("a balance in words", () => {
  test("says who owes, never a sign, in its own currency", () => {
    expect(balanceInWords(k(120_000))).toBe("1.200,00 TL borçlu");
    expect(balanceInWords(k(-5_000))).toBe("50,00 TL alacaklı");
    expect(balanceInWords(k(0))).toBe("–");
    expect(balanceInWords(k(1_250), "HAS-G")).toMatch(/^1,250.* borçlu$/);
  });
});

describe("the customer's statement", () => {
  test("a row no source names is named by its kind", () => {
    const { rows } = buildCustomerStatement(
      statementOf([
        row({ kind: "opening", documentLabel: "Devir", documentId: "a1" }),
        row({
          kind: "collection",
          debit: k(0),
          credit: k(1),
          documentLabel: "TH-1",
        }),
        row({
          kind: "collection",
          debit: k(0),
          credit: k(1),
          documentLabel: "Tahsilat",
        }),
        row({ kind: "payment", documentLabel: "TD-1" }),
        row({}),
      ]),
      // A source whose record is gone leaves the row to its kind.
      { sources: new Map([["workorder.work_order", () => null]]) }
    );
    expect(
      rows.map(({ document, number, label }) => [document, number, label])
    ).toEqual([
      ["opening", "Devir", "Devir"],
      ["collection", "TH-1", "Tahsilat TH-1"],
      ["collection", "Tahsilat", "Tahsilat"],
      ["payment", "TD-1", expect.stringContaining("TD-1") as string],
      ["movement", "IE000001", expect.stringContaining("IE000001") as string],
    ]);
  });

  test("a collection or a payment taken back says so; the program's own name comes first", () => {
    const back = (patch: Partial<AccountStatementRow>) =>
      row({ isReversal: true, documentType: "treasury.movement", ...patch });
    const statement = statementOf([
      back({ kind: "collection", documentLabel: "TH-1" }),
      back({ kind: "collection", documentLabel: "Tahsilat" }),
      back({
        kind: "payment",
        debit: k(0),
        credit: k(1),
        documentLabel: "TD-1",
      }),
      back({ kind: "charge", documentLabel: "B-1" }),
    ]);
    const labels = (...args: Parameters<typeof buildCustomerStatement>) =>
      buildCustomerStatement(...args).rows.map(({ number, label }) => [
        number,
        label,
      ]);
    expect(labels(statement)).toEqual([
      ["TH-1", "Tahsilat iptali TH-1"],
      ["Tahsilat iptali", "Tahsilat iptali"],
      ["TD-1", "Ödeme iptali TD-1"],
      ["B-1", "Borç B-1"],
    ]);
    const own = {
      document: "collection",
      documentId: "t1",
      number: "TH-1",
      label: "Kapora iadesi TH-1",
    };
    expect(
      labels(statement, {
        sources: new Map([["treasury.movement", () => own]]),
      })
    ).toEqual(Array(4).fill(["TH-1", "Kapora iadesi TH-1"]));
  });

  test("documents stand where they were issued, inside the period only", () => {
    const { rows } = buildCustomerStatement(
      statementOf(
        [
          row({}),
          row({
            postedAt: "2026-11-02T10:00:00.000Z",
            runningBalance: k(20_000),
          }),
        ],
        { from: "2026-11-02", to: "2026-11-05" }
      ),
      {
        documents: [
          invoice({ id: "late", date: "2026-11-05" }),
          invoice({ id: "same", postedAt: "2026-11-02T09:00:00.000Z" }),
          invoice(),
          invoice({ id: "before", date: "2026-11-01" }),
          invoice({ id: "after", date: "2026-11-06" }),
        ],
      }
    );
    expect(rows.map(({ id, balance }) => [id, balance])).toEqual([
      ["m1", 10_000],
      ["same", 10_000],
      ["f1", 10_000],
      ["m1", 20_000],
      ["late", 20_000],
    ]);
    expect(rows[1]).not.toHaveProperty("postedAt");
    expect(buildCustomerStatement(statementOf([])).rows).toEqual([]);
  });
});

describe("the columns of a statement's row", () => {
  test("a program that names its documents as before has them read from the name", () => {
    const detail = (number: string, label: string) =>
      statementRowDetail({ document: "x", documentId: "x", number, label });
    expect(detail("TH-1", "Tahsilat TH-1 · Nakit")).toEqual({
      type: "Tahsilat",
      no: "TH-1",
      about: null,
      description: "Nakit",
    });
    expect(detail("IE1", "İş emri IE1 · 21 ABC 01 · Balata")).toMatchObject({
      type: "İş emri",
      description: "21 ABC 01 · Balata",
    });
    // Numbered by its words, or not at all: the number's column stays empty.
    expect(detail("Devir", "Devir")).toMatchObject({ type: "Devir", no: "" });
    expect(detail("", "Kapora")).toMatchObject({ type: "Kapora", no: "" });
  });

  test("the source's own words come first", () => {
    const own = {
      document: "workOrder",
      documentId: "w1",
      number: "IE1",
      label: "İş emri IE1 · eski yazım",
      type: "İş emri",
    };
    // What it did not describe is not read from the name.
    expect(statementRowDetail(own).description).toBe("");
    const about = { label: "21 ABC 01", document: "vehicle", documentId: "v1" };
    const { rows } = buildCustomerStatement(statementOf([row({})]), {
      sources: new Map([
        [
          "workorder.work_order",
          () => ({ ...own, about, description: "Balata değişimi" }),
        ],
      ]),
      documents: [invoice({ about: null })],
    });
    expect(rows).toMatchObject([
      { type: "İş emri", no: "IE1", about, description: "Balata değişimi" },
      { type: "Fatura", no: "FAT1", about: null, description: "" },
    ]);
  });

  test("a row no source names is described by what was written on it", () => {
    const { rows } = buildCustomerStatement(
      statementOf([
        row({
          kind: "collection",
          documentLabel: "TH-1",
          description: "Kapıda verdi",
        }),
      ])
    );
    expect(rows[0]).toMatchObject({
      type: "Tahsilat",
      no: "TH-1",
      description: "Kapıda verdi",
    });
  });
});

describe("the account line of a document", () => {
  const statement = buildCustomerStatement(
    statementOf([
      row({ id: "m0" as never, documentId: "w0", runningBalance: k(10_000) }),
      row({
        id: "d" as never,
        documentId: "deposit",
        debit: k(0),
        credit: k(3_000),
        runningBalance: k(7_000),
      }),
      row({
        id: "m1" as never,
        documentId: "w1",
        debit: k(20_000),
        runningBalance: k(27_000),
      }),
      row({
        id: "p" as never,
        documentId: "payment",
        debit: k(0),
        credit: k(4_000),
        runningBalance: k(23_000),
      }),
    ])
  );

  test("previous + document − paid = total, a deposit of its own counted as paid", () => {
    expect(
      accountLine(statement, {
        document: k(20_000),
        own: ["w1"],
        isOwnPayment: ({ documentId }) => documentId === "deposit",
      })
    ).toEqual({
      previous: "100,00 TL borçlu",
      document: "200,00 TL",
      paid: "70,00 TL",
      total: "230,00 TL borçlu",
      credit: { previous: null, total: null },
      amounts: {
        previous: 10_000,
        document: 20_000,
        paid: 7_000,
        total: 23_000,
      },
    });
  });

  test("a deposit held for another document stays out of this one's, all of it or what is not set off yet", () => {
    const heldOf = ({ documentId }: { documentId: string }) =>
      k({ deposit: 3_000, payment: 1_500 }[documentId] ?? 0);
    expect(
      accountLine(statement, { document: k(20_000), own: ["w1"], heldOf })
        .amounts
    ).toEqual({
      previous: 10_000,
      document: 20_000,
      paid: 2_500,
      total: 27_500,
    });
    // Nothing of the document is on the account yet: what is held is not its credit either.
    expect(
      accountLine(statement, { document: k(3_000), heldOf }).amounts
    ).toEqual({
      previous: 24_500,
      document: 3_000,
      paid: 0,
      total: 27_500,
    });
  });

  // Guard: the receipt of a deposit called what was just paid an older credit, and paid nothing.
  test("its own payment is said as paid before the document is on the account", () => {
    const { rows } = statement;
    const [debt, deposit] = [rows[0], rows.find(({ credit }) => credit > 0)];
    const account = {
      currency: "TRY",
      closing: k(-50_000),
      rows: [
        { ...debt, documentId: "old", debit: k(50_000), credit: k(0) },
        { ...deposit, documentId: "kapora", debit: k(0), credit: k(100_000) },
      ] as typeof rows,
    } as const;
    const isOwnPayment = ({ documentId }: { documentId: string }) =>
      documentId === "kapora";
    expect(
      accountLine(account, {
        document: k(0),
        isOwnPayment,
        heldOf: ({ credit }) => credit,
      })
    ).toMatchObject({
      previous: "500,00 TL borçlu",
      paid: "1.000,00 TL",
      credit: { previous: null, total: "500,00 TL" },
      amounts: { document: 0, total: -50_000 },
    });
    // Another document's line still leaves that deposit out.
    expect(
      accountLine(account, { document: k(0), heldOf: ({ credit }) => credit })
        .amounts
    ).toMatchObject({ previous: 50_000, paid: 0, total: 50_000 });
  });

  test("a document not on the account is in the balance now", () => {
    expect(accountLine(statement, { document: k(3_000) })).toMatchObject({
      previous: "200,00 TL borçlu",
      paid: null,
      total: "230,00 TL borçlu",
    });
  });

  test("what was paid with the document is said, though the account holds only the rest", () => {
    // Owed 100,00; a sale of 500,00 with 300,00 in cash: the account took on 200,00.
    const line = accountLine(
      { closing: k(30_000), currency: "TRY" },
      { document: k(50_000), paidNow: k(30_000) }
    );
    expect(line.amounts).toEqual({
      previous: 10_000,
      document: 50_000,
      paid: 30_000,
      total: 30_000,
    });
    // Paid in full: nothing of it is on the account.
    expect(
      accountLine(
        { closing: k(10_000), currency: "TRY" },
        { document: k(50_000), paidNow: k(50_000) }
      ).amounts
    ).toMatchObject({ previous: 10_000, paid: 50_000, total: 10_000 });
    // Printed again later, from the account's rows: the same, with what came since.
    expect(
      accountLine(statement, {
        document: k(25_000),
        own: ["w1"],
        paidNow: k(5_000),
        isOwnPayment: ({ documentId }) => documentId === "deposit",
      }).amounts
    ).toEqual({
      previous: 10_000,
      document: 25_000,
      paid: 12_000,
      total: 23_000,
    });
  });

  test("no document prints what the customer owes in all, whatever the engine hands it", () => {
    const line = accountLine(statement, { document: k(20_000), own: ["w1"] });
    expect(line.previous).not.toBe("");
    for (const source of [
      ACCOUNT_LINE_PARTIAL,
      accountLinePartial(PARTY_TEXTS),
    ])
      expect(
        renderDocument(
          `<p>Fatura</p>${source}`,
          { account: line },
          { title: "Belge", stylesheet: "" }
        )
      ).toEqual(
        renderDocument("<p>Fatura</p>", {}, { title: "Belge", stylesheet: "" })
      );
  });
});

describe("the statement's printout and file", () => {
  const input = {
    customer: { name: "Ece Yılmaz", phone: null },
    today: "2026-11-12",
  };

  test("the template has the program's key, its word for the customer and its note", () => {
    expect(accountStatementTemplate()).toMatchObject({
      key: ACCOUNT_STATEMENT_TEMPLATE_KEY,
      name: "Hesap dökümü",
      paper: "A4",
    });
    const own = accountStatementTemplate({
      key: "clinic.statement",
      partyLabel: "Danışan",
      note: "Seans başına borç yazılır.",
    });
    expect(own.key).toBe("clinic.statement");
    const statement = buildCustomerStatement(statementOf([row({})]));
    const html = JSON.stringify(
      renderDocument(
        own.source,
        accountStatementData({ statement, ...input }),
        {
          title: "Döküm",
          stylesheet: "",
        }
      )
    );
    for (const words of [
      "01 · DANIŞAN",
      "Seans başına",
      "Başlangıçtan bugüne",
      "100,00 TL borçlu",
    ])
      expect(html).toContain(words);
  });

  test("the page names itself unless the program's data does", () => {
    const { named, ...data } = accountStatementData({
      statement: buildCustomerStatement(statementOf([row({})])),
      ...input,
    });
    const titlesOf = (given: object): string[] =>
      [
        ...renderDocument(
          accountStatementTemplate().source,
          { company: { name: "Yıldız Ltd." }, ...given },
          { title: "Döküm", stylesheet: "" }
        ).html.matchAll(/hd-letterhead__title">([^<]*)</gu),
      ].map(([, title]) => title as string);
    expect(titlesOf({ named, ...data })).toEqual(["Hesap dökümü"]);
    // An engine that has a place for the name but leaves it empty is named too.
    expect(titlesOf({ document: { title: "" }, named, ...data })).toEqual([
      "Hesap dökümü",
    ]);
    expect(
      titlesOf({ document: { title: "Cari ekstre" }, named, ...data })
    ).toEqual(["Cari ekstre"]);
    // Data kept by an earlier version prints as it did: without a name.
    expect(titlesOf(data)).toEqual([]);
  });

  test("a supplier reads what they billed as their own, never as paid", () => {
    const statement = buildCustomerStatement(
      statementOf([
        row({ debit: k(0), credit: k(10_000), runningBalance: k(-10_000) }),
      ])
    );
    const pageOf = (
      isSupplier: boolean,
      options?: Parameters<typeof accountStatementTemplate>[0]
    ): string =>
      renderDocument(
        accountStatementTemplate(options).source,
        accountStatementData({ statement, ...input, isSupplier }),
        { title: "Döküm", stylesheet: "" }
      ).html;
    const headsOf = (html: string): string[] =>
      [...html.matchAll(/<th[^>]*>([^<]*)<\/th>/gu)].map(
        ([, head]) => head as string
      );
    const theirs = pageOf(true, { partyLabel: "Hasta" });
    expect(headsOf(theirs)).toEqual([
      "Tarih",
      "Tür",
      "No",
      "Ödenen",
      "Alacak",
      "Bakiye",
    ]);
    for (const words of [
      "01 · TEDARİKÇİ",
      "Alacak toplamı",
      "Toplam alacağınız",
    ])
      expect(theirs).toContain(words);
    expect(theirs).not.toContain("Hasta");
    expect(pageOf(true, { supplierLabel: "Araç sahibi" })).toContain(
      "01 · ARAÇ SAHİBİ"
    );
    expect(headsOf(pageOf(false))).toEqual([
      "Tarih",
      "Tür",
      "No",
      "Tutar",
      "Ödenen",
      "Bakiye",
    ]);
    const { tables } = accountStatementFile({
      statement,
      today: input.today,
      isSupplier: true,
    });
    expect(tables[0]?.columns.map(({ header }) => header)).toEqual(
      headsOf(theirs)
    );
  });

  test("instalments: each debt's payment day, what is due today and what is not yet", () => {
    const statement = buildCustomerStatement(
      statementOf([
        row({}),
        row({
          id: "m2" as AccountStatementRow["id"],
          documentId: "w2",
          runningBalance: k(20_000),
        }),
      ]),
      {
        sources: new Map([
          [
            "workorder.work_order",
            (documentId) => ({
              document: "instalment",
              documentId,
              number: "1",
              label: "Taksit",
              dueOn: documentId === "w1" ? "2026-12-15" : null,
            }),
          ],
        ]),
        documents: [invoice({ dueOn: "2026-12-20" })],
      }
    );
    const dues = { now: k(0), later: k(20_000) };
    const html = renderDocument(
      accountStatementTemplate().source,
      accountStatementData({ statement, ...input, dues }),
      { title: "Döküm", stylesheet: "" }
    ).html;
    for (const words of [
      "<th>Son ödeme</th>",
      "<td>15.12.2026</td>",
      "<td>20.12.2026</td>",
      "Bugün ödenmesi gereken",
      "Vadesi gelmemiş",
      "0,00 TL",
      "200,00 TL",
    ])
      expect(html).toContain(words);
    // The number stays on one line beside the payment days too.
    expect(html).toContain('<td style="white-space:nowrap">1</td>');
    const [sheet] = accountStatementFile({
      statement,
      today: input.today,
      dues,
    }).tables;
    expect(sheet?.columns.map(({ header }) => header)).toContain("Son ödeme");
    expect(sheet?.rows.every((cells) => cells.length === 7)).toBe(true);
    expect(sheet?.rows.slice(-2)).toEqual([
      [null, "Bugün ödenmesi gereken", null, null, null, null, 0],
      [null, "Vadesi gelmemiş", null, null, null, null, 200],
    ]);
    // The days are days in Excel: written GG.AA.YYYY, and in order when they are sorted.
    expect(sheet?.rows[0]?.[0]).toEqual(DAY);
    expect(sheet?.rows[0]?.[3]).toEqual(new Date("2026-12-15T00:00:00.000Z"));
    // A row's empty side is empty, on the paper and in the file; the totals still say it.
    expect(html).toContain(
      '<td class="num">100,00 TL</td><td class="num"></td><td class="num">'
    );
    expect(sheet?.rows.slice(0, -2).map((cells) => cells.slice(4, 6))).toEqual([
      [100, null],
      [100, null],
      [null, null],
    ]);
    // Without either the paper is as it was.
    const plain = renderDocument(
      accountStatementTemplate().source,
      accountStatementData({
        statement: buildCustomerStatement(statementOf([row({})])),
        ...input,
      }),
      { title: "Döküm", stylesheet: "" }
    ).html;
    expect(plain).not.toContain("Son ödeme");
    expect(plain).not.toContain("Vadesi gelmemiş");
  });

  test("each record on one line: what it is, its number, whose, what was done; what was paid below zero", () => {
    const statement = buildCustomerStatement(
      statementOf(
        [
          row({ runningBalance: k(15_000) }),
          row({
            id: "m2" as AccountStatementRow["id"],
            kind: "collection",
            documentType: "treasury.movement",
            documentLabel: "TH-1",
            debit: k(0),
            credit: k(6_000),
            runningBalance: k(9_000),
          }),
        ],
        { opening: k(5_000) }
      ),
      {
        sources: new Map([
          [
            "workorder.work_order",
            (documentId) => ({
              document: "workOrder",
              documentId,
              number: "IE1",
              label: "İş emri IE1",
              type: "İş emri",
              about: { label: "21 ABC 01" },
              description: "Balata",
            }),
          ],
        ]),
      }
    );
    const { source } = accountStatementTemplate({ aboutLabel: "Plaka" });
    const html = renderDocument(
      source,
      accountStatementData({
        statement,
        today: input.today,
        customer: {
          name: "Ece Yılmaz",
          phone: "05321112233",
          taxNumber: "1000031676",
          address: "Lale Sk. 4, Kayapınar",
        },
      }),
      { title: "Döküm", stylesheet: "" }
    ).html;
    for (const words of [
      "<th>Plaka</th><th>Açıklama</th>",
      "<td>Devreden</td>",
      '<td>İş emri</td><td style="white-space:nowrap">IE1</td><td style="min-width:20mm">21 ABC 01</td><td>Balata</td>',
      '<td>Tahsilat</td><td style="white-space:nowrap">TH-1</td><td style="min-width:20mm"></td><td></td><td class="num"></td><td class="num">-60,00 TL</td>',
      "1000031676",
      "Lale Sk. 4, Kayapınar",
    ])
      expect(html).toContain(words);
    const [sheet] = accountStatementFile({
      statement,
      today: input.today,
      aboutLabel: "Plaka",
    }).tables;
    expect(sheet?.columns.map(({ header }) => header)).toEqual([
      "Tarih",
      "Tür",
      "No",
      "Plaka",
      "Açıklama",
      "Tutar",
      "Ödenen",
      "Bakiye",
    ]);
    expect(sheet?.rows).toEqual([
      [null, "Devreden", null, null, null, null, null, 50],
      [DAY, "İş emri", "IE1", "21 ABC 01", "Balata", 100, null, 150],
      [DAY, "Tahsilat", "TH-1", null, null, null, -60, 90],
    ]);
    // Without a word of the program's own the column says what it is in general.
    expect(accountStatementTemplate().source).toContain("İlgili kayıt");
    expect(
      accountStatementFile({ statement, today: input.today }).tables[0]
        ?.columns[3]?.header
    ).toBe("İlgili kayıt");
  });

  test("what is not known has no box, nothing carried has no row, nothing owed is an amount", () => {
    const html = renderDocument(
      accountStatementTemplate().source,
      accountStatementData({
        statement: buildCustomerStatement(statementOf([])),
        ...input,
      }),
      { title: "Döküm", stylesheet: "" }
    ).html;
    for (const words of ["Telefon", "Vergi", "Adres", "Devreden", "–"])
      expect(html).not.toContain(words);
    expect(html).toContain('<td class="num">0,00 TL</td>');
  });

  test("the bank accounts are for a customer who owes, not for a supplier or a credit", () => {
    const pageOf = (balance: number, isSupplier: boolean): string =>
      renderDocument(
        accountStatementTemplate().source,
        {
          company: {
            name: "Yıldız Ltd.",
            bankAccounts: [
              { bank: "Ziraat", iban: "TR330006100519786457841326" },
            ],
          },
          ...accountStatementData({
            statement: buildCustomerStatement(
              statementOf([row({ runningBalance: k(balance) })])
            ),
            ...input,
            isSupplier,
          }),
        },
        { title: "Döküm", stylesheet: "" }
      ).html;
    const hasBank = (html: string): boolean => html.includes("Ziraat");
    expect(hasBank(pageOf(10_000, false))).toBe(true);
    expect(hasBank(pageOf(0, false))).toBe(false);
    expect(hasBank(pageOf(-10_000, false))).toBe(false);
    expect(hasBank(pageOf(-10_000, true))).toBe(false);
  });

  test("the period in words, an open end up to today", () => {
    const period = (from: string | null, to: string | null) =>
      accountStatementData({
        statement: buildCustomerStatement(statementOf([], { from, to })),
        ...input,
      }).period;
    expect(period("2026-11-01", null)).toBe("01.11.2026 – 12.11.2026");
    expect(period(null, "2026-11-05")).toBe("… – 05.11.2026");
  });

  test("the file's amounts are money, gold a plain number of its own decimals", () => {
    const lira = accountStatementFile({
      statement: buildCustomerStatement(
        statementOf([row({})], { from: "2026-11-01", to: "2026-11-05" })
      ),
      today: input.today,
    });
    expect(lira.fileName).toBe("hesap-dokumu-2026-11-01-2026-11-05.xlsx");
    expect(lira.tables[0]?.rows[0]).toEqual([
      DAY,
      "Borç",
      "IE000001",
      100,
      null,
      100,
    ]);
    const theirs = accountStatementFile({
      statement: buildCustomerStatement(statementOf([row({})])),
      today: input.today,
      isSupplier: true,
    });
    expect(theirs.tables[0]?.rows[0]?.at(-1)).toBe(-100);
    // No amount is a text: a column of the file can be added and sorted.
    for (const { columns, rows } of [...lira.tables, ...theirs.tables])
      for (const cells of rows)
        for (const [at, cell] of cells.entries())
          if (columns[at]?.kind === "money")
            expect(["number", "object"]).toContain(typeof cell);
    const gold = accountStatementFile({
      statement: buildCustomerStatement(
        statementOf([row({ debit: 1_250 as Kurus })], { currency: "HAS-G" })
      ),
      today: input.today,
    });
    expect(gold.fileName).toBe("hesap-dokumu-baslangic-2026-11-12.xlsx");
    expect(gold.tables[0]?.columns[3]).toMatchObject({ kind: "number" });
    expect(gold.tables[0]?.rows[0]?.[3]).toBe(1.25);
  });
});
