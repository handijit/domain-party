import { describe, expect, test } from "vitest";

import type { AccountId, MovementId, PartyLedgerEvent } from "../../lib/index";
import { isPartyError } from "../../lib/index";
import type { PartyStore } from "../../lib/sqlite";
import { createMemoryCashBridge } from "../../lib/testing";
import { k, openStore, r, sourceId } from "../support/db";

// The customer account (cari, E19, ORTAK §17): a work order's debt as soon as a line is
// added, set again as lines change; devir; payments to the oldest debt; vade and overdue.

const WO1 = sourceId(1);
const WO2 = sourceId(2);
const WO3 = sourceId(3);

const setup = () => {
  const events: PartyLedgerEvent[] = [];
  const cash = createMemoryCashBridge();
  const opened = openStore({ cash, onEvent: (event) => events.push(event) });
  const { store } = opened;
  const ece = store.contacts.save({ kind: "customer", name: "Ece Yılmaz" });
  const account = (store.accounts.forContact(ece.id)[0] as { id: AccountId })
    .id;
  return { ...opened, ece, account, events };
};

const debt = (
  store: PartyStore,
  accountId: AccountId,
  source: string,
  amount: number,
  patch: Record<string, unknown> = {}
) =>
  store.ledger.setSourceDebt({
    accountId,
    sourceType: "workorder.work_order",
    sourceId: source,
    amount: k(amount),
    date: "2026-11-02",
    reference: "İE-000001",
    ...patch,
  });

const collect = (
  store: PartyStore,
  accountId: AccountId,
  amount: number,
  date = "2026-11-03"
) =>
  store.ledger.collect({
    accountId,
    date,
    amount: k(amount),
    cashAccountId: "kasa",
    method: "Nakit",
    allocate: "oldest",
  });

const refusal = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    if (isPartyError(error))
      return {
        code: error.code,
        reason: error.details.reason,
        fields: error.fields.map((f) => f.field),
      };
    throw error;
  }
  throw new Error("expected a refusal");
};

const open = (store: PartyStore, accountId: AccountId, source: string) =>
  store.ledger.findSourceDebt({
    accountId,
    sourceType: "workorder.work_order",
    sourceId: source,
  })?.openAmount;

