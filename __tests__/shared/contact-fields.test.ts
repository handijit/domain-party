import { defineRecord } from "@handijitcom/engine-kit";
import { describe, expect, test } from "vitest";

import type { ContactFieldsOptions } from "../../lib/index";
import {
  contactFields,
  contactFilters,
  contactMoneyField,
  fromContactAmount,
  toContactAmount,
} from "../../lib/index";

const kinds = [
  { value: "individual", label: "Bireysel" },
  { value: "corporate", label: "Kurumsal" },
];

const define = (
  options: Partial<ContactFieldsOptions>,
  filters: never[] = []
) =>
  defineRecord({
    id: "account",
    module: "party",
    class: "main",
    channel: "party.account",
    terms: { one: "account", many: "account.plural" },
    fields: contactFields({ kinds, ...options }),
    title: "name",
    list: {
      columns: [{ field: "name" }],
      defaultSort: { field: "name", direction: "asc" },
      filters,
    },
  });

describe("contactFields", () => {
  test("holds the work order engine's own account fields as they were", () => {
    const fields = contactFields({ kinds, parent: "account", tags: "tag" });
    // `lib/shared/records/party.ts` of the engine before this package took the card over.
    expect(fields).toMatchObject({
      name: { kind: "text", label: "Ad", required: true, search: true },
      kind: {
        kind: "choice",
        label: "Tür",
        required: true,
        default: "individual",
        options: kinds,
      },
      tax_number: {
        kind: "code",
        label: "Vergi no / TC kimlik no",
        maxLength: 11,
        search: true,
        help: "VKN 10, TCKN 11 hanedir.",
      },
      tax_office: { kind: "text", label: "Vergi dairesi", maxLength: 100 },
      address: { kind: "text", label: "Adres", maxLength: 300 },
      district: { kind: "text", label: "İlçe", maxLength: 100 },
      city: { kind: "text", label: "İl", maxLength: 100 },
      e_invoice: {
        kind: "boolean",
        label: "e-Fatura mükellefi",
        help: "GİB'in e-Fatura kayıtlı kullanıcısıysa işaretleyin: faturası e-Fatura, değilse e-Arşiv olur.",
      },
      phone: { kind: "phone", label: "Telefon", search: true },
      email: { kind: "email", label: "E-posta", search: true },
      parent_account: {
        kind: "ref",
        label: "Üst hesap",
        record: "account",
        display: "name",
        table: "party_account",
      },
      balance: {
        kind: "number",
        label: "Borç",
        scale: "kurus",
        readOnly: true,
      },
      opening_balance: {
        kind: "number",
        label: "Önceki borcu",
        scale: "kurus",
        min: 0,
        help: "Programdan önceki borcu, tek tutar; Devir satırı olarak görünür.",
      },
      preferred_channel: {
        kind: "choice",
        label: "Tercih kanalı",
        options: [
          { value: "phone", label: "Telefon" },
          { value: "email", label: "E-posta" },
          { value: "sms", label: "SMS" },
          { value: "whatsapp", label: "WhatsApp" },
        ],
      },
      source: { kind: "text", label: "Nereden geldi", maxLength: 100 },
      tags: {
        kind: "ref-list",
        label: "Etiketler",
        record: "tag",
        display: "name",
        table: "party_tag",
      },
    });
    expect(fields).not.toHaveProperty("opening_payable");
  });

  test("engine-kit takes every option's fields", () => {
    const all = define({
      currencies: ["TRY", "HAS-G", "USD"],
      byCurrency: true,
      opening: "both",
      terms: "rule",
      person: true,
      taxProfile: true,
      status: true,
      currency: true,
      roles: [{ value: "guide", label: "Rehber" }],
      parent: "account",
      parentTable: "party_contact",
      tags: "tag",
      group: "group",
    });
    expect(Object.keys(all.fields)).toEqual(
      expect.arrayContaining([
        "role_guide",
        "status",
        "tax_profile",
        "birth_date",
        "qr_code",
        "contact_group",
        "currency",
        "due_rule",
        "due_value",
        "is_over_limit",
        "balance_has_g",
        "opening_payable_usd",
      ])
    );
    expect(all.fields["balance_has_g"]).toMatchObject({
      label: "Borç (g has)",
      scale: "qty4",
    });
    const bare = define({ invoice: false, opening: "none", terms: "days" });
    expect(bare.fields).toHaveProperty("due_days");
    expect(bare.fields).not.toHaveProperty("tax_number");
    expect(bare.fields).not.toHaveProperty("opening_balance");
    const gold = define({ currencies: ["HAS-G"], terms: "days" });
    expect(gold.fields["credit_limit"]).toMatchObject({ scale: "qty4" });
  });

  test("the filters read their fields", () => {
    const filters = contactFilters([
      "kind",
      "status",
      "parent",
      "group",
      "tag",
      "currency",
      "debtor",
      "overdue",
      "over-limit",
      "last-movement",
    ]);
    expect(filters.map(({ label }) => label)).toEqual([
      "Tür",
      "Durum",
      "Üst hesap",
      "Grup",
      "Etiket",
      "Para birimi",
      "Borçlu",
      "Vadesi geçmiş",
      "Limiti aşan",
      "Son hareket",
    ]);
    expect(() =>
      define(
        {
          parent: "account",
          group: "group",
          tags: "tag",
          status: true,
          currency: true,
          terms: "days",
        },
        filters as never[]
      )
    ).not.toThrow();
  });
});

describe("an amount field of a currency", () => {
  test("the first currency's is plain, gold holds four digits", () => {
    expect(contactMoneyField("balance", "TRY", "TRY")).toBe("balance");
    expect(contactMoneyField("overdue", "HAS-G", "TRY")).toBe("overdue_has_g");
    expect(toContactAmount(1_250, "HAS-G")).toBe(12_500);
    expect(fromContactAmount(12_500, "HAS-G")).toBe(1_250);
    expect(fromContactAmount(12_501, "HAS-G")).toBeNull();
    expect(toContactAmount(1_250, "TRY")).toBe(1_250);
  });

  // Guard: a dollar balance was drawn with "TL" beside it.
  test("should say what each amount is in", () => {
    const unitsOf = (options: object) =>
      Object.fromEntries(
        Object.entries(
          contactFields({
            kinds: [{ value: "customer", label: "Müşteri" }],
            terms: "days",
            ...options,
          })
        ).flatMap(([name, field]) =>
          field.kind === "number" && /balance|credit/.test(name)
            ? [[name, field.currency]]
            : []
        )
      );
    expect(
      unitsOf({ byCurrency: true, currencies: ["TRY", "USD", "HAS-G"] })
    ).toMatchObject({
      balance: "TRY",
      balance_usd: "USD",
      opening_balance_usd: "USD",
      balance_has_g: "HAS-G",
      credit_limit: "TRY",
    });
    expect(
      unitsOf({ currency: true, currencies: ["TRY", "USD"] })
    ).toMatchObject({
      balance: { field: "currency" },
      opening_balance: { field: "currency" },
      credit_limit: { field: "currency" },
    });
  });
});
