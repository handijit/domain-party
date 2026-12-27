import { defineTable, searchText } from "@handijitcom/data";
import {
  COMMON_COLUMNS_SQL,
  createStore,
  createUndoStack,
  SEARCH_COLUMN_SQL,
} from "@handijitcom/data/sqlite";
import { describe, expect, test } from "vitest";

import type {
  Account,
  AccountId,
  AccountInput,
  Contact,
  ContactId,
} from "../../lib/index";
import {
  ACCOUNT_FIELD_LIMITS,
  defaultAccountName,
  followedAccountName,
  statementDocumentData,
} from "../../lib/index";
import {
  migratePartySchema,
  PARTY_TABLES,
  type PartyStoreOptions,
  partySchemaVersion,
} from "../../lib/sqlite";
import { k, openDb, openStore } from "../support/db";

// An account opened without a name is called as its card is, and stays so when the card is renamed.

const open = (options: PartyStoreOptions = {}) => {
  const opened = openStore({
    onContactMerge: () => undefined,
    ...options,
  });
  const { db, store } = opened;
  const card = (name = "Ada"): Contact =>
    store.contacts.save({ kind: "customer", name });
  const rename = (id: ContactId, name: string): Contact => {
    const { kind, version } = store.contacts.get(id) as Contact;
    return store.contacts.save({ id, version, kind, name });
  };
  const own = (id: ContactId): Account =>
    store.accounts.forContact(id)[0] as Account;
  const account = (id: AccountId): Account => store.accounts.get(id) as Account;
  const namesOf = (id: ContactId): string[] =>
    store.accounts.forContact(id).map(({ name }) => name);
  const merge = (keep: ContactId, gone: ContactId) =>
    store.contacts.merge({
      keepId: keep,
      mergeId: gone,
      mergeVersion: (store.contacts.get(gone) as Contact).version,
    });
  /** The account as 1.25.1 left it: the card renamed, the account not. */
  const leave = (id: AccountId, name: string): void => {
    const { code } = store.accounts.get(id) as Account;
    db.prepare(
      "UPDATE party_account SET name = ?, search = ? WHERE id = ?"
    ).run(name, searchText(code, name), id);
  };
  return { ...opened, account, card, leave, merge, namesOf, own, rename };
};

type Db = ReturnType<typeof open>["db"];

/** Every row of the module's tables, without what each write moves. */
const rowsOf = (db: Db) =>
  Object.fromEntries(
    Object.values(PARTY_TABLES).map(({ name }) => [
      name,
      db
        .prepare(`SELECT * FROM ${name} ORDER BY 1`)
        .all()
        .map((row) => ({ ...row, updated_at: null, version: null })),
    ])
  );

/** Each row is found by what it says now. */
const expectSearched = (db: Db): void => {
  for (const { name, search } of Object.values(PARTY_TABLES))
    if (search.length > 0)
      for (const row of db.prepare(`SELECT * FROM ${name}`).all())
        expect([name, row["search"]]).toEqual([
          name,
          searchText(...search.map((column) => row[column] as string | null)),
        ]);
};

/** The code a write is refused with. */
const refused = (work: () => unknown): unknown => {
  try {
    work();
  } catch (error) {
    return (error as { code?: unknown }).code;
  }
  return null;
};

