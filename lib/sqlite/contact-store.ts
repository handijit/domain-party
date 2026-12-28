import { fillText } from "@handijitcom/app-kit";
import { DataError, isCalendarDate, uniqueKey } from "@handijitcom/data";
import type { SqlValue } from "@handijitcom/data/sqlite";
import { createTree, mergeRecords } from "@handijitcom/data/sqlite";
import type { Kurus } from "@handijitcom/decimal";
import {
  PartyError,
  partyError,
  isCurrentOn,
  isValidEDocumentAlias,
  UNDUE_KINDS,
  UNKNOWN_TCKN,
  validateContact,
} from "@handijitcom/domain-party";
import type {
  Account,
  AccountId,
  AccountMerge,
  Contact,
  ContactDetail,
  ContactGroup,
  ContactId,
  ContactInput,
  ContactListQuery,
  ContactListResult,
  ContactMergeInput,
  ContactMergeResult,
  MergedCard,
  ContactPerson,
  ContactPersonInput,
  DuplicateQuery,
  DuplicateReason,
  DuplicateSuggestion,
  FieldIssue,
  GroupId,
  PeriodQuery,
  PersonId,
  PersonReplaceInput,
  PhoneMatch,
  PhoneOwner,
  Tag,
  TagId,
  TagTone,
} from "@handijitcom/domain-party";
import { addDays } from "@handijitcom/date";
import { normalizePhone, sortKeyTr } from "@handijitcom/tr";

import { mainAccounts } from "./account-merge";
import type { AccountNames } from "./account-name";
import { assertVersion, invalid } from "./account-store";
import { CONTACT_SERIES, type StoreContext } from "./context";
import {
  createContactUnmerge,
  createDerived,
  mergeNoteOf,
  noteMerge,
} from "./contact-unmerge";
import type { LedgerStore } from "./ledger-store";
import type { Readers } from "./readers";
import {
  clamp,
  type ContactRow,
  dueColumns,
  type GroupRow,
  offsetOf,
  type PersonRow,
  type TagRow,
  toGroup,
  toPerson,
  toTag,
} from "./rows";
import { createNoteStore } from "./note-store";
import { PARTY_TABLES } from "./tables";
import { sortByKeys } from "./order";
import type {
  AccountsApi,
  AddressesApi,
  PartyStore,
  LinksApi,
  EInvoiceStatusInput,
  FindOrCreateResult,
  PersonReplaceResult,
} from "./store-types";
import { searchClauses } from "./record-list";

// Texts are ordered in Turkish by their sort keys (`sortKeyTr`, ORTAK §6); the balance and the
// creation time are numbers and ISO 8601 instants, which SQL orders exactly. Codes are unique
// among live cards: nothing to break a tie with but the id.
const SORTS = {
  name: ["c.name_sort"],
  code: ["c.code_sort"],
  city: ["c.city_sort", "c.name_sort"],
  balance: ["balance_base"],
  createdAt: ["c.created_at"],
} as const;

const BALANCE_BASE = `(SELECT COALESCE(SUM(b.debit_base - b.credit_base), 0)
  FROM party_balance b JOIN party_account a ON a.id = b.account_id WHERE a.contact_id = c.id
    AND a.deleted_at IS NULL)`;

/** The list's balance filter as a condition on `BALANCE_BASE`. */
const BALANCE_FILTERS = {
  nonzero: `${BALANCE_BASE} <> 0`,
  debit: `${BALANCE_BASE} > 0`,
  credit: `${BALANCE_BASE} < 0`,
} as const;

/** A contact with an open item that falls due and is past due on the day bound to it. */
const OVERDUE = `EXISTS (SELECT 1 FROM party_open_item o
  JOIN party_account oa ON oa.id = o.account_id
  WHERE oa.contact_id = c.id AND oa.deleted_at IS NULL AND o.due_date < ?
    AND o.kind NOT IN (${UNDUE_KINDS.map((kind) => `'${kind}'`).join(", ")}))`;

/** The order duplicate reasons are told in, strongest first (the dedupe order). */
const DUPLICATE_ORDER: readonly DuplicateReason[] = [
  "personNo",
  "taxNumber",
  "phone",
  "nameBirthDate",
  "email",
  "name",
];

/** Contacts found by a number: active first, then by name. */
const CONTACT_ORDER = "status, name_sort, id";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A phone in E.164 (data contract §8.2), or empty when it is not a Turkish number. */
const e164Of = (phone: string): string => normalizePhone(phone) ?? "";

/** The contact half of the store. */
type ContactStore = Omit<
  PartyStore,
  "ledger" | "accounts" | "members" | "addresses" | "links" | "removeLedger"
>;

/** The columns of the module's own tables that name a contact, as `mergeRecords` moves them. */
const CONTACT_REFERENCES = [
  { table: "party_contact", column: "parent_id" },
  { table: "party_contact_person", column: "contact_id" },
  { table: "party_contact_address", column: "contact_id" },
  { table: "party_contact_tag", column: "contact_id" },
  { table: "party_note", column: "contact_id" },
  { table: "party_account", column: "contact_id" },
  { table: "party_account", column: "responsible_id" },
  { table: "party_account_member", column: "contact_id" },
] as const;

