import { describe, expect, test } from "vitest";

import type { AgingRow, Movement, Statement } from "../../lib/index";
import {
  ACCOUNT_FIELD_LIMITS,
  agingBucketLabels,
  agingBucketOf,
  agingTable,
  cellAmount,
  cellDay,
  cellInteger,
  cellRate,
  cellText,
  checkTaxNumber,
  computeDueDate,
  contactsTable,
  dueRuleLabel,
  invalidFields,
  isCustomerKind,
  isPartyError,
  isSupplierKind,
  isValidDueRule,
  linkKindLabel,
  memberRoleLabel,
  movementKindLabel,
  movementLabel,
  PARTY_REFUSAL_CODES,
  PARTY_TEXTS,
  PartyError,
  partyError,
  parseContactKind,
  parseContactRole,
  statementTable,
  validateAccount,
  validateContact,
} from "../../lib/index";
import { account, contact } from "../support/fixtures";

/** A day as a spreadsheet's date cell. */
const day = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);

const movement = (patch: Partial<Movement> = {}): Movement =>
  ({
    id: "m1",
    accountId: "a1",
    contactId: "c1",
    date: "2026-11-01",
    dueDate: "2026-12-01",
    kind: "invoice",
    side: "debit",
    amount: 1_000,
    currency: "TRY",
    rate: 1_000_000,
    rateDate: null,
    amountBase: 1_000,
    openAmount: 1_000,
    sourceType: null,
    sourceId: null,
    reference: "F-1",
    description: "Satış",
    origin: "post",
    reversalOf: null,
    reversedBy: null,
    createdAt: "2026-11-12T07:00:00.000Z",
    createdBy: null,
    ...patch,
  }) as Movement;

describe("refusals", () => {
  test("a refusal carries its sentence, its ORTAK §10 code and its reason", () => {
    const blocked = partyError(
      PARTY_TEXTS,
      "riskExceeded",
      {
        amount: "5,00 TL",
        limit: "50,00 TL",
      },
      { limit: 5_000 }
    );
    expect(blocked).toBeInstanceOf(PartyError);
    expect(blocked).toMatchObject({
      name: "PartyError",
      code: "BLOCKED",
      message:
        "Bu işlemle hesabın riski limiti 5,00 TL aşıyor (limit 50,00 TL).",
      details: { reason: "riskExceeded", limit: 5_000 },
    });
    expect(partyError(PARTY_TEXTS, "contactNotFound").code).toBe("NOT_FOUND");
    expect(partyError(PARTY_TEXTS, "sourceConflict").code).toBe("CONFLICT");
    expect(partyError(PARTY_TEXTS, "alreadyReversed").code).toBe(
      "WRONG_STATUS"
    );
    // A refusal the table does not name is an input to correct.
    expect(partyError(PARTY_TEXTS, "mergeSelf").code).toBe("INVALID");
    expect(PARTY_REFUSAL_CODES.contactInUse).toBe("BLOCKED");
    const invalid = invalidFields([
      { field: "name", message: "Unvanı yazın." },
      { field: "email", message: "x" },
    ]);
    expect(invalid).toMatchObject({
      code: "INVALID",
      message: "Unvanı yazın.",
      details: { reason: "invalid" },
    });
    expect(invalid.fields.map((issue) => issue.field)).toEqual([
      "name",
      "email",
    ]);
    expect(isPartyError(invalid)).toBe(true);
    expect(isPartyError(new Error("x"))).toBe(false);
  });
});