describe("a renamed card", () => {
  // Guard: the account kept the card's old name, and every screen that reads it said so.
  test("takes its own accounts along, their search and their journal with them", () => {
    const { account, card, data, namesOf, own, rename, store } = open();
    const ada = card();
    store.accounts.save({ contactId: ada.id, currency: "USD" });
    store.accounts.save({ contactId: ada.id, currency: "EUR", name: "Ada" });
    const { id } = own(ada.id);
    const before = data.journal.lastSeq();
    rename(ada.id, "Bora");
    expect(namesOf(ada.id)).toEqual(["Bora", "Bora USD", "Bora"]);
    expect(account(id)).toMatchObject({ version: 2, code: "C00001" });
    expect(store.accounts.list({ query: "bora" }).total).toBe(3);
    expect(store.accounts.list({ query: "ada" }).total).toBe(0);
    expect(
      data.journal
        .read({ after: before })
        .map(({ changes, op, table }) => [table, op, changes["name"]])
    ).toEqual([
      ["party_contact", "update", ["Ada", "Bora"]],
      ["party_account", "update", ["Ada", "Bora"]],
      ["party_account", "update", ["Ada USD", "Bora USD"]],
      ["party_account", "update", ["Ada", "Bora"]],
    ]);
  });

  test("leaves an account with a name of its own and a shared one, and writes nothing for another field", () => {
    const { card, data, namesOf, own, rename, store } = open();
    const ada = card();
    for (const kind of ["family", "household", "unit"] as const)
      store.accounts.save({ contactId: ada.id, name: "Ada", kind });
    store.accounts.save({ contactId: ada.id, name: "Ada şantiye" });
    store.accounts.save({ contactId: ada.id, name: "ada" });
    rename(ada.id, "Bora");
    expect(namesOf(ada.id)).toEqual([
      "Bora",
      "Ada",
      "Ada",
      "Ada",
      "Ada şantiye",
      "ada",
    ]);
    const { version } = own(ada.id);
    const before = data.journal.lastSeq();
    store.contacts.save({
      id: ada.id,
      version: 2,
      kind: "customer",
      name: "Bora",
      city: "Van",
    });
    expect(own(ada.id).version).toBe(version);
    expect(data.journal.read({ after: before })).toHaveLength(1);
  });

  test("goes back with its accounts in one step", () => {
    const { card, data, namesOf, rename, store } = open();
    const ada = card();
    store.accounts.save({ contactId: ada.id, currency: "USD" });
    // Called as the card will be: it is not the rename's to take back.
    const apart = store.accounts.save({ contactId: ada.id, name: "Bora" });
    const undo = createUndoStack(data, { tables: Object.values(PARTY_TABLES) });
    undo.track("Kart düzenlendi", () => rename(ada.id, "Bora"));
    expect(namesOf(ada.id)).toEqual(["Bora", "Bora USD", "Bora"]);
    undo.undo();
    expect(store.contacts.get(ada.id)?.name).toBe("Ada");
    expect(namesOf(ada.id)).toEqual(["Ada", "Ada USD", "Bora"]);
    expect(store.accounts.get(apart.id)?.version).toBe(1);
  });

  test("a long name has no room for the currency", () => {
    const long = "A".repeat(ACCOUNT_FIELD_LIMITS.name);
    expect(defaultAccountName(long, "USD")).toBe(long);
    expect(defaultAccountName("Ada", "TRY")).toBe("Ada");
    expect(
      followedAccountName({ name: "Ada USD", currency: "USD" }, "Ada", long)
    ).toBe(long);
    expect(
      followedAccountName({ name: "Ada USD", currency: "TRY" }, "Ada", "Bora")
    ).toBeNull();
  });
});

