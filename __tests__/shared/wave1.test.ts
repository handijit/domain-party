import { describe, expect, test } from "vitest";

import {
  ACCOUNT_KINDS,
  PARTY_TEXTS,
  CONTACT_ROLES,
  isLanguageCode,
  LIFECYCLES,
  lifecycleStatus,
  LOCATION_KINDS,
  MOVEMENT_KINDS,
  movementKindLabel,
  NOTE_CHANNELS,
  planAllocation,
  SETTLING_KINDS,
  TAX_PROFILES,
  validateAccount,
  validateContact,
} from "../../lib/index";
import type { OpenItem } from "../../lib/index";
import { promiseStatusOf } from "../../lib/sqlite/note-store";
import {
  medianOf,
  monthsBefore,
  summarizeClosed,
} from "../../lib/sqlite/payment-stats";
import { k } from "../support/db";
import {
  account as makeAccount,
  contact as makeContact,
} from "../support/fixtures";

const fieldsOf = (issues: readonly { field: string }[]): string[] =>
  issues.map((issue) => issue.field);

describe("the wave 1 contact fields", () => {
  test("settle the tax profile, language, roles, lifecycle and numbers", () => {
    const { contact, issues } = validateContact({
      kind: "customer",
      name: "Ece Kaya",
      taxProfile: "sole_proprietor",
      language: " EN ",
      roles: [" member ", "guardian", "member"],
      lifecycle: "frozen",
      personNo: " U-17 ",
      cardNo: " K0042 ",
      qrCode: " hj:42 ",
      birthDate: "2012-02-29",
    });
    expect(issues).toEqual([]);
    expect(contact).toMatchObject({
      taxProfile: "sole_proprietor",
      language: "en",
      roles: ["member", "guardian"],
      lifecycle: "frozen",
      status: "active",
      personNo: "U-17",
      cardNo: "K0042",
      qrCode: "hj:42",
      birthDate: "2012-02-29",
    });
  });

  test("a lifecycle given without a status sets it; a status given wins", () => {
    for (const [lifecycle, status] of [
      ["candidate", "active"],
      ["active", "active"],
      ["frozen", "active"],
      ["passive", "passive"],
      ["left", "passive"],
    ] as const) {
      expect(lifecycleStatus(lifecycle)).toBe(status);
      expect(
        validateContact({ kind: "other", name: "A", lifecycle }).contact.status
      ).toBe(status);
    }
    expect(
      validateContact({
        kind: "other",
        name: "A",
        lifecycle: "left",
        status: "active",
      }).contact.status
    ).toBe("active");
    // A change that leaves the lifecycle out keeps the saved status.
    const existing = makeContact({ lifecycle: "left", status: "passive" });
    expect(
      validateContact({ kind: "customer" }, { existing }).contact
    ).toMatchObject({ lifecycle: "left", status: "passive" });
    expect(
      validateContact({ kind: "customer", lifecycle: null }, { existing })
        .contact
    ).toMatchObject({ lifecycle: null, status: "passive" });
  });

  test("refuses what is not one of the lists or not a day", () => {
    const { issues } = validateContact({
      kind: "customer",
      name: "A",
      taxProfile: "firm" as never,
      language: "tur",
      roles: ["Üye"],
      lifecycle: "gone" as never,
      birthDate: "2026-02-30",
      personNo: "1".repeat(31),
      cardNo: "2".repeat(41),
      qrCode: "3".repeat(201),
    });
    expect(fieldsOf(issues).sort()).toEqual(
      [
        "birthDate",
        "cardNo",
        "language",
        "lifecycle",
        "personNo",
        "qrCode",
        "roles",
        "taxProfile",
      ].sort()
    );
    // At the limits.
    expect(
      validateContact({
        kind: "customer",
        name: "A",
        personNo: "1".repeat(30),
        cardNo: "2".repeat(40),
        qrCode: "3".repeat(200),
        language: "",
      }).issues
    ).toEqual([]);
  });

  test("a change keeps the saved values it leaves out", () => {
    const existing = makeContact({
      taxProfile: "public",
      language: "de",
      roles: ["donor"],
      personNo: "P1",
      birthDate: "1980-01-01",
    });
    expect(
      validateContact({ kind: "customer" }, { existing }).contact
    ).toMatchObject({
      taxProfile: "public",
      language: "de",
      roles: ["donor"],
      personNo: "P1",
      birthDate: "1980-01-01",
    });
    expect(
      validateContact(
        { kind: "customer", roles: [], birthDate: null, taxProfile: "" },
        { existing }
      ).contact
    ).toMatchObject({ roles: [], birthDate: null, taxProfile: "" });
  });

  test("an account's kind and responsible person", () => {
    const owner = makeContact();
    expect(
      validateAccount(
        { contactId: "c1", kind: "family", responsibleId: "c9" },
        { contact: owner }
      ).account
    ).toMatchObject({ kind: "family", responsibleId: "c9" });
    expect(
      fieldsOf(
        validateAccount(
          { contactId: "c1", kind: "club" as never },
          { contact: owner }
        ).issues
      )
    ).toEqual(["kind"]);
    const existing = makeAccount({ kind: "household", responsibleId: "c5" });
    expect(
      validateAccount({ contactId: "c1" }, { contact: owner, existing }).account
    ).toMatchObject({ kind: "household", responsibleId: "c5" });
    expect(
      validateAccount(
        { contactId: "c1", kind: null, responsibleId: null },
        { contact: owner, existing }
      ).account
    ).toMatchObject({ kind: null, responsibleId: null });
  });

  test("names every list entry in Turkish", () => {
    expect(TAX_PROFILES.map((p) => PARTY_TEXTS.taxProfiles[p])).toEqual([
      "Belirtilmemiş",
      "Şirket",
      "Şahıs işletmesi",
      "Nihai tüketici",
      "Kamu kurumu",
    ]);
    expect(LIFECYCLES.map((l) => PARTY_TEXTS.lifecycles[l])).toEqual([
      "Aday",
      "Aktif",
      "Dondurulmuş",
      "Pasif",
      "Ayrıldı",
    ]);
    expect(CONTACT_ROLES.every((r) => PARTY_TEXTS.roles[r] !== undefined)).toBe(
      true
    );
    expect(CONTACT_ROLES).toHaveLength(14);
    expect(ACCOUNT_KINDS.map((a) => PARTY_TEXTS.accountKinds[a])).toEqual([
      "Kişi",
      "Aile",
      "Hane",
      "Firma",
      "Birim",
      "Kurumsal",
      "Filo",
      "Sigorta",
    ]);
    expect(LOCATION_KINDS.map((l) => PARTY_TEXTS.locationKinds[l])).toEqual([
      "Ev",
      "İşyeri",
      "Bina",
      "Daire",
      "Alan",
      "Şube",
      "Depo",
      "Diğer",
    ]);
    expect(NOTE_CHANNELS.map((c) => PARTY_TEXTS.noteChannels[c])).toHaveLength(
      7
    );
    expect(isLanguageCode("")).toBe(true);
    expect(isLanguageCode("tr")).toBe(true);
    expect(isLanguageCode("TR")).toBe(false);
    expect(isLanguageCode("t")).toBe(false);
  });

  test("an import close is a settling kind with its own name", () => {
    expect(MOVEMENT_KINDS).toContain("import_close");
    expect(SETTLING_KINDS).toContain("import_close");
    expect(movementKindLabel("import_close")).toBe("Dış kapama");
  });
});

