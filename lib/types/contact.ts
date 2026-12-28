import type { Kurus, Pct2 } from "@handijitcom/decimal";

import type {
  ContactId,
  AccountId,
  AccountMemberId,
  PersonId,
  AddressId,
  LinkId,
  TagId,
  GroupId,
  NoteId,
  RecordMeta,
} from "./ids";

/** What a contact is to the business; `both` is a customer and a supplier at once. */
type ContactKind = "customer" | "supplier" | "both" | "employee" | "other";
/** A legal person (company, VKN) or a natural person (TCKN, first and last name). */
type ContactEntity = "company" | "person";
/** A passive contact or account stays in the ledger and the reports but leaves the pickers. */
type ContactStatus = "active" | "passive";
/** The contact's e-invoice registration, as last looked up (GİB's taxpayer list). */
type EInvoiceStatus = "unknown" | "einvoice" | "earchive";
/** What the program does when a sale would push an account past its credit limit. */
type RiskAction = "warn" | "approve" | "block";
/** How a movement's due date follows from its date. */
type DueRule =
  /** The date plus `days`. */
  | {
      kind: "days";
      days: number;
    }
  /** The end of the date's month plus `days`. */
  | {
      kind: "month-end-plus";
      days: number;
    }
  /** The next `day` of a month on or after the date (a day past a short month's end: its last day). */
  | {
      kind: "day-of-month";
      day: number;
    };
/**
 * What a contact's parent account (üst hesap) is to it: the site management of a flat, the chain
 * of a branch, the fleet of a vehicle owner, a firm's corporate account, or another kind.
 */
type ParentKind = "site-management" | "chain" | "fleet" | "corporate" | "other";
/** A period of days: either end may be open (null). */
type Period = {
  /** `YYYY-MM-DD`, or null: from the start. */
  startsOn: string | null;
  /** `YYYY-MM-DD`, or null: open-ended. */
  endsOn: string | null;
};
/** What a list of dated records takes: only those whose period holds the day. */
type PeriodQuery = {
  /** `YYYY-MM-DD`; left out: every record, ended or not. */
  asOf?: string;
};
/**
 * The channel a card or a contact person prefers (tercih kanalı); empty: no preference. A
 * preference only: it records no message consent.
 */
type PreferredChannel = "" | "phone" | "email" | "sms" | "whatsapp";
/**
 * How the tax rules see a contact (vergi profili): a company, a sole proprietor (şahıs
 * işletmesi: a self-employment receipt or an expense voucher may apply), a consumer, or a public
 * body; empty: not set.
 */
type TaxProfile = "" | "company" | "sole_proprietor" | "consumer" | "public";
/**
 * Where a person stands with the business (yaşam döngüsü): a candidate (aday), active, frozen
 * (dondurulmuş), passive or left (ayrıldı).
 */
type Lifecycle = "candidate" | "active" | "frozen" | "passive" | "left";
/** The kind of an account (hesap türü): a person's, a family's, a household's, a firm's or a unit's. */
type AccountKind =
  | "person"
  | "family"
  | "household"
  | "company"
  | "unit"
  | "corporate"
  | "fleet"
  | "insurance";
/** How a note was taken (görüşme kanalı); empty: a plain note. */
type NoteChannel =
  "" | "phone" | "visit" | "email" | "sms" | "whatsapp" | "other";