describe("an account's form opened before the card was renamed", () => {
  const formOf = (account: Account): AccountInput => ({
    id: account.id,
    version: account.version,
    contactId: account.contactId,
    name: account.name,
  });

  // Guard: the rename moved the account's version, and the form was refused for it.
  test("saves what the user changed over the new name", () => {
    const { card, own, rename, store } = open();
    const ada = card();
    const form = formOf(own(ada.id));
    rename(ada.id, "Bora");
    rename(ada.id, "Cem");
    expect(
      store.accounts.save({ ...form, creditLimit: k(500) as never })
    ).toMatchObject({ name: "Cem", creditLimit: 500, version: 4 });
  });

  test("keeps the name the user typed, and one that sends none keeps today's", () => {
    const { card, own, rename, store } = open();
    const ada = card();
    const form = formOf(own(ada.id));
    rename(ada.id, "Bora");
    expect(store.accounts.save({ ...form, name: "Şantiye" }).name).toBe(
      "Şantiye"
    );
    const cem = card("Cem");
    const { id, version, contactId } = own(cem.id);
    rename(cem.id, "Deniz");
    expect(
      store.accounts.save({ id, version, contactId, status: "passive" }).name
    ).toBe("Deniz");
  });

  test("is saved after the rename was taken back too", () => {
    const { card, data, own, rename, store } = open();
    const ada = card();
    const undo = createUndoStack(data, { tables: Object.values(PARTY_TABLES) });
    undo.track("Kart düzenlendi", () => rename(ada.id, "Bora"));
    const form = formOf(own(ada.id));
    undo.undo();
    expect(store.accounts.save({ ...form, status: "passive" })).toMatchObject({
      name: "Ada",
      status: "passive",
    });
  });

  test("is still refused when anything else changed meanwhile", () => {
    const { card, own, rename, store } = open();
    const ada = card();
    const form = formOf(own(ada.id));
    store.accounts.save({ ...form, creditLimit: k(500) as never });
    rename(ada.id, "Bora");
    expect(refused(() => store.accounts.save(form))).toBe("VERSION_CONFLICT");
    const named = formOf(own(ada.id));
    store.accounts.save({ ...named, name: "Şantiye" });
    expect(refused(() => store.accounts.save(named))).toBe("VERSION_CONFLICT");
    // A version nobody has read yet.
    expect(refused(() => store.accounts.save({ ...named, version: 99 }))).toBe(
      "VERSION_CONFLICT"
    );
  });
});

