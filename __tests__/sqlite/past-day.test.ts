import { defineReport, type ReportDefinition } from "@handijitcom/report";
import { runReport } from "@handijitcom/report/sqlite";
import { describe, expect, test } from "vitest";

import { debtorsReport, openItemsOnSql } from "../../lib/index";
import type { AccountId, ContactId, MovementId } from "../../lib/index";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, r } from "../support/db";
import { pastDebtors } from "../support/past-debtors";
import { randomOf } from "../support/random";

// What was owed on a past day is what the books said that day: whatever was written, paid, matched
// or cancelled since is not in it.

const USD = r(40_000_000);

const world = () => {
  const opened = openStore({
    cash: createMemoryCashBridge(),
    onAccountMerge: () => undefined,
  });
  const { store, db } = opened;
  /** Moves the clock to a day's morning: a record is entered on the day it is dated. */
  const go = (day: string): void => {
    opened.setNow(`${day}T07:00:00.000Z`);
  };
  const card = (name: string, currency = "TRY") => {
    const contact = store.contacts.save({ kind: "customer", name, currency });
    const { id } = store.accounts.forContact(contact.id)[0] as {
      id: AccountId;
    };
    return { contact: contact.id, account: id, currency };
  };
  const post = (
    accountId: AccountId,
    date: string,
    side: "debit" | "credit",
    amount: number,
    currency = "TRY"
  ) => {
    const { id } = store.ledger.post({
      accountId,
      date,
      dueDate: date,
      kind: side === "debit" ? "invoice" : "collection",
      side,
      amount: k(amount),
      ...(currency === "TRY" ? {} : { rate: USD, rateDate: date }),
    });
    store.ledger.settle(accountId);
    return id;
  };
  const OPTIONS = { dueBy: "terms", currencies: ["TRY", "USD"] } as const;
  const rowsOf = (definition: ReportDefinition) =>
    runReport(db, defineReport(definition), { limit: 200 }).rows.map(
      ({ values }) => values
    );
  const report = (day: string) => rowsOf(pastDebtors(day, OPTIONS));
  /** The report as programs show it: the stored open items. */
  const reportNow = (day: string) =>
    rowsOf(debtorsReport({ id: "debtors", ...OPTIONS, today: () => day }));
  const openOn = (day: string) =>
    db
      .prepare(`SELECT * FROM ${openItemsOnSql("?")} ORDER BY movement_id`)
      .all(day);
  return { ...opened, go, card, post, report, reportNow, openOn };
};

describe("the debtors of a past day", () => {
  test("owe what they owed then: a later payment and a later debt are not in it", () => {
    const { go, card, post, report, store } = world();
    go("2026-12-01");
    const { account } = card("Ada");
    post(account, "2026-12-01", "debit", 100_000);
    go("2027-01-01");
    post(account, "2027-01-01", "credit", 60_000);
    post(account, "2027-01-01", "debit", 25_000);
    expect(report("2026-12-22")).toMatchObject([
      { balance: 100_000, late_1: 100_000, not_due: 0, unapplied: 0 },
    ]);
    expect(store.ledger.aging({ asOf: "2026-12-22" })).toMatchObject([
      { total: 100_000, notDue: 0 },
    ]);
    expect(
      store.ledger.accountStatement({ accountId: account, to: "2026-12-22" })
        .closing
    ).toBe(100_000);
    expect(report("2027-01-01")).toMatchObject([
      { balance: 65_000, not_due: 25_000 },
    ]);
    expect(report("2026-11-30")).toEqual([]);
  });

  test("a payment cancelled later had paid until then", () => {
    const { go, card, post, report, store, openOn } = world();
    go("2026-12-01");
    const { account } = card("Ada");
    post(account, "2026-12-01", "debit", 100_000);
    go("2026-12-10");
    const wrong = post(account, "2026-12-10", "credit", 100_000);
    go("2026-12-15");
    post(account, "2026-12-15", "credit", 30_000);
    go("2026-12-25");
    store.ledger.reverse(wrong, { date: "2026-12-25" });
    expect(report("2026-12-09")).toMatchObject([{ balance: 100_000 }]);
    // Paid whole, with an advance of 300,00 beside it.
    expect(report("2026-12-22")).toEqual([]);
    expect(openOn("2026-12-22")).toMatchObject([
      { side: "credit", open_amount: 30_000 },
    ]);
    // The advance took the cancelled one's place on the day it was cancelled.
    expect(report("2026-12-25")).toMatchObject([
      { balance: 70_000, unapplied: 0 },
    ]);
  });

  test("the exchange difference of a cancelled match goes on the day of the cancelling", () => {
    const { go, card, store } = world();
    go("2026-12-01");
    const { account } = card("Zed", "USD");
    const move = (date: string, side: "debit" | "credit", rate: number) =>
      store.ledger.post({
        accountId: account,
        date,
        kind: side === "debit" ? "invoice" : "collection",
        side,
        amount: k(10_000),
        rate: r(rate),
        rateDate: date,
      });
    move("2026-12-01", "debit", 40_000_000);
    const paid = move("2026-12-10", "credit", 41_000_000);
    store.ledger.settle(account);
    const on = (asOf: string) => store.ledger.balance(account, { asOf });
    go("2027-01-20");
    const before = on("2026-12-31");
    expect(before.balanceBase).toBe(0);
    store.ledger.reverse(paid.id, { date: "2027-01-20" });
    expect(on("2026-12-31")).toEqual(before);
    expect(on("2027-01-20")).toMatchObject({
      balance: 10_000,
      balanceBase: 400_000,
    });
  });
});

