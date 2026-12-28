import { isCalendarDate, uniqueKey } from "@handijitcom/data";
import { mergedId } from "@handijitcom/data/sqlite";
import type { SqlValue } from "@handijitcom/data/sqlite";
import { sortKeyTr } from "@handijitcom/tr";
import type { Kurus } from "@handijitcom/decimal";
import {
  invalidFields,
  partyError,
  isMovementKindName,
  validateAccount,
} from "@handijitcom/domain-party";
import type {
  Account,
  AccountId,
  AccountInput,
  AccountListQuery,
  AccountListRow,
  AccountMember,
  AccountMemberInput,
  Contact,
  ContactId,
  FieldIssue,
} from "@handijitcom/domain-party";

import type { AccountNames } from "./account-name";
import type { StoreContext } from "./context";
import type { Readers } from "./readers";
import {
  type AccountRow,
  clamp,
  dueColumns,
  type MemberRow,
  offsetOf,
  toAccount,
  toMember,
} from "./rows";
import type { AccountsApi, MembersApi } from "./store-types";
import { searchClauses } from "./record-list";

/** A change names the version it was made on (data contract §2.4). */
const assertVersion = (
  caller: string,
  input: { id?: string | null; version?: number }
): number | null => {
  if (input.id === undefined || input.id === null) return null;
  if (input.version === undefined)
    throw new TypeError(`${caller}: pass the record's version with its id`);
  return input.version;
};

const invalid = invalidFields;