describe("kinds and labels", () => {
  test("customer and supplier kinds; roles from their names or codes", () => {
    expect(["customer", "both"].map((k) => isCustomerKind(k as never))).toEqual(
      [true, true]
    );
    expect(isCustomerKind("supplier")).toBe(false);
    expect(isSupplierKind("both")).toBe(true);
    expect(isSupplierKind("employee")).toBe(false);
    expect(parseContactRole("ÖĞRENCİ", PARTY_TEXTS.roles)).toBe("student");
    expect(parseContactRole("Member", PARTY_TEXTS.roles)).toBe("member");
    expect(parseContactRole(" My_Role ", PARTY_TEXTS.roles)).toBe("my_role");
    expect(parseContactRole("?", PARTY_TEXTS.roles)).toBeNull();
    expect(parseContactRole("bir rol", PARTY_TEXTS.roles)).toBeNull();
  });

  test("due rules, kinds, members and bonds in words", () => {
    expect(dueRuleLabel(null)).toBe("Peşin");
    expect(dueRuleLabel({ kind: "days", days: 30 })).toBe("30 gün vadeli");
    expect(dueRuleLabel({ kind: "month-end-plus", days: 15 })).toBe(
      "Ay sonu + 15 gün"
    );
    expect(dueRuleLabel({ kind: "day-of-month", day: 5 })).toBe(
      "Her ayın 5. günü"
    );
    expect(movementKindLabel("invoice")).toBe("Fatura");
    // What domain-billing-schedule writes.
    expect(movementKindLabel("installment")).toBe("Taksit");
    expect(movementKindLabel("accrual")).toBe("Borç");
    expect(movementKindLabel("dues")).toBe("dues");
    expect(movementLabel(movement())).toBe("Fatura");
    expect(movementLabel(movement({ reversalOf: "m0" as never }))).toBe(
      "Fatura (Ters kayıt)"
    );
    expect(
      movementLabel(movement({ kind: "payment", reversalOf: "m0" as never }))
    ).toBe("Ödeme iptali");
    expect(memberRoleLabel("guarantor")).toBe("Kefil");
    expect(memberRoleLabel("coach")).toBe("coach");
    expect(linkKindLabel("corporate")).toBe("Kurumsal");
  });
});

describe("tax numbers", () => {
  test("a VKN, a TCKN, the unknown TCKN, a foreign number and the wrong lengths", () => {
    expect(checkTaxNumber(" 100 003 1676 ")).toEqual({
      value: "1000031676",
      type: "vkn",
      issue: null,
    });
    expect(checkTaxNumber("1000031677").issue).toBe("checksum");
    expect(checkTaxNumber("10000000146")).toMatchObject({
      type: "tckn",
      issue: null,
    });
    expect(checkTaxNumber("11111111111").issue).toBeNull();
    expect(checkTaxNumber("10000000147").issue).toBe("checksum");
    expect(checkTaxNumber("12345").issue).toBe("length");
    expect(checkTaxNumber("12345678ab").issue).toBe("length");
    expect(checkTaxNumber("DE123", "DE")).toEqual({
      value: "DE123",
      type: null,
      issue: null,
    });
    expect(checkTaxNumber("")).toEqual({ value: "", type: null, issue: null });
  });
});

describe("validateContact", () => {
  const fields = (input: Parameters<typeof validateContact>[0]) =>
    validateContact(input).issues.map((issue) => issue.field);

  test("a person's name from first and last name, or a refusal on the first name", () => {
    expect(
      validateContact({
        kind: "customer",
        entity: "person",
        firstName: "Ada",
        lastName: "Yılmaz",
      }).contact.name
    ).toBe("Ada Yılmaz");
    expect(fields({ kind: "customer", entity: "person" })).toEqual([
      "firstName",
    ]);
    expect(fields({ kind: "customer" })).toEqual(["name"]);
  });

  test("checks the country, numbers, e-mail, IBAN, labels, currency and terms", () => {
    expect(
      fields({
        kind: "customer",
        name: "Ada",
        country: "Türkiye",
        taxNumber: "1000031677",
        email: "ada@",
        iban: "TR00",
        eInvoiceAlias: "pk@ada",
        despatchAlias: "urn:mail:gb@ada.com.tr",
        currency: "XYZ",
        creditLimit: -1 as never,
        discountRate: 10_001 as never,
        dueRule: { kind: "days", days: 4_000 },
      })
    ).toEqual([
      "country",
      "email",
      "iban",
      "eInvoiceAlias",
      "currency",
      "creditLimit",
      "discountRate",
      "dueRule",
    ]);
    expect(fields({ kind: "customer", name: "Ada", taxNumber: "12" })).toEqual([
      "taxNumber",
    ]);
    expect(
      fields({ kind: "customer", name: "Ada", taxNumber: "1000031677" })
    ).toEqual(["taxNumber"]);
    const valid = validateContact({
      kind: "customer",
      name: "Ada",
      iban: "tr33 0006 1005 1978 6457 8413 26",
      currency: " usd ",
    });
    expect(valid.issues).toEqual([]);
    expect(valid.contact).toMatchObject({
      iban: "TR330006100519786457841326",
      currency: "USD",
    });
  });

  test("a change keeps what it leaves out; a lifecycle sets the status; a long code is refused", () => {
    const existing = contact({
      currency: "USD",
      creditLimit: 500 as never,
      discountRate: 1_250 as never,
      dueRule: { kind: "days", days: 10 },
      birthDate: "2000-01-01",
      status: "passive",
    });
    const { contact: kept, issues } = validateContact(
      { kind: "customer", lifecycle: "frozen" },
      { existing }
    );
    expect(issues).toEqual([]);
    expect(kept).toMatchObject({
      name: "Ada Ltd.",
      currency: "USD",
      creditLimit: 500,
      discountRate: 1_250,
      dueRule: { kind: "days", days: 10 },
      birthDate: "2000-01-01",
      status: "active",
      lifecycle: "frozen",
    });
    expect(
      validateContact({ kind: "customer", name: "A", lifecycle: "left" })
        .contact.status
    ).toBe("passive");
    expect(
      validateContact({ kind: "customer", name: "A" }, { existing }).contact
        .status
    ).toBe("passive");
    expect(
      fields({ kind: "customer", name: "A", code: "x".repeat(51) })
    ).toEqual(["code"]);
    expect(
      fields({ kind: "customer", name: "A", birthDate: "2001-02-29" })
    ).toEqual(["birthDate"]);
    expect(
      validateContact({ kind: "customer", name: "A", code: null }).contact.code
    ).toBeNull();
  });
});

