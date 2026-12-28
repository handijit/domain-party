import { partyError } from "@handijitcom/domain-party";
import type {
  Account,
  AccountId,
  Contact,
  ContactId,
  TagId,
} from "@handijitcom/domain-party";

import type { StoreContext } from "./context";
import { type AccountRow, type ContactRow, toAccount, toContact } from "./rows";

/** The live records the parts of the store look each other up with. */
type Readers = {
  tagIdsOf: (contactIds: readonly string[]) => Map<string, TagId[]>;
  getContact: (id: ContactId) => Contact | null;
  /** The live contact; `PartyError` `NOT_FOUND` otherwise. */
  requireContact: (id: ContactId) => Contact;
  contactsOf: (rows: readonly ContactRow[]) => Contact[];
  getAccount: (id: AccountId) => Account | null;
  /** The live account; `PartyError` `NOT_FOUND` otherwise. */
  requireAccount: (id: AccountId) => Account;
  /** Whether the account has any movement. */
  hasMovements: (id: AccountId) => boolean;
  /** Whether a movement of the account still stands: neither taken back nor what took one back. */
  hasStandingMovements: (id: AccountId) => boolean;
};

const createReaders = (ctx: StoreContext): Readers => {
  const { get, all, texts } = ctx;

  const tagIdsOf = (contactIds: readonly string[]): Map<string, TagId[]> => {
    const byContact = new Map<string, TagId[]>();
    if (contactIds.length === 0) return byContact;
    const rows = all<{ contact_id: string; tag_id: string }>(
      `SELECT ct.contact_id, ct.tag_id FROM party_contact_tag ct
       JOIN party_tag t ON t.id = ct.tag_id AND t.deleted_at IS NULL
       WHERE ct.deleted_at IS NULL AND ct.contact_id IN (SELECT value FROM json_each(?))
       ORDER BY t.name_sort, t.id`,
      JSON.stringify(contactIds)
    );
    for (const row of rows) {
      const list = byContact.get(row.contact_id) ?? [];
      list.push(row.tag_id);
      byContact.set(row.contact_id, list);
    }
    return byContact;
  };

  const contactsOf = (rows: readonly ContactRow[]): Contact[] => {
    const tags = tagIdsOf(rows.map((row) => row.id));
    return rows.map((row) => toContact(row, tags.get(row.id) ?? []));
  };

  const getContact = (id: ContactId): Contact | null => {
    const row = get<ContactRow>(
      "SELECT * FROM party_contact WHERE id = ? AND deleted_at IS NULL",
      id
    );
    return row === undefined ? null : (contactsOf([row])[0] as Contact);
  };

  const requireContact = (id: ContactId): Contact => {
    const contact = getContact(id);
    if (contact === null) throw partyError(texts, "contactNotFound");
    return contact;
  };

  const getAccount = (id: AccountId): Account | null => {
    const row = get<AccountRow>(
      "SELECT * FROM party_account WHERE id = ? AND deleted_at IS NULL",
      id
    );
    return row === undefined ? null : toAccount(row);
  };

  const requireAccount = (id: AccountId): Account => {
    const account = getAccount(id);
    if (account === null) throw partyError(texts, "accountNotFound");
    return account;
  };

  const hasMovements = (id: AccountId): boolean =>
    get(
      "SELECT 1 AS found FROM party_movement WHERE account_id = ? LIMIT 1",
      id
    ) !== undefined;

  const hasStandingMovements = (id: AccountId): boolean =>
    get(
      `SELECT 1 AS found FROM party_movement
       WHERE account_id = ? AND reversal_of IS NULL AND reversed_by IS NULL LIMIT 1`,
      id
    ) !== undefined;

  return {
    tagIdsOf,
    getContact,
    requireContact,
    contactsOf,
    getAccount,
    requireAccount,
    hasMovements,
    hasStandingMovements,
  };
};

export type { Readers };
export { createReaders };
