import type { Kurus, Pct2, Rate6 } from "@handijitcom/decimal";
import type {
  Account,
  AccountId,
  AccountMember,
  Allocation,
  Contact,
  ContactAddress,
  ContactGroup,
  ContactLink,
  ContactNote,
  ContactPerson,
  DueRule,
  Movement,
  Tag,
  TagId,
} from "@handijitcom/domain-party";

// The rows of the module's tables as SQLite returns them, and the records the API answers.

type Meta = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
};

type ContactRow = Meta & {
  kind: Contact["kind"];
  entity: Contact["entity"];
  code: string;
  name: string;
  first_name: string;
  last_name: string;
  tax_office: string;
  tax_number: string;
  phone: string;
  phone_e164: string;
  email: string;
  address: string;
  district: string;
  city: string;
  country: string;
  postal_code: string;
  iban: string;
  currency: string;
  due_rule: DueRule["kind"] | null;
  due_value: number | null;
  credit_limit: number | null;
  risk_action: Contact["riskAction"];
  discount_rate: number;
  einvoice_status: Contact["eInvoiceStatus"];
  einvoice_alias: string;
  despatch_alias: string;
  einvoice_checked_at: string | null;
  group_id: string | null;
  notes: string;
  status: Contact["status"];
  parent_id: string | null;
  parent_kind: Contact["parentKind"];
  tax_profile: Contact["taxProfile"];
  language: string;
  /** A JSON array of codes. */
  roles: string;
  lifecycle: Contact["lifecycle"];
  person_no: string;
  card_no: string;
  qr_code: string;
  birth_date: string | null;
  preferred_channel: Contact["preferredChannel"];
  source: string;
};

type PersonRow = Meta & {
  contact_id: string;
  name: string;
  title: string;
  phone: string;
  phone_e164: string;
  email: string;
  preferred_channel: ContactPerson["preferredChannel"];
  is_reconciliation: number;
  is_invoice: number;
  notes: string;
  starts_on: string | null;
  ends_on: string | null;
  location_id: string | null;
};

type AddressRow = Meta & {
  contact_id: string;
  parent_id: string | null;
  label: string;
  address: string;
  neighborhood: string;
  district: string;
  city: string;
  country: string;
  postal_code: string;
  region: string;
  coordinates: string;
  access_note: string;
  is_delivery: number;
  is_invoice: number;
  kind: string;
};

type LinkRow = Meta & {
  contact_id: string;
  related_id: string;
  kind: string;
  notify: number;
  starts_on: string | null;
  ends_on: string | null;
  note: string;
  can_be_informed: number;
  can_consent: number;
  is_payer: number;
  is_primary: number;
};

type NoteRow = Meta & {
  contact_id: string;
  at: string;
  user_id: string | null;
  text: string;
  promise_date: string | null;
  promise_amount: number | null;
  currency: string;
  channel: ContactNote["channel"];
  outcome: string;
  permission: string;
};

type TagRow = Meta & { name: string; tone: Tag["tone"] };
type GroupRow = Meta & { name: string };

type AccountRow = Meta & {
  contact_id: string;
  code: string;
  name: string;
  currency: string;
  due_rule: DueRule["kind"] | null;
  due_value: number | null;
  credit_limit: number | null;
  risk_action: Account["riskAction"];
  status: Account["status"];
  kind: Account["kind"];
  responsible_id: string | null;
};

type MemberRow = Meta & {
  account_id: string;
  contact_id: string;
  role: string;
  starts_on: string | null;
  ends_on: string | null;
};

/** A movement row read with `MOVEMENT_SELECT`: its account's contact and its open amount. */
type MovementRow = {
  id: string;
  account_id: string;
  contact_id: string;
  date: string;
  due_date: string;
  kind: string;
  side: Movement["side"];
  amount: number;
  currency: string;
  rate: number;
  rate_date: string | null;
  amount_base: number;
  open_amount: number;
  source_type: string | null;
  source_id: string | null;
  reference: string;
  description: string;
  origin: Movement["origin"];
  reversal_of: string | null;
  reversed_by: string | null;
  counts_from: string | null;
  created_at: string;
  created_by: string | null;
};