describe("validateAccount", () => {
  const owner = contact({
    currency: "EUR",
    creditLimit: 1_000 as never,
    dueRule: { kind: "days", days: 7 },
    riskAction: "block",
  });

  test("a new account takes the contact's terms and a name with its currency", () => {
    const { account: fields, issues } = validateAccount(
      { contactId: owner.id },
      { contact: owner }
    );
    expect(issues).toEqual([]);
    expect(fields).toEqual({
      code: null,
      name: "Ada Ltd. EUR",
      currency: "EUR",
      dueRule: { kind: "days", days: 7 },
      creditLimit: 1_000,
      riskAction: "block",
      status: "active",
      kind: null,
      responsibleId: null,
    });
    expect(
      validateAccount(
        { contactId: owner.id, currency: "try" },
        { contact: owner }
      ).account.name
    ).toBe("Ada Ltd.");
  });

  test("a change keeps its own terms; a blank code keeps the saved one", () => {
    const existing = account({
      code: "H-1",
      currency: "USD",
      creditLimit: 99 as never,
      dueRule: { kind: "day-of-month", day: 5 },
      riskAction: "approve",
      status: "passive",
      kind: "fleet",
      responsibleId: "c7" as never,
    });
    const { account: fields, issues } = validateAccount(
      { contactId: owner.id, code: " " },
      { contact: owner, existing }
    );
    expect(issues).toEqual([]);
    expect(fields).toMatchObject({
      code: "H-1",
      name: "Ada Ltd.",
      currency: "USD",
      creditLimit: 99,
      dueRule: { kind: "day-of-month", day: 5 },
      riskAction: "approve",
      status: "passive",
      kind: "fleet",
      responsibleId: "c7",
    });
    expect(
      validateAccount({ contactId: owner.id }, { contact: owner, existing })
        .account.code
    ).toBe("H-1");
  });

  test("refuses a long code and name, a bad currency, limit, due rule and kind", () => {
    const { issues } = validateAccount(
      {
        contactId: owner.id,
        code: "x".repeat(ACCOUNT_FIELD_LIMITS.code + 1),
        name: "y".repeat(ACCOUNT_FIELD_LIMITS.name + 1),
        currency: "XYZ",
        creditLimit: 1.5 as never,
        dueRule: { kind: "day-of-month", day: 32 },
        kind: "dealer" as never,
      },
      { contact: owner }
    );
    expect(issues.map((issue) => issue.field)).toEqual([
      "currency",
      "code",
      "name",
      "creditLimit",
      "dueRule",
      "kind",
    ]);
    expect(issues[1]?.message).toBe("En çok 40 karakter yazılabilir.");
  });
});