describe("S35: Güncel borç and collection", () => {
  test("devir, lines, a rejected line, an invoice, a payment, veresiye and overdue", () => {
    const { store, account, events, ece } = setup();
    const opening = store.ledger.setOpeningBalance({
      accountId: account,
      date: "2026-11-01",
      amount: k(50_000),
    });
    expect(opening.change).toBe("created");
    expect(opening.movement).toMatchObject({
      kind: "opening",
      origin: "opening",
      sourceType: "party.account",
      sourceId: account,
    });
    expect(store.ledger.accountSummary(account).balance).toBe(50_000);

    // The two lines count as soon as they are added, the vehicle still in the workshop.
    expect(debt(store, account, WO1, 120_000).change).toBe("created");
    expect(store.ledger.accountSummary(account).balance).toBe(170_000);

    // One line rejected (300,00): the debt is set again, never added a second time.
    const lowered = debt(store, account, WO1, 90_000);
    expect(lowered.change).toBe("changed");
    expect(lowered.previous?.amount).toBe(120_000);
    expect(store.ledger.accountSummary(account).balance).toBe(140_000);

    // The invoice writes nothing; the engine setting the same debt again changes nothing.
    const again = debt(store, account, WO1, 90_000);
    expect(again).toMatchObject({ change: "none", allocations: [] });
    expect(again.movement?.id).toBe(lowered.movement?.id);
    expect(store.ledger.accountSummary(account).balance).toBe(140_000);

    // 400,00 cash goes to the oldest debt, the devir.
    const paid = collect(store, account, 40_000);
    expect(paid.allocations).toHaveLength(1);
    expect(paid.allocations[0]).toMatchObject({
      debitId: opening.movement?.id,
      amount: 40_000,
    });
    expect(open(store, account, WO1)).toBe(90_000); // "Bu işin 900,00 TL'si ödenmedi"

    // Veresiye at delivery (3 Nov), payment day +10.
    const wo = store.ledger.findSourceDebt({
      accountId: account,
      sourceType: "workorder.work_order",
      sourceId: WO1,
    });
    const due = store.ledger.setDue({
      movementId: wo?.id as MovementId,
      dueOn: "2026-11-13",
    });
    expect(due).toMatchObject({ dueOn: "2026-11-13", dueVersion: 1 });

    // Eleven days after delivery: one day overdue.
    expect(
      store.ledger.accountSummary(account, { today: "2026-11-14" })
    ).toEqual({
      accountId: account,
      currency: "TRY",
      balance: 100_000,
      openItems: 2,
      openAmount: 100_000,
      oldestOpenDate: "2026-11-01",
      dueDate: "2026-11-13",
      overdueDays: 1,
      overdueAmount: 90_000,
    });
    expect(store.ledger.debtors({ today: "2026-11-14" })).toEqual({
      total: 1,
      rows: [
        {
          accountId: account,
          contactId: ece.id,
          name: "Ece Yılmaz",
          code: expect.any(String) as string,
          currency: "TRY",
          balance: 100_000,
          oldestOpenDate: "2026-11-01",
          dueDate: "2026-11-13",
          overdueDays: 1,
          overdueAmount: 90_000,
        },
      ],
    });

    // Hesap: Devir, the work order once (its current amount), the collection.
    const statement = store.ledger.accountStatement({ accountId: account });
    expect(
      statement.rows.map((row) => [
        row.documentType,
        row.documentLabel,
        row.debit,
        row.credit,
        row.runningBalance,
      ])
    ).toEqual([
      ["party.account", "Devir", 50_000, 0, 50_000],
      ["workorder.work_order", "İE-000001", 90_000, 0, 140_000],
      ["treasury.movement", "Tahsilat", 0, 40_000, 100_000],
    ]);
    expect(statement.rows[1]?.documentId).toBe(WO1);
    expect(statement).toMatchObject({
      opening: 0,
      debitTotal: 140_000,
      creditTotal: 40_000,
      closing: 100_000,
      currency: "TRY",
      from: null,
      to: null,
    });

    expect(events.map((event) => event.type)).toEqual([
      "party.debt.created",
      "party.debt.created",
      "party.debt.changed",
      "party.account.settled",
      "party.due.set",
    ]);
  });
});

