import { describe, expect, test } from "vitest";

import type { AccountId } from "../../lib/index";
import type { PartyStoreOptions } from "../../lib/sqlite";
import { auditPartyMerge, findPartyReferences } from "../../lib/testing";
import { openStore, sourceId } from "../support/db";

// The guard a program runs over its own file: every column that names a card moves in a merge.

const COMMON =
  "id TEXT PRIMARY KEY, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT";

/** A shop's tables: each kind of column a card may be named in, and some that are none. */
const SHOP = `
CREATE TABLE shop_order (
  ${COMMON},
  contact_id TEXT NOT NULL REFERENCES party_contact (id),
  account_id TEXT REFERENCES party_account (id),
  till_id TEXT REFERENCES shop_till (id),
  owner_type TEXT,
  owner_id TEXT,
  payer_type TEXT CHECK (payer_type IN ('party.account', 'party.group')),
  payer_id TEXT,
  item_type TEXT,
  item_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  is_paid INTEGER NOT NULL CHECK (is_paid IN (0, 1)),
  amount INTEGER NOT NULL,
  lines TEXT NOT NULL CHECK (json_valid(lines) AND json_type(lines) = 'array'),
  extra TEXT NOT NULL CHECK (json_valid(extra)),
  "group" TEXT,
  sold_on TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE shop_till (${COMMON}, name TEXT NOT NULL);
CREATE TABLE shop_favourite (${COMMON}, code TEXT NOT NULL UNIQUE, slot TEXT NOT NULL, contact_id TEXT NOT NULL);
CREATE UNIQUE INDEX shop_favourite_idx ON shop_favourite (ifnull(contact_id, ''), slot) WHERE deleted_at IS NULL;
CREATE TABLE shop_total (account_id TEXT PRIMARY KEY, total INTEGER NOT NULL);
CREATE VIEW shop_open AS SELECT id, contact_id FROM shop_order;
CREATE VIRTUAL TABLE shop_fts USING fts5 (contact_id);
`;

const shop = (sql = SHOP, options: PartyStoreOptions = {}) => {
  const opened = openStore(options);
  opened.db.exec(sql);
  return opened;
};

const problemsOf = (
  { data, store }: ReturnType<typeof shop>,
  options: Partial<Parameters<typeof auditPartyMerge>[0]> = {}
) => auditPartyMerge({ data, party: store, ...options }).problems;

/** Moves everything the shop keeps, as its modules would. */
const moving = (): PartyStoreOptions & { bind: (w: { db: Db }) => void } => {
  let db: Db | undefined;
  const run = (sql: string, ...values: string[]) =>
    db?.prepare(sql).run(...values);
  const pairs = (type: string, from: string, to: string) => {
    for (const role of ["owner", "payer"])
      run(
        `UPDATE shop_order SET ${role}_id = ? WHERE ${role}_type = ? AND ${role}_id = ?`,
        to,
        type,
        from
      );
  };
  return {
    bind: (w) => {
      db = w.db;
    },
    onContactMerge: (from, to) => {
      run(
        "DELETE FROM shop_favourite WHERE contact_id = ? AND slot IN (SELECT slot FROM shop_favourite WHERE contact_id = ?)",
        from,
        to
      );
      run(
        "UPDATE shop_favourite SET contact_id = ? WHERE contact_id = ?",
        to,
        from
      );
      run(
        "UPDATE shop_order SET contact_id = ? WHERE contact_id = ?",
        to,
        from
      );
      pairs("party.contact", from, to);
    },
    onAccountMerge: (from, to) => {
      run(
        "UPDATE shop_order SET account_id = ? WHERE account_id = ?",
        to,
        from
      );
      run("DELETE FROM shop_total WHERE account_id = ?", from);
      run("INSERT OR IGNORE INTO shop_total VALUES (?, 0)", to);
      pairs("party.account", from, to);
    },
  };
};
type Db = ReturnType<typeof openStore>["db"];