describe("due dates", () => {
  test("every rule, a short month and the calendar's ends", () => {
    expect(isValidDueRule({ kind: "days", days: 3_650 })).toBe(true);
    expect(isValidDueRule({ kind: "days", days: 1.5 })).toBe(false);
    expect(isValidDueRule({ kind: "x" } as never)).toBe(false);
    expect(isValidDueRule({ kind: "day-of-month", day: 31 })).toBe(true);
    expect(computeDueDate("2026-11-12", null)).toBe("2026-11-12");
    expect(computeDueDate("2026-11-12", { kind: "days", days: 30 })).toBe(
      "2026-12-12"
    );
    expect(
      computeDueDate("2026-01-20", { kind: "month-end-plus", days: 10 })
    ).toBe("2026-02-10");
    // The 31st of a month that has 30 days is its last day.
    expect(
      computeDueDate("2026-04-20", { kind: "day-of-month", day: 31 })
    ).toBe("2026-04-30");
    expect(
      computeDueDate("2026-04-20", { kind: "day-of-month", day: 10 })
    ).toBe("2026-05-10");
    expect(computeDueDate("2026-12-20", { kind: "day-of-month", day: 5 })).toBe(
      "2027-01-05"
    );
    expect(
      computeDueDate("2026-02-10", { kind: "day-of-month", day: 30 })
    ).toBe("2026-02-28");
    expect(() => computeDueDate("2026-02-30", null)).toThrow(RangeError);
    expect(() =>
      computeDueDate("9999-12-31", { kind: "days", days: 1 })
    ).toThrow(RangeError);
  });
});

describe("cells", () => {
  test("text, amounts, whole numbers, days and rates as a sheet holds them", () => {
    expect(cellText(null)).toBe("");
    expect(cellText(true)).toBe("");
    expect(cellText(new Date(Number.NaN))).toBe("");
    expect(cellText(new Date(Date.UTC(2026, 10, 12)))).toBe("2026-11-12");
    expect(cellText(" 12 ")).toBe("12");
    expect(cellAmount(1250.5)).toBe(125_050);
    expect(cellAmount("1.250,50")).toBe(125_050);
    expect(cellAmount("")).toBeNull();
    expect(cellAmount("abc")).toBeNaN();
    expect(cellAmount(1, "XYZ")).toBeNaN();
    expect(cellInteger(30)).toBe(30);
    expect(cellInteger(1.5)).toBeNaN();
    expect(cellInteger("-3")).toBe(-3);
    expect(cellInteger("3a")).toBeNaN();
    expect(cellInteger(undefined)).toBeNull();
    expect(cellDay(new Date(Date.UTC(2026, 10, 12)))).toBe("2026-11-12");
    expect(cellDay("2026-11-12")).toBe("2026-11-12");
    expect(cellDay("1.2.2026")).toBe("2026-02-01");
    expect(cellDay("31.02.2026")).toBeNull();
    expect(cellDay("")).toBeNull();
    expect(cellRate(40.5)).toBe(40_500_000);
    expect(cellRate("40,5")).toBe(40_500_000);
    expect(cellRate("0")).toBeNaN();
    expect(cellRate(2 ** 60)).toBeNaN();
    expect(cellRate(null)).toBeNull();
  });
});

describe("aging", () => {
  test("bucket of a day and the bucket headers", () => {
    expect(agingBucketOf(0, [30, 60])).toBe(-1);
    expect(agingBucketOf(30, [30, 60])).toBe(0);
    expect(agingBucketOf(61, [30, 60])).toBe(2);
    expect(agingBucketLabels([30, 60])).toEqual([
      "1–30 gün",
      "31–60 gün",
      "60 gün üstü",
    ]);
  });
});