describe("guard: a past day's report is the report of a file that ends there", () => {
  type Books = ReturnType<typeof world>;
  type Event = { day: string; run: (books: Books, made: Made) => void };
  type Made = {
    cards: { contact: ContactId; account: AccountId; currency: string }[];
    movements: Map<number, MovementId>;
  };
  const NAMES = [
    ["Ada", "TRY"],
    ["Bora", "TRY"],
    ["Can", "TRY"],
    ["Zed", "USD"],
  ] as const;
  const dayOf = (n: number): string =>
    new Date(Date.UTC(2026, 9, 1 + n)).toISOString().slice(0, 10);

  /** The same story told to any file: each event on its day. */
  const story = (seed: number): Event[] => {
    const { int, pick, chance } = randomOf(seed);
    const live: number[] = [];
    let day = 0;
    return Array.from({ length: 40 }, (_, n): Event => {
      day += int(3);
      const on = dayOf(day);
      if (live.length > 4 && chance(0.25)) {
        const [gone] = live.splice(int(live.length), 1) as [number];
        return {
          day: on,
          run: ({ store }, { movements }) => {
            store.ledger.reverse(movements.get(gone) as MovementId, {
              date: on,
            });
          },
        };
      }
      live.push(n);
      const whose = int(NAMES.length);
      const side = pick(["debit", "debit", "credit"] as const);
      const amount = (1 + int(9)) * 10_000;
      return {
        day: on,
        run: ({ post }, { cards, movements }) => {
          const { account, currency } = cards[whose] as Made["cards"][0];
          movements.set(n, post(account, on, side, amount, currency));
        },
      };
    });
  };
  const tell = (events: readonly Event[]): { books: Books; made: Made } => {
    const books = world();
    books.go(dayOf(0));
    const made: Made = {
      cards: NAMES.map(([name, currency]) => books.card(name, currency)),
      movements: new Map(),
    };
    for (const { day, run } of events) {
      books.go(day);
      run(books, made);
    }
    return { books, made };
  };
  const byName = ({ report }: Books, day: string) =>
    report(day)
      .map((row): Record<string, unknown> => ({
        ...row,
        account_id: null,
        contact_id: null,
        code: null,
      }))
      .sort((a, b) => String(a["name"]).localeCompare(String(b["name"])));

  test("with part payments, cancelled records and another currency, on every day", () => {
    let cancelled = 0;
    for (let seed = 1; seed <= 3; seed += 1) {
      const events = story(seed);
      const { books } = tell(events);
      const last = events.at(-1)?.day as string;
      for (const day of new Set(events.map((event) => event.day))) {
        const until = tell(events.filter((event) => event.day <= day)).books;
        expect(byName(books, day), `${String(seed)}, ${day}`).toEqual(
          byName(until, day)
        );
      }
      cancelled += Number(
        books.db
          .prepare(
            "SELECT COUNT(*) AS n FROM party_movement WHERE reversed_by IS NOT NULL"
          )
          .get()?.["n"]
      );
      // On the last day the books are the stored open items, row by row, and so is the report.
      expect(books.reportNow(last)).toEqual(books.report(last));
      expect(books.openOn(last)).toEqual(
        books.db
          .prepare(
            `SELECT movement_id, account_id, currency, side, date, due_date, kind, open_amount
               FROM party_open_item ORDER BY movement_id`
          )
          .all()
      );
    }
    expect(cancelled).toBeGreaterThan(10);
  }, 60_000);

  test("with two cards made one since: they owed together what each owed", () => {
    const joined = ({ books, made }: ReturnType<typeof tell>) => {
      const [ada, bora] = made.cards as [Made["cards"][0], Made["cards"][0]];
      books.store.contacts.merge({
        keepId: ada.contact,
        mergeId: bora.contact,
        mergeVersion: books.store.contacts.get(bora.contact)?.version as number,
      });
      return books;
    };
    const owed = (books: Books, day: string) =>
      byName(books, day).map((row) => [row["name"], row["balance"]]);
    for (let seed = 21; seed <= 22; seed += 1) {
      const events = story(seed);
      const books = joined(tell(events));
      for (const day of new Set(events.map((event) => event.day)))
        expect(owed(books, day), `${String(seed)}, ${day}`).toEqual(
          owed(joined(tell(events.filter((e) => e.day <= day))), day)
        );
    }
  }, 60_000);
});

test("reads the accounts asked for alone", () => {
  const { go, card, post, db } = world();
  go("2026-12-01");
  const [ada, bora] = [card("Ada"), card("Bora")];
  for (const { account } of [ada, bora])
    post(account, "2026-12-01", "debit", 100);
  expect(
    db
      .prepare(`SELECT account_id FROM ${openItemsOnSql(":day", "(:account)")}`)
      .all({ day: "2026-12-01", account: bora.account })
  ).toEqual([{ account_id: bora.account }]);
});