describe("C4 guards", () => {
  test("the same source posted twice never double counts; two payers each have their own", () => {
    const { store, account } = setup();
    debt(store, account, WO1, 10_000);
    debt(store, account, WO1, 10_000);
    expect(store.ledger.accountSummary(account).balance).toBe(10_000);
    const insurer = store.contacts.save({
      kind: "customer",
      name: "Sigorta A.Ş.",
    });
    const other = (
      store.accounts.forContact(insurer.id)[0] as { id: AccountId }
    ).id;
    expect(debt(store, other, WO1, 30_000).change).toBe("created");
    expect(store.ledger.accountSummary(account).balance).toBe(10_000);
    expect(store.ledger.accountSummary(other).balance).toBe(30_000);
  });

  test("lowering a debt frees the payment to the next oldest debt, then to a later one", () => {
    const { store, account, events } = setup();
    debt(store, account, WO1, 100_000, { date: "2026-11-01" });
    debt(store, account, WO2, 50_000, { reference: "İE-000002" });
    collect(store, account, 120_000);
    expect(open(store, account, WO1)).toBe(0);
    expect(open(store, account, WO2)).toBe(30_000);

    const lowered = debt(store, account, WO1, 60_000, { date: "2026-11-01" });
    expect(lowered.movement?.openAmount).toBe(0);
    expect(open(store, account, WO2)).toBe(0);
    expect(lowered.allocations.map((a) => a.amount)).toEqual([60_000, 30_000]);
    const summary = store.ledger.accountSummary(account);
    expect(summary).toMatchObject({
      balance: -10_000,
      openItems: 0,
      oldestOpenDate: null,
    });

    // The 100,00 left over (an overpayment) closes the debt posted after it.
    const later = debt(store, account, WO3, 25_000, { date: "2026-11-05" });
    expect(later.allocations).toHaveLength(1);
    expect(later.movement?.openAmount).toBe(15_000);
    expect(
      events.filter((e) => e.type === "party.account.settled")
    ).toHaveLength(3);
  });

  test("a payment closes the oldest first; a debt set again keeps its age", () => {
    const { store, account } = setup();
    debt(store, account, WO1, 20_000);
    debt(store, account, WO2, 20_000);
    // WO1 changes after WO2 was posted on the same day: it is still the older one.
    debt(store, account, WO1, 30_000);
    collect(store, account, 25_000);
    expect(open(store, account, WO1)).toBe(5_000);
    expect(open(store, account, WO2)).toBe(20_000);
    expect(
      store.ledger
        .openDebts({ accountId: account })
        .map((d) => d.movement.sourceId)
    ).toEqual([WO1, WO2]);
  });

  test("devir counts, an opening credit is an advance, and it can be set again or removed", () => {
    const { store, account } = setup();
    const credit = store.ledger.setOpeningBalance({
      accountId: account,
      date: "2026-11-01",
      amount: k(5_000),
      side: "credit",
      description: " Önceki avans ",
    });
    expect(credit.movement).toMatchObject({
      side: "credit",
      description: "Önceki avans",
    });
    expect(debt(store, account, WO1, 8_000).allocations[0]?.amount).toBe(5_000);
    expect(store.ledger.accountSummary(account).balance).toBe(3_000);
    // The other side replaces it (a correction of the devir).
    const debit = store.ledger.setOpeningBalance({
      accountId: account,
      date: "2026-11-01",
      amount: k(2_000),
      dueOn: "2026-11-20",
    });
    expect(debit).toMatchObject({ change: "changed" });
    expect(store.ledger.accountSummary(account)).toMatchObject({
      balance: 10_000,
      dueDate: "2026-11-20",
      overdueDays: 0,
    });
    const removed = store.ledger.setOpeningBalance({
      accountId: account,
      date: "2026-11-01",
      amount: k(0),
    });
    expect(removed).toMatchObject({ change: "removed", movement: null });
    expect(store.ledger.accountSummary(account)).toMatchObject({
      balance: 8_000,
      dueDate: null,
    });
    expect(() =>
      store.ledger.setOpeningBalance({
        accountId: account,
        date: "2026-11-01",
        amount: k(1),
        side: "credit",
        dueOn: "2026-11-02",
      })
    ).toThrow(TypeError);
  });

  test("overdue is judged on the day: not on the payment day, one day after, never without one", () => {
    const { store, account } = setup();
    debt(store, account, WO1, 10_000, { date: "2026-01-01" });
    const second = debt(store, account, WO2, 10_000, { dueOn: "2026-11-13" });
    const at = (today: string) =>
      store.ledger.accountSummary(account, { today }).overdueDays;
    expect(at("2026-11-12")).toBe(0);
    expect(at("2026-11-13")).toBe(0);
    expect(at("2026-11-14")).toBe(1);
    expect(at("2026-12-13")).toBe(30);
    const debts = store.ledger.openDebts({
      accountId: account,
      today: "2026-11-15",
    });
    expect(debts.map((d) => [d.dueOn, d.overdue, d.overdueDays])).toEqual([
      [null, false, 0],
      ["2026-11-13", true, 2],
    ]);
    expect(second.movement?.id).toBe(debts[1]?.movement.id);
  });
});