describe("planAllocation's order", () => {
  const item = (
    id: string,
    kind: string,
    dueDate: string,
    openAmount: number
  ): OpenItem => ({
    id,
    kind,
    dueDate,
    date: "2026-01-01",
    openAmount: k(openAmount),
  });
  const items = [
    item("a", "dues", "2026-03-01", 100),
    item("b", "late_fee", "2026-01-15", 10),
    item("c", "dues", "2026-01-01", 100),
    item("d", "late_fee", "2026-02-01", 10),
  ];

  test("overdue first, each part in the kind priority and due order", () => {
    expect(
      planAllocation(k(1_000), items, {
        kindPriority: ["dues", "late_fee"],
        overdueFirst: true,
        asOf: "2026-02-01",
      }).map((t) => t.movementId)
    ).toEqual(["c", "b", "a", "d"]);
    // An item due on the day itself is not yet overdue.
    expect(
      planAllocation(k(1_000), items, {
        overdueFirst: true,
        asOf: "2026-01-15",
      }).map((t) => t.movementId)
    ).toEqual(["c", "b", "d", "a"]);
    // The kind priority alone, given as before.
    expect(
      planAllocation(k(1_000), items, ["late_fee"]).map((t) => t.movementId)
    ).toEqual(["b", "d", "c", "a"]);
  });

  test("an advance leaves the amount past the overdue items open", () => {
    expect(
      planAllocation(k(1_000), items, {
        overpayment: "advance",
        asOf: "2026-02-01",
      })
    ).toEqual([
      { movementId: "c", amount: 100 },
      { movementId: "b", amount: 10 },
    ]);
    expect(
      planAllocation(k(1_000), items, {
        overpayment: "not-due",
        asOf: "2026-02-01",
      })
    ).toHaveLength(4);
  });

  test("asks for the day it judges overdue on", () => {
    expect(() => planAllocation(k(1), items, { overdueFirst: true })).toThrow(
      TypeError
    );
    expect(() =>
      planAllocation(k(1), items, { overpayment: "advance" })
    ).toThrow(TypeError);
    expect(planAllocation(k(5), items, {})).toEqual([
      { movementId: "c", amount: 5 },
    ]);
  });
});