/** What `contacts.save` takes. Fields left out keep their saved value (or the default). */
type ContactInput = {
  /** Null or left out: a new contact. */
  id?: ContactId | null;
  /** The saved version, required with `id` (data contract §2.4). */
  version?: number;
  kind: ContactKind;
  /** Default `company`. */
  entity?: ContactEntity;
  /** Null or empty on a new contact: the next number of the series (`C00001`). */
  code?: string | null;
  /** Title (unvan) or display name; a person's is made of first and last name when empty. */
  name?: string;
  /** A person's first name. */
  firstName?: string;
  /** A person's last name. */
  lastName?: string;
  /** Vergi dairesi. */
  taxOffice?: string;
  /** VKN (10 digits) or TCKN (11 digits); checked for a contact in Türkiye. */
  taxNumber?: string;
  phone?: string;
  email?: string;
  address?: string;
  /** İlçe: a UBL address needs it beside the province. */
  district?: string;
  /** İl. */
  city?: string;
  /** ISO 3166-1 alpha-2 code; default `TR`. */
  country?: string;
  postalCode?: string;
  iban?: string;
  /** The currency of the contact's new accounts (a `@handijitcom/tr-codes` code); default `TRY`. */
  currency?: string;
  /** The due rule of the contact's new accounts; null: due on the movement's date. */
  dueRule?: DueRule | null;
  /** The credit limit of the contact's new accounts, in their currency's minor unit; null: none. */
  creditLimit?: Kurus | null;
  /** The risk action of the contact's new accounts; default `warn`. */
  riskAction?: RiskAction;
  /** Standing discount (`Pct2`: 1 250 = %12,5). */
  discountRate?: Pct2;
  /** Default `unknown`. */
  eInvoiceStatus?: EInvoiceStatus;
  /** The e-Fatura mailbox label (`urn:mail:…`). */
  eInvoiceAlias?: string;
  /** The e-İrsaliye mailbox label (`urn:mail:…`). */
  despatchAlias?: string;
  /** A contact group; null: none. */
  groupId?: GroupId | null;
  notes?: string;
  /** Default `active`. */
  status?: ContactStatus;
  /** Replaces the contact's tags when given. */
  tagIds?: readonly TagId[];
  /** The parent account (üst hesap); null: none. Never the contact itself or one below it. */
  parentId?: ContactId | null;
  /** What the parent is; default `other` with a parent, ignored without one. */
  parentKind?: ParentKind;
  /** A new contact gets an account in its currency (default true); ignored on a change. */
  openAccount?: boolean;
  /** Default empty (not set). */
  taxProfile?: TaxProfile;
  /** The language of the contact's documents and messages (ISO 639-1, `tr`, `en`); empty: the company's. */
  language?: string;
  /**
   * What the contact is to the business besides `kind` (`member`, `student`, `guardian` … or a
   * host's own code: lower-case letters, digits and `_`); replaces the roles when given.
   */
  roles?: readonly string[];
  /**
   * Where the person stands; null: not followed. Given without `status`, it sets it: `passive`
   * and `left` make the contact passive, the others active.
   */
  lifecycle?: Lifecycle | null;
  /** The number the business knows the person by (kişi no, üye no); unique among live contacts when given. */
  personNo?: string;
  /** The number of the person's card (kart no); unique among live contacts when given. */
  cardNo?: string;
  /** The text of the person's QR code; unique among live contacts when given. */
  qrCode?: string;
  /** `YYYY-MM-DD`, or null. */
  birthDate?: string | null;
  /** The channel the contact prefers; default empty (no preference). */
  preferredChannel?: PreferredChannel;
  /** Where the contact came from (kaynak: `referral`, "Instagram", a campaign); default empty. */
  source?: string;
};
/** A saved contact. */
type Contact = RecordMeta & {
  id: ContactId;
  kind: ContactKind;
  entity: ContactEntity;
  code: string;
  name: string;
  firstName: string;
  lastName: string;
  taxOffice: string;
  taxNumber: string;
  phone: string;
  /** `phone` in E.164 (`+905321234567`), or empty when it is not a Turkish number. */
  phoneE164: string;
  email: string;
  address: string;
  district: string;
  city: string;
  country: string;
  postalCode: string;
  iban: string;
  /** The currency of the contact's new accounts. */
  currency: string;
  /** The due rule of the contact's new accounts. */
  dueRule: DueRule | null;
  /** The credit limit of the contact's new accounts. */
  creditLimit: Kurus | null;
  /** The risk action of the contact's new accounts. */
  riskAction: RiskAction;
  discountRate: Pct2;
  eInvoiceStatus: EInvoiceStatus;
  eInvoiceAlias: string;
  despatchAlias: string;
  /** When the e-invoice status was last looked up (ISO 8601 UTC), or null. */
  eInvoiceCheckedAt: string | null;
  groupId: GroupId | null;
  notes: string;
  status: ContactStatus;
  tagIds: TagId[];
  /** The parent account (üst hesap), or null. */
  parentId: ContactId | null;
  /** What the parent is; null without a parent. */
  parentKind: ParentKind | null;
  taxProfile: TaxProfile;
  /** ISO 639-1, or empty: the company's language. */
  language: string;
  /** The contact's roles, in the order given (`member`, `guardian` …). */
  roles: string[];
  /** Null: not followed. */
  lifecycle: Lifecycle | null;
  /** Kişi no, or empty. */
  personNo: string;
  /** Kart no, or empty. */
  cardNo: string;
  /** The QR code's text, or empty. */
  qrCode: string;
  /** `YYYY-MM-DD`, or null. */
  birthDate: string | null;
  /** Empty: no preference. */
  preferredChannel: PreferredChannel;
  /** Where the contact came from, or empty. */
  source: string;
};
/** One of a contact's people, with the period they hold the role (ilgili kişi tarihçesi). */
type ContactPerson = RecordMeta &
  Period & {
    id: PersonId;
    contactId: ContactId;
    name: string;
    /** Görev. */
    title: string;
    phone: string;
    /** `phone` in E.164, or empty. */
    phoneE164: string;
    email: string;
    preferredChannel: PreferredChannel;
    /** Receives balance confirmations (mutabakat). */
    isReconciliation: boolean;
    /** Receives invoices. */
    isInvoice: boolean;
    notes: string;
    /** The location the person is responsible for (a building's manager), or null: the whole contact. */
    locationId: AddressId | null;
  };
