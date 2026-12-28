import { describe, expect, test } from "vitest";

import type { AccountId, ContactId, LedgerService } from "../../lib/index";
import type { PartyStoreOptions } from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, r, sourceId } from "../support/db";
import { isPartyError } from "../../lib/index";

// A merge of two cards taken back: everything goes back to where it came from, in the package's
// tables and in the host's, and both accounts say what they said before.

/** The refusal of a call: its code, its reason and its sentence. */
const refusal = (
  work: () => unknown
): { code?: string; reason?: unknown; message?: string } => {
  try {
    work();
  } catch (error) {
    if (isPartyError(error))
      return {
        code: error.code,
        reason: error.details?.["reason"],
        message: error.message,
      };
    throw error;
  }
  return {};
};

const WORK = "workorder.work_order";

type Card = { id: ContactId; account: AccountId };

const world = (options: PartyStoreOptions = {}) => {
  /** The host moves its rows as `mergeRecords` does, or with a new version. */
  const move =
    (column: string, isVersioned: boolean) =>
    (from: string, to: string): void => {
      const { data, db } = opened;
      for (const { id, version } of db
        .prepare(`SELECT id, version FROM host_job WHERE ${column} = ?`)
        .all(from) as { id: string; version: number }[]) {
        db.prepare(
          `UPDATE host_job SET ${column} = ?, version = version + ? WHERE id = ?`
        ).run(to, isVersioned ? 1 : 0, id);
        data.journal.append({
          table: "host_job",
          rowId: id,
          op: "update",
          version: isVersioned ? version + 1 : null,
          changes: { [column]: [from, to] },
        });
      }
    };
  let lockedThrough = "";
  const opened: ReturnType<typeof openStore> = openStore(
    {
      cash: createMemoryCashBridge(),
      onContactMerge: (from, to) => move("contact_id", true)(from, to),
      onAccountMerge: (from, to) => move("account_id", false)(from, to),
      ...options,
    },
    {
      // A host's period lock (`createPeriodLockGuard`): no movement is written into a closed day.
      beforeWrite: ({ op, previous, row, table }) => {
        if (table.name !== "party_movement" || op === "link") return;
        for (const day of [row["date"], previous?.["date"]])
          if (typeof day === "string" && day <= lockedThrough)
            throw new Error(`locked: ${day}`);
      },
    }
  );
  const { data, db, store } = opened;
  db.exec(
    "CREATE TABLE host_job (id TEXT PRIMARY KEY, contact_id TEXT, account_id TEXT, version INTEGER NOT NULL DEFAULT 1, updated_at TEXT, deleted_at TEXT)"
  );
  const card = (name = "Selin Kaya", currency = "TRY"): Card => {
    const { id } = store.contacts.save({ kind: "customer", name, currency });
    return {
      id,
      account: store.accounts.forContact(id)[0]?.id as AccountId,
    };
  };
  const job = (id: string, of: Card): void => {
    db.prepare(
      "INSERT INTO host_job (id, contact_id, account_id) VALUES (?, ?, ?)"
    ).run(id, of.id, of.account);
  };
  const jobs = () =>
    db.prepare("SELECT id, contact_id, account_id FROM host_job").all();
  const opening = (of: Card, amount: number, more: object = {}) =>
    store.ledger.setOpeningBalance({
      accountId: of.account,
      date: "2026-11-01",
      amount: k(amount),
      ...more,
    });
  const work = (of: Card, source: number, amount: number, more: object = {}) =>
    store.ledger.setSourceDebt({
      accountId: of.account,
      sourceType: WORK,
      sourceId: sourceId(source),
      date: "2026-11-03",
      amount: k(amount),
      ...more,
    });
  const collect = (of: Card, amount: number, more: object = {}) =>
    store.ledger.collect({
      accountId: of.account,
      date: "2026-11-05",
      amount: k(amount),
      cashAccountId: "kasa",
      method: "Nakit",
      allocate: "oldest",
      ...more,
    });
  const merge = (keep: Card, gone: Card) =>
    store.contacts.merge({
      keepId: keep.id,
      mergeId: gone.id,
      mergeVersion: store.contacts.get(gone.id)?.version as number,
    });
  /** What the two cards show: their accounts, statements, open debts, notes, tags and bonds. */
  const shown = (...cards: Card[]) =>
    cards.map(({ id }) => ({
      accounts: store.accounts.forContact(id).map((account) => ({
        id: account.id,
        balance: store.ledger.balance(account.id).balance,
        rows: store.ledger
          .accountStatement({ accountId: account.id })
          .rows.map(({ credit, date, debit, documentId, kind }) => ({
            credit,
            date,
            debit,
            documentId,
            kind,
          }))
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
        open: store.ledger
          .openDebts({ accountId: account.id })
          .map(({ dueOn, movement }) => [
            movement.sourceId,
            movement.openAmount,
            movement.amountBase,
            dueOn,
          ]),
        members: store.members.list(account.id).map((row) => row.contactId),
      })),
      notes: store.notes.list(id).map((note) => note.text),
      tags: store.contacts.get(id)?.tagIds,
      links: store.links.list(id).length,
    }));
  const expectSound = (): void => {
    expect(store.ledger.rebuildBalances().fixed).toBe(0);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(data.journal.verify().ok).toBe(true);
  };
  return {
    ...opened,
    card,
    collect,
    expectSound,
    job,
    jobs,
    lock: (day: string): void => {
      lockedThrough = day;
    },
    merge,
    opening,
    shown,
    work,
  };
};

