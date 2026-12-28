import { renderDocument } from "@handijitcom/doc-template";
import { describe, expect, test } from "vitest";

import type { AccountId, StatementDocumentData } from "../../lib/index";
import {
  buildAccountStatement,
  overdueDaysOf,
  PARTY_TEXTS,
  STATEMENT_TEMPLATE_KEY,
  statementDocumentData,
  statementTemplate,
} from "../../lib/index";
import { k, openStore } from "../support/db";

const company = {
  name: "Han Ticaret",
  address: "Sanayi Cad. 48\nPendik / İstanbul",
  taxOffice: "Pendik",
  taxNumber: "6540012345",
};

const world = () => {
  const { store } = openStore();
  const ada = store.contacts.save({
    kind: "customer",
    name: "Ada Gıda Ltd. Şti.",
    taxOffice: "Kadıköy",
    taxNumber: "1000031676",
    address: "Bağdat Cad. 1",
    district: "Kadıköy",
    city: "İstanbul",
  });
  const account = store.accounts.forContact(ada.id)[0] as { id: AccountId };
  store.ledger.post({
    accountId: account.id,
    date: "2026-11-01",
    kind: "invoice",
    side: "debit",
    amount: k(161_940),
    reference: "FAT42",
    description: "Satış",
  });
  const collection = store.ledger.post({
    accountId: account.id,
    date: "2026-11-05",
    kind: "collection",
    side: "credit",
    amount: k(100_000),
  });
  store.ledger.reverse(collection.id);
  return { store, ada, account: account.id };
};

const render = (data: StatementDocumentData, template = statementTemplate()) =>
  renderDocument(template.source, data, { title: "Ekstre", stylesheet: "" });

