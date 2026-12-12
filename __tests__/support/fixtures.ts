import type { Account, Contact } from "../../lib/index";

const META = {
  version: 1,
  createdAt: "2026-11-12T07:00:00.000Z",
  updatedAt: "2026-11-12T07:00:00.000Z",
};

/** A saved contact with every field at its default, and the fields given. */
const contact = (patch: Partial<Contact> = {}): Contact => ({
  ...META,
  id: "c1" as Contact["id"],
  kind: "customer",
  entity: "company",
  code: "C00001",
  name: "Ada Ltd.",
  firstName: "",
  lastName: "",
  taxOffice: "",
  taxNumber: "",
  phone: "",
  phoneE164: "",
  email: "",
  address: "",
  district: "",
  city: "",
  country: "TR",
  postalCode: "",
  iban: "",
  currency: "TRY",
  dueRule: null,
  creditLimit: null,
  riskAction: "warn",
  discountRate: 0 as Contact["discountRate"],
  eInvoiceStatus: "unknown",
  eInvoiceAlias: "",
  despatchAlias: "",
  eInvoiceCheckedAt: null,
  groupId: null,
  notes: "",
  status: "active",
  tagIds: [],
  parentId: null,
  parentKind: null,
  taxProfile: "",
  language: "",
  roles: [],
  lifecycle: null,
  personNo: "",
  cardNo: "",
  qrCode: "",
  birthDate: null,
  ...patch,
});

/** A saved account with every field at its default, and the fields given. */
const account = (patch: Partial<Account> = {}): Account => ({
  ...META,
  id: "a1" as Account["id"],
  contactId: "c1" as Account["contactId"],
  code: "C00001",
  name: "Ada Ltd.",
  currency: "TRY",
  dueRule: null,
  creditLimit: null,
  riskAction: "warn",
  status: "active",
  kind: null,
  responsibleId: null,
  ...patch,
});

export { account, contact };