const createContactStore = (
  ctx: StoreContext,
  readers: Readers,
  accounts: AccountsApi,
  parts: {
    addresses: AddressesApi;
    links: LinksApi;
    dropAccount: (id: AccountId, version: number) => void;
    clearOpening: (id: AccountId) => boolean;
    ledgers: LedgerStore;
    names: AccountNames;
  }
): ContactStore => {
  const { get, all, texts, stores } = ctx;
  const errors = texts.errors;
  const { getContact, requireContact, contactsOf, hasStandingMovements } =
    readers;
  const parentTree = createTree(ctx.data.db, { table: "party_contact" });

  const list = (query: ContactListQuery = {}): ContactListResult => {
    const where = ["c.deleted_at IS NULL"];
    const params: SqlValue[] = [];
    for (const clause of searchClauses(
      query.query ?? "",
      ["c.search"],
      "c.phone_e164"
    )) {
      where.push(`(${clause.sql})`);
      params.push(...clause.params);
    }
    const kind = query.kind ?? "all";
    if (kind === "customer") where.push("c.kind IN ('customer', 'both')");
    else if (kind === "supplier") where.push("c.kind IN ('supplier', 'both')");
    else if (kind !== "all") {
      where.push("c.kind = ?");
      params.push(kind);
    }
    const status = query.status ?? "active";
    if (status !== "all") {
      where.push("c.status = ?");
      params.push(status);
    }
    if (query.tagId !== undefined && query.tagId !== null) {
      where.push(
        "EXISTS (SELECT 1 FROM party_contact_tag t WHERE t.contact_id = c.id AND t.tag_id = ? AND t.deleted_at IS NULL)"
      );
      params.push(query.tagId);
    }
    if (query.groupId !== undefined && query.groupId !== null) {
      where.push("c.group_id = ?");
      params.push(query.groupId);
    }
    if (query.role !== undefined) {
      where.push(
        "EXISTS (SELECT 1 FROM json_each(c.roles) r WHERE r.value = ?)"
      );
      params.push(query.role);
    }
    if (query.lifecycle !== undefined) {
      where.push("c.lifecycle = ?");
      params.push(query.lifecycle);
    }
    if (query.birthYear !== undefined) {
      where.push("substr(c.birth_date, 1, 4) = ?");
      params.push(String(query.birthYear).padStart(4, "0"));
    }
    if (query.balance !== undefined) where.push(BALANCE_FILTERS[query.balance]);
    if (query.overdue === true) {
      where.push(OVERDUE);
      params.push(ctx.today());
    }
    if (query.inactiveSince !== undefined) {
      where.push(
        `NOT EXISTS (SELECT 1 FROM party_movement m JOIN party_account ia ON ia.id = m.account_id
           WHERE ia.contact_id = c.id AND ia.deleted_at IS NULL AND m.date >= ?)`
      );
      params.push(query.inactiveSince);
    }
    const sort = query.sort ?? "name";
    const descending = query.direction === "desc";
    const limit = clamp(query.limit, 100, 1000);
    const offset = offsetOf(query.offset);
    // A descending list is the ascending one reversed, ties included.
    const direction = descending ? "DESC" : "ASC";
    const order = [...SORTS[sort], "c.id"]
      .map((column) => `${column} ${direction}`)
      .join(", ");
    const rows = all<ContactRow & { balance_base: number; total: number }>(
      `SELECT c.*, ${BALANCE_BASE} AS balance_base, COUNT(*) OVER () AS total
       FROM party_contact c WHERE ${where.join(" AND ")}
       ORDER BY ${order} LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset
    );
    // Past the last page there is no row to carry the count: count on its own.
    const total =
      rows[0]?.total ??
      (offset === 0
        ? 0
        : (
            get<{ total: number }>(
              `SELECT COUNT(*) AS total FROM party_contact c WHERE ${where.join(" AND ")}`,
              ...params
            ) as { total: number }
          ).total);
    const contacts = contactsOf(rows);
    return {
      total,
      rows: contacts.map((contact, index) => ({
        ...contact,
        balanceBase: (rows[index] as { balance_base: number })
          .balance_base as Kurus,
      })),
    };
  };

  const listPersons = (
    contactId: ContactId,
    { asOf }: PeriodQuery = {}
  ): ContactPerson[] =>
    all<PersonRow>(
      "SELECT * FROM party_contact_person WHERE contact_id = ? AND deleted_at IS NULL ORDER BY created_at, id",
      contactId
    )
      .map(toPerson)
      .filter((person) => asOf === undefined || isCurrentOn(person, asOf));

  const detail = (id: ContactId): ContactDetail | null => {
    const contact = getContact(id);
    if (contact === null) return null;
    const parent =
      contact.parentId === null ? null : getContact(contact.parentId);
    return {
      ...contact,
      parent:
        parent === null
          ? null
          : { id: parent.id, code: parent.code, name: parent.name },
      persons: listPersons(id),
      addresses: parts.addresses.list(id),
      links: parts.links.list(id),
      accounts: accounts.forContact(id),
    };
  };

  const subAccounts = (id: ContactId): Contact[] =>
    contactsOf(
      all<ContactRow>(
        "SELECT * FROM party_contact WHERE parent_id = ? AND deleted_at IS NULL ORDER BY name_sort, id",
        id
      )
    );

  const ancestors = (id: ContactId): Contact[] =>
    parentTree.ancestors(id).map((ancestor) => requireContact(ancestor));

  const codeOwner = (code: string): string | undefined =>
    get<{ id: string }>(
      "SELECT id FROM party_contact WHERE code_key = ? AND deleted_at IS NULL",
      uniqueKey(code)
    )?.id;

  const nextCode = (): string => {
    // A code typed by hand or imported may already hold the next number: skip past it.
    for (;;) {
      const { text } = ctx.sequences.next(CONTACT_SERIES, ctx.codes);
      if (codeOwner(text) === undefined) return text;
    }
  };

  const peekCode = (): string =>
    ctx.sequences.format(ctx.sequences.peek(CONTACT_SERIES) + 1, ctx.codes);

  const liveTagLinks = (
    contactId: ContactId
  ): { id: string; version: number; tag_id: string }[] =>
    all(
      "SELECT id, version, tag_id FROM party_contact_tag WHERE contact_id = ? AND deleted_at IS NULL",
      contactId
    );

  /** The tag rows to take off and the tags to put on for the card to wear exactly `tagIds`. */
  const tagChanges = (
    contactId: ContactId | null,
    tagIds: readonly TagId[]
  ) => {
    const wanted = new Set<string>(tagIds);
    const off = (contactId === null ? [] : liveTagLinks(contactId)).filter(
      (link) => !wanted.delete(link.tag_id)
    );
    return { off, on: [...wanted] };
  };

  const setTags = (
    contactId: ContactId,
    { off, on }: ReturnType<typeof tagChanges>
  ): void => {
    for (const link of off) stores.contactTag.remove(link.id, link.version);
    for (const tagId of on)
      stores.contactTag.insert({ contact_id: contactId, tag_id: tagId });
  };

  /**
   * What another live card holds of a card's unique fields (code, tax number when unique,
   * person and card numbers, QR code), and a group that is gone: the checks a save and a
   * restore share.
   */
  const heldElsewhere = (
    contact: Pick<
      Contact,
      "taxNumber" | "personNo" | "cardNo" | "qrCode" | "groupId"
    > & { code: string | null },
    selfId: string | null
  ): FieldIssue[] => {
    const more: FieldIssue[] = [];
    if (contact.code !== null) {
      const owner = codeOwner(contact.code);
      if (owner !== undefined && owner !== selfId)
        more.push({ field: "code", message: errors.codeTaken });
    }
    if (
      ctx.uniqueTaxNumber &&
      contact.taxNumber !== "" &&
      contact.taxNumber !== UNKNOWN_TCKN
    ) {
      const owner = get<{ id: string; name: string }>(
        "SELECT id, name FROM party_contact WHERE tax_number = ? AND tax_number <> '' AND id IS NOT ? AND deleted_at IS NULL LIMIT 1",
        contact.taxNumber,
        selfId
      );
      if (owner !== undefined)
        more.push({
          field: "taxNumber",
          message: fillText(errors.taxNumberTaken, { name: owner.name }),
        });
    }
    for (const [field, column, value, message] of [
      [
        "personNo",
        "person_no_key",
        uniqueKey(contact.personNo),
        errors.personNoTaken,
      ],
      ["cardNo", "card_no", contact.cardNo, errors.cardNoTaken],
      ["qrCode", "qr_code", contact.qrCode, errors.qrCodeTaken],
    ] as const) {
      if (value === "") continue;
      const owner = get<{ name: string }>(
        `SELECT name FROM party_contact WHERE ${column} = ? AND ${column} <> '' AND id IS NOT ? AND deleted_at IS NULL LIMIT 1`,
        value,
        selfId
      );
      if (owner !== undefined)
        more.push({
          field,
          message: fillText(message, { name: owner.name }),
        });
    }
    if (
      contact.groupId !== null &&
      get(
        "SELECT 1 AS found FROM party_group WHERE id = ? AND deleted_at IS NULL",
        contact.groupId
      ) === undefined
    )
      more.push({ field: "groupId", message: errors.groupMissing });
    return more;
  };

  const save = (input: ContactInput): Contact =>
    ctx.transaction(() => {
      const version = assertVersion("contacts.save", input);
      const existing =
        version === null ? null : requireContact(input.id as ContactId);
      const { contact, issues } = validateContact(input, { existing, texts });
      const more = heldElsewhere(contact, existing?.id ?? null);
      if (contact.parentId !== null) {
        if (getContact(contact.parentId) === null)
          more.push({ field: "parentId", message: errors.parentMissing });
        else if (
          existing !== null &&
          parentTree.wouldCycle(existing.id, contact.parentId)
        )
          more.push({ field: "parentId", message: errors.parentCycle });
      }
      if (contact.tagIds !== null && contact.tagIds.length > 0) {
        const found = get<{ count: number }>(
          "SELECT COUNT(*) AS count FROM party_tag WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))",
          JSON.stringify(contact.tagIds)
        ) as { count: number };
        if (found.count !== contact.tagIds.length)
          more.push({ field: "tagIds", message: errors.tagMissing });
      }
      const every = [...issues, ...more];
      if (every.length > 0) throw invalid(every);

      const code = contact.code ?? existing?.code ?? nextCode();
      const values = {
        kind: contact.kind,
        entity: contact.entity,
        code,
        code_key: uniqueKey(code),
        name: contact.name,
        name_key: uniqueKey(contact.name),
        name_sort: sortKeyTr(contact.name),
        code_sort: sortKeyTr(code),
        city_sort: sortKeyTr(contact.city),
        first_name: contact.firstName,
        last_name: contact.lastName,
        tax_office: contact.taxOffice,
        tax_number: contact.taxNumber,
        phone: contact.phone,
        phone_e164: e164Of(contact.phone),
        email: contact.email,
        address: contact.address,
        district: contact.district,
        city: contact.city,
        country: contact.country,
        postal_code: contact.postalCode,
        iban: contact.iban,
        currency: contact.currency,
        ...dueColumns(contact.dueRule),
        credit_limit: contact.creditLimit,
        risk_action: contact.riskAction,
        discount_rate: contact.discountRate,
        einvoice_status: contact.eInvoiceStatus,
        einvoice_alias: contact.eInvoiceAlias,
        despatch_alias: contact.despatchAlias,
        group_id: contact.groupId,
        notes: contact.notes,
        status: contact.status,
        parent_id: contact.parentId,
        parent_kind: contact.parentKind,
        tax_profile: contact.taxProfile,
        language: contact.language,
        roles: contact.roles,
        lifecycle: contact.lifecycle,
        person_no: contact.personNo,
        person_no_key: uniqueKey(contact.personNo),
        card_no: contact.cardNo,
        qr_code: contact.qrCode,
        birth_date: contact.birthDate,
        preferred_channel: contact.preferredChannel,
        source: contact.source,
      };
      const tags =
        contact.tagIds === null
          ? null
          : tagChanges(existing?.id ?? null, contact.tagIds);
      // The tags are parts of the card: a change of them alone moves its version.
      const partChanges =
        tags === null || existing === null
          ? 0
          : tags.off.length + tags.on.length;
      const id =
        existing === null
          ? (stores.contact.insert(values).id as ContactId)
          : (stores.contact.update(existing.id, version as number, {
              ...values,
              ...(partChanges === 0
                ? {}
                : {
                    parts_changes:
                      (
                        get<{ parts_changes: number }>(
                          "SELECT parts_changes FROM party_contact WHERE id = ?",
                          existing.id
                        ) as { parts_changes: number }
                      ).parts_changes + partChanges,
                  }),
            }).id as ContactId);
      if (tags !== null) setTags(id, tags);
      // What was called as the card was is called as it is now, in the same step of the journal.
      if (existing !== null && existing.name !== contact.name)
        parts.names.follow(
          accounts.forContact(id),
          existing.name,
          contact.name
        );
      if (existing === null && input.openAccount !== false)
        accounts.save({ contactId: id });
      return requireContact(id);
    });

  /** Removes a card whose ledger the caller has judged, with everything that goes with it. */
  const removeCard = (id: ContactId, version: number): void => {
    if (
      get(
        "SELECT 1 AS found FROM party_contact WHERE parent_id = ? AND deleted_at IS NULL LIMIT 1",
        id
      ) !== undefined
    )
      throw partyError(texts, "hasSubAccounts");
    const reason = ctx.isContactInUse(id);
    if (reason !== null)
      throw new PartyError(reason, "BLOCKED", {
        details: { reason: "contactInUse" },
      });
    // The card goes first: what goes with it is removed after it, so `restore` knows it by
    // its removal instant (the file's clock only moves forward).
    stores.contact.remove(id, version);
    for (const link of all<{ id: string; version: number }>(
      "SELECT id, version FROM party_contact_link WHERE (contact_id = ? OR related_id = ?) AND deleted_at IS NULL",
      id,
      id
    ))
      stores.link.remove(link.id, link.version);
    for (const account of accounts.forContact(id))
      parts.dropAccount(account.id, account.version);
    for (const member of all<{ id: string; version: number }>(
      "SELECT id, version FROM party_account_member WHERE contact_id = ? AND deleted_at IS NULL",
      id
    ))
      stores.member.remove(member.id, member.version);
  };

  const remove = (id: ContactId, version: number): void =>
    ctx.transaction(() => {
      requireContact(id);
      if (
        accounts
          .forContact(id)
          .some((account) => hasStandingMovements(account.id))
      )
        throw partyError(texts, "contactHasMovements");
      removeCard(id, version);
    });

  const undoInsert = (id: ContactId, version: number): void =>
    ctx.transaction(() => {
      requireContact(id);
      for (const account of accounts.forContact(id))
        if (!parts.clearOpening(account.id))
          throw partyError(texts, "contactHasMovements");
      removeCard(id, version);
    });

  type Removed = { id: string; version: number };

  const restore = (id: ContactId, version: number): Contact =>
    ctx.transaction(() => {
      const row = get<ContactRow & { deleted_at: string | null }>(
        "SELECT * FROM party_contact WHERE id = ?",
        id
      );
      if (row === undefined) throw partyError(texts, "contactNotFound");
      if (
        get(
          "SELECT 1 AS found FROM data_merge_map WHERE table_name = 'party_contact' AND old_id = ? AND deleted_at IS NULL",
          id
        ) !== undefined
      )
        throw partyError(texts, "contactMerged");
      // data's refusals (a live card: `NOT_DELETED`, a stale version) come before these checks,
      // and the checks before the write, which a live twin's unique key would stop.
      if (row.deleted_at !== null && row.version === version) {
        const card = contactsOf([row])[0] as Contact;
        const issues = heldElsewhere(card, id);
        if (card.parentId !== null && getContact(card.parentId) === null)
          issues.push({ field: "parentId", message: errors.parentMissing });
        // An account that comes back with the card must not meet a live one of its code.
        if (
          get(
            `SELECT 1 AS found FROM party_account a WHERE a.contact_id = ? AND a.deleted_at >= ?
               AND EXISTS (SELECT 1 FROM party_account o
                 WHERE o.code_key = a.code_key AND o.deleted_at IS NULL)`,
            id,
            row.deleted_at
          ) !== undefined
        )
          issues.push({ field: "code", message: errors.accountCodeTaken });
        if (issues.length > 0) throw invalid(issues);
      }
      stores.contact.restore(id, version);
      const removedAt = row.deleted_at as string;
      for (const account of all<Removed>(
        "SELECT id, version FROM party_account WHERE contact_id = ? AND deleted_at >= ?",
        id,
        removedAt
      ))
        stores.account.restore(account.id, account.version);
      // Memberships on its accounts or of the card, while both their sides are live.
      for (const member of all<Removed>(
        `SELECT m.id, m.version FROM party_account_member m
         JOIN party_account a ON a.id = m.account_id AND a.deleted_at IS NULL
         JOIN party_contact c ON c.id = m.contact_id AND c.deleted_at IS NULL
         WHERE m.deleted_at >= ? AND (m.contact_id = ? OR a.contact_id = ?)`,
        removedAt,
        id,
        id
      ))
        stores.member.restore(member.id, member.version);
      // Bonds whose other card is live and that no live bond of the same kind repeats.
      for (const link of all<Removed>(
        `SELECT l.id, l.version FROM party_contact_link l
         JOIN party_contact c ON c.id = l.contact_id AND c.deleted_at IS NULL
         JOIN party_contact r ON r.id = l.related_id AND r.deleted_at IS NULL
         WHERE l.deleted_at >= ? AND (l.contact_id = ? OR l.related_id = ?)
           AND NOT EXISTS (SELECT 1 FROM party_contact_link o WHERE o.deleted_at IS NULL
             AND o.contact_id = l.contact_id AND o.related_id = l.related_id AND o.kind = l.kind)`,
        removedAt,
        id,
        id
      ))
        stores.link.restore(link.id, link.version);
      return requireContact(id);
    });

  const findByTaxNumber = (taxNumber: string): Contact[] => {
    const compact = taxNumber.replace(/\s+/g, "");
    if (compact === "") return [];
    return contactsOf(
      all<ContactRow>(
        `SELECT * FROM party_contact WHERE tax_number = ? AND tax_number <> '' AND deleted_at IS NULL ORDER BY ${CONTACT_ORDER}`,
        compact
      )
    );
  };

  const findByPhone = (phone: string): PhoneMatch[] => {
    const e164 = e164Of(phone);
    if (e164 === "") return [];
    const cards = contactsOf(
      all<ContactRow>(
        `SELECT * FROM party_contact WHERE phone_e164 = ? AND phone_e164 <> '' AND deleted_at IS NULL ORDER BY ${CONTACT_ORDER}`,
        e164
      )
    ).map((contact) => ({ contact, person: null }));
    const people = all<PersonRow>(
      `SELECT p.* FROM party_contact_person p
       JOIN party_contact c ON c.id = p.contact_id AND c.deleted_at IS NULL
       WHERE p.phone_e164 = ? AND p.phone_e164 <> '' AND p.deleted_at IS NULL
       ORDER BY c.status, c.name_sort, p.id`,
      e164
    ).map((row) => ({
      contact: requireContact(row.contact_id),
      person: toPerson(row),
    }));
    return [...cards, ...people];
  };

  const phoneOwner = (
    phone: string,
    { name = "", exceptId }: { name?: string; exceptId?: ContactId } = {}
  ): PhoneOwner | null => {
    const typed = uniqueKey(name);
    const owners = findByPhone(phone)
      .filter(({ contact }) => contact.id !== exceptId)
      .map(({ contact, person }) => ({
        contact,
        sameName:
          typed !== "" &&
          [contact.name, person?.name ?? ""].some(
            (known) => uniqueKey(known) === typed
          ),
      }));
    return owners.find(({ sameName }) => sameName) ?? owners[0] ?? null;
  };

  const suggestDuplicates = (query: DuplicateQuery): DuplicateSuggestion[] => {
    const found = new Map<string, Set<DuplicateReason>>();
    const note = (ids: readonly { id: string }[], reason: DuplicateReason) => {
      for (const { id } of ids) {
        if (id === query.excludeId) continue;
        const reasons = found.get(id) ?? new Set<DuplicateReason>();
        reasons.add(reason);
        found.set(id, reasons);
      }
    };
    const personNo = uniqueKey(query.personNo ?? "");
    if (personNo !== "")
      note(
        all(
          "SELECT id FROM party_contact WHERE person_no_key = ? AND person_no_key <> '' AND deleted_at IS NULL",
          personNo
        ),
        "personNo"
      );
    const taxNumber = (query.taxNumber ?? "").replace(/\s+/g, "");
    if (taxNumber !== "" && taxNumber !== UNKNOWN_TCKN)
      note(
        all(
          "SELECT id FROM party_contact WHERE tax_number = ? AND tax_number <> '' AND deleted_at IS NULL",
          taxNumber
        ),
        "taxNumber"
      );
    const e164 = e164Of(query.phone ?? "");
    if (e164 !== "")
      note(
        all(
          `SELECT id FROM party_contact WHERE phone_e164 = ? AND phone_e164 <> '' AND deleted_at IS NULL
           UNION SELECT p.contact_id AS id FROM party_contact_person p
           JOIN party_contact c ON c.id = p.contact_id AND c.deleted_at IS NULL
           WHERE p.phone_e164 = ? AND p.phone_e164 <> '' AND p.deleted_at IS NULL`,
          e164,
          e164
        ),
        "phone"
      );
    const name = uniqueKey(query.name ?? "");
    const birthDate = query.birthDate ?? "";
    if (name !== "" && isCalendarDate(birthDate))
      note(
        all(
          "SELECT id FROM party_contact WHERE name_key = ? AND birth_date = ? AND deleted_at IS NULL",
          name,
          birthDate
        ),
        "nameBirthDate"
      );
    const email = (query.email ?? "").trim().toLowerCase();
    if (email !== "")
      note(
        all(
          "SELECT id FROM party_contact WHERE lower(email) = ? AND email <> '' AND deleted_at IS NULL",
          email
        ),
        "email"
      );
    if (name !== "")
      note(
        all(
          "SELECT id FROM party_contact WHERE name_key = ? AND deleted_at IS NULL",
          name
        ),
        "name"
      );
    const strongest = (reasons: readonly DuplicateReason[]): number =>
      DUPLICATE_ORDER.indexOf(reasons[0] as DuplicateReason);
    const byPriority = query.order === "priority";
    // Most reasons first (or the strongest reason first); among equals in Turkish order by
    // name (Array.prototype.sort is stable).
    return sortByKeys(
      [...found.entries()].map(([id, reasons]) => ({
        id,
        contact: requireContact(id),
        nameSort: sortKeyTr(requireContact(id).name),
        reasons: DUPLICATE_ORDER.filter((reason) => reasons.has(reason)),
      })),
      (suggestion) => suggestion.nameSort
    )
      .sort(
        (a, b) =>
          (byPriority ? strongest(a.reasons) - strongest(b.reasons) : 0) ||
          b.reasons.length - a.reasons.length
      )
      .map(({ contact, reasons }) => ({ contact, reasons }))
      .slice(0, 10);
  };

  const findByCard = (value: string): Contact | null => {
    const text = value.trim();
    if (text === "") return null;
    const row =
      get<ContactRow>(
        "SELECT * FROM party_contact WHERE card_no = ? AND card_no <> '' AND deleted_at IS NULL",
        text
      ) ??
      get<ContactRow>(
        "SELECT * FROM party_contact WHERE qr_code = ? AND qr_code <> '' AND deleted_at IS NULL",
        text
      );
    return row === undefined ? null : (contactsOf([row])[0] as Contact);
  };

  // ------------------------------------------------------------------------------- merge ---
  /** A live row of the module's own that would repeat or name the card itself after a merge. */
  const dropBeforeMerge = (from: ContactId, to: ContactId): void => {
    // Bonds: one between the two goes; a bond that the card that stays already has goes.
    for (const link of all<{
      id: string;
      version: number;
      contact_id: string;
      related_id: string;
      kind: string;
    }>(
      "SELECT id, version, contact_id, related_id, kind FROM party_contact_link WHERE (contact_id = ? OR related_id = ?) AND deleted_at IS NULL",
      from,
      from
    )) {
      const contactId = link.contact_id === from ? to : link.contact_id;
      const relatedId = link.related_id === from ? to : link.related_id;
      const twin =
        contactId === relatedId ||
        get(
          "SELECT 1 AS found FROM party_contact_link WHERE contact_id = ? AND related_id = ? AND kind = ? AND deleted_at IS NULL",
          contactId,
          relatedId,
          link.kind
        ) !== undefined;
      if (twin) stores.link.remove(link.id, link.version);
      else
        stores.link.update(link.id, link.version, {
          contact_id: contactId,
          related_id: relatedId,
        });
    }
    // Tags the card that stays already wears.
    for (const row of all<{ id: string; version: number }>(
      `SELECT id, version FROM party_contact_tag WHERE contact_id = ? AND deleted_at IS NULL
         AND tag_id IN (SELECT tag_id FROM party_contact_tag WHERE contact_id = ? AND deleted_at IS NULL)`,
      from,
      to
    ))
      stores.contactTag.remove(row.id, row.version);
    // Memberships that would make an owner a member of its own account, or repeat one.
    for (const row of all<{ id: string; version: number }>(
      `SELECT m.id, m.version FROM party_account_member m JOIN party_account a ON a.id = m.account_id
       WHERE m.deleted_at IS NULL AND (
         (m.contact_id = ? AND a.contact_id IN (?, ?))
         OR (m.contact_id = ? AND a.contact_id = ?)
         OR (m.contact_id = ? AND m.account_id IN (SELECT account_id FROM party_account_member
               WHERE contact_id = ? AND deleted_at IS NULL)))`,
      from,
      from,
      to,
      to,
      from,
      from,
      to
    ))
      stores.member.remove(row.id, row.version);
  };

  const merge = (input: ContactMergeInput): ContactMergeResult =>
    ctx.transaction(() => {
      const first = ctx.data.journal.lastSeq() + 1;
      const { keepId, mergeId } = input;
      if (keepId === mergeId) throw partyError(texts, "mergeSelf");
      const keep = requireContact(keepId);
      const from = requireContact(mergeId);
      if (from.version !== input.mergeVersion)
        throw new DataError(errors.mergeStale, "VERSION_CONFLICT", {
          details: { currentVersion: from.version },
        });
      if (parentTree.wouldCycle(mergeId, keepId))
        throw partyError(texts, "mergeBelow");
      // Read before the accounts move: whose each one is decides which ones meet.
      const own = accounts.forContact(mergeId).map(({ id }) => id);
      const kept = mainAccounts(accounts.forContact(keepId));
      const gone = mainAccounts(accounts.forContact(mergeId));
      dropBeforeMerge(mergeId, keepId);
      ctx.onContactMerge(mergeId, keepId);
      const moved = mergeRecords(ctx.data, {
        table: PARTY_TABLES.contact,
        fromId: mergeId,
        toId: keepId,
        references: CONTACT_REFERENCES,
        reason: input.reason ?? null,
      });
      const merged: AccountMerge[] = [];
      if (ctx.onAccountMerge !== undefined)
        for (const [currency, { id: fromId }] of gone) {
          const toId = kept.get(currency)?.id;
          if (toId === undefined) continue;
          accounts.merge({
            keepId: toId,
            mergeId: fromId,
            mergeVersion: (accounts.get(fromId) as Account).version,
            reason: input.reason ?? null,
          });
          merged.push({ fromId, toId });
        }
      // An account that came over and stays one of its own goes by the card it is on now.
      parts.names.follow(
        accounts.forContact(keepId).filter(({ id }) => own.includes(id)),
        from.name,
        keep.name
      );
      noteMerge(ctx, { first, fromId: mergeId, toId: keepId });
      return { contact: requireContact(keepId), moved, accounts: merged };
    });

  /** Refuses when another live card holds the code, the tax number … a removed card had. */
  const requireFree = (id: ContactId): void => {
    const card = contactsOf([
      get<ContactRow>("SELECT * FROM party_contact WHERE id = ?", id),
    ] as ContactRow[])[0] as Contact;
    const issues = heldElsewhere(card, id);
    if (issues.length > 0) throw invalid(issues);
  };

  /**
   * The contact the input names (by code, then by tax number, then by the exact title, all
   * folded), or a new one made from it: `LedgerService.cari_bul_ya_da_olustur`.
   */
  const findOrCreate = (input: ContactInput): FindOrCreateResult =>
    ctx.transaction(() => {
      const code = (input.code ?? "").trim();
      const taxNumber = (input.taxNumber ?? "").replace(/\s+/g, "");
      const name = (input.name ?? "").trim();
      const match =
        (code === "" ? undefined : codeOwner(code)) ??
        (taxNumber === "" || taxNumber === UNKNOWN_TCKN
          ? undefined
          : get<{ id: string }>(
              "SELECT id FROM party_contact WHERE tax_number = ? AND tax_number <> '' AND deleted_at IS NULL ORDER BY status, id LIMIT 1",
              taxNumber
            )?.id) ??
        (name === ""
          ? undefined
          : get<{ id: string }>(
              "SELECT id FROM party_contact WHERE name_key = ? AND deleted_at IS NULL ORDER BY status, id LIMIT 1",
              uniqueKey(name)
            )?.id);
      if (match !== undefined)
        return { contact: requireContact(match), created: false };
      return { contact: save({ ...input, id: null }), created: true };
    });

  const setEInvoiceStatus = (
    id: ContactId,
    input: EInvoiceStatusInput
  ): Contact =>
    ctx.transaction(() => {
      const contact = requireContact(id);
      const issues: FieldIssue[] = [];
      for (const [field, value] of [
        ["eInvoiceAlias", input.alias],
        ["despatchAlias", input.despatchAlias],
      ] as const)
        if (
          value !== undefined &&
          value !== "" &&
          !isValidEDocumentAlias(value)
        )
          issues.push({ field, message: errors.aliasInvalid });
      if (issues.length > 0) throw invalid(issues);
      stores.contact.update(id, contact.version, {
        einvoice_status: input.status,
        ...(input.alias === undefined ? {} : { einvoice_alias: input.alias }),
        ...(input.despatchAlias === undefined
          ? {}
          : { despatch_alias: input.despatchAlias }),
        einvoice_checked_at: ctx.now(),
      });
      return requireContact(id);
    });

  // ----------------------------------------------------------------------------- persons ---
  const requirePerson = (id: PersonId, contactId?: ContactId): PersonRow => {
    const row = get<PersonRow>(
      "SELECT * FROM party_contact_person WHERE id = ? AND deleted_at IS NULL",
      id
    );
    if (
      row === undefined ||
      (contactId !== undefined && row.contact_id !== contactId)
    )
      throw partyError(texts, "personNotFound");
    return row;
  };

  const savePerson = (input: ContactPersonInput): ContactPerson =>
    ctx.transaction(() => {
      const version = assertVersion("persons.save", input);
      requireContact(input.contactId);
      if (version !== null)
        requirePerson(input.id as PersonId, input.contactId);
      const issues: FieldIssue[] = [];
      const name = input.name.trim();
      if (name === "")
        issues.push({ field: "name", message: errors.personNameRequired });
      const email = (input.email ?? "").trim();
      if (email !== "" && !EMAIL.test(email))
        issues.push({ field: "email", message: errors.emailInvalid });
      const startsOn = input.startsOn ?? null;
      const endsOn = input.endsOn ?? null;
      for (const [field, day] of [
        ["startsOn", startsOn],
        ["endsOn", endsOn],
      ] as const)
        if (day !== null && !isCalendarDate(day))
          issues.push({ field, message: errors.dateInvalid });
      if (
        isCalendarDate(startsOn) &&
        isCalendarDate(endsOn) &&
        endsOn < startsOn
      )
        issues.push({ field: "endsOn", message: errors.personDatesInvalid });
      const locationId = input.locationId ?? null;
      if (
        locationId !== null &&
        get(
          "SELECT 1 AS found FROM party_contact_address WHERE id = ? AND contact_id = ? AND deleted_at IS NULL",
          locationId,
          input.contactId
        ) === undefined
      )
        issues.push({ field: "locationId", message: errors.locationMissing });
      if (issues.length > 0) throw invalid(issues);
      const phone = (input.phone ?? "").trim();
      const values = {
        name,
        name_key: uniqueKey(name),
        title: (input.title ?? "").trim(),
        phone,
        phone_e164: e164Of(phone),
        email,
        preferred_channel: input.preferredChannel ?? "",
        is_reconciliation: input.isReconciliation === true,
        is_invoice: input.isInvoice === true,
        notes: (input.notes ?? "").trim(),
        starts_on: startsOn,
        ends_on: endsOn,
        location_id: locationId,
      };
      const row =
        version === null
          ? stores.person.insert({ contact_id: input.contactId, ...values })
          : stores.person.update(input.id as PersonId, version, values);
      return toPerson(row as PersonRow);
    });

  const replacePerson = (
    id: PersonId,
    version: number,
    input: PersonReplaceInput
  ): PersonReplaceResult =>
    ctx.transaction(() => {
      const old = toPerson(requirePerson(id));
      if (!isCalendarDate(input.on))
        throw invalid([{ field: "on", message: errors.dateInvalid }]);
      if (old.endsOn !== null && old.endsOn < input.on)
        throw partyError(texts, "replaceEnded");
      if (old.startsOn !== null && old.startsOn >= input.on)
        throw invalid([{ field: "on", message: errors.replaceDateInvalid }]);
      const { on, ...fields } = input;
      const person = savePerson({
        title: old.title,
        preferredChannel: old.preferredChannel,
        isReconciliation: old.isReconciliation,
        isInvoice: old.isInvoice,
        locationId: old.locationId,
        ...fields,
        contactId: old.contactId,
        startsOn: on,
        endsOn: null,
      });
      const ended = toPerson(
        stores.person.update(old.id, version, {
          ends_on: addDays(on, -1),
        }) as PersonRow
      );
      return { ended, person };
    });

  const removePerson = (id: PersonId, version: number): void =>
    ctx.transaction(() => {
      if (
        get(
          "SELECT 1 AS found FROM party_contact_person WHERE id = ? AND deleted_at IS NULL",
          id
        ) === undefined
      )
        throw partyError(texts, "personNotFound");
      stores.person.remove(id, version);
    });

  const restorePerson = (id: PersonId, version: number): ContactPerson =>
    ctx.transaction(() => {
      const row = get<PersonRow>(
        "SELECT * FROM party_contact_person WHERE id = ?",
        id
      );
      if (row === undefined) throw partyError(texts, "personNotFound");
      const restored = stores.person.restore(id, version) as PersonRow;
      requireContact(row.contact_id as ContactId);
      if (
        row.location_id !== null &&
        get(
          "SELECT 1 AS found FROM party_contact_address WHERE id = ? AND deleted_at IS NULL",
          row.location_id
        ) === undefined
      )
        throw invalid([
          { field: "locationId", message: errors.locationMissing },
        ]);
      return toPerson(restored);
    });

  // -------------------------------------------------------------------------------- tags ---
  const listTags = (): Tag[] =>
    all<TagRow>(
      "SELECT * FROM party_tag WHERE deleted_at IS NULL ORDER BY name_sort, id"
    ).map(toTag);

  const requireNamed = (
    table: "party_tag" | "party_group",
    id: string
  ): void => {
    if (
      get(
        `SELECT 1 AS found FROM ${table} WHERE id = ? AND deleted_at IS NULL`,
        id
      ) === undefined
    )
      throw partyError(
        texts,
        table === "party_tag" ? "tagNotFound" : "groupNotFound"
      );
  };

  const saveNamed = (
    table: "party_tag" | "party_group",
    input: { id?: string | null; version?: number; name: string },
    messages: { required: string; taken: string; notFound: string },
    extra: Readonly<Record<string, unknown>>
  ) => {
    const version = assertVersion(
      table === "party_tag" ? "tags.save" : "groups.save",
      input
    );
    if (version !== null) requireNamed(table, input.id as string);
    const name = input.name.trim();
    if (name === "")
      throw invalid([{ field: "name", message: messages.required }]);
    const owner = get<{ id: string }>(
      `SELECT id FROM ${table} WHERE name_key = ? AND deleted_at IS NULL`,
      uniqueKey(name)
    );
    if (owner !== undefined && owner.id !== input.id)
      throw invalid([{ field: "name", message: messages.taken }]);
    const store = table === "party_tag" ? stores.tag : stores.group;
    const values = {
      name,
      name_key: uniqueKey(name),
      name_sort: sortKeyTr(name),
      ...extra,
    };
    return version === null
      ? store.insert(values)
      : store.update(input.id as string, version, values);
  };

  const saveTag = (input: {
    id?: TagId | null;
    version?: number;
    name: string;
    tone?: TagTone;
  }): Tag =>
    ctx.transaction(() =>
      toTag(
        saveNamed(
          "party_tag",
          input,
          {
            required: errors.tagRequired,
            taken: errors.tagTaken,
            notFound: errors.tagNotFound,
          },
          { tone: input.tone ?? "neutral" }
        ) as TagRow
      )
    );

  const removeTag = (id: TagId, version: number): void =>
    ctx.transaction(() => {
      requireNamed("party_tag", id);
      for (const link of all<{ id: string; version: number }>(
        "SELECT id, version FROM party_contact_tag WHERE tag_id = ? AND deleted_at IS NULL",
        id
      ))
        stores.contactTag.remove(link.id, link.version);
      stores.tag.remove(id, version);
    });

  // ------------------------------------------------------------------------------ groups ---
  const listGroups = (): ContactGroup[] =>
    all<GroupRow>(
      "SELECT * FROM party_group WHERE deleted_at IS NULL ORDER BY name_sort, id"
    ).map(toGroup);

  const saveGroup = (input: {
    id?: GroupId | null;
    version?: number;
    name: string;
  }): ContactGroup =>
    ctx.transaction(() =>
      toGroup(
        saveNamed(
          "party_group",
          input,
          {
            required: errors.groupRequired,
            taken: errors.groupTaken,
            notFound: errors.groupNotFound,
          },
          {}
        ) as GroupRow
      )
    );

  const removeGroup = (id: GroupId, version: number): void =>
    ctx.transaction(() => {
      requireNamed("party_group", id);
      if (
        get(
          "SELECT 1 AS found FROM party_contact WHERE group_id = ? AND deleted_at IS NULL LIMIT 1",
          id
        ) !== undefined
      )
        throw partyError(texts, "groupInUse");
      stores.group.remove(id, version);
    });

  return {
    contacts: {
      list,
      get: getContact,
      detail,
      save,
      remove,
      restore,
      undoInsert,
      findByTaxNumber,
      findByPhone,
      phoneOwner,
      suggestDuplicates,
      findOrCreate,
      setEInvoiceStatus,
      peekCode,
      subAccounts,
      ancestors,
      findByCard,
      merge,
      unmerge: createContactUnmerge(
        ctx,
        readers,
        parts.ledgers,
        parts.names,
        requireFree
      ),
      derived: createDerived(ctx),
      lastMerged: (keepId) => {
        const last = get<MergedCard>(
          `SELECT c.id, c.name, m.created_at AS mergedAt
             FROM data_merge_map m JOIN party_contact c ON c.id = m.old_id
            WHERE m.table_name = 'party_contact' AND m.new_id = ? AND m.deleted_at IS NULL
            ORDER BY m.rowid DESC LIMIT 1`,
          keepId
        );
        return last === undefined || mergeNoteOf(ctx, last.id) === undefined
          ? null
          : last;
      },
    },
    persons: {
      list: listPersons,
      save: savePerson,
      remove: removePerson,
      restore: restorePerson,
      replace: replacePerson,
    },
    tags: { list: listTags, save: saveTag, remove: removeTag },
    groups: { list: listGroups, save: saveGroup, remove: removeGroup },
    notes: createNoteStore(ctx, readers),
  };
};

export type { ContactStore };
export { createContactStore };
