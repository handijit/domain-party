import { searchText } from "@handijitcom/data";

import type { ContactKind } from "../../types/contact";

/** Every contact kind, in the order a picker lists them. */
const CONTACT_KINDS: readonly ContactKind[] = [
  "customer",
  "supplier",
  "both",
  "employee",
  "other",
];

/** True for a kind that buys from us: `customer` and `both`. */
const isCustomerKind = (kind: ContactKind): boolean =>
  kind === "customer" || kind === "both";

/** True for a kind that sells to us: `supplier` and `both`. */
const isSupplierKind = (kind: ContactKind): boolean =>
  kind === "supplier" || kind === "both";

const CUSTOMER_WORDS = /musteri|alici|customer/;
const SUPPLIER_WORDS = /tedarik|satici|supplier|bayi/;
const BOTH_WORDS = /her iki|ikisi|both/;
const EMPLOYEE_WORDS = /personel|calisan|employee/;

/**
 * A kind from a spreadsheet cell ("Müşteri", "TEDARİKÇİ", "her ikisi"): null for an empty
 * cell, `other` for a word it does not know.
 */
const parseContactKind = (text: string | null): ContactKind | null => {
  const folded = searchText(text ?? "");
  if (folded === "") return null;
  const customer = CUSTOMER_WORDS.test(folded);
  const supplier = SUPPLIER_WORDS.test(folded);
  if (customer && supplier) return "both";
  if (supplier) return "supplier";
  if (BOTH_WORDS.test(folded)) return "both";
  if (customer) return "customer";
  return EMPLOYEE_WORDS.test(folded) ? "employee" : "other";
};

export { CONTACT_KINDS, isCustomerKind, isSupplierKind, parseContactKind };