describe("export tables", () => {
  const statement: Statement = {
    accountId: "a1" as never,
    currency: "USD",
    inBase: false,
    from: "2026-11-01",
    to: "2026-11-30",
    opening: 1_000 as never,
    lines: [
      {
        movement: movement(),
        debit: 2_500 as never,
        credit: 0 as never,
        balance: 3_500 as never,
      },
      {
        movement: movement({ side: "credit", kind: "collection" }),
        debit: 0 as never,
        credit: 500 as never,
        balance: 3_000 as never,
      },
    ],
    debitTotal: 2_500 as never,
    creditTotal: 500 as never,
    closing: 3_000 as never,
  };

  test("the contact list as the import reads it back, with the balance when known", () => {
    const row = {
      ...contact({
        dueRule: { kind: "days", days: 30 },
        creditLimit: 150_050 as never,
        groupId: "g1" as never,
        tagIds: ["t1", "t2"] as never,
        roles: ["student", "my_role"],
        birthDate: "2012-04-23",
      }),
      balanceBase: 12_345,
    };
    const table = contactsTable([row], {
      groupNames: new Map([["g1" as never, "Bayi"]]),
      tagNames: new Map([["t1" as never, "VIP"]]),
    });
    expect(table.name).toBe("Cariler");
    expect(table.columns.at(-1)).toMatchObject({
      header: "Bakiye",
      kind: "money",
    });
    expect(table.rows[0]).toEqual([
      "C00001",
      "Ada Ltd.",
      "Müşteri",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "TR",
      "",
      "",
      "TRY",
      30,
      1500.5,
      "",
      "",
      "Bayi",
      "VIP",
      "",
      "",
      day("2012-04-23"),
      "Öğrenci, my_role",
      "Etkin",
      123.45,
    ]);
    const plain = contactsTable([
      contact({
        dueRule: { kind: "day-of-month", day: 5 },
        groupId: "g2" as never,
      }),
    ]);
    expect(plain.columns.at(-1)?.header).toBe("Durum");
    expect(plain.rows[0]?.slice(15, 21)).toEqual([null, null, "", "", "", ""]);
    expect(
      contactsTable([{ ...contact(), balanceBase: undefined }]).rows
    ).toHaveLength(1);
  });

  test("a statement with its opening, lines and totals; a currency without cents", () => {
    const table = statementTable(statement);
    expect(table.columns[5]?.kind).toBe("money");
    expect(table.rows).toEqual([
      [
        day("2026-11-01"),
        null,
        "Devreden bakiye",
        "",
        "",
        null,
        null,
        10,
        "USD",
      ],
      [
        day("2026-11-01"),
        day("2026-12-01"),
        "Fatura",
        "F-1",
        "Satış",
        25,
        null,
        35,
        "USD",
      ],
      [
        day("2026-11-01"),
        day("2026-12-01"),
        "Tahsilat",
        "F-1",
        "Satış",
        null,
        5,
        30,
        "USD",
      ],
      [day("2026-11-30"), null, "Dönem toplamı", "", "", 25, 5, 30, "USD"],
    ]);
    const yen = statementTable({ ...statement, currency: "JPY", lines: [] });
    expect(yen.columns[5]?.kind).toBe("number");
    expect(yen.rows[0]?.[7]).toBe(1_000);
  });

  test("aging with its buckets as columns", () => {
    const row: AgingRow = {
      accountId: "a1" as never,
      contactId: "c1" as never,
      code: "C00001",
      name: "Ada",
      currency: "TRY",
      notDue: 100 as never,
      buckets: [200, 300] as never,
      total: 600 as never,
      oldestDays: 45,
    };
    const table = agingTable([row], { limits: [30] });
    expect(table.columns.map((column) => column.header)).toEqual([
      "Hesap kodu",
      "Hesap adı",
      "Para birimi",
      "Vadesi gelmemiş",
      "1–30 gün",
      "30 gün üstü",
      "Toplam",
      "En eski gecikme (gün)",
    ]);
    expect(table.rows[0]).toEqual(["C00001", "Ada", "TRY", 1, 2, 3, 6, 45]);
    expect(agingTable([]).columns).toHaveLength(10);
  });
});

describe("small branches", () => {
  test("a blank code on a new account, an empty kind cell, a balance a row lacks", () => {
    expect(
      validateAccount(
        { contactId: "c1" as never, code: " " },
        { contact: contact() }
      ).account.code
    ).toBeNull();
    expect(parseContactKind(null)).toBeNull();
    const table = contactsTable([
      { ...contact(), balanceBase: 100 },
      { ...contact({ code: "C00002" }) },
    ]);
    expect(table.rows.map((row) => row.at(-1))).toEqual([1, 0]);
  });
});