describe("contacts.unmerge", () => {
  test("both cards show what they showed before, and the host's rows are back", () => {
    const w = world();
    const { store } = w;
    const keep = w.card();
    const gone = w.card();
    const friend = w.card("Can Kaya");
    const tag = store.tags.save({ name: "Toptan" });
    for (const { id } of [keep, gone])
      store.contacts.save({
        ...(store.contacts.get(id) as object),
        tagIds: [tag.id],
      } as never);
    for (const { id } of [keep, gone])
      store.links.save({
        contactId: id,
        relatedId: friend.id,
        kind: "spouse",
      } as never);
    store.members.save({
      accountId: keep.account,
      contactId: gone.id,
      role: "payer",
    });
    store.notes.add({ contactId: gone.id, text: "Aradı" } as never);
    w.opening(keep, 50_000, { dueOn: "2026-11-20" });
    w.opening(gone, 30_000, { date: "2026-10-01", dueOn: "2026-11-10" });
    w.work(keep, 1, 10_000);
    w.work(gone, 1, 15_000);
    w.work(gone, 2, 20_000);
    w.collect(gone, 40_000);
    w.collect(keep, 5_000);
    w.job("j1", keep);
    w.job("j2", gone);
    const before = w.shown(keep, gone, friend);
    const jobs = w.jobs();

    w.merge(keep, gone);
    expect(w.jobs()).not.toEqual(jobs);
    const answer = store.contacts.unmerge({
      mergeId: gone.id,
      reason: "Yanlış birleştirme",
    });
    expect(answer).toMatchObject({
      contact: { id: gone.id },
      kept: { id: keep.id },
      accounts: [{ fromId: gone.account, toId: keep.account }],
    });
    expect(w.shown(keep, gone, friend)).toEqual(before);
    expect(w.jobs()).toEqual(jobs);
    w.expectSound();
    // Nothing is left of it: the card is merged anew, and taken back anew.
    expect(
      refusal(() => store.contacts.unmerge({ mergeId: gone.id }))
    ).toMatchObject({ code: "WRONG_STATUS", reason: "unmergeNotMerged" });
    w.merge(keep, gone);
    store.contacts.unmerge({ mergeId: gone.id });
    expect(w.shown(keep, gone, friend)).toEqual(before);
    w.expectSound();
  });

  test("a payment the merge matched with the other card's debt is that card's alone again", () => {
    const w = world();
    const keep = w.card();
    const gone = w.card();
    w.work(keep, 1, 10_000);
    w.collect(gone, 10_000);
    w.merge(keep, gone);
    expect(w.store.ledger.openDebts({ accountId: keep.account })).toEqual([]);
    w.store.contacts.unmerge({ mergeId: gone.id });
    expect(w.store.ledger.balance(keep.account).balance).toBe(10_000);
    expect(w.store.ledger.balance(gone.account).balance).toBe(-10_000);
    expect(w.store.ledger.openDebts({ accountId: keep.account })).toHaveLength(
      1
    );
    w.expectSound();
  });

  test("a card names the last one merged into it until that one is back", () => {
    const w = world();
    const [keep, first, second] = [
      w.card("Selin Kaya"),
      w.card("Selin K."),
      w.card("S. Kaya"),
    ];
    const last = () => w.store.contacts.lastMerged(keep.id);
    expect(last()).toBeNull();
    w.merge(keep, first);
    w.merge(keep, second);
    expect(last()).toMatchObject({ id: second.id, name: "S. Kaya" });
    w.store.contacts.unmerge({ mergeId: second.id });
    expect(last()?.id).toBe(first.id);
    w.store.contacts.unmerge({ mergeId: first.id });
    expect(last()).toBeNull();
  });

  test("devirs of opposite sides and a foreign account's rate differences come back", () => {
    const even = world();
    const [a, b] = [even.card(), even.card()];
    even.opening(a, 10_000);
    even.opening(b, 10_000, { side: "credit" });
    const before = even.shown(a, b);
    even.merge(a, b);
    even.store.contacts.unmerge({ mergeId: b.id });
    expect(even.shown(a, b)).toEqual(before);
    even.expectSound();

    const usd = world();
    const [c, d] = [usd.card("Ada", "USD"), usd.card("Ada", "USD")];
    const at = (rate: number) => ({
      rate: r(rate),
      rateDate: "2026-11-01",
    });
    usd.opening(c, 10_000, at(40_000_000));
    usd.opening(d, 30_000, at(44_000_000));
    usd.collect(d, 5_000, at(46_000_000));
    const dollars = usd.shown(c, d);
    usd.merge(c, d);
    usd.store.contacts.unmerge({ mergeId: d.id });
    expect(usd.shown(c, d).map(({ accounts }) => accounts[0]?.balance)).toEqual(
      dollars.map(({ accounts }) => accounts[0]?.balance)
    );
    expect(usd.shown(c, d).map(({ accounts }) => accounts[0]?.open)).toEqual(
      dollars.map(({ accounts }) => accounts[0]?.open)
    );
    usd.expectSound();
  });

  describe("in a closed month", () => {
    /** The movements of the closed month as they were written, whoever they are of. */
    const october = ({ db }: ReturnType<typeof world>) =>
      db
        .prepare(
          `SELECT id, date, due_date, kind, side, amount, amount_base, reference, description,
             reversed_by FROM party_movement WHERE date <= '2026-10-31' ORDER BY id`
        )
        .all();
    const two = (currency = "TRY") => {
      const w = world();
      const [keep, gone] = [w.card("Ada", currency), w.card("Ada", currency)];
      const at = (rate: number) =>
        currency === "TRY" ? {} : { rate: r(rate), rateDate: "2026-10-01" };
      w.opening(keep, 50_000, {
        date: "2026-10-01",
        dueOn: "2026-11-20",
        ...at(40_000_000),
      });
      w.opening(gone, 30_000, { date: "2026-10-02", ...at(44_000_000) });
      w.collect(gone, 45_000, { date: "2026-10-20", ...at(46_000_000) });
      return { ...w, keep, gone };
    };

    test.each(["TRY", "USD"])(
      "two cards with a devir each are merged and taken back (%s)",
      (currency) => {
        for (const locksBetween of [false, true]) {
          const w = two(currency);
          const { gone, keep, store } = w;
          const before = w.shown(keep, gone);
          const written = october(w);
          if (!locksBetween) w.lock("2026-10-31");
          w.merge(keep, gone);
          expect(october(w)).toEqual(written);
          expect(store.ledger.balance(keep.account).balance).toBe(35_000);
          expect(store.ledger.openingBalance(keep.account)).toMatchObject({
            amount: 80_000,
            side: "debit",
            date: "2026-10-01",
          });
          w.expectSound();
          w.lock("2026-10-31");
          store.contacts.unmerge({ mergeId: gone.id });
          expect(october(w)).toEqual(written);
          const open = (cards: ReturnType<typeof w.shown>) =>
            cards.map(({ accounts }) =>
              accounts.map(({ balance, open: debts }) => [balance, debts])
            );
          expect(open(w.shown(keep, gone))).toEqual(open(before));
          w.expectSound();
        }
      }
    );

    /** One record's debt on both cards, as a host sets it for whoever its rows name. */
    const shared = () => {
      const w = world();
      const [keep, gone] = [w.card("Ada"), w.card("Ada")];
      const charge = (debts: readonly (readonly [Card, number])[]) => {
        const owed = new Map<AccountId, ReturnType<typeof k>>();
        for (const [{ account }, amount] of debts)
          owed.set(account, k((owed.get(account) ?? 0) + amount));
        return w.store.ledger.setSourceDebts({
          sourceType: WORK,
          sourceId: sourceId(1),
          date: "2026-10-10",
          debts: owed,
        });
      };
      charge([
        [keep, 10_000],
        [gone, 15_000],
      ]);
      const parts = () =>
        w.store.ledger
          .sourceDebts({ sourceType: WORK, sourceId: sourceId(1) })
          .map(({ dueOn, movement }) => [movement.amount, dueOn]);
      const [, second] = w.store.ledger.sourceDebts({
        sourceType: WORK,
        sourceId: sourceId(1),
      });
      w.store.ledger.setDue({
        movementId: second?.movement.id as never,
        dueOn: "2026-11-15",
      });
      return { ...w, charge, gone, keep, parts };
    };

    test("the parts of one record's debt stay apart, and go back", () => {
      const w = shared();
      const { gone, keep, store } = w;
      w.collect(gone, 4_000, { date: "2026-10-20" });
      const before = w.shown(keep, gone);
      const written = october(w);
      w.lock("2026-10-31");
      w.merge(keep, gone);
      // Set again as it is: nothing is written, though the day is closed.
      expect(
        w
          .charge([
            [keep, 10_000],
            [keep, 15_000],
          ])
          .get(keep.account)
      ).toMatchObject({ change: "none", movement: { amount: 25_000 } });
      expect(w.parts()).toEqual([
        [10_000, null],
        [15_000, "2026-11-15"],
      ]);
      expect(october(w)).toEqual(written);
      store.contacts.unmerge({ mergeId: gone.id });
      expect(w.shown(keep, gone)).toEqual(before);
      expect(october(w)).toEqual(written);
      w.expectSound();
    });

    test("a debt in parts is corrected and cancelled whole, once its month is open", () => {
      const w = shared();
      const { gone, keep, store } = w;
      w.collect(gone, 4_000, { date: "2026-11-05" });
      w.lock("2026-10-31");
      w.merge(keep, gone);
      const correct = () =>
        w.charge([
          [keep, 10_000],
          [keep, 12_000],
        ]);
      expect(correct).toThrow("locked");
      expect(store.ledger.balance(keep.account).balance).toBe(21_000);
      w.lock("");
      expect(correct().get(keep.account)).toMatchObject({
        change: "changed",
        previous: { amount: 25_000, openAmount: 21_000 },
      });
      expect(w.parts()).toEqual([[22_000, "2026-11-15"]]);
      expect(store.ledger.balance(keep.account).balance).toBe(18_000);
      w.expectSound();
      expect(w.charge([]).get(keep.account)?.change).toBe("removed");
      expect(w.parts()).toEqual([]);
      expect(store.ledger.balance(keep.account).balance).toBe(-4_000);
      w.expectSound();
    });

    test("a debt in parts is cancelled whole without a correction", () => {
      const w = shared();
      w.merge(w.keep, w.gone);
      expect(w.charge([]).get(w.keep.account)).toMatchObject({
        change: "removed",
        previous: { amount: 25_000 },
      });
      expect(w.store.ledger.balance(w.keep.account).balance).toBe(0);
      expect(w.store.ledger.openDebts({ accountId: w.keep.account })).toEqual(
        []
      );
      w.expectSound();
    });
  });

  test("without the host's hook only the card and its accounts go back", () => {
    const w = world({ onAccountMerge: undefined as never });
    const [keep, gone] = [w.card(), w.card()];
    w.opening(keep, 50_000);
    w.opening(gone, 30_000);
    const before = w.shown(keep, gone);
    w.merge(keep, gone);
    expect(w.store.contacts.unmerge({ mergeId: gone.id }).accounts).toEqual([]);
    expect(w.shown(keep, gone)).toEqual(before);
    w.expectSound();
  });

  test("is refused, with the reason, once something was written for the card that stayed", () => {
    const later = (
      write: (w: ReturnType<typeof world>, keep: Card) => void
    ) => {
      const w = world();
      const [keep, gone] = [w.card(), w.card()];
      w.opening(gone, 30_000);
      w.job("j1", gone);
      w.merge(keep, gone);
      write(w, keep);
      const before = w.shown(keep);
      const found = refusal(() =>
        w.store.contacts.unmerge({ mergeId: gone.id })
      );
      expect(w.shown(keep)).toEqual(before);
      return found;
    };
    expect(later((w, keep) => w.work(keep, 1, 100))).toMatchObject({
      code: "BLOCKED",
      reason: "unmergeLater",
      message:
        "Birleştirmeden sonra yeni hesap hareketi yazıldı (12.11.2026); hangi karta ait olduğu bilinemez, birleştirme geri alınamaz.",
    });
    expect(
      later((w, keep) =>
        w.store.notes.add({ contactId: keep.id, text: "Geldi" } as never)
      ).message
    ).toContain("yeni not");
    expect(
      later((w, keep) =>
        w.store.addresses.save({
          contactId: keep.id,
          label: "Depo",
          address: "Kadıköy",
        } as never)
      ).message
    ).toContain("yeni kayıt");
    // A row the merge moved is another's by now, or is gone.
    for (const sql of [
      "UPDATE host_job SET contact_id = 'x'",
      "DELETE FROM host_job",
    ])
      expect(later((w) => w.db.exec(sql))).toMatchObject({
        code: "BLOCKED",
        reason: "unmergeChanged",
      });
  });

  test("a movement written and taken back since does not stop it; one that stands does", () => {
    const holder: { ledger?: LedgerService } = {};
    const w = world({
      cash: createMemoryCashBridge({
        ledger: () => holder.ledger as LedgerService,
      }),
    });
    holder.ledger = w.store.ledger;
    const { ledger } = w.store;
    const [keep, gone] = [w.card(), w.card()];
    w.opening(keep, 50_000);
    w.opening(gone, 30_000);
    const before = w.shown(keep, gone);
    w.merge(keep, gone);
    const paid = w.collect(keep, 60_000);
    // The till's own line of it.
    w.data.journal.append({
      table: "host_till",
      rowId: "t1",
      op: "insert",
      version: 1,
      changes: {
        account_id: [null, keep.account],
        party_movement_id: [null, paid.movement.id],
      },
    });
    const wrong = w.work(keep, 1, 4_000);
    expect(
      refusal(() => w.store.contacts.unmerge({ mergeId: gone.id })).reason
    ).toBe("unmergeLater");
    ledger.reverse(paid.movement.id, { throughCash: true });
    expect(
      refusal(() => w.store.contacts.unmerge({ mergeId: gone.id })).reason
    ).toBe("unmergeLater");
    expect(wrong).toBeDefined();
    w.work(keep, 1, 0);
    w.store.contacts.unmerge({ mergeId: gone.id });
    expect(
      w.shown(keep, gone).map(({ accounts }) => accounts[0]?.balance)
    ).toEqual(before.map(({ accounts }) => accounts[0]?.balance));
    w.expectSound();
  });

  test("taking back a movement from before the merge stops it", () => {
    const w = world();
    const [keep, gone] = [w.card(), w.card()];
    const old = w.collect(gone, 1_000);
    w.merge(keep, gone);
    w.store.ledger.reverse(old.movement.id, { throughCash: true });
    expect(
      refusal(() => w.store.contacts.unmerge({ mergeId: gone.id })).reason
    ).toBe("unmergeLater");
  });

  test("changing the kept card's own fields does not stop it; a taken code or place does", () => {
    const w = world();
    const [keep, gone] = [w.card(), w.card()];
    const { store } = w;
    const code = store.contacts.get(gone.id)?.code as string;
    w.merge(keep, gone);
    const kept = store.contacts.get(keep.id);
    store.contacts.save({ ...(kept as object), name: "Selin K." } as never);
    const other = store.contacts.save({
      kind: "customer",
      name: "Yeni",
      code,
    });
    expect(
      refusal(() => store.contacts.unmerge({ mergeId: gone.id })).code
    ).toBe("INVALID");
    store.contacts.save({ ...other, code: "C-9" } as never);
    // Its account still has the code the other card's account came with.
    expect(
      refusal(() => store.contacts.unmerge({ mergeId: gone.id })).reason
    ).toBe("unmergeTaken");
    const account = store.accounts.forContact(other.id)[0];
    store.accounts.save({ ...account, code: "C-9" } as never);
    store.contacts.unmerge({ mergeId: gone.id });
    expect(store.contacts.get(keep.id)?.name).toBe("Selin K.");
    w.expectSound();
  });

  test.each([
    ["has a devir of its own", true],
    ["has none", false],
  ])("two merges into a card that %s go back newest first", (_name, hasOwn) => {
    const w = world();
    const [keep, first, second] = [w.card(), w.card(), w.card()];
    w.opening(first, 10_000, { dueOn: "2026-11-20" });
    w.opening(second, 20_000, { dueOn: "2026-11-25" });
    if (hasOwn) w.opening(keep, 5_000);
    w.work(first, 1, 3_000);
    w.collect(first, 2_000);
    w.collect(keep, 8_000);
    const before = w.shown(keep, first, second);
    w.merge(keep, first);
    w.merge(keep, second);
    expect(
      refusal(() => w.store.contacts.unmerge({ mergeId: first.id })).reason
    ).toBe("unmergeLater");
    w.store.contacts.unmerge({ mergeId: second.id });
    w.store.contacts.unmerge({ mergeId: first.id });
    expect(w.shown(keep, first, second)).toEqual(before);
    w.expectSound();
  });

  test("a merge of an earlier version, which kept no note of itself, stays", () => {
    const w = world();
    const [keep, gone] = [w.card(), w.card()];
    w.merge(keep, gone);
    w.db.exec("DROP TRIGGER IF EXISTS data_journal_no_update");
    w.db
      .prepare(
        "UPDATE data_journal SET changes = '{}' WHERE changes LIKE '%party.contact.merged%'"
      )
      .run();
    expect(
      refusal(() => w.store.contacts.unmerge({ mergeId: gone.id })).reason
    ).toBe("unmergeUnknown");
    expect(w.store.contacts.lastMerged(keep.id)).toBeNull();
  });

  test("a merge longer than a page of the journal goes back whole", () => {
    const w = world();
    const [keep, gone] = [w.card(), w.card()];
    for (let index = 0; index < 1_050; index += 1) w.job(`j${index}`, gone);
    const jobs = w.jobs();
    w.merge(keep, gone);
    w.store.contacts.unmerge({ mergeId: gone.id });
    expect(w.jobs()).toEqual(jobs);
  });
});