/** What `persons.save` takes. */
type ContactPersonInput = {
  /** Null or left out: a new person. */
  id?: PersonId | null;
  /** Required with `id`. */
  version?: number;
  contactId: ContactId;
  name: string;
  title?: string;
  phone?: string;
  email?: string;
  preferredChannel?: PreferredChannel;
  isReconciliation?: boolean;
  isInvoice?: boolean;
  notes?: string;
  /** `YYYY-MM-DD`, or null: from the start. */
  startsOn?: string | null;
  /** `YYYY-MM-DD`, or null: still in the role. */
  endsOn?: string | null;
  /** One of the same contact's locations, or null: the whole contact. */
  locationId?: AddressId | null;
};
/** What `persons.replace` takes: the person who takes over the role, from `on`. */
type PersonReplaceInput = Omit<
  ContactPersonInput,
  "id" | "version" | "contactId" | "startsOn" | "endsOn"
> & {
  /** `YYYY-MM-DD`: the new person's first day; the old one's last is the day before. */
  on: string;
};
/**
 * A further address of a contact (a branch, a delivery point), a node of its location tree
 * (lokasyon ağacı): a flat under its building, an area under its site.
 */
type ContactAddress = RecordMeta & {
  id: AddressId;
  contactId: ContactId;
  /** The location above it (the same contact's), or null for a top location. */
  parentId: AddressId | null;
  /** "Merkez", "Depo", "B Blok", "Daire 12". */
  label: string;
  /**
   * The kind of location (lokasyon türü): `building`, `flat`, `area`, `branch`, `warehouse`,
   * `other`, a host's own code, or empty.
   */
  kind: string;
  address: string;
  /** Mahalle. */
  neighborhood: string;
  district: string;
  city: string;
  country: string;
  postalCode: string;
  /** A service or sales region the host names (bölge). */
  region: string;
  /** `"latitude,longitude"` in decimal degrees (WGS 84, at most 6 decimals), or empty. */
  coordinates: string;
  /** How to get in: the gate code, the key holder, opening hours (erişim notu). */
  accessNote: string;
  isDelivery: boolean;
  isInvoice: boolean;
};
/** What `addresses.save` takes. */
type ContactAddressInput = {
  /** Null or left out: a new address. */
  id?: AddressId | null;
  /** Required with `id`. */
  version?: number;
  contactId: ContactId;
  /** The location above it, the same contact's; null or left out: a top location. */
  parentId?: AddressId | null;
  label: string;
  /** Default empty; lower-case letters, digits and `_`. */
  kind?: string;
  address: string;
  neighborhood?: string;
  district?: string;
  city?: string;
  /** Default `TR`. */
  country?: string;
  postalCode?: string;
  region?: string;
  /** `"41.008238, 28.978359"`: decimal degrees, latitude first; empty: none. */
  coordinates?: string;
  accessNote?: string;
  isDelivery?: boolean;
  isInvoice?: boolean;
};
/**
 * A bond between two contacts (kişi bağlantısı, data contract §7.1): `relatedId` is the
 * contact's guardian (veli), sibling, household member, employer (the contact is the firm's
 * employee), authorised pick-up person, representative, or a host's own kind, for a period. A
 * bond does not make anyone answerable for an account: that is an account member.
 */