describe("a merge and what comes back", () => {
  test("an account that came over goes by the card that stays, and back with its own", () => {
    const { card, merge, namesOf, rename, store } = open();
    const ada = card();
    const bora = card("Bora");
    store.accounts.save({ contactId: bora.id, name: "Bora depo" });
    merge(ada.id, bora.id);
    expect(namesOf(ada.id)).toEqual(["Ada", "Ada", "Bora depo"]);
    // Guard: with the card renamed since, the merge could not be taken back, or not to its name.
    rename(ada.id, "Cem");
    expect(namesOf(ada.id)).toEqual(["Cem", "Cem", "Bora depo"]);
    store.contacts.unmerge({ mergeId: bora.id });
    expect(namesOf(ada.id)).toEqual(["Cem"]);
    expect(namesOf(bora.id)).toEqual(["Bora", "Bora depo"]);
  });

  // Guard: the account that went back was still found by the name of the card that stayed.
  test.each([false, true])(
    "leaves every row as it was, its search too (renamed since: %s)",
    (isRenamed) => {
      const opened = open({ onAccountMerge: () => undefined });
      const { card, db, merge, rename, store } = opened;
      const ada = card();
      const bora = card("Bora");
      for (const { id } of [ada, bora])
        store.accounts.save({ contactId: id, currency: "USD" });
      // One the card that stays has none of: it comes over and is called by it.
      store.accounts.save({ contactId: bora.id, currency: "EUR" });
      store.persons.save({ contactId: bora.id, name: "Can" });
      store.addresses.save({
        contactId: bora.id,
        label: "Depo",
        address: "Liman",
      });
      if (isRenamed) rename(ada.id, "Cem");
      const before = rowsOf(db);
      if (isRenamed) rename(ada.id, "Ada");
      merge(ada.id, bora.id);
      expect(store.accounts.list({ query: "bora" }).total).toBe(0);
      if (isRenamed) rename(ada.id, "Cem");
      store.contacts.unmerge({ mergeId: bora.id });
      expect(rowsOf(db)).toEqual(before);
      expect(store.accounts.list({ query: "bora" }).total).toBe(3);
      expect(store.accounts.list({ query: "ada" }).total).toBe(
        isRenamed ? 0 : 2
      );
    }
  );

  test("a host's row goes back with its search, once its table is told", () => {
    const paper = defineTable({
      name: "host_paper",
      prefix: "host_",
      class: "main",
      columns: { contact_id: { type: "text" }, party_name: { type: "text" } },
      search: ["party_name"],
    });
    const opened: ReturnType<typeof open> = open({
      tables: [paper],
      // An unissued paper of the card that goes is written for the one that stays.
      onContactMerge: (from, to) => {
        const papers = createStore(opened.data, paper);
        for (const { id, version } of papers.list({
          where: "contact_id = ?",
          params: [from],
        }))
          papers.update(id as string, version as number, {
            contact_id: to,
            party_name: "Ada",
          });
      },
    });
    const { card, data, db, merge, store } = opened;
    db.exec(
      `CREATE TABLE host_paper (${COMMON_COLUMNS_SQL}, ${SEARCH_COLUMN_SQL}, contact_id TEXT, party_name TEXT)`
    );
    const [ada, bora] = [card(), card("Bora")];
    const papers = createStore(data, paper);
    const { id } = papers.insert({
      contact_id: bora.id,
      party_name: "Bora",
    }) as { id: string };
    merge(ada.id, bora.id);
    expect(papers.get(id)).toMatchObject({ party_name: "Ada", search: "ada" });
    store.contacts.unmerge({ mergeId: bora.id });
    expect(papers.get(id)).toMatchObject({
      contact_id: bora.id,
      party_name: "Bora",
      search: "bora",
    });
  });

  test("every way a name is written writes the search with it", () => {
    const opened = open({ onAccountMerge: () => undefined });
    const { account, card, data, db, leave, merge, own, rename, store } =
      opened;
    const undo = createUndoStack(data, { tables: Object.values(PARTY_TABLES) });
    const ada = card();
    const bora = card("Bora");
    const usd = store.accounts.save({ contactId: bora.id, currency: "USD" });
    const step = (work: () => unknown): void => {
      work();
      expectSearched(db);
    };
    step(() => undo.track("Ad", () => rename(ada.id, "Cem")));
    step(() => undo.undo());
    step(() => merge(ada.id, bora.id));
    step(() => store.contacts.unmerge({ mergeId: bora.id }));
    step(() => store.accounts.remove(usd.id, account(usd.id).version));
    step(() => rename(bora.id, "Deniz"));
    step(() =>
      store.accounts.restore(
        usd.id,
        (
          db
            .prepare("SELECT version FROM party_account WHERE id = ?")
            .get(usd.id) as { version: number }
        ).version
      )
    );
    expect(account(usd.id).name).toBe("Deniz USD");
    // An account of an earlier version, by the call; the schema's step is below.
    step(() => {
      leave(own(ada.id).id, "Eski");
      store.accounts.alignNames();
    });
  });

  test("two cards of one name part with their own names", () => {
    const { card, merge, namesOf, rename, store } = open();
    const first = card("Selin Kaya");
    const second = card("Selin Kaya");
    merge(first.id, second.id);
    rename(first.id, "Selin Kaya Er");
    expect(namesOf(first.id)).toEqual(["Selin Kaya Er", "Selin Kaya Er"]);
    store.contacts.unmerge({ mergeId: second.id });
    expect(namesOf(first.id)).toEqual(["Selin Kaya Er"]);
    expect(namesOf(second.id)).toEqual(["Selin Kaya"]);
  });

  test("a name the user gave after the merge goes back with its account", () => {
    const { card, merge, namesOf, own, store } = open();
    const first = card("Selin Kaya");
    const second = card("Selin Kaya");
    const { id } = own(second.id);
    merge(first.id, second.id);
    const { version } = store.accounts.get(id) as Account;
    store.accounts.save({ id, version, contactId: first.id, name: "Şube" });
    store.contacts.unmerge({ mergeId: second.id });
    expect(namesOf(second.id)).toEqual(["Şube"]);
  });

  test("accounts that became one part with their own names", () => {
    const { account, card, merge, namesOf, own, rename, store } = open({
      onAccountMerge: () => undefined,
    });
    const ada = card();
    const bora = card("Bora");
    const { id } = own(bora.id);
    merge(ada.id, bora.id);
    rename(ada.id, "Cem");
    expect(namesOf(ada.id)).toEqual(["Cem"]);
    store.contacts.unmerge({ mergeId: bora.id });
    expect(namesOf(ada.id)).toEqual(["Cem"]);
    expect(account(id).name).toBe("Bora");
  });

  test("a card and an account restored are called alike", () => {
    const { card, namesOf, rename, store } = open();
    const ada = card();
    const usd = store.accounts.save({ contactId: ada.id, currency: "USD" });
    const eur = store.accounts.save({ contactId: ada.id, currency: "EUR" });
    store.accounts.remove(usd.id, usd.version);
    store.accounts.remove(eur.id, eur.version);
    // Nothing missed: it comes back as it went.
    expect(store.accounts.restore(eur.id, 2)).toMatchObject({
      name: "Ada EUR",
      version: 3,
    });
    rename(ada.id, "Bora");
    const gone = rename(ada.id, "Cem");
    // Guard: it came back under the name its card had when it went.
    expect(store.accounts.restore(usd.id, 2).name).toBe("Cem USD");
    store.contacts.remove(ada.id, gone.version);
    expect(store.contacts.restore(ada.id, gone.version + 1).name).toBe("Cem");
    expect(namesOf(ada.id).sort()).toEqual(["Cem", "Cem EUR", "Cem USD"]);
  });
});