describe("a source's debt", () => {
  test("removal at 0 or by cancelling frees its payment; nothing to remove changes nothing", () => {
    const { store, account, events } = setup();
    debt(store, account, WO1, 10_000, { dueOn: "2026-11-20" });
    debt(store, account, WO2, 10_000);
    collect(store, account, 10_000);
    const removed = store.ledger.removeSourceDebt({
      accountId: account,
      sourceType: "workorder.work_order",
      sourceId: WO1,
    });
    expect(removed).toMatchObject({ change: "removed", movement: null });
    expect(removed.previous?.amount).toBe(10_000);
    expect(open(store, account, WO2)).toBe(0);
    expect(open(store, account, WO1)).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ type: "party.debt.removed" });
    expect(
      store.ledger.removeSourceDebt({
        accountId: account,
        sourceType: "workorder.work_order",
        sourceId: WO1,
      })
    ).toEqual({
      change: "none",
      movement: null,
      previous: null,
      allocations: [],
    });
    // Its row stays out of the statement, the reversal too.
    expect(
      store.ledger.accountStatement({ accountId: account }).rows
    ).toHaveLength(2);
    // The same source can owe again later.
    expect(debt(store, account, WO1, 5_000).change).toBe("created");
  });

  test("the payment day follows the debt when set again, and the input can set or clear it", () => {
    const { store, account, events } = setup();
    debt(store, account, WO1, 10_000, { dueOn: "2026-11-20" });
    const changed = debt(store, account, WO1, 12_000, {
      description: " İki kalem ",
    });
    expect(changed.movement?.description).toBe("İki kalem");
    expect(store.ledger.openDebts({ accountId: account })[0]?.dueOn).toBe(
      "2026-11-20"
    );
    // Same values, another day: only the payment day changes.
    const moved = debt(store, account, WO1, 12_000, {
      description: "İki kalem",
      dueOn: "2026-11-25",
    });
    expect(moved.change).toBe("none");
    expect(store.ledger.openDebts({ accountId: account })[0]).toMatchObject({
      dueOn: "2026-11-25",
      dueVersion: 3,
    });
    debt(store, account, WO1, 12_000, {
      description: "İki kalem",
      dueOn: null,
    });
    expect(store.ledger.openDebts({ accountId: account })[0]?.dueOn).toBeNull();
    expect(events.map((e) => e.type)).toEqual([
      "party.due.set",
      "party.debt.created",
      "party.debt.changed",
      "party.due.set",
      "party.due.cleared",
    ]);
  });

  test("a kind and a foreign account's rate are taken as post takes them", () => {
    const { store, ece } = setup();
    const usd = store.accounts.save({ contactId: ece.id, currency: "USD" });
    const result = store.ledger.setSourceDebt({
      accountId: usd.id,
      sourceType: "workorder.work_order",
      sourceId: WO1,
      amount: k(10_000),
      date: "2026-11-02",
      kind: "invoice",
      rate: r(35_000_000),
      rateDate: "2026-11-02",
    });
    expect(result.movement).toMatchObject({
      kind: "invoice",
      currency: "USD",
      amountBase: 350_000,
      reference: "",
    });
    expect(
      store.ledger.accountStatement({ accountId: usd.id }).rows[0]
        ?.documentLabel
    ).toBe("Fatura");
  });

  test("refusals", () => {
    const { store, account } = setup();
    expect(refusal(() => debt(store, account, WO1, -1))).toEqual({
      code: "INVALID",
      reason: "invalid",
      fields: ["amount"],
    });
    expect(
      refusal(() =>
        debt(store, account, WO1, 1, { date: "2026-02-30", amount: 1.5 })
      )
    ).toMatchObject({ fields: ["date", "amount"] });
    expect(
      refusal(() => debt(store, account, WO1, 1, { dueOn: "2026-11-01" }))
        .fields
    ).toEqual(["dueOn"]);
    expect(
      refusal(() => debt(store, account, WO1, 1, { dueOn: "13.11.2026" }))
        .fields
    ).toEqual(["dueOn"]);
    expect(
      refusal(() =>
        debt(store, "0193a3c4-7e21-7a3b-9c4d-999999999999" as AccountId, WO1, 1)
      )
    ).toMatchObject({
      code: "NOT_FOUND",
    });
    expect(() => debt(store, account, "not-an-id", 1)).toThrow(TypeError);
    expect(() =>
      store.ledger.setSourceDebt({
        accountId: account,
        sourceType: "Work Order",
        sourceId: WO1,
        amount: k(1),
        date: "2026-11-02",
      })
    ).toThrow(TypeError);
    // A source already written as a credit on the account is not taken over as a debt.
    store.ledger.post({
      accountId: account,
      date: "2026-11-02",
      kind: "return",
      side: "credit",
      amount: k(100),
      sourceType: "workorder.work_order",
      sourceId: WO2,
    });
    expect(refusal(() => debt(store, account, WO2, 100))).toMatchObject({
      code: "CONFLICT",
      reason: "sourceDebtConflict",
    });
  });
});

