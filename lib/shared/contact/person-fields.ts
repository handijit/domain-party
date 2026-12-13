import { searchText } from "@handijitcom/data";

import type {
  AccountKind,
  ContactStatus,
  Lifecycle,
  NoteChannel,
  PreferredChannel,
  TaxProfile,
} from "../../types/contact";

/** The tax profiles of a contact, the empty one (not set) first. */
const TAX_PROFILES: readonly TaxProfile[] = [
  "",
  "company",
  "sole_proprietor",
  "consumer",
  "public",
];

/**
 * The channels a card or a person may prefer, the empty one (no preference) first: the
 * interaction channels of `@handijitcom/domain-communication` (`phone`, `sms`, `whatsapp`,
 * `email`). A preference only; message consent is the add-on's (its `ConsentPort`).
 */
const PREFERRED_CHANNELS: readonly PreferredChannel[] = [
  "",
  "phone",
  "sms",
  "whatsapp",
  "email",
];

/** The points of a person's lifecycle, in order. */
const LIFECYCLES: readonly Lifecycle[] = [
  "candidate",
  "active",
  "frozen",
  "passive",
  "left",
];

/**
 * The roles the texts name (çok rollü kişi); a host may add its own codes (lower-case letters,
 * digits and `_`).
 */
const CONTACT_ROLES: readonly string[] = [
  "member",
  "student",
  "guardian",
  "candidate",
  "instructor",
  "donor",
  "volunteer",
  "tenant",
  "owner",
  "partner",
  "staff",
  "athlete",
  "child",
  "workplace",
];

const ROLE_CODE = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * The role code a spreadsheet cell's word stands for: a role's name in `names` in any spelling
 * ("Üye", "ÜYE" and "uye" give `member`; folded, the names are the membership contract's codes
 * `uye`, `ogrenci`, `veli`, …), a code in any case (`Member`), else a host's own code as written
 * in lower case (`my_role`); null for an empty cell or a word that is none of these.
 */
const parseContactRole = (
  text: string,
  names: Readonly<Record<string, string>>
): string | null => {
  const folded = searchText(text);
  if (folded === "") return null;
  for (const [code, name] of Object.entries(names))
    if (searchText(name) === folded || searchText(code) === folded) return code;
  const own = text.trim().toLowerCase();
  return ROLE_CODE.test(own) ? own : null;
};

/** The kinds of an account. */
const ACCOUNT_KINDS: readonly AccountKind[] = [
  "person",
  "family",
  "household",
  "company",
  "unit",
  "corporate",
  "fleet",
  "insurance",
];

/** How a note may be taken, the plain note first. */
const NOTE_CHANNELS: readonly NoteChannel[] = [
  "",
  "phone",
  "visit",
  "email",
  "sms",
  "whatsapp",
  "other",
];

const LANGUAGE = /^[a-z]{2}$/;

/** True for an ISO 639-1 code in lower case (`tr`, `en`), or empty (the company's language). */
const isLanguageCode = (value: string): boolean =>
  value === "" || LANGUAGE.test(value);

/** The status a lifecycle point gives a contact: passive and left are passive, the rest active. */
const lifecycleStatus = (lifecycle: Lifecycle): ContactStatus =>
  lifecycle === "passive" || lifecycle === "left" ? "passive" : "active";

export {
  ACCOUNT_KINDS,
  CONTACT_ROLES,
  isLanguageCode,
  LIFECYCLES,
  lifecycleStatus,
  NOTE_CHANNELS,
  parseContactRole,
  PREFERRED_CHANNELS,
  TAX_PROFILES,
};