describe("auditPartyMerge", () => {
  test("names every column a merge leaves behind, and leaves the file as it was", () => {
    const w = shop(SHOP, { onAccountMerge: () => undefined });
    const before = w.db
      .prepare("SELECT count(*) AS n FROM party_contact")
      .get();
    const { checked, problems } = auditPartyMerge({
      data: w.data,
      party: w.store,
    });
    expect(checked).toEqual([
      "shop_favourite.contact_id (party.contact)",
      "shop_order.contact_id (party.contact)",
      "shop_order.account_id (party.account)",
      "shop_order.owner_id (party.contact)",
      "shop_order.owner_id (party.account)",
      "shop_order.payer_id (party.account)",
      "shop_total.account_id (party.account)",
    ]);
    expect(problems).toEqual(
      checked.map((name) => `${name}: still names the card that went.`)
    );
    expect(
      w.db.prepare("SELECT count(*) AS n FROM party_contact").get()
    ).toEqual(before);
    expect(w.db.prepare("SELECT * FROM shop_order").all()).toEqual([]);
    expect(w.data.journal.verify().ok).toBe(true);
    expect(w.db.prepare("PRAGMA ignore_check_constraints").get()).toEqual({
      ignore_check_constraints: 0,
    });
  });

  test("tries a table whose rows SQLite numbers", () => {
    const w = shop(
      "CREATE TABLE shop_log (id INTEGER PRIMARY KEY, contact_id TEXT NOT NULL)"
    );
    expect(problemsOf(w)).toEqual([
      "shop_log.contact_id (party.contact): still names the card that went.",
    ]);
  });

  test("finds nothing once everything moves, twins under a unique index too", () => {
    const hooks = moving();
    const { bind, ...options } = hooks;
    const w = shop(SHOP, options);
    bind(w);
    expect(problemsOf(w)).toEqual([]);
  });

  test("a store that keeps accounts apart keeps what names them", () => {
    const w = shop(
      `CREATE TABLE shop_order (${COMMON}, account_id TEXT NOT NULL)`
    );
    expect(problemsOf(w)).toEqual([]);
  });

  test("a merge that meets a unique index stops, and a row dropped is a loss", () => {
    const sql = `CREATE TABLE shop_favourite (${COMMON}, contact_id TEXT NOT NULL);
      CREATE UNIQUE INDEX shop_favourite_idx ON shop_favourite (contact_id) WHERE deleted_at IS NULL;`;
    let statement =
      "UPDATE shop_favourite SET contact_id = ?2 WHERE contact_id = ?1";
    const w = shop(sql, {
      onContactMerge: (from, to) => {
        w.db.prepare(statement).run(from, to);
      },
    });
    expect(problemsOf(w)).toEqual([
      expect.stringMatching(
        /^shop_favourite\.contact_id \(party\.contact\): the merge stops when both cards have such a row: .*UNIQUE/
      ),
    ]);
    statement =
      "DELETE FROM shop_favourite WHERE contact_id IN (?1) AND ?2 <> ''";
    expect(problemsOf(w)).toEqual([
      "shop_favourite.contact_id (party.contact): the row is lost in the merge.",
    ]);
    statement = "no sql";
    expect(problemsOf(w)).toEqual([
      expect.stringContaining("(party.contact): the merge stops: "),
    ]);
  });

  test("a name that says a person but not which record must be declared", () => {
    const w = shop(
      `CREATE TABLE shop_order (${COMMON}, buyer_id TEXT, customer_id TEXT, supplier_id TEXT)`
    );
    expect(problemsOf(w)).toEqual([
      "shop_order.customer_id: say in `bonds` which record it names, or in `exempt` why it is no card.",
      "shop_order.supplier_id: say in `bonds` which record it names, or in `exempt` why it is no card.",
    ]);
    expect(
      problemsOf(w, {
        bonds: {
          "shop_order.buyer_id": "party.contact",
          "shop_order.customer_id": "party.contact",
          "shop_order.gone_id": "party.contact",
        },
        exempt: {
          "shop_order.supplier_id": "a firm of the engine's own list",
          "shop_basket.owner_id": "a table that was dropped",
        },
      })
    ).toEqual([
      "shop_order.buyer_id (party.contact): still names the card that went.",
      "shop_order.customer_id (party.contact): still names the card that went.",
      "shop_order.gone_id: no such column; take it off the list.",
      "shop_basket.owner_id: no such column; take it off the list.",
    ]);
  });

  test("a program's own card is audited by its type, and may come with its row", () => {
    const w = shop(
      `CREATE TABLE salon_client (${COMMON}, contact_id TEXT NOT NULL UNIQUE REFERENCES party_contact (id));
       CREATE TABLE salon_visit (${COMMON}, client_id TEXT NOT NULL REFERENCES salon_client (id));`,
      {
        onContactMerge: (from) => {
          w.db
            .prepare(
              "UPDATE salon_client SET deleted_at = 'now' WHERE contact_id = ?"
            )
            .run(from);
        },
      }
    );
    let next = 0;
    const newCard = () => {
      const contact = w.store.contacts.save({
        kind: "customer",
        name: "Selin",
      });
      const client = sourceId((next += 1));
      w.db
        .prepare("INSERT INTO salon_client VALUES (?, 1, '', '', NULL, ?)")
        .run(client, contact.id);
      return { "party.contact": contact.id, "salon.client": client };
    };
    expect(problemsOf(w, { newCard })).toEqual([
      "salon_visit.client_id (salon.client): still names the card that went.",
    ]);
  });

  test("a table that refuses the trial row throws, with its reason", () => {
    const w = shop(
      `CREATE TABLE shop_order (${COMMON}, contact_id TEXT NOT NULL);
       CREATE TRIGGER shop_stop BEFORE INSERT ON shop_order BEGIN SELECT RAISE(ABORT, 'closed'); END;`
    );
    expect(() => problemsOf(w)).toThrow("closed");
    expect(w.db.prepare("SELECT * FROM party_contact").all()).toEqual([]);
  });
});

