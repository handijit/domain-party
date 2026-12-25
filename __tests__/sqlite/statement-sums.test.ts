import { describe, expect, test } from "vitest";

import { isPartyError, openItemsOnSql, UNDUE_KINDS } from "../../lib/index";
import type { AccountId, ContactId, MovementId } from "../../lib/index";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, sourceId } from "../support/db";
import { randomOf } from "../support/random";

// What a customer's statement closes with on a day is what they owed that day, by every reading of
// the books: the balance, the open items and the aging. Debts corrected on a later day, cards made
// one and cards parted again are where the readings can fall apart.

const WORK = "workorder.work_order";

type Card = { id: ContactId; account: AccountId };

const world = () => {
  const opened = openStore({
    cash: createMemoryCashBridge(),
    onAccountMerge: () => undefined,
  });
  const { db, setNow, store } = opened;
  const { accounts, contacts, ledger } = store;
  const go = (day: string): void => {
    setNow(`${day}T09:00:00.000Z`);
  };
  const card = (name: string): Card => {
    const { id } = contacts.save({ kind: "customer", name });
    return { id, account: accounts.forContact(id)[0]?.id as AccountId };
  };
  const opening = (of: Card, date: string, amount: number, on?: string) =>
    ledger.setOpeningBalance({
      accountId: of.account,
      date,
      amount: k(amount),
      ...(on === undefined ? {} : { reversedOn: on }),
    });
  const debt = (
    of: Card,
    source: number,
    date: string,
    amount: number,
    on?: string
  ) =>
    ledger.setSourceDebt({
      accountId: of.account,
      sourceType: WORK,
      sourceId: sourceId(source),
      date,
      amount: k(amount),
      ...(on === undefined ? {} : { reversedOn: on }),
    });
  const merge = (keep: Card, gone: Card) =>
    contacts.merge({
      keepId: keep.id,
      mergeId: gone.id,
      mergeVersion: contacts.get(gone.id)?.version as number,
    });
  const unmerge = (gone: Card) => contacts.unmerge({ mergeId: gone.id });
  const rows = (of: Card) =>
    ledger
      .accountStatement({ accountId: of.account })
      .rows.map(({ credit, date, debit }) => [date, debit - credit]);
  /** What the account owed at the end of a day, by each reading. */
  const owed = ({ account }: Card, day: string) => {
    const open = db
      .prepare(
        `SELECT kind, CASE side WHEN 'debit' THEN open_amount ELSE -open_amount END AS amount
         FROM ${openItemsOnSql("?")} WHERE account_id = ?`
      )
      .all(day, account) as { kind: string; amount: number }[];
    const sum = (items: typeof open): number =>
      items.reduce((total, { amount }) => total + amount, 0);
    const aged = (side: "credit" | "debit"): number =>
      ledger
        .aging({ asOf: day, side, accountIds: [account] })
        .reduce((total, row) => total + row.total, 0);
    const statement = ledger.accountStatement({ accountId: account, to: day });
    return {
      balance: ledger.balance(account, { asOf: day }).balance as number,
      statement: statement.closing as number,
      rows: statement.rows.reduce(
        (total, row) => total + row.debit - row.credit,
        0
      ),
      continued: ledger.accountStatement({
        accountId: account,
        from: day,
        to: day,
      }).closing as number,
      open: sum(open),
      // What falls due on no day, as an advance, is owed but never late.
      due: sum(open.filter(({ kind }) => !UNDUE_KINDS.includes(kind))),
      aging: aged("debit") - aged("credit"),
    };
  };
  const expectOne = (of: Card, day: string, label = day): number => {
    const { aging, balance, due, ...others } = owed(of, day);
    expect(others, label).toEqual({
      statement: balance,
      rows: balance,
      continued: balance,
      open: balance,
    });
    expect(aging, label).toBe(due);
    return balance;
  };
  return {
    ...opened,
    go,
    card,
    opening,
    debt,
    merge,
    unmerge,
    rows,
    expectOne,
  };
};

describe("debts of one source corrected on the same day", () => {
  const [FIRST, NEXT] = ["2026-12-01", "2026-12-02"] as const;

  /** Two devirs, 100 and 200, made 130 and 150 on the next day. */
  const corrected = () => {
    const w = world();
    w.go(FIRST);
    const [ada, bora] = [w.card("Ada"), w.card("Bora")];
    w.opening(ada, FIRST, 10_000);
    w.opening(bora, FIRST, 20_000);
    w.go(NEXT);
    w.opening(ada, FIRST, 13_000, NEXT);
    w.opening(bora, FIRST, 15_000, NEXT);
    return { w, ada, bora };
  };

  test("two devirs, and the cards made one: one row with what both changed", () => {
    const { w, ada, bora } = corrected();
    w.merge(ada, bora);
    expect(w.expectOne(ada, FIRST)).toBe(30_000);
    expect(w.expectOne(ada, NEXT)).toBe(28_000);
    expect(w.rows(ada)).toEqual([
      [FIRST, 10_000],
      [FIRST, 20_000],
      [NEXT, -2_000],
    ]);
  });

  test("the cards parted again: each shows its own correction", () => {
    const { w, ada, bora } = corrected();
    const before = [w.rows(ada), w.rows(bora)];
    expect(before).toEqual([
      [
        [FIRST, 10_000],
        [NEXT, 3_000],
      ],
      [
        [FIRST, 20_000],
        [NEXT, -5_000],
      ],
    ]);
    w.merge(ada, bora);
    w.unmerge(bora);
    expect([w.rows(ada), w.rows(bora)]).toEqual(before);
    expect(w.expectOne(ada, NEXT)).toBe(13_000);
    expect(w.expectOne(bora, NEXT)).toBe(15_000);
  });

  test("two debts of one source: one row, and none when they even out", () => {
    for (const [second, last] of [
      [15_000, [[NEXT, -2_000]]],
      [17_000, []],
    ] as const) {
      const w = world();
      w.go(FIRST);
      const [ada, bora] = [w.card("Ada"), w.card("Bora")];
      w.debt(ada, 1, FIRST, 10_000);
      w.debt(bora, 1, FIRST, 20_000);
      w.go(NEXT);
      w.debt(ada, 1, FIRST, 13_000, NEXT);
      w.debt(bora, 1, FIRST, second, NEXT);
      w.merge(ada, bora);
      expect(w.rows(ada)).toEqual([[FIRST, 10_000], [FIRST, 20_000], ...last]);
      w.expectOne(ada, FIRST);
      expect(w.expectOne(ada, NEXT)).toBe(13_000 + second);
    }
  });
});