describe("the card that stays after a merge", () => {
  test("is not removed while it owes; undone, each card owes its own again", () => {
    const w = world();
    const [keep, gone] = [w.card(), w.card()];
    w.opening(gone, 30_000);
    w.merge(keep, gone);
    expect(
      refusal(() =>
        w.store.contacts.remove(
          keep.id,
          w.store.contacts.get(keep.id)?.version as number
        )
      ).reason
    ).toBe("contactHasMovements");
    expect(w.store.ledger.debtors().rows).toHaveLength(1);
    // Removed as its last entry is taken back, the debt goes with it.
    w.store.contacts.undoInsert(
      keep.id,
      w.store.contacts.get(keep.id)?.version as number
    );
    expect(w.store.ledger.debtors().rows).toEqual([]);
    w.expectSound();
  });
});

test("a card is looked for by its e-mail through an index", () => {
  const { db, store } = openStore();
  const saved = store.contacts.save({
    kind: "customer",
    name: "Ada",
    email: "Ada@Ornek.com",
  });
  expect(
    store.contacts
      .suggestDuplicates({ email: "ada@ornek.com" })
      .map(({ contact }) => contact.id)
  ).toEqual([saved.id]);
  expect(
    db
      .prepare(
        "EXPLAIN QUERY PLAN SELECT id FROM party_contact WHERE lower(email) = ? AND email <> '' AND deleted_at IS NULL"
      )
      .all("x")
      .map((row) => row["detail"])
      .join()
  ).toContain("party_contact_email_idx");
});