type ContactLink = RecordMeta &
  Period & {
    id: LinkId;
    /** The contact the bond is on. */
    contactId: ContactId;
    /** The other contact. */
    relatedId: ContactId;
    /** `guardian`, `sibling`, `household`, `employer`, `pickup`, `representative`, `other` or a host's own code. */
    kind: string;
    /** Whether the related contact receives the contact's notices (a guardian's messages). */
    notify: boolean;
    /** May be told about the contact (bilgi alabilir: a patient's results). */
    canBeInformed: boolean;
    /** May consent for the contact (rıza verebilir: a guardian, an animal's owner). */
    canConsent: boolean;
    /** Pays for the contact (ödeyen). */
    isPayer: boolean;
    /** The one to reach first (iletişim kişisi). */
    isPrimary: boolean;
    note: string;
  };
/** A bond as a list shows it: with the other contact's code and name. */
type ContactLinkRow = ContactLink & {
  /** The code of the contact on the other side (`relatedId` in `links.list`, `contactId` in `links.relatedTo`). */
  otherCode: string;
  /** Its name. */
  otherName: string;
};
/** What `links.save` takes. Fields left out keep their saved value (or the default). */
type ContactLinkInput = {
  /** Null or left out: a new bond. */
  id?: LinkId | null;
  /** Required with `id`. */
  version?: number;
  contactId: ContactId;
  relatedId: ContactId;
  /** Default `other`. */
  kind?: string;
  /** Default false. */
  notify?: boolean;
  /** Default false. */
  canBeInformed?: boolean;
  /** Default false. */
  canConsent?: boolean;
  /** Default false. */
  isPayer?: boolean;
  /** Default false. */
  isPrimary?: boolean;
  startsOn?: string | null;
  endsOn?: string | null;
  note?: string;
};
/** The colour family of a tag; the names of @handijitcom/ui's badge tones. */
type TagTone = "neutral" | "ink" | "danger" | "info";
/** A free label on contacts. */
type Tag = RecordMeta & {
  id: TagId;
  name: string;
  tone: TagTone;
};
/** A contact group (bayi, perakende). */
type ContactGroup = RecordMeta & {
  id: GroupId;
  name: string;
};
/** A dated note on a contact, with an optional payment promise. */
type ContactNote = RecordMeta & {
  id: NoteId;
  contactId: ContactId;
  /** ISO 8601 UTC. */
  at: string;
  /** The author (an `access` user id), or null. */
  userId: string | null;
  text: string;
  /** The day the contact promised to pay (`YYYY-MM-DD`), or null. */
  promiseDate: string | null;
  /** The promised amount in `currency`'s minor unit, or null. */
  promiseAmount: Kurus | null;
  /** The currency of the promise. */
  currency: string;
  /** How the note was taken; empty: a plain note. */
  channel: NoteChannel;
  /** What came of the talk (görüşme sonucu). */
  outcome: string;
  /**
   * The permission key a viewer needs to see the note (a guidance note: `people.guidance`);
   * empty: everyone who sees the contact.
   */
  permission: string;
};
/** A contact with its parent account, people, further addresses, bonds and accounts. */
type ContactDetail = Contact & {
  /** The parent account's code and name, or null. */
  parent: Pick<Contact, "id" | "code" | "name"> | null;
  persons: ContactPerson[];
  /** In the location tree's order: each location followed by those under it. */
  addresses: ContactAddress[];
  /** The bonds on the contact (its guardian, its employer …), ended ones included. */
  links: ContactLinkRow[];
  accounts: Account[];
};
/** The sort keys of the contact list. */
type ContactSortKey = "name" | "code" | "city" | "balance" | "createdAt";
/** What `contacts.list` takes. */
type ContactListQuery = {
  /** Words matched against name, code, tax number, phone, e-mail, city, person and card numbers (Turkish-folded). */
  query?: string;
  /** `customer` includes `both`; so does `supplier`. Default `all`. */
  kind?: "all" | "customer" | "supplier" | "employee" | "other";
  /** Default `active`. */
  status?: ContactStatus | "all";
  tagId?: TagId | null;
  groupId?: GroupId | null;
  /** Only contacts with this role. */
  role?: string;
  /** Only contacts at this point of their lifecycle. */
  lifecycle?: Lifecycle;
  /** Only contacts born in this year. */
  birthYear?: number;
  /**
   * By the lira value of the balances: `nonzero` (bakiyeli), `debit` (owes us: borçlu) or
   * `credit` (we owe it: alacaklı).
   */
  balance?: "nonzero" | "debit" | "credit";
  /** Only contacts with an open item past its due date today. */
  overdue?: boolean;
  /** Only contacts without a movement on or after this day (hareketsiz). */
  inactiveSince?: string;
  /** Default `name`. */
  sort?: ContactSortKey;
  /** Default `asc`. */
  direction?: "asc" | "desc";
  offset?: number;
  /** Default 100, at most 1 000. */
  limit?: number;
};
/** A row of the contact list: the contact and the lira value of its accounts' balances. */
type ContactListRow = Contact & {
  /** Debit minus credit over every account, in kuruş of TRY (each movement at its rate). */
  balanceBase: Kurus;
};
/** A page of the contact list. */
type ContactListResult = {
  rows: ContactListRow[];
  total: number;
};
/** A contact, or one of its people, whose phone matched (caller recognition). */
type PhoneMatch = {
  contact: Contact;
  /** The person whose number it is; null when it is the card's own number. */
  person: ContactPerson | null;
};
/** Whose number a phone is, for a form that would write to that card (`contacts.phoneOwner`). */
type PhoneOwner = {
  contact: Contact;
  /**
   * Whether the name typed beside the number is the card's, or its person's whose number it is.
   * False (another name, or none) is to be asked: one phone may serve a whole family.
   */
  sameName: boolean;
};
/**
 * Why a contact may be the one being entered again, strongest first: the same person number,
 * tax number (kimlik no), phone, name with birth date, e-mail or name.
 */