test("a debt that never was took nothing off a payment on any day", () => {
  const w = world();
  w.go("2026-12-01");
  const ada = w.card("Ada");
  const { ledger } = w.store;
  const pay = (amount: number) =>
    ledger.post({
      accountId: ada.account,
      date: "2026-12-01",
      kind: "collection",
      side: "credit",
      amount: k(amount),
    }).id;
  const first = pay(2_000);
  pay(5_000);
  w.debt(ada, 1, "2026-12-01", 2_000);
  expect(ledger.allocations(first)).toHaveLength(1);
  w.go("2026-12-05");
  // The payment taken back on the 5th leaves the debt to the other one; then the debt is deleted.
  ledger.reverse(first, { date: "2026-12-05" });
  w.debt(ada, 1, "2026-12-01", 0);
  expect(w.expectOne(ada, "2026-12-03")).toBe(-7_000);
  expect(w.expectOne(ada, "2026-12-05")).toBe(-5_000);
});

test("guard: whatever is corrected, taken back, made one or parted, every day adds up", () => {
  const done = { merged: 0, parted: 0, reversed: 0, corrected: 0, netted: 0 };
  const dayOf = (at: number): string =>
    new Date(Date.UTC(2026, 9, 1 + at)).toISOString().slice(0, 10);
  for (let seed = 1; seed <= 50; seed += 1) {
    const { chance, int, pick } = randomOf(seed);
    const w = world();
    w.go(dayOf(0));
    const cards = ["Ada", "Bora", "Can"].map((name) => w.card(name));
    const goneTo = new Map<Card, Card>();
    const firsts = new Map<string, string>();
    const posted: { id: MovementId; date: string }[] = [];
    /** What the package refuses by its own rules is not part of the story. */
    const attempt = (work: () => void): boolean => {
      try {
        work();
        return true;
      } catch (error) {
        if (isPartyError(error)) return false;
        throw error;
      }
    };
    const standing = (): Card[] => cards.filter((card) => !goneTo.has(card));
    /** Set on its first day, or changed today. */
    const change = (
      key: string,
      day: string,
      set: (date: string, on?: string) => unknown
    ): void => {
      const first = firsts.get(key);
      if (!attempt(() => set(first ?? day, first === undefined ? first : day)))
        return;
      if (first === undefined) firsts.set(key, day);
      else done.corrected += 1;
    };
    let at = 0;
    for (let step = 0; step < 30; step += 1) {
      at += int(2);
      const day = dayOf(at);
      w.go(day);
      const card = pick(standing());
      const amount = int(9) * 1_000;
      const what = int(12);
      if (what < 3)
        change(`${card.id} opening`, day, (date, on) =>
          w.opening(card, date, amount, on)
        );
      else if (what < 6) {
        const source = 1 + int(2);
        change(`${card.id} ${String(source)}`, day, (date, on) =>
          w.debt(card, source, date, amount, on)
        );
      } else if (what === 6) {
        const { id } = w.store.ledger.post({
          accountId: card.account,
          date: day,
          kind: "collection",
          side: "credit",
          amount: k(amount + 1_000),
        });
        posted.push({ id, date: day });
        if (chance(0.7)) w.store.ledger.settle(card.account);
      } else if (what === 7 && posted.length > 0) {
        const { id } = pick(posted);
        if (
          attempt(() => {
            w.store.ledger.reverse(id, { date: day });
          })
        )
          done.reversed += 1;
      } else if (what === 8 && standing().length > 1) {
        const gone = pick(standing().filter((other) => other !== card));
        w.merge(card, gone);
        goneTo.set(gone, card);
        done.merged += 1;
      } else if (what > 8 && goneTo.size > 0) {
        const gone = pick([...goneTo.keys()]);
        if (attempt(() => w.unmerge(gone))) {
          goneTo.delete(gone);
          done.parted += 1;
        }
      }
    }
    for (const card of standing()) {
      for (let day = 0; day <= at; day += 1)
        w.expectOne(card, dayOf(day), `${String(seed)}, ${dayOf(day)}`);
    }
    done.netted += Number(
      w.db
        .prepare(
          `SELECT COUNT(*) AS n FROM (SELECT 1 FROM party_movement WHERE reversal_of IS NULL AND source_type IS NOT NULL
           GROUP BY account_id, date, source_type, source_id HAVING COUNT(*) > 1)`
        )
        .get()?.["n"]
    );
    expect(w.store.ledger.rebuildBalances().fixed).toBe(0);
  }
  // The story went through all of it.
  for (const [what, times] of Object.entries(done))
    expect(times, what).toBeGreaterThan(20);
}, 60_000);