describe("alignNames", () => {
  test("puts right what an earlier version left, once, and only when asked", () => {
    const { card, data, leave, namesOf, own, store } = open();
    const ada = card("Ada Yeni");
    const usd = store.accounts.save({ contactId: ada.id, currency: "USD" });
    store.accounts.save({ contactId: ada.id, name: "Ada evi", kind: "family" });
    const kept = store.accounts.save({ contactId: ada.id, currency: "EUR" });
    leave(own(ada.id).id, "Ada");
    leave(usd.id, "Ada USD");
    expect(namesOf(ada.id)[0]).toBe("Ada");
    expect(store.accounts.alignNames()).toBe(2);
    expect(namesOf(ada.id)).toEqual([
      "Ada Yeni",
      "Ada Yeni USD",
      "Ada evi",
      "Ada Yeni EUR",
    ]);
    expect(store.accounts.get(kept.id)?.version).toBe(1);
    const before = data.journal.lastSeq();
    expect(store.accounts.alignNames()).toBe(0);
    expect(data.journal.lastSeq()).toBe(before);
  });
});

describe("the twelfth step", () => {
  /** Takes the file back to 1.25.1 (version 11) and opens it with this version. */
  const reopen = (db: ReturnType<typeof open>["db"]) => {
    db.exec("UPDATE party_schema SET version = 11");
    const answer = migratePartySchema(db);
    expectSearched(db);
    return answer;
  };
  /** The card renamed as 1.25.1 did it: the account keeps the old name. */
  const renamedBefore = (
    { data, store }: ReturnType<typeof open>,
    id: ContactId,
    name: string
  ): void => {
    createStore(data, PARTY_TABLES.contact).update(
      id,
      (store.contacts.get(id) as Contact).version,
      { name }
    );
  };

  // Guard: whoever renamed a card before the update went on reading the old name.
  test("calls as their card what the journal proves was called after it, once", () => {
    const w = open();
    const { card, data, db, namesOf, own, store } = w;
    const ada = card();
    store.accounts.save({ contactId: ada.id, currency: "USD" });
    store.accounts.save({ contactId: ada.id, name: "Ada", kind: "family" });
    store.accounts.save({ contactId: ada.id, name: "Ada şantiye" });
    renamedBefore(w, ada.id, "Bora");
    const late = store.accounts.save({ contactId: ada.id, currency: "EUR" });
    renamedBefore(w, ada.id, "Cem");
    // Given by hand once the card had left that name: it is the user's.
    const named = store.accounts.save({ contactId: ada.id, name: "Ada" });
    // What says nothing of the card's name: another field, and an event that carries a name.
    const { kind, version: cardVersion } = store.contacts.get(
      ada.id
    ) as Contact;
    store.contacts.save({
      id: ada.id,
      version: cardVersion,
      kind,
      name: "Cem",
      city: "Van",
    });
    data.journal.event({
      type: "host.told",
      table: "party_contact",
      rowId: ada.id,
      data: { name: "Zeki" },
    });
    const { id, version } = own(ada.id);
    const cards = db.prepare("SELECT * FROM party_contact").all();
    expect(reopen(db)).toEqual({ from: 11, to: 12 });
    expect(namesOf(ada.id)).toEqual([
      "Cem",
      "Cem USD",
      "Ada",
      "Ada şantiye",
      "Cem EUR",
      "Ada",
    ]);
    expect(store.accounts.get(id)?.version).toBe(version + 1);
    expect(store.accounts.get(late.id)?.name).toBe("Cem EUR");
    expect(store.accounts.get(named.id)?.version).toBe(1);
    expect(store.accounts.list({ query: "cem usd" }).total).toBe(1);
    expect(db.prepare("SELECT * FROM party_contact").all()).toEqual(cards);
    expect(data.journal.verify()).toMatchObject({ ok: true });
    const last = data.journal.lastSeq();
    expect(migratePartySchema(db)).toEqual({ from: 12, to: 12 });
    reopen(db);
    expect(data.journal.lastSeq()).toBe(last);
  });

  test("an account the journal never named goes by the card's first name; a card it never named proves nothing", () => {
    const w = open();
    const { card, db, leave, namesOf } = w;
    const forget = (table: string, id: ContactId): void => {
      db.prepare(
        `DELETE FROM data_journal WHERE table_name = ? AND row_id IN (SELECT ?2 UNION SELECT id FROM party_account WHERE contact_id = ?2)`
      ).run(table, id);
    };
    const ada = card();
    renamedBefore(w, ada.id, "Bora");
    forget("party_account", ada.id);
    // Taken over: its first entry is the rename.
    const cem = card("Cem");
    forget("party_contact", cem.id);
    forget("party_account", cem.id);
    renamedBefore(w, cem.id, "Deniz");
    const ece = card("Ece");
    renamedBefore(w, ece.id, "Elif");
    forget("party_contact", ece.id);
    const fatma = card("Fatma");
    leave(w.own(fatma.id).id, "Eski");
    reopen(db);
    expect([ada, cem, ece, fatma].flatMap(({ id }) => namesOf(id))).toEqual([
      "Bora",
      "Deniz",
      "Ece",
      "Eski",
    ]);
  });

  test("leaves a new file without a node", () => {
    const db = openDb();
    expect(partySchemaVersion(db)).toBe(12);
    expect(db.prepare("SELECT * FROM data_node").all()).toEqual([]);
  });
});