const createAccountStore = (
  ctx: StoreContext,
  readers: Readers,
  names: AccountNames
): {
  accounts: Omit<AccountsApi, "merge" | "undoInsert">;
  members: MembersApi;
  /** Removes a live account and its members; the caller has judged its ledger. */
  dropAccount: (id: AccountId, version: number) => void;
} => {
  const { get, all, texts, stores } = ctx;
  const errors = texts.errors;
  const {
    requireContact,
    getAccount,
    requireAccount,
    hasMovements,
    hasStandingMovements,
  } = readers;

  const forContact = (contactId: ContactId): Account[] =>
    all<AccountRow>(
      "SELECT * FROM party_account WHERE contact_id = ? AND deleted_at IS NULL ORDER BY created_at, id",
      contactId
    ).map(toAccount);

  const codeOwner = (code: string): string | undefined =>
    get<{ id: string }>(
      "SELECT id FROM party_account WHERE code_key = ? AND deleted_at IS NULL",
      uniqueKey(code)
    )?.id;

  /** A new account's code: the contact's, then with the currency, then numbered. */
  const deriveCode = (contact: Contact, currency: string): string => {
    const first = [contact.code, `${contact.code}-${currency}`];
    for (const code of first) if (codeOwner(code) === undefined) return code;
    for (let number = 2; ; number += 1) {
      const code = `${contact.code}-${currency}-${String(number)}`;
      if (codeOwner(code) === undefined) return code;
    }
  };

  const list = (
    query: AccountListQuery = {}
  ): { rows: AccountListRow[]; total: number } => {
    const where = ["a.deleted_at IS NULL"];
    const params: SqlValue[] = [];
    if (query.contactId !== undefined) {
      where.push("a.contact_id = ?");
      params.push(query.contactId);
    }
    if (query.currency !== undefined) {
      where.push("a.currency = ?");
      params.push(query.currency);
    }
    const status = query.status ?? "active";
    if (status !== "all") {
      where.push("a.status = ?");
      params.push(status);
    }
    for (const clause of searchClauses(
      query.query ?? "",
      ["a.search", "c.search"],
      "c.phone_e164"
    )) {
      where.push(`(${clause.sql})`);
      params.push(...clause.params);
    }
    // In Turkish order by the contact's name, then the account's code (their sort keys).
    const limit = clamp(query.limit, 100, 1000);
    const offset = offsetOf(query.offset);
    const rows = all<
      AccountRow & {
        contact_code: string;
        contact_name: string;
        balance: number;
        balance_base: number;
        total: number;
      }
    >(
      `SELECT a.*, c.code AS contact_code, c.name AS contact_name,
         COALESCE(b.debit - b.credit, 0) AS balance,
         COALESCE(b.debit_base - b.credit_base, 0) AS balance_base,
         COUNT(*) OVER () AS total
       FROM party_account a
       JOIN party_contact c ON c.id = a.contact_id
       LEFT JOIN party_balance b ON b.account_id = a.id
       WHERE ${where.join(" AND ")}
       ORDER BY c.name_sort, a.code_sort, a.id LIMIT ? OFFSET ?`,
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
              `SELECT COUNT(*) AS total FROM party_account a JOIN party_contact c ON c.id = a.contact_id
               WHERE ${where.join(" AND ")}`,
              ...params
            ) as { total: number }
          ).total);
    return {
      total,
      rows: rows.map((row) => ({
        ...toAccount(row),
        contactCode: row.contact_code,
        contactName: row.contact_name,
        balance: row.balance as Kurus,
        balanceBase: row.balance_base as Kurus,
      })),
    };
  };

  const save = (given: AccountInput): Account =>
    ctx.transaction(() => {
      const asked = assertVersion("accounts.save", given);
      const contact = requireContact(given.contactId);
      const existing =
        asked === null ? null : requireAccount(given.id as AccountId);
      // A form opened before the card was renamed: the name it read is the card's old one, and
      // nothing else moved. What the user changed on it is written over the name of today.
      const read =
        existing === null
          ? null
          : names.nameAt(existing, contact, asked as number);
      const version = read === null ? asked : (existing as Account).version;
      const input =
        read === null || given.name?.trim() !== read
          ? given
          : { ...given, name: (existing as Account).name };
      const { account, issues } = validateAccount(input, {
        contact,
        existing,
        texts,
      });
      if (existing !== null && existing.contactId !== contact.id)
        issues.push({
          field: "contactId",
          message: errors.accountContactLocked,
        });
      if (
        existing !== null &&
        existing.currency !== account.currency &&
        hasMovements(existing.id)
      )
        issues.push({
          field: "currency",
          message: errors.accountCurrencyLocked,
        });
      if (account.code !== null) {
        const owner = codeOwner(account.code);
        if (owner !== undefined && owner !== existing?.id)
          issues.push({ field: "code", message: errors.accountCodeTaken });
      }
      if (
        account.responsibleId !== null &&
        readers.getContact(account.responsibleId) === null
      )
        issues.push({
          field: "responsibleId",
          message: errors.responsibleMissing,
        });
      if (issues.length > 0) throw invalid(issues);
      const code = account.code ?? deriveCode(contact, account.currency);
      const values = {
        code,
        code_key: uniqueKey(code),
        code_sort: sortKeyTr(code),
        name: account.name,
        currency: account.currency,
        ...dueColumns(account.dueRule),
        credit_limit: account.creditLimit,
        risk_action: account.riskAction,
        status: account.status,
        kind: account.kind,
        responsible_id: account.responsibleId,
      };
      const row =
        existing === null
          ? stores.account.insert({ contact_id: contact.id, ...values })
          : stores.account.update(existing.id, version as number, values);
      return toAccount(row as AccountRow);
    });

  const ensure = (contactId: ContactId, currency?: string): Account =>
    ctx.transaction(() => {
      const contact = requireContact(contactId);
      const wanted = (currency ?? contact.currency).trim().toUpperCase();
      return (
        forContact(contactId).find((account) => account.currency === wanted) ??
        save({ contactId, currency: wanted })
      );
    });

  const memberRows = (accountId: AccountId): AccountMember[] =>
    all<MemberRow>(
      "SELECT * FROM party_account_member WHERE account_id = ? AND deleted_at IS NULL ORDER BY created_at, id",
      accountId
    ).map(toMember);

  const dropAccount = (id: AccountId, version: number): void => {
    // The account goes first: its members are known by its removal instant when it comes back.
    stores.account.remove(id, version);
    for (const member of memberRows(id))
      stores.member.remove(member.id, member.version);
  };

  const remove = (id: AccountId, version: number): void =>
    ctx.transaction(() => {
      requireAccount(id);
      if (hasStandingMovements(id))
        throw partyError(texts, "accountHasMovements");
      dropAccount(id, version);
    });

  const restore = (id: AccountId, version: number): Account =>
    ctx.transaction(() => {
      const row = get<AccountRow & { deleted_at: string | null }>(
        "SELECT * FROM party_account WHERE id = ?",
        id
      );
      if (row === undefined) throw partyError(texts, "accountNotFound");
      if (row.deleted_at !== null) {
        if (mergedId(ctx.data, "party_account", id) !== id)
          throw partyError(texts, "accountMerged");
        requireContact(row.contact_id);
        if (codeOwner(row.code) !== undefined)
          throw invalid([{ field: "code", message: errors.accountCodeTaken }]);
      }
      stores.account.restore(id, version);
      for (const member of all<{ id: string; version: number }>(
        `SELECT m.id, m.version FROM party_account_member m
         JOIN party_contact c ON c.id = m.contact_id AND c.deleted_at IS NULL
         WHERE m.account_id = ? AND m.deleted_at >= ?`,
        id,
        row.deleted_at
      ))
        stores.member.restore(member.id, member.version);
      const account = requireAccount(id);
      names.catchUp(account, requireContact(account.contactId));
      return requireAccount(id);
    });

  // ------------------------------------------------------------------------------ members ---
  const getMember = (id: string): AccountMember | null => {
    const row = get<MemberRow>(
      "SELECT * FROM party_account_member WHERE id = ? AND deleted_at IS NULL",
      id
    );
    return row === undefined ? null : toMember(row);
  };

  const requireMember = (id: string): AccountMember => {
    const member = getMember(id);
    if (member === null) throw partyError(texts, "memberNotFound");
    return member;
  };

  const saveMember = (input: AccountMemberInput): AccountMember =>
    ctx.transaction(() => {
      const version = assertVersion("members.save", input);
      const existing =
        version === null ? null : requireMember(input.id as string);
      const account = requireAccount(input.accountId);
      requireContact(input.contactId);
      const issues: FieldIssue[] = [];
      if (input.contactId === account.contactId)
        issues.push({ field: "contactId", message: errors.memberIsOwner });
      const role = (input.role ?? existing?.role ?? "family").trim();
      if (!isMovementKindName(role))
        issues.push({ field: "role", message: errors.memberRoleInvalid });
      const startsOn =
        input.startsOn === undefined
          ? (existing?.startsOn ?? null)
          : input.startsOn;
      const endsOn =
        input.endsOn === undefined ? (existing?.endsOn ?? null) : input.endsOn;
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
        issues.push({ field: "endsOn", message: errors.memberDatesInvalid });
      const twin = get<{ id: string }>(
        "SELECT id FROM party_account_member WHERE account_id = ? AND contact_id = ? AND deleted_at IS NULL",
        account.id,
        input.contactId
      );
      if (twin !== undefined && twin.id !== existing?.id)
        issues.push({ field: "contactId", message: errors.memberTaken });
      if (issues.length > 0) throw invalid(issues);
      const values = {
        account_id: account.id,
        contact_id: input.contactId,
        role,
        starts_on: startsOn,
        ends_on: endsOn,
      };
      const row =
        existing === null
          ? stores.member.insert(values)
          : stores.member.update(existing.id, version as number, values);
      return toMember(row as MemberRow);
    });

  return {
    dropAccount,
    accounts: {
      list,
      get: getAccount,
      forContact,
      ensure,
      save,
      remove,
      restore,
      alignNames: names.align,
    },
    members: {
      list: (accountId) => memberRows(accountId),
      ofContact: (contactId) =>
        all<MemberRow>(
          "SELECT * FROM party_account_member WHERE contact_id = ? AND deleted_at IS NULL ORDER BY created_at, id",
          contactId
        ).map(toMember),
      save: saveMember,
      remove: (id, version) =>
        ctx.transaction(() => {
          requireMember(id);
          stores.member.remove(id, version);
        }),
    },
  };
};

export { assertVersion, createAccountStore, invalid };