type AllocationRow = {
  id: string;
  account_id: string;
  debit_id: string;
  credit_id: string;
  amount: number;
  date: string;
  debit_base: number;
  credit_base: number;
  reversal_of: string | null;
  reversed_by: string | null;
  created_at: string;
};

/** Every column of a movement, its account's contact and its open amount (0 when closed). */
const MOVEMENT_SELECT = `SELECT m.id, m.account_id, a.contact_id, m.date, m.due_date, m.kind, m.side,
  m.amount, m.currency, m.rate, m.rate_date, m.amount_base, COALESCE(o.open_amount, 0) AS open_amount,
  m.source_type, m.source_id, m.reference, m.description, m.origin, m.reversal_of, m.reversed_by,
  m.counts_from, m.created_at, m.created_by
FROM party_movement m
JOIN party_account a ON a.id = m.account_id
LEFT JOIN party_open_item o ON o.movement_id = m.id`;

const meta = (row: Meta) => ({
  version: row.version,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const dueRuleOf = (
  kind: DueRule["kind"] | null,
  value: number | null
): DueRule | null => {
  if (kind === null) return null;
  // A rule is always saved with its number.
  const number = value as number;
  return kind === "day-of-month"
    ? { kind, day: number }
    : { kind, days: number };
};

/** A due rule as its two columns. */
const dueColumns = (
  rule: DueRule | null
): { due_rule: DueRule["kind"] | null; due_value: number | null } =>
  rule === null
    ? { due_rule: null, due_value: null }
    : {
        due_rule: rule.kind,
        due_value: rule.kind === "day-of-month" ? rule.day : rule.days,
      };

const toContact = (row: ContactRow, tagIds: TagId[]): Contact => ({
  id: row.id,
  ...meta(row),
  kind: row.kind,
  entity: row.entity,
  code: row.code,
  name: row.name,
  firstName: row.first_name,
  lastName: row.last_name,
  taxOffice: row.tax_office,
  taxNumber: row.tax_number,
  phone: row.phone,
  phoneE164: row.phone_e164,
  email: row.email,
  address: row.address,
  district: row.district,
  city: row.city,
  country: row.country,
  postalCode: row.postal_code,
  iban: row.iban,
  currency: row.currency,
  dueRule: dueRuleOf(row.due_rule, row.due_value),
  creditLimit: row.credit_limit as Kurus | null,
  riskAction: row.risk_action,
  discountRate: row.discount_rate as Pct2,
  eInvoiceStatus: row.einvoice_status,
  eInvoiceAlias: row.einvoice_alias,
  despatchAlias: row.despatch_alias,
  eInvoiceCheckedAt: row.einvoice_checked_at,
  groupId: row.group_id,
  notes: row.notes,
  status: row.status,
  tagIds,
  parentId: row.parent_id,
  parentKind: row.parent_kind,
  taxProfile: row.tax_profile,
  language: row.language,
  roles: JSON.parse(row.roles) as string[],
  lifecycle: row.lifecycle,
  personNo: row.person_no,
  cardNo: row.card_no,
  qrCode: row.qr_code,
  birthDate: row.birth_date,
  preferredChannel: row.preferred_channel,
  source: row.source,
});

const toPerson = (row: PersonRow): ContactPerson => ({
  id: row.id,
  ...meta(row),
  contactId: row.contact_id,
  name: row.name,
  title: row.title,
  phone: row.phone,
  phoneE164: row.phone_e164,
  email: row.email,
  preferredChannel: row.preferred_channel,
  isReconciliation: row.is_reconciliation === 1,
  isInvoice: row.is_invoice === 1,
  notes: row.notes,
  startsOn: row.starts_on,
  endsOn: row.ends_on,
  locationId: row.location_id,
});

const toAddress = (row: AddressRow): ContactAddress => ({
  id: row.id,
  ...meta(row),
  contactId: row.contact_id,
  parentId: row.parent_id,
  label: row.label,
  kind: row.kind,
  address: row.address,
  neighborhood: row.neighborhood,
  district: row.district,
  city: row.city,
  country: row.country,
  postalCode: row.postal_code,
  region: row.region,
  coordinates: row.coordinates,
  accessNote: row.access_note,
  isDelivery: row.is_delivery === 1,
  isInvoice: row.is_invoice === 1,
});

const toLink = (row: LinkRow): ContactLink => ({
  id: row.id,
  ...meta(row),
  contactId: row.contact_id,
  relatedId: row.related_id,
  kind: row.kind,
  notify: row.notify === 1,
  startsOn: row.starts_on,
  endsOn: row.ends_on,
  note: row.note,
  canBeInformed: row.can_be_informed === 1,
  canConsent: row.can_consent === 1,
  isPayer: row.is_payer === 1,
  isPrimary: row.is_primary === 1,
});

const toNote = (row: NoteRow): ContactNote => ({
  id: row.id,
  ...meta(row),
  contactId: row.contact_id,
  at: row.at,
  userId: row.user_id,
  text: row.text,
  promiseDate: row.promise_date,
  promiseAmount: row.promise_amount as Kurus | null,
  currency: row.currency,
  channel: row.channel,
  outcome: row.outcome,
  permission: row.permission,
});

const toTag = (row: TagRow): Tag => ({
  id: row.id,
  ...meta(row),
  name: row.name,
  tone: row.tone,
});

const toGroup = (row: GroupRow): ContactGroup => ({
  id: row.id,
  ...meta(row),
  name: row.name,
});

const toAccount = (row: AccountRow): Account => ({
  id: row.id,
  ...meta(row),
  contactId: row.contact_id,
  code: row.code,
  name: row.name,
  currency: row.currency,
  dueRule: dueRuleOf(row.due_rule, row.due_value),
  creditLimit: row.credit_limit as Kurus | null,
  riskAction: row.risk_action,
  status: row.status,
  kind: row.kind,
  responsibleId: row.responsible_id,
});

const toMember = (row: MemberRow): AccountMember => ({
  id: row.id,
  ...meta(row),
  accountId: row.account_id as AccountId,
  contactId: row.contact_id,
  role: row.role,
  startsOn: row.starts_on,
  endsOn: row.ends_on,
});

const toMovement = (row: MovementRow): Movement => ({
  id: row.id,
  accountId: row.account_id,
  contactId: row.contact_id,
  date: row.date,
  dueDate: row.due_date,
  kind: row.kind,
  side: row.side,
  amount: row.amount as Kurus,
  currency: row.currency,
  rate: row.rate as Rate6,
  rateDate: row.rate_date,
  amountBase: row.amount_base as Kurus,
  openAmount: row.open_amount as Kurus,
  sourceType: row.source_type,
  sourceId: row.source_id,
  reference: row.reference,
  description: row.description,
  origin: row.origin,
  reversalOf: row.reversal_of,
  reversedBy: row.reversed_by,
  ...(row.counts_from === null ? {} : { countsFrom: row.counts_from }),
  createdAt: row.created_at,
  createdBy: row.created_by,
});

const toAllocation = (row: AllocationRow): Allocation => ({
  id: row.id,
  accountId: row.account_id,
  debitId: row.debit_id,
  creditId: row.credit_id,
  amount: row.amount as Kurus,
  date: row.date,
  debitBase: row.debit_base as Kurus,
  creditBase: row.credit_base as Kurus,
  fxDifferenceBase: (row.credit_base - row.debit_base) as Kurus,
  reversalOf: row.reversal_of,
  reversedBy: row.reversed_by,
  createdAt: row.created_at,
});

/** A page size between 1 and `max`, `fallback` when none is given. */
const clamp = (
  limit: number | undefined,
  fallback: number,
  max: number
): number =>
  limit === undefined || !Number.isFinite(limit)
    ? fallback
    : Math.min(max, Math.max(1, Math.trunc(limit)));

/** A page's offset: a whole number from 0. */
const offsetOf = (offset: number | undefined): number =>
  Math.max(0, Math.trunc(offset ?? 0));

export type {
  AccountRow,
  AddressRow,
  AllocationRow,
  ContactRow,
  GroupRow,
  LinkRow,
  MemberRow,
  MovementRow,
  NoteRow,
  PersonRow,
  TagRow,
};
export {
  clamp,
  dueColumns,
  MOVEMENT_SELECT,
  offsetOf,
  toAccount,
  toAddress,
  toAllocation,
  toContact,
  toGroup,
  toLink,
  toMember,
  toMovement,
  toNote,
  toPerson,
  toTag,
};