describe("the payment day", () => {
  test("set, set again under the lock, cleared; only on an open debt", () => {
    const { store, account, events } = setup();
    const id = debt(store, account, WO1, 10_000).movement?.id as MovementId;
    expect(
      store.ledger.setDue({ movementId: id, dueOn: "2026-11-02" }).dueOn
    ).toBe("2026-11-02");
    // The same day again writes nothing.
    store.ledger.setDue({ movementId: id, dueOn: "2026-11-02" });
    expect(events.filter((e) => e.type === "party.due.set")).toHaveLength(1);
    expect(() =>
      store.ledger.setDue({ movementId: id, dueOn: "2026-11-02", version: 7 })
    ).toThrow(expect.objectContaining({ code: "VERSION_CONFLICT" }));
    expect(
      store.ledger.setDue({ movementId: id, dueOn: "2026-11-05", version: 1 })
    ).toMatchObject({
      dueOn: "2026-11-05",
      dueVersion: 2,
      overdue: true,
      overdueDays: 7,
    });
    expect(store.ledger.setDue({ movementId: id, dueOn: null })).toMatchObject({
      dueOn: null,
      dueVersion: null,
      overdueDays: 0,
    });
    // Clearing what is not set changes nothing.
    store.ledger.setDue({ movementId: id, dueOn: null });
    expect(events.filter((e) => e.type === "party.due.cleared")).toHaveLength(
      1
    );
    expect(
      refusal(() =>
        store.ledger.setDue({ movementId: id, dueOn: "2026-10-01" })
      ).fields
    ).toEqual(["dueOn"]);
    const paid = collect(store, account, 10_000).movement;
    for (const movementId of [id, paid.id])
      expect(
        refusal(() => store.ledger.setDue({ movementId, dueOn: "2026-11-20" }))
      ).toMatchObject({ code: "WRONG_STATUS", reason: "dueNotOpen" });
    const reversed = debt(store, account, WO2, 5_000).movement as {
      id: MovementId;
    };
    debt(store, account, WO2, 6_000);
    expect(
      refusal(() =>
        store.ledger.setDue({ movementId: reversed.id, dueOn: "2026-11-20" })
      )
    ).toMatchObject({ reason: "dueNotOpen" });
    const reversal = store.ledger.reverse(
      debt(store, account, WO3, 1_000).movement?.id as MovementId
    );
    expect(
      refusal(() =>
        store.ledger.setDue({ movementId: reversal.id, dueOn: "2026-11-20" })
      )
    ).toMatchObject({ reason: "dueNotOpen" });
    expect(
      refusal(() =>
        store.ledger.setDue({
          movementId: "0193a3c4-7e21-7a3b-9c4d-999999999999" as MovementId,
          dueOn: null,
        })
      )
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(
      refusal(() =>
        store.ledger.openDebts({ accountId: account, today: "dün" })
      ).fields
    ).toEqual(["today"]);
  });
});

describe("settling, the summary and the journal", () => {
  test("settle matches credits posted without matching; an empty account reads empty", () => {
    const { store, account, data } = setup();
    expect(store.ledger.accountSummary(account)).toEqual({
      accountId: account,
      currency: "TRY",
      balance: 0,
      openItems: 0,
      openAmount: 0,
      oldestOpenDate: null,
      dueDate: null,
      overdueDays: 0,
      overdueAmount: 0,
    });
    store.ledger.post({
      accountId: account,
      date: "2026-11-01",
      kind: "collection",
      side: "credit",
      amount: k(3_000),
    });
    store.ledger.post({
      accountId: account,
      date: "2026-11-02",
      kind: "invoice",
      side: "debit",
      amount: k(5_000),
    });
    expect(store.ledger.settle(account).map((a) => a.amount)).toEqual([3_000]);
    expect(store.ledger.settle(account)).toEqual([]);
    expect(
      refusal(() =>
        store.ledger.settle("0193a3c4-7e21-7a3b-9c4d-999999999999" as AccountId)
      )
    ).toMatchObject({ code: "NOT_FOUND" });
    const audit = data.journal
      .read({ table: "party_account" })
      .filter((entry) => entry.op === "event");
    expect(audit).toHaveLength(1);
  });

  test("each change is an audit event in data's journal", () => {
    const { store, account, data } = setup();
    debt(store, account, WO1, 1_000);
    debt(store, account, WO1, 2_000);
    debt(store, account, WO1, 0);
    const types = data.journal
      .read({ table: "party_movement" })
      .filter((entry) => entry.op === "event")
      .map((entry) => entry.changes.event);
    expect(types).toEqual([
      "party.debt.created",
      "party.debt.changed",
      "party.debt.removed",
    ]);
  });
});

describe("debtors and the statement", () => {
  test("a phone finds its debtor, account and contact, beside a name too", () => {
    const { store } = openStore();
    const add = (name: string, phone: string) => {
      const contact = store.contacts.save({ kind: "customer", name, phone }).id;
      const account = store.accounts.ensure(contact).id;
      store.ledger.post({
        accountId: account,
        kind: "invoice",
        side: "debit",
        amount: 100,
        date: "2026-11-01",
      } as never);
      return { account, contact };
    };
    const ali = add("Ali Kaya", "0532 555 12 34");
    add("Ali Demir", "0533 444 56 78");
    for (const search of [
      "0532 555 12 34",
      "1234",
      "Ali 0532 555 12 34",
      "ali 0532",
    ]) {
      expect(
        store.ledger.debtors({ search }).rows.map((row) => row.accountId)
      ).toEqual([ali.account]);
      expect(
        store.accounts.list({ query: search }).rows.map((row) => row.id)
      ).toEqual([ali.account]);
      expect(
        store.contacts.list({ query: search }).rows.map((row) => row.id)
      ).toEqual([ali.contact]);
    }
    expect(store.ledger.debtors({ search: "Demir 1234" }).total).toBe(0);
  });

  const many = () => {
    const opened = setup();
    const { store, account } = opened;
    const add = (
      name: string,
      amount: number,
      date: string,
      dueOn?: string
    ) => {
      const contact = store.contacts.save({ kind: "customer", name });
      const id = (store.accounts.forContact(contact.id)[0] as { id: AccountId })
        .id;
      if (amount !== 0)
        debt(store, id, WO1, amount, {
          date,
          ...(dueOn === undefined ? {} : { dueOn }),
        });
      return id;
    };
    debt(store, account, WO1, 5_000, { date: "2026-10-01" }); // Ece Yılmaz
    const ali = add("Ali Çelik", 9_000, "2026-11-01", "2026-11-05");
    const zeynep = add("Zeynep Şahin", 1_000, "2026-09-01", "2026-11-10");
    add("Boş Hesap", 0, "2026-11-01");
    const paid = add("Ödemiş Ltd.", 2_000, "2026-11-01");
    collect(store, paid, 2_000);
    return { ...opened, ali, zeynep };
  };

  test("only accounts that owe; sorted, searched, filtered and paged", () => {
    const { store, account, ali, zeynep } = many();
    const ids = (query: Parameters<PartyStore["ledger"]["debtors"]>[0]) =>
      store.ledger.debtors(query).rows.map((row) => row.accountId);
    expect(ids({})).toEqual([ali, account, zeynep]);
    expect(ids({ sort: "balance", direction: "asc" })).toEqual([
      zeynep,
      account,
      ali,
    ]);
    expect(ids({ sort: "name" })).toEqual([ali, account, zeynep]);
    expect(ids({ sort: "name", direction: "desc" })).toEqual([
      zeynep,
      account,
      ali,
    ]);
    expect(ids({ sort: "oldest" })).toEqual([zeynep, account, ali]);
    expect(ids({ sort: "due" })).toEqual([ali, zeynep, account]);
    expect(ids({ sort: "overdue" })).toEqual([ali, zeynep, account]);
    expect(ids({ sort: "overdue", direction: "asc" })).toEqual([
      zeynep,
      ali,
      account,
    ]);
    expect(ids({ overdueOnly: true, today: "2026-11-08" })).toEqual([ali]);
    expect(ids({ search: "şah" })).toEqual([zeynep]);
    expect(ids({ currency: "USD" })).toEqual([]);
    const page = store.ledger.debtors({ limit: 1, offset: 1 });
    expect(page.total).toBe(3);
    expect(page.rows.map((row) => row.accountId)).toEqual([account]);
    expect(page.rows[0]).toMatchObject({ dueDate: null, overdueDays: 0 });
    expect(
      store.ledger
        .debtors({ today: "2026-11-12" })
        .rows.map((row) => row.overdueDays)
    ).toEqual([7, 0, 2]);
    expect(() => store.ledger.debtors({ sort: "size" as "name" })).toThrow(
      RangeError
    );
    expect(() => store.ledger.debtors({ direction: "up" as "asc" })).toThrow(
      RangeError
    );
    expect(refusal(() => store.ledger.debtors({ today: "x" })).fields).toEqual([
      "today",
    ]);
  });

  test("a period's statement opens with the balance before it", () => {
    const { store, account } = setup();
    store.ledger.setOpeningBalance({
      accountId: account,
      date: "2026-10-01",
      amount: k(1_000),
    });
    debt(store, account, WO1, 4_000, { date: "2026-10-15" });
    debt(store, account, WO1, 3_000, { date: "2026-10-15" });
    collect(store, account, 2_500, "2026-11-01");
    debt(store, account, WO2, 700, { date: "2026-11-20" });
    const statement = store.ledger.accountStatement({
      accountId: account,
      from: "2026-10-10",
      to: "2026-11-10",
    });
    expect(statement.opening).toBe(1_000);
    expect(
      statement.rows.map((row) => [
        row.date,
        row.debit,
        row.credit,
        row.runningBalance,
      ])
    ).toEqual([
      ["2026-10-15", 3_000, 0, 4_000],
      ["2026-11-01", 0, 2_500, 1_500],
    ]);
    expect(statement.closing).toBe(1_500);
    expect(
      store.ledger.accountStatement({ accountId: account, from: "2026-11-02" })
    ).toMatchObject({
      opening: 1_500,
      closing: 2_200,
    });
    expect(
      store.ledger.accountStatement({ accountId: account, to: "2026-10-01" })
        .rows
    ).toHaveLength(1);
    expect(
      refusal(() =>
        store.ledger.accountStatement({
          accountId: account,
          from: "2026-11-10",
          to: "2026-11-01",
        })
      ).fields
    ).toEqual(["to"]);
    expect(
      refusal(() =>
        store.ledger.accountStatement({
          accountId: account,
          from: "x",
          to: "y",
        })
      ).fields
    ).toEqual(["from", "to"]);
  });
});

describe("without an onEvent", () => {
  test("the store still journals and a movement without a source opens itself", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada" });
    const id = (store.accounts.forContact(ada.id)[0] as { id: AccountId }).id;
    const posted = store.ledger.post({
      accountId: id,
      date: "2026-11-01",
      kind: "adjustment",
      side: "debit",
      amount: k(100),
    });
    expect(debt(store, id, WO1, 100).change).toBe("created");
    expect(
      store.ledger.accountStatement({ accountId: id }).rows[0]
    ).toMatchObject({
      documentType: "party.movement",
      documentId: posted.id,
      documentLabel: "Düzeltme",
    });
  });
});
