import { describe, expect, test } from "vitest";

import {
  PARTY_RECORD_TYPES,
  PARTY_TEXTS,
  isCurrentOn,
  isParentKind,
  LINK_KINDS,
  linkKindLabel,
  normalizeCoordinates,
  PARENT_KINDS,
  parentKindLabel,
  validateContact,
} from "../../lib/index";
import { contact } from "../support/fixtures";

describe("coordinates", () => {
  test("keeps one spelling of a point: decimal degrees, latitude first", () => {
    expect(normalizeCoordinates("41.008238, 28.978359")).toBe(
      "41.008238,28.978359"
    );
    expect(normalizeCoordinates(" 41.008238;28.9783 ")).toBe(
      "41.008238,28.9783"
    );
    // At most six decimals.
    expect(normalizeCoordinates("41.0082380;28.9783")).toBeNull();
    expect(normalizeCoordinates("+39.92 32.85")).toBe("39.92,32.85");
    expect(normalizeCoordinates("-0.000 -0")).toBe("0,0");
    expect(normalizeCoordinates("-33.8688,151.2093")).toBe("-33.8688,151.2093");
    expect(normalizeCoordinates("090,180")).toBe("90,180");
    expect(normalizeCoordinates("-90.0,-180.000")).toBe("-90,-180");
    expect(normalizeCoordinates("   ")).toBe("");
  });

  test("refuses what is not a point", () => {
    for (const text of [
      "90.000001,0",
      "0,180.1",
      "91,0",
      "0,181",
      "41,0 28,9",
      "41.1234567,28",
      "kuzey",
      "41.0",
      "1.2.3,4",
    ])
      expect(normalizeCoordinates(text)).toBeNull();
  });
});

describe("periods and kinds", () => {
  test("a period holds the days between its ends, an open end every day on that side", () => {
    const period = { startsOn: "2026-09-01", endsOn: "2027-06-30" };
    expect(isCurrentOn(period, "2026-09-01")).toBe(true);
    expect(isCurrentOn(period, "2027-06-30")).toBe(true);
    expect(isCurrentOn(period, "2026-08-31")).toBe(false);
    expect(isCurrentOn(period, "2027-07-01")).toBe(false);
    expect(isCurrentOn({ startsOn: null, endsOn: null }, "1900-01-01")).toBe(
      true
    );
    expect(
      isCurrentOn({ startsOn: null, endsOn: "2026-01-01" }, "2026-01-02")
    ).toBe(false);
  });

  test("names the kinds of bonds and parent accounts", () => {
    expect(LINK_KINDS.map((kind) => linkKindLabel(kind))).toEqual([
      "Veli",
      "Kardeş",
      "Hane",
      "Çalıştığı firma",
      "Yetkili teslim alan",
      "Temsilci",
      "Site yönetimi",
      "Zincir",
      "Filo",
      "Kurumsal",
      "Vasi",
      "Eş",
      "Akraba",
      "Sahip",
      "Refakatçi",
      "Acil durum kişisi",
      "Diğer",
    ]);
    expect(linkKindLabel("koc")).toBe("koc");
    expect(
      linkKindLabel("koc", {
        ...PARTY_TEXTS,
        linkKinds: { koc: "Antrenör" },
      })
    ).toBe("Antrenör");
    expect(PARENT_KINDS.map((kind) => parentKindLabel(kind))).toEqual([
      "Site yönetimi",
      "Zincir",
      "Filo",
      "Kurumsal",
      "Üst hesap",
    ]);
    expect(PARENT_KINDS.every(isParentKind)).toBe(true);
    // No dealer kind: a fleet or corporate account is a party account type.
    expect(isParentKind("dealer")).toBe(false);
    expect(LINK_KINDS).not.toContain("dealer");
    expect(isParentKind("branch")).toBe(false);
    expect(PARTY_RECORD_TYPES.contactLink).toBe("party.contact_link");
  });
});

describe("validateContact and the parent account", () => {
  test("a parent's kind defaults to other and goes with the parent", () => {
    expect(
      validateContact({ kind: "customer", name: "Şube", parentId: "c9" })
        .contact
    ).toMatchObject({ parentId: "c9", parentKind: "other" });
    expect(
      validateContact({
        kind: "customer",
        name: "Şube",
        parentId: "c9",
        parentKind: "chain",
      }).contact
    ).toMatchObject({ parentId: "c9", parentKind: "chain" });
    expect(
      validateContact({ kind: "customer", name: "Ada", parentKind: "chain" })
        .contact
    ).toMatchObject({ parentId: null, parentKind: null });
  });

  test("a change keeps the saved parent unless it is given", () => {
    const existing = contact({ parentId: "c9", parentKind: "fleet" });
    expect(
      validateContact({ kind: "customer" }, { existing }).contact
    ).toMatchObject({ parentId: "c9", parentKind: "fleet" });
    expect(
      validateContact({ kind: "customer", parentId: null }, { existing })
        .contact
    ).toMatchObject({ parentId: null, parentKind: null });
    expect(
      validateContact({ kind: "customer", parentKind: "fleet" }, { existing })
        .contact
    ).toMatchObject({ parentId: "c9", parentKind: "fleet" });
  });

  test("refuses a kind it does not know", () => {
    expect(
      validateContact({
        kind: "customer",
        name: "Ada",
        parentId: "c9",
        parentKind: "branch" as never,
      }).issues
    ).toEqual([
      { field: "parentKind", message: PARTY_TEXTS.errors.parentKindInvalid },
    ]);
  });
});