describe("what the program writes by itself (contacts.derived)", () => {
  /** A host whose scan opens one task for each job of a card, and moves its tasks at a merge. */
  const scanned = () => {
    const runs: string[][] = [];
    const w: ReturnType<typeof world> = world({
      onContactMerge: (from, to) => {
        for (const table of ["host_job", "host_task"])
          for (const { id } of w.db
            .prepare(`SELECT id FROM ${table} WHERE contact_id = ?`)
            .all(from) as { id: string }[])
            write(table, id, { contact_id: [from, to] });
      },
      onContactUnmerge: (back, kept) => {
        runs.push([back, kept]);
        scan();
      },
    });
    w.db.exec(
      "CREATE TABLE host_task (id TEXT PRIMARY KEY, contact_id TEXT, job_id TEXT, status TEXT, version INTEGER NOT NULL DEFAULT 1, updated_at TEXT, deleted_at TEXT)"
    );
    let count = 0;
    const write = (
      table: string,
      id: string,
      changes: Record<string, [string | null, string | null]>
    ): void => {
      const { version } = w.db
        .prepare(`SELECT version FROM ${table} WHERE id = ?`)
        .get(id) as { version: number };
      const names = Object.keys(changes);
      w.db
        .prepare(
          `UPDATE ${table} SET ${[...names.map((name) => `${name} = ?`), "version = version + 1"].join(", ")} WHERE id = ?`
        )
        .run(...names.map((name) => changes[name]?.[1] ?? null), id);
      w.data.journal.append({
        table,
        rowId: id,
        op: "update",
        version: version + 1,
        changes,
      });
    };
    const scan = (): void => {
      const missing = w.db
        .prepare(
          `SELECT id, contact_id FROM host_job j WHERE NOT EXISTS (SELECT 1 FROM host_task t
             WHERE t.job_id = j.id AND t.contact_id = j.contact_id AND t.deleted_at IS NULL)`
        )
        .all() as { id: string; contact_id: string }[];
      for (const { contact_id, id: job } of missing) {
        const id = `t${String((count += 1))}`;
        w.db
          .prepare(
            "INSERT INTO host_task (id, contact_id, job_id, status) VALUES (?, ?, ?, 'open')"
          )
          .run(id, contact_id, job);
        w.data.journal.append({
          table: "host_task",
          rowId: id,
          op: "insert",
          version: 1,
          changes: {
            contact_id: [null, contact_id],
            job_id: [null, job],
            status: [null, "open"],
          },
        });
      }
    };
    const tasks = () =>
      w.db
        .prepare(
          "SELECT contact_id AS card, job_id AS job, status FROM host_task WHERE deleted_at IS NULL ORDER BY job_id"
        )
        .all();
    const daily = (): void => w.store.contacts.derived(scan);
    const unmerge = (of: Card) => w.store.contacts.unmerge({ mergeId: of.id });
    return { ...w, daily, runs, scan, tasks, unmerge, write };
  };
  const open = (of: Card, job: string) => ({
    card: of.id,
    job,
    status: "open",
  });

  test("does not stop a taking back; each card has its own again", () => {
    const w = scanned();
    const [keep, gone] = [w.card(), w.card()];
    w.job("j1", gone);
    w.daily();
    w.job("j2", gone);
    w.job("j3", keep);
    w.merge(keep, gone);
    w.daily();
    // The next day's scan closes one the merge moved.
    w.store.contacts.derived(() => {
      w.write("host_task", "t1", { status: ["open", "closed"] });
      // One it wrote as it was.
      w.write("host_task", "t1", {});
    });
    expect(w.tasks()).toEqual([
      { ...open(keep, "j1"), status: "closed" },
      open(keep, "j2"),
      open(keep, "j3"),
    ]);
    w.unmerge(gone);
    expect(w.runs).toEqual([[gone.id, keep.id]]);
    expect(w.tasks()).toEqual([
      open(gone, "j1"),
      open(gone, "j2"),
      open(keep, "j3"),
    ]);
    expect(w.data.journal.verify().ok).toBe(true);
  });

  test("stops it once the user touched a row of it, or wrote one that names it", () => {
    for (const touch of [
      (w: ReturnType<typeof scanned>) =>
        w.write("host_task", "t1", { status: ["open", "done"] }),
      (w: ReturnType<typeof scanned>) =>
        w.data.journal.append({
          table: "host_call",
          rowId: "c1",
          op: "insert",
          version: 1,
          changes: { task_id: [null, "t1"] },
        }),
    ]) {
      const w = scanned();
      const [keep, gone] = [w.card(), w.card()];
      w.job("j1", gone);
      w.merge(keep, gone);
      w.daily();
      touch(w);
      expect(refusal(() => w.unmerge(gone))).toMatchObject({
        code: "BLOCKED",
        reason: "unmergeLater",
      });
      expect(w.tasks()).toHaveLength(1);
    }
  });

  test("money it writes stops it, another card's row does not, and a scan that wrote nothing leaves no note", () => {
    const w = scanned();
    const [keep, gone, other] = [w.card(), w.card(), w.card("Can")];
    w.merge(keep, gone);
    const seq = w.data.journal.lastSeq();
    expect(w.store.contacts.derived(() => 7)).toBe(7);
    expect(w.data.journal.lastSeq()).toBe(seq);
    w.job("j9", other);
    w.daily();
    w.unmerge(gone);
    expect(w.tasks()).toEqual([open(other, "j9")]);
    w.merge(keep, gone);
    w.store.contacts.derived(() => w.work(keep, 1, 100));
    expect(refusal(() => w.unmerge(gone)).reason).toBe("unmergeLater");
  });

  test("two merges into one card go back one after the other", () => {
    const w = scanned();
    const [keep, first, second] = [w.card(), w.card(), w.card()];
    w.job("j1", first);
    w.merge(keep, first);
    w.daily();
    w.job("j2", second);
    w.merge(keep, second);
    w.daily();
    w.unmerge(second);
    expect(w.tasks()).toEqual([open(keep, "j1"), open(second, "j2")]);
    w.unmerge(first);
    expect(w.tasks()).toEqual([open(first, "j1"), open(second, "j2")]);
    expect(w.data.journal.verify().ok).toBe(true);
  });
});