describe("the statement document", () => {
  test("is a doc-template template the program renders with the theme's letterhead", () => {
    const { store, ada, account } = world();
    expect(statementTemplate()).toMatchObject({
      key: STATEMENT_TEMPLATE_KEY,
      name: "Cari hesap ekstresi",
      kind: "statement",
      paper: "A4",
    });
    const data = statementDocumentData({
      statement: store.ledger.statement({ accountId: account }),
      contact: ada,
      company,
      printedOn: "2026-11-12",
      isReconciliation: true,
    });
    expect(data.party).toEqual({
      code: "C00001",
      name: "Ada Gıda Ltd. Şti.",
      phone: ada.phone,
      tax: "Kadıköy 1000031676",
      address: "Bağdat Cad. 1, Kadıköy, İstanbul",
      taxOffice: "Kadıköy",
      taxNumber: "1000031676",
    });
    expect(
      data.lines.map((line) => [line.label, line.debit, line.credit])
    ).toEqual([
      ["Fatura", 161_940, null],
      ["Tahsilat", null, 100_000],
      ["Tahsilat iptali", 100_000, null],
    ]);
    const { html, missing } = render(data);
    expect(missing).toEqual([]);
    expect(html).toContain("Han Ticaret");
    // The letter is not headed as the statement it carries.
    expect(html).toContain("Mutabakat mektubu");
    expect(html).not.toContain("Cari hesap ekstresi");
    expect(html).toContain("1.619,40 TL Borçlu");
    // Whose each balance is stands beside it; none has a sign.
    expect(data.lines.map((line) => line.balanceSide)).toEqual([
      "Borçlu",
      "Borçlu",
      "Borçlu",
    ]);
    const credit = render({
      ...data,
      ...statementDocumentData({
        statement: {
          ...store.ledger.statement({ accountId: account }),
          opening: k(-15_440_000),
          lines: [],
        },
        contact: ada,
        company,
        printedOn: "2026-11-12",
      }),
    }).html;
    expect(credit).toContain("154.400,00 Alacaklı");
    expect(credit).not.toContain("-154.400,00");
    expect(html).toContain("Tüm hareketler");
    expect(html).toContain("12.11.2026 günü itibarıyla bakiyeniz");
    expect(html).toContain("01.11.2026");
    expect(html).toContain("Mutabık değilseniz");
    expect(html).not.toContain("kurla çevrilmiştir");
  });

  test("a period, an account of its own, a statement in lira and an empty one", () => {
    const { store, ada, account } = world();
    const usd = store.accounts.save({ contactId: ada.id, currency: "USD" });
    const data = statementDocumentData({
      statement: {
        ...store.ledger.statement({ accountId: account, inBase: true }),
        from: "2026-12-01",
        to: "2026-12-31",
        lines: [],
        closing: k(-500),
      },
      contact: ada,
      account: usd,
      company,
      printedOn: "2026-12-31",
    });
    // The currency stands in its own box; two names are for an account with a name of its own.
    expect(data.party.name).toBe("Ada Gıda Ltd. Şti.");
    const named = store.accounts.save({ contactId: ada.id, name: "Şantiye" });
    expect(
      statementDocumentData({
        statement: store.ledger.statement({ accountId: named.id }),
        contact: ada,
        account: named,
        company,
        printedOn: "2026-12-31",
      }).party.name
    ).toBe("Şantiye\nAda Gıda Ltd. Şti.");
    expect(data.currencyNote).toBe("Tüm hareketler TL karşılığıyla");
    const { html } = render(data);
    expect(html).toContain("01.12.2026 – 31.12.2026");
    expect(html).toContain("Cari hesap ekstresi");
    expect(html).not.toContain("Mutabakat mektubu");
    expect(html).toContain("Bu dönemde hareket yok.");
    expect(html).toContain("5,00 TL Alacaklı");
    expect(html).toContain("kurla çevrilmiştir");
    expect(html).not.toContain("Mutabık değilseniz");
    expect(render({ ...data, from: null }).html).toContain("… – 31.12.2026");
    const running = statementDocumentData({
      statement: {
        ...store.ledger.statement({ accountId: account }),
        from: "2026-11-01",
      },
      contact: ada,
      company,
      printedOn: "2026-11-12",
    });
    expect(render(running).html).toContain("01.11.2026 – 12.11.2026");
    const settled = statementDocumentData({
      statement: {
        ...store.ledger.statement({ accountId: account }),
        closing: k(0),
      },
      contact: ada,
      account: store.accounts.get(account),
      company,
      printedOn: "2026-12-31",
    });
    expect(settled.closingSide).toBe("Bakiye yok");
    expect(settled.party.name).toBe("Ada Gıda Ltd. Şti.");
  });

  test("what is not known has no box, nothing carried has no row, nothing owed no amount", () => {
    const { store } = openStore();
    const contact = store.contacts.save({ kind: "customer", name: "Ece" });
    const { id } = store.accounts.forContact(contact.id)[0] as {
      id: AccountId;
    };
    const printed = (given: typeof contact): string =>
      render(
        statementDocumentData({
          statement: store.ledger.statement({ accountId: id }),
          contact: given,
          company: { name: "Han Ticaret" },
          printedOn: "2026-11-12",
        })
      ).html;
    const html = printed(contact);
    for (const words of ["Telefon", "Vergi", "Adres", "Devreden", "0,00 TL "])
      expect(html).not.toContain(words);
    expect(html).toContain("Bakiye yok");
    // A tax number alone is written without the space of an office before it.
    const known = printed({
      ...contact,
      phone: "+905329000007",
      taxNumber: "1000031676",
    });
    expect(known).toContain(">1000031676<");
    expect(known).toContain("0532 900 00 07");
  });

  test("its headings follow the program's texts and never read as template tags", () => {
    const texts = {
      ...PARTY_TEXTS,
      statement: {
        ...PARTY_TEXTS.statement,
        opening: "Devir <{{x}}> & önceki",
      },
    };
    const template = statementTemplate(texts);
    expect(template.source).toContain("Devir &lt;\\{{x}}&gt; &amp; önceki");
    const { store, ada, account } = world();
    const { html, missing } = render(
      statementDocumentData({
        statement: {
          ...store.ledger.statement({ accountId: account }),
          opening: k(500),
        },
        contact: ada,
        company,
        printedOn: "2026-11-12",
        texts,
      }),
      template
    );
    expect(missing).toEqual([]);
    expect(html).toContain("Devir &lt;{{x}}&gt; &amp; önceki");
  });
});

describe("buildAccountStatement and overdueDaysOf", () => {
  test("labels with the default texts; overdue only past the payment day", () => {
    const statement = buildAccountStatement({
      accountId: "a" as never,
      currency: "TRY",
      from: null,
      to: null,
      opening: 0 as never,
      movements: [
        {
          id: "m1",
          date: "2026-11-01",
          kind: "collection",
          side: "credit",
          amount: 500,
          sourceType: null,
          sourceId: null,
          reference: "",
        } as never,
      ],
    });
    expect(statement.rows[0]).toMatchObject({
      documentType: "party.movement",
      documentId: "m1",
      documentLabel: "Tahsilat",
      runningBalance: -500,
    });
    expect(overdueDaysOf(null, "2026-11-12")).toBe(0);
    expect(overdueDaysOf("2026-11-12", "2026-11-12")).toBe(0);
    expect(overdueDaysOf("2026-11-10", "2026-11-12")).toBe(2);
  });
});