describe("findPartyReferences", () => {
  test("finds an id in a column, in JSON and in a key's text, on live rows only", () => {
    const w = shop(
      `CREATE TABLE shop_seat (${COMMON}, seat_key TEXT, people TEXT);
       CREATE TABLE shop_total (account_id TEXT PRIMARY KEY, total INTEGER);`
    );
    const card = w.store.contacts.save({ kind: "customer", name: "Selin" });
    const account: AccountId = w.store.accounts.ensure(card.id).id;
    const add = (id: string, deletedAt: string | null) =>
      w.db
        .prepare("INSERT INTO shop_seat VALUES (?, 1, '', '', ?, ?, ?)")
        .run(id, deletedAt, `s1|${card.id}`, JSON.stringify([card.id]));
    add(sourceId(1), "2026-12-22T00:00:00.000Z");
    expect(findPartyReferences(w.db, card.id)).toEqual([
      "party_account.contact_id",
      "party_contact.id",
    ]);
    add(sourceId(2), null);
    w.db.prepare("INSERT INTO shop_total VALUES (?, 0)").run(account);
    expect(findPartyReferences(w.db, card.id)).toEqual([
      "party_account.contact_id",
      "party_contact.id",
      "shop_seat.seat_key",
      "shop_seat.people",
    ]);
    expect(findPartyReferences(w.db, account)).toEqual([
      "party_account.id",
      "shop_total.account_id",
    ]);
  });

  test("a merge of two full cards leaves no trace of the one that went in this package", () => {
    const w = openStore({ onAccountMerge: () => undefined });
    const { contacts, accounts, links, notes } = w.store;
    const [keep, gone, child] = ["Selin", "Selin K.", "Ada"].map((name) =>
      contacts.save({ kind: "customer", name, currency: "TRY" })
    ) as [Card, Card, Card];
    links.save({ contactId: gone.id, relatedId: child.id, kind: "parent" });
    notes.add({ contactId: gone.id, text: "Arandı" });
    const from = accounts.ensure(gone.id).id;
    contacts.merge({
      keepId: keep.id,
      mergeId: gone.id,
      mergeVersion: gone.version,
    });
    expect(findPartyReferences(w.db, gone.id)).toEqual([]);
    expect(findPartyReferences(w.db, from)).toEqual([]);
  });
});
type Card = ReturnType<
  ReturnType<typeof openStore>["store"]["contacts"]["save"]
>;