type DuplicateReason =
  "personNo" | "taxNumber" | "phone" | "nameBirthDate" | "email" | "name";
/** A contact that may be a duplicate of an input, and why. */
type DuplicateSuggestion = {
  contact: Contact;
  reasons: DuplicateReason[];
};
/** What `contacts.suggestDuplicates` compares. */
type DuplicateQuery = {
  name?: string;
  taxNumber?: string;
  phone?: string;
  email?: string;
  personNo?: string;
  /** `YYYY-MM-DD`: with `name`, the reason `nameBirthDate`. */
  birthDate?: string;
  /** The contact being edited, left out of the answer. */
  excludeId?: ContactId | null;
  /**
   * `reasons` (default): most reasons first; `priority`: the strongest reason first (person
   * number, tax number, phone, name with birth date, e-mail, name), then most reasons.
   */
  order?: "reasons" | "priority";
};
/** What `contacts.merge` takes: the duplicate that goes and the card that stays. */
type ContactMergeInput = {
  /** The card that stays. */
  keepId: ContactId;
  /** The duplicate that goes. */
  mergeId: ContactId;
  /** The duplicate's saved version. */
  mergeVersion: number;
  /** Written to the journal. */
  reason?: string;
};
/** What `contacts.merge` did. */
type ContactMergeResult = {
  /** The card that stayed, as it is now. */
  contact: Contact;
  /** How many rows moved, per `table.column`. */
  moved: Record<string, number>;
  /** The accounts that became one, per currency; empty without the store's `onAccountMerge`. */
  accounts: AccountMerge[];
};
/** What `contacts.unmerge` takes. */
type ContactUnmergeInput = {
  /** The duplicate that went. */
  mergeId: ContactId;
  /** Written to the journal. */
  reason?: string | null;
};
/** What `contacts.unmerge` did. */
type ContactUnmergeResult = {
  /** The card that came back. */
  contact: Contact;
  /** The card it was merged into. */
  kept: Contact;
  /** The accounts that are two again. */
  accounts: AccountMerge[];
};
/** A card that was merged into another (`contacts.lastMerged`). */
type MergedCard = { id: ContactId; name: string; mergedAt: string };
/** An account that went and the one its ledger went to. */
type AccountMerge = { fromId: AccountId; toId: AccountId };
/** What `accounts.merge` takes: two accounts of one contact, in one currency. */
type AccountMergeInput = {
  /** The account that stays, with its terms. */
  keepId: AccountId;
  /** The account that goes. */
  mergeId: AccountId;
  /** Its saved version. */
  mergeVersion: number;
  /** Written to the journal. */
  reason?: string | null;
};
/** What `accounts.merge` did. */
type AccountMergeResult = {
  /** The account that stayed, as it is now. */
  account: Account;
  /** How many rows moved, per `table.column`. */
  moved: Record<string, number>;
};
/** A cari hesap: whose it is, its one currency and its terms (data contract §7.1). */
type Account = RecordMeta & {
  id: AccountId;
  /** The contact the account belongs to. */
  contactId: ContactId;
  code: string;
  name: string;
  /** One currency for every movement (a `@handijitcom/tr-codes` code: `TRY`, `USD`, `HAS-G`). */
  currency: string;
  dueRule: DueRule | null;
  /** In `currency`'s minor unit; null: no limit. */
  creditLimit: Kurus | null;
  riskAction: RiskAction;
  status: ContactStatus;
  /** Null: not classified. */
  kind: AccountKind | null;
  /** The person answerable for the account (sorumlu kişi), or null: the account's contact. */
  responsibleId: ContactId | null;
};
/** What `accounts.save` takes. Fields left out keep their saved value or the contact's default. */
type AccountInput = {
  /** Null or left out: a new account. */
  id?: AccountId | null;
  /** Required with `id`. */
  version?: number;
  contactId: ContactId;
  /** Null or empty on a new account: the contact's code, then the code with the currency. */
  code?: string | null;
  /** Default the contact's name (with the currency when it is not TRY). */
  name?: string;
  /** Default the contact's currency; fixed once the account has a movement. */
  currency?: string;
  dueRule?: DueRule | null;
  creditLimit?: Kurus | null;
  riskAction?: RiskAction;
  status?: ContactStatus;
  /** Default null (not classified). */
  kind?: AccountKind | null;
  /** A live contact, or null. */
  responsibleId?: ContactId | null;
};
/** A row of the account list: the account and its balance. */
type AccountListRow = Account & {
  contactCode: string;
  contactName: string;
  /** Debit minus credit in the account's currency. */
  balance: Kurus;
  /** The same in kuruş of TRY, each movement at its rate. */
  balanceBase: Kurus;
};
/** What `accounts.list` takes. */
type AccountListQuery = {
  contactId?: ContactId;
  currency?: string;
  /** Words matched against the account's code and name and its contact's search text. */
  query?: string;
  /** Default `active`. */
  status?: ContactStatus | "all";
  offset?: number;
  /** Default 100, at most 1 000. */
  limit?: number;
};
/** Another contact answerable for an account's debt: family, household, a firm's employee. */
type AccountMember = RecordMeta & {
  id: AccountMemberId;
  accountId: AccountId;
  contactId: ContactId;
  /** `family`, `household`, `employee`, `guarantor`, `other` or a host's own code. */
  role: string;
  /** `YYYY-MM-DD`, or null: from the start. */
  startsOn: string | null;
  /** `YYYY-MM-DD`, or null: open-ended. */
  endsOn: string | null;
};
/** What `members.save` takes. */
type AccountMemberInput = {
  id?: AccountMemberId | null;
  /** Required with `id`. */
  version?: number;
  accountId: AccountId;
  contactId: ContactId;
  /** Default `family`. */
  role?: string;
  startsOn?: string | null;
  endsOn?: string | null;
};

/** Why an operation was refused. */

export type {
  Account,
  AccountInput,
  AccountKind,
  AccountListQuery,
  AccountListRow,
  AccountMember,
  AccountMemberInput,
  AccountMerge,
  AccountMergeInput,
  ContactUnmergeInput,
  MergedCard,
  ContactUnmergeResult,
  AccountMergeResult,
  Contact,
  ContactAddress,
  ContactAddressInput,
  ContactDetail,
  ContactEntity,
  ContactGroup,
  ContactInput,
  ContactKind,
  ContactLink,
  ContactLinkInput,
  ContactLinkRow,
  ContactListQuery,
  ContactListResult,
  ContactListRow,
  ContactMergeInput,
  ContactMergeResult,
  ContactNote,
  ContactPerson,
  ContactPersonInput,
  ContactSortKey,
  ContactStatus,
  DueRule,
  DuplicateQuery,
  DuplicateReason,
  DuplicateSuggestion,
  EInvoiceStatus,
  Lifecycle,
  NoteChannel,
  ParentKind,
  Period,
  PeriodQuery,
  PersonReplaceInput,
  PhoneMatch,
  PhoneOwner,
  PreferredChannel,
  RiskAction,
  Tag,
  TagTone,
  TaxProfile,
};