describe("payment figures", () => {
  test("months before a day, the day held to the earlier month's length", () => {
    expect(monthsBefore("2026-11-12", 12)).toBe("2025-11-12");
    expect(monthsBefore("2026-11-12", 6)).toBe("2026-05-12");
    expect(monthsBefore("2026-01-31", 1)).toBe("2025-12-31");
    expect(monthsBefore("2026-03-31", 1)).toBe("2026-02-28");
    expect(monthsBefore("2024-03-31", 1)).toBe("2024-02-29");
    expect(monthsBefore("2025-02-28", 12)).toBe("2024-02-28");
    expect(monthsBefore("0001-06-15", 5)).toBe("0001-01-15");
  });

  test("the median of whole days", () => {
    expect(medianOf([])).toBeNull();
    expect(medianOf([7])).toBe(7);
    expect(medianOf([10, -2, 3])).toBe(3);
    expect(medianOf([1, 4, 2, 9])).toBe(3);
    expect(medianOf([0, 1])).toBe(0.5);
  });

  test("a window holds items after its start and through its last day", () => {
    const due = "2025-01-01";
    const items = [
      // On the window's start: outside it.
      { dueDate: due, closedOn: "2025-11-12", weight: 100 },
      // The first day in it (the earlier half).
      { dueDate: "2025-11-03", closedOn: "2025-11-13", weight: 100 },
      // The earlier half's last day.
      { dueDate: "2026-05-02", closedOn: "2026-05-12", weight: 300 },
      // The later half.
      { dueDate: "2026-05-13", closedOn: "2026-06-12", weight: 100 },
      // The window's last day.
      { dueDate: "2026-11-02", closedOn: "2026-11-12", weight: 100 },
      // After the day asked about: not counted, not the last close.
      { dueDate: "2026-11-01", closedOn: "2026-11-13", weight: 100 },
    ];
    expect(summarizeClosed(items, "2026-11-12", 12)).toEqual({
      closedCount: 4,
      // Delays 10, 10, 30, 10.
      medianDelayDays: 10,
      // The later half's median (30, 10 → 20) minus the earlier half's (10, 10 → 10).
      trendDays: 10,
      lastClosedOn: "2026-11-12",
      // (10·100 + 10·300 + 30·100 + 10·100) / 600.
      averageDelayDays: 13.3,
    });
    expect(summarizeClosed([], "2026-11-12", 12)).toEqual({
      closedCount: 0,
      medianDelayDays: null,
      trendDays: null,
      lastClosedOn: null,
      averageDelayDays: null,
    });
    // One half empty: no trend; an early payment counts as a negative delay.
    expect(
      summarizeClosed(
        [{ dueDate: "2026-11-10", closedOn: "2026-11-05", weight: 0 }],
        "2026-11-12",
        12
      )
    ).toMatchObject({
      closedCount: 1,
      medianDelayDays: -5,
      trendDays: null,
      averageDelayDays: null,
    });
  });

  test("a promise is kept at its amount, broken only after its day", () => {
    expect(promiseStatusOf(1_000, 1_000, "2026-11-20", "2026-11-25")).toBe(
      "kept"
    );
    expect(promiseStatusOf(1_000, 999, "2026-11-20", "2026-11-20")).toBe(
      "pending"
    );
    expect(promiseStatusOf(1_000, 999, "2026-11-20", "2026-11-21")).toBe(
      "broken"
    );
    // A promise without an amount is kept by any payment.
    expect(promiseStatusOf(0, 0, "2026-11-20", "2026-11-19")).toBe("pending");
    expect(promiseStatusOf(0, 1, "2026-11-20", "2026-11-21")).toBe("kept");
  });
});