describe("what is printed", () => {
  const COMPANY = { name: "Han", address: "", taxOffice: "", taxNumber: "" };

  test("a payment and a statement after the rename say the new name; what was issued stays", () => {
    // The receipt keeps the name it was issued with, as a cash module does.
    const { card, data, db, own, rename, store } = open();
    db.exec("CREATE TABLE host_receipt (id INTEGER PRIMARY KEY, name TEXT)");
    const pay = (id: AccountId): void => {
      store.ledger.post({
        accountId: id,
        date: "2026-11-05",
        kind: "collection",
        side: "credit",
        amount: k(100),
      });
      const name = store.accounts.get(id)?.name as string;
      db.prepare("INSERT INTO host_receipt (name) VALUES (?)").run(name);
    };
    const statementOf = (contact: Contact) =>
      statementDocumentData({
        statement: store.ledger.statement({ accountId: own(contact.id).id }),
        contact,
        account: own(contact.id),
        company: COMPANY,
        printedOn: "2026-11-12",
      }).party.name;
    const ada = card();
    const { id } = own(ada.id);
    pay(id);
    const movements = db.prepare("SELECT * FROM party_movement").all();
    const before = data.journal.lastSeq();
    const bora = rename(ada.id, "Bora");
    // Only the card and its account are written: no movement, no receipt.
    expect(
      data.journal.read({ after: before }).map(({ table }) => table)
    ).toEqual(["party_contact", "party_account"]);
    expect(db.prepare("SELECT * FROM party_movement").all()).toEqual(movements);
    pay(id);
    expect(
      db.prepare("SELECT name FROM host_receipt ORDER BY id").all()
    ).toEqual([{ name: "Ada" }, { name: "Bora" }]);
    // Guard: the statement headed the renamed card with its old name above the new one.
    expect(statementOf(bora)).toBe("Bora");
  });
});
