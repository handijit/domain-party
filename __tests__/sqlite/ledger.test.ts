import { describe, expect, test } from "vitest";

import type { AccountId, Contact } from "../../lib/index";
import { dueDaySql, isPartyError } from "../../lib/index";
import type { PartyStore } from "../../lib/sqlite";
import { k, openStore, r, sourceId } from "../support/db";

const setup = (options: Parameters<typeof openStore>[0] = {}) => {
  const opened = openStore(options);
  const { store } = opened;
  const ada = store.contacts.save({
    kind: "customer",
    name: "Ada Ltd.",
    dueRule: { kind: "days", days: 30 },
    creditLimit: k(100_000),
  });
  const account = store.accounts.forContact(ada.id)[0] as {
    id: AccountId;
  };
  return { ...opened, ada, account: account.id };
};

const invoice = (
  store: PartyStore,
  accountId: AccountId,
  amount: number,
  patch: Record<string, unknown> = {}
) =>
  store.ledger.post({
    accountId,
    date: "2026-11-01",
    kind: "invoice",
    side: "debit",
    amount: k(amount),
    ...patch,
  });

const refusal = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    if (isPartyError(error))
      return { code: error.code, fields: error.fields.map((f) => f.field) };
    throw error;
  }
  throw new Error("expected a refusal");
};

describe("posting to an account", () => {
  test("posts a debit with the account's due rule, currency and lira value", () => {
    const { store, account, ada } = setup();
    const movement = invoice(store, account, 161_940, {
      reference: " FAT1 ",
      description: " Satış ",
      sourceType: "belge.document",
      sourceId: sourceId(1),
    });
    expect(movement).toMatchObject({
      accountId: account,
      contactId: ada.id,
      date: "2026-11-01",
      dueDate: "2026-12-01",
      side: "debit",
      amount: 161_940,
      currency: "TRY",
      rate: 1_000_000,
      rateDate: null,
      amountBase: 161_940,
      openAmount: 161_940,
      sourceType: "belge.document",
      sourceId: sourceId(1),
      reference: "FAT1",
      description: "Satış",
      origin: "post",
      reversalOf: null,
      reversedBy: null,
      createdBy: "u1",
    });
    expect(movement.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(store.ledger.get(movement.id)).toEqual(movement);
    expect(store.ledger.findBySource("belge.document", sourceId(1))).toEqual(
      movement
    );
    expect(store.ledger.findBySource("belge.document", sourceId(2))).toBeNull();
    expect(store.ledger.get(sourceId(9))).toBeNull();
    expect(store.ledger.account(account)?.id).toBe(account);
  });

  test("a settling kind falls due on its date; an explicit null due date is the date", () => {
    const { store, account } = setup();
    expect(
      store.ledger.post({
        accountId: account,
        date: "2026-11-03",
        kind: "collection",
        side: "credit",
        amount: k(10),
      }).dueDate
    ).toBe("2026-11-03");
    expect(invoice(store, account, 10, { dueDate: null }).dueDate).toBe(
      "2026-11-01"
    );
    expect(invoice(store, account, 10, { dueDate: "2027-01-05" }).dueDate).toBe(
      "2027-01-05"
    );
  });

  test("a source is posted once; the same values return the first movement", () => {
    const { store, account } = setup();
    const source = { sourceType: "belge.document", sourceId: sourceId(1) };
    const first = invoice(store, account, 500, source);
    expect(invoice(store, account, 500, source).id).toBe(first.id);
    expect(refusal(() => invoice(store, account, 600, source))).toEqual({
      code: "CONFLICT",
      fields: [],
    });
    // After its reversal the source can be posted again.
    store.ledger.reverse(first.id);
    expect(invoice(store, account, 600, source).id).not.toBe(first.id);
  });

  test("refuses what breaks a rule, naming every field", () => {
    const { store, account } = setup();
    expect(
      refusal(() =>
        invoice(store, account, 0, {
          date: "2026-02-30",
          dueDate: "x",
          rateDate: "2026-13-01",
        })
      )
    ).toEqual({
      code: "INVALID",
      fields: ["date", "dueDate", "amount", "rateDate"],
    });
    expect(refusal(() => invoice(store, sourceId(5), 1))).toEqual({
      code: "NOT_FOUND",
      fields: [],
    });
  });

  test("a programmer's mistake is a TypeError", () => {
    const { store, account } = setup();
    expect(() => invoice(store, account, 1, { kind: "dues" })).toThrow(
      /unknown movement kind/
    );
    expect(() => invoice(store, account, 1, { side: "both" })).toThrow(
      /side must be/
    );
    expect(() => invoice(store, account, 1, { sourceType: "a.b" })).toThrow(
      /together/
    );
    expect(() =>
      invoice(store, account, 1, {
        sourceType: "document",
        sourceId: sourceId(1),
      })
    ).toThrow(/record type/);
    expect(() =>
      invoice(store, account, 1, {
        sourceType: "belge.document",
        sourceId: "42",
      })
    ).toThrow(/UUIDv7/);
    expect(() => setup({ kinds: ["Dues"] })).toThrow(/movement kind/);
  });

  test("a host's own kinds are accepted", () => {
    const { store, account } = setup({ kinds: ["dues"] });
    expect(invoice(store, account, 1, { kind: "dues" }).kind).toBe("dues");
  });

  test("an opening balance has no source and the kind opening", () => {
    const { store, account } = setup();
    const opening = store.ledger.postOpening({
      accountId: account,
      date: "2026-01-01",
      side: "credit",
      amount: k(2_500),
    });
    expect(opening).toMatchObject({
      kind: "opening",
      origin: "opening",
      sourceType: null,
      dueDate: "2026-01-31",
    });
  });
});

describe("an account in another currency", () => {
  const withUsd = () => {
    const opened = setup();
    const account = opened.store.accounts.save({
      contactId: opened.ada.id,
      currency: "USD",
    });
    return { ...opened, usd: account.id };
  };

  test("needs a rate; keeps the rate, its day and the lira value", () => {
    const { store, usd } = withUsd();
    expect(refusal(() => invoice(store, usd, 30_000))).toEqual({
      code: "INVALID",
      fields: ["rate"],
    });
    expect(refusal(() => invoice(store, usd, 30_000, { rate: 0 }))).toEqual({
      code: "INVALID",
      fields: ["rate"],
    });
    const movement = invoice(store, usd, 30_000, {
      rate: r(34_123_456),
      rateDate: "2026-10-31",
    });
    expect(movement).toMatchObject({
      currency: "USD",
      rate: 34_123_456,
      rateDate: "2026-10-31",
      amountBase: 1_023_704,
    });
  });

  test("takes the caller's lira value within one minor unit of the currency", () => {
    const { store, usd } = withUsd();
    // 300,00 USD at 35,000000 is 10.500,00 TL; one cent is 0,35 TL.
    expect(
      invoice(store, usd, 30_000, {
        rate: r(35_000_000),
        amountBase: k(1_050_035),
      }).amountBase
    ).toBe(1_050_035);
    expect(
      refusal(() =>
        invoice(store, usd, 30_000, {
          rate: r(35_000_000),
          amountBase: k(1_050_036),
        })
      )
    ).toEqual({ code: "INVALID", fields: ["amountBase"] });
  });

  test("a TRY account ignores a rate and takes only its exact lira value", () => {
    const { store, account } = setup();
    expect(
      invoice(store, account, 100, { rate: r(5), rateDate: "2026-11-01" })
    ).toMatchObject({ rate: 1_000_000, rateDate: null, amountBase: 100 });
    expect(
      refusal(() => invoice(store, account, 100, { amountBase: k(101) }))
    ).toEqual({ code: "INVALID", fields: ["amountBase"] });
  });

  test("HAS-G keeps three digits", () => {
    const { store, ada } = setup();
    const gold = store.accounts.save({ contactId: ada.id, currency: "HAS-G" });
    // 12,345 gr at 3.050,000000 TL is 37.652,25 TL (data contract §4.2).
    expect(
      invoice(store, gold.id, 12_345, { rate: r(3_050_000_000) }).amountBase
    ).toBe(3_765_225);
  });
});

describe("reversal", () => {
  test("posts the opposite movement, links it and frees the allocations", () => {
    const { store, account } = setup();
    const debit = invoice(store, account, 1_000);
    const credit = store.ledger.post({
      accountId: account,
      date: "2026-11-05",
      kind: "collection",
      side: "credit",
      amount: k(400),
    });
    store.ledger.allocate(debit.id, credit.id);
    const reversal = store.ledger.reverse(credit.id, {
      date: "2026-11-06",
      reason: " yanlış kasa ",
    });
    expect(reversal).toMatchObject({
      side: "debit",
      amount: 400,
      origin: "reversal",
      reversalOf: credit.id,
      date: "2026-11-06",
      dueDate: "2026-11-06",
      description: "yanlış kasa",
      openAmount: 0,
    });
    expect(store.ledger.get(credit.id)).toMatchObject({
      reversedBy: reversal.id,
      openAmount: 0,
    });
    expect(store.ledger.get(debit.id)?.openAmount).toBe(1_000);
    expect(store.ledger.allocations(debit.id)).toEqual([]);
    expect(store.ledger.balance(account).balance).toBe(1_000);
  });

  test("is written today with the original's description by default", () => {
    const { store, account } = setup();
    const debit = invoice(store, account, 1_000, { description: "Satış" });
    expect(store.ledger.reverse(debit.id)).toMatchObject({
      date: "2026-11-12",
      description: "Satış",
    });
  });

  test("refuses a reversal twice, of a reversal, of an exchange difference and with a bad day", () => {
    const { store, account } = setup();
    const debit = invoice(store, account, 1_000);
    expect(
      refusal(() => store.ledger.reverse(debit.id, { date: "2026-02-30" }))
    ).toEqual({ code: "INVALID", fields: ["date"] });
    const reversal = store.ledger.reverse(debit.id);
    expect(refusal(() => store.ledger.reverse(debit.id))).toEqual({
      code: "WRONG_STATUS",
      fields: [],
    });
    expect(refusal(() => store.ledger.reverse(reversal.id))).toEqual({
      code: "WRONG_STATUS",
      fields: [],
    });
    expect(refusal(() => store.ledger.reverse(sourceId(1)))).toEqual({
      code: "NOT_FOUND",
      fields: [],
    });
  });
});

describe("allocation", () => {
  test("matches a debit with a credit and moves the open amounts", () => {
    const { store, account } = setup();
    const debit = invoice(store, account, 1_000);
    const credit = store.ledger.post({
      accountId: account,
      date: "2026-11-05",
      kind: "collection",
      side: "credit",
      amount: k(600),
    });
    const allocation = store.ledger.allocate(debit.id, credit.id, k(250));
    expect(allocation).toMatchObject({
      accountId: account,
      debitId: debit.id,
      creditId: credit.id,
      amount: 250,
      date: "2026-11-05",
      debitBase: 250,
      creditBase: 250,
      fxDifferenceBase: 0,
      reversalOf: null,
      reversedBy: null,
    });
    // The default takes what both still have open.
    expect(store.ledger.allocate(debit.id, credit.id).amount).toBe(350);
    expect(store.ledger.get(credit.id)?.openAmount).toBe(0);
    expect(store.ledger.get(debit.id)?.openAmount).toBe(400);
    expect(
      store.ledger.openItems({ accountId: account }).map((m) => m.id)
    ).toEqual([debit.id]);
    expect(store.ledger.allocations(debit.id)).toHaveLength(2);
  });

  test("refuses a mismatch, a closed movement and an amount past what is open", () => {
    const { store, account, ada } = setup();
    const other = store.accounts.save({ contactId: ada.id, currency: "TRY" });
    const debit = invoice(store, account, 1_000);
    const credit = store.ledger.post({
      accountId: account,
      date: "2026-11-05",
      kind: "collection",
      side: "credit",
      amount: k(600),
    });
    const elsewhere = store.ledger.post({
      accountId: other.id,
      date: "2026-11-05",
      kind: "collection",
      side: "credit",
      amount: k(600),
    });
    expect(refusal(() => store.ledger.allocate(credit.id, debit.id))).toEqual({
      code: "INVALID",
      fields: [],
    });
    expect(
      refusal(() => store.ledger.allocate(debit.id, elsewhere.id))
    ).toEqual({ code: "INVALID", fields: [] });
    expect(
      refusal(() => store.ledger.allocate(debit.id, credit.id, k(700)))
    ).toEqual({ code: "INVALID", fields: ["amount"] });
    expect(
      refusal(() => store.ledger.allocate(debit.id, credit.id, k(-1)))
    ).toEqual({ code: "INVALID", fields: ["amount"] });
    const reversal = store.ledger.reverse(credit.id);
    expect(refusal(() => store.ledger.allocate(debit.id, credit.id))).toEqual({
      code: "WRONG_STATUS",
      fields: [],
    });
    expect(
      refusal(() => store.ledger.allocate(reversal.id, credit.id))
    ).toEqual({ code: "WRONG_STATUS", fields: [] });
  });

  test("a movement taken back without a day leaves the statement of a past day as it was", () => {
    const { store, account } = setup();
    const debit = invoice(store, account, 1_000);
    const past = () =>
      store.ledger.accountStatement({ accountId: account, to: debit.date });
    const before = past();
    const reversal = store.ledger.reverse(debit.id);
    expect(reversal.date > debit.date).toBe(true);
    expect(before.rows).toHaveLength(1);
    expect(past()).toEqual(before);
    expect(store.ledger.balance(account).balance).toBe(0);
    // A movement of a later day is never taken back before it.
    const later = store.ledger.post({
      accountId: account,
      date: "2099-01-05",
      kind: "invoice",
      side: "debit",
      amount: k(10),
    });
    expect(store.ledger.reverse(later.id).date).toBe("2099-01-05");
  });

  test("unallocate writes a reversing row and gives the open amounts back", () => {
    const { store, account } = setup();
    const debit = invoice(store, account, 1_000);
    const credit = store.ledger.post({
      accountId: account,
      date: "2026-11-05",
      kind: "collection",
      side: "credit",
      amount: k(600),
    });
    const allocation = store.ledger.allocate(debit.id, credit.id);
    const back = store.ledger.unallocate(allocation.id);
    expect(back).toMatchObject({ reversalOf: allocation.id, amount: 600 });
    expect(store.ledger.get(debit.id)?.openAmount).toBe(1_000);
    expect(store.ledger.get(credit.id)?.openAmount).toBe(600);
    expect(store.ledger.allocations(debit.id)).toEqual([]);
    expect(refusal(() => store.ledger.unallocate(allocation.id))).toEqual({
      code: "NOT_FOUND",
      fields: [],
    });
  });

  test("autoAllocate closes the oldest due first, a priority kind before the rest", () => {
    const { store, account } = setup({ kinds: ["dues"] });
    const late = invoice(store, account, 300, { dueDate: "2026-12-30" });
    const early = invoice(store, account, 300, { dueDate: "2026-11-15" });
    const dues = invoice(store, account, 300, {
      kind: "dues",
      dueDate: "2027-01-30",
    });
    const credit = store.ledger.post({
      accountId: account,
      date: "2026-11-05",
      kind: "collection",
      side: "credit",
      amount: k(500),
    });
    const made = store.ledger.autoAllocate(account, { kindPriority: ["dues"] });
    expect(made.map((a) => [a.debitId, a.amount])).toEqual([
      [dues.id, 300],
      [early.id, 200],
    ]);
    expect(store.ledger.get(late.id)?.openAmount).toBe(300);
    expect(store.ledger.get(credit.id)?.openAmount).toBe(0);
    expect(store.ledger.autoAllocate(account)).toEqual([]);
  });

  test("autoAllocate for one movement, from either side", () => {
    const { store, account, ada } = setup();
    const credit = store.ledger.post({
      accountId: account,
      date: "2026-11-01",
      kind: "collection",
      side: "credit",
      amount: k(500),
    });
    const debit = invoice(store, account, 800);
    expect(
      store.ledger.autoAllocate(account, { movementId: debit.id })
    ).toMatchObject([{ debitId: debit.id, creditId: credit.id, amount: 500 }]);
    expect(
      store.ledger.autoAllocate(account, { movementId: credit.id })
    ).toEqual([]);
    const other = store.accounts.save({ contactId: ada.id, currency: "TRY" });
    expect(
      refusal(() =>
        store.ledger.autoAllocate(other.id, { movementId: debit.id })
      )
    ).toEqual({ code: "INVALID", fields: [] });
  });
});

describe("exchange differences (data contract §7.3)", () => {
  test("a closing at another rate posts a difference the ledger writes itself", () => {
    const { store, ada } = setup();
    const usd = store.accounts.save({ contactId: ada.id, currency: "USD" });
    const debit = invoice(store, usd.id, 30_000, { rate: r(34_123_456) });
    const credit = store.ledger.post({
      accountId: usd.id,
      date: "2026-11-10",
      kind: "collection",
      side: "credit",
      amount: k(30_000),
      rate: r(35_000_000),
      rateDate: "2026-11-10",
    });
    const allocation = store.ledger.allocate(debit.id, credit.id);
    expect(allocation).toMatchObject({
      debitBase: 1_023_704,
      creditBase: 1_050_000,
      fxDifferenceBase: 26_296,
    });
    const difference = store.ledger.findBySource(
      "party.fx_difference",
      allocation.id
    );
    expect(difference).toMatchObject({
      kind: "fx_difference",
      origin: "fx_difference",
      side: "debit",
      amount: 0,
      amountBase: 26_296,
      rate: 35_000_000,
      rateDate: "2026-11-10",
      openAmount: 0,
      date: "2026-11-10",
    });
    expect(store.ledger.balance(usd.id)).toMatchObject({
      balance: 0,
      balanceBase: 0,
    });
    // It cannot be reversed on its own; taking the allocation back reverses it.
    expect(
      refusal(() => store.ledger.reverse((difference as { id: string }).id))
    ).toEqual({ code: "WRONG_STATUS", fields: [] });
    store.ledger.unallocate(allocation.id);
    expect(
      store.ledger.findBySource("party.fx_difference", allocation.id)
    ).toBeNull();
    expect(store.ledger.balance(usd.id)).toMatchObject({
      balance: 0,
      balanceBase: -26_296,
    });
    // A lira statement shows the difference and its reversal; the dollar one leaves them out.
    expect(
      store.ledger.statement({ accountId: usd.id, inBase: true }).lines
    ).toHaveLength(4);
    expect(store.ledger.statement({ accountId: usd.id }).lines).toHaveLength(2);
  });

  test("a lower rate on the credit posts a credit difference", () => {
    const { store, ada } = setup();
    const eur = store.accounts.save({ contactId: ada.id, currency: "EUR" });
    const debit = invoice(store, eur.id, 10_000, { rate: r(40_000_000) });
    const credit = store.ledger.post({
      accountId: eur.id,
      date: "2026-10-01",
      kind: "collection",
      side: "credit",
      amount: k(10_000),
      rate: r(39_000_000),
    });
    const allocation = store.ledger.allocate(debit.id, credit.id);
    expect(allocation.fxDifferenceBase).toBe(-10_000);
    expect(
      store.ledger.findBySource("party.fx_difference", allocation.id)
    ).toMatchObject({ side: "credit", amountBase: 10_000, rate: 40_000_000 });
  });

  test("partial matches add up to each movement's value exactly", () => {
    const { store, ada } = setup();
    const usd = store.accounts.save({ contactId: ada.id, currency: "USD" });
    const debit = invoice(store, usd.id, 3, { rate: r(33_333_333) }); // 1 TL for 3 cents
    const credit = store.ledger.post({
      accountId: usd.id,
      date: "2026-11-02",
      kind: "collection",
      side: "credit",
      amount: k(3),
      rate: r(33_333_333),
    });
    const parts = [1, 1, 1].map(
      (amount) =>
        store.ledger.allocate(debit.id, credit.id, k(amount)).debitBase
    );
    expect(parts.reduce((sum, part) => sum + part, 0)).toBe(debit.amountBase);
    expect(store.ledger.balance(usd.id).balanceBase).toBe(0);
  });
});

describe("reading", () => {
  const ledger = () => {
    const opened = setup();
    const { store, account } = opened;
    store.ledger.postOpening({
      accountId: account,
      date: "2026-09-01",
      side: "debit",
      amount: k(1_000),
    });
    const a = invoice(store, account, 2_000, { date: "2026-10-01" }); // due 10-31
    const b = invoice(store, account, 3_000, { date: "2026-11-01" }); // due 12-01
    const pay = store.ledger.post({
      accountId: account,
      date: "2026-11-02",
      kind: "collection",
      side: "credit",
      amount: k(1_500),
    });
    return { ...opened, a, b, pay };
  };

  test("movements, newest first, by day and page", () => {
    const { store, account, a, b } = ledger();
    const all = store.ledger.movements({ accountId: account });
    expect(all.total).toBe(4);
    expect(all.rows[0]?.kind).toBe("collection");
    expect(
      store.ledger
        .movements({ accountId: account, from: "2026-10-01", to: "2026-11-01" })
        .rows.map((m) => m.id)
    ).toEqual([b.id, a.id]);
    expect(
      store.ledger.movements({ accountId: account, limit: 1, offset: 1 }).rows
    ).toHaveLength(1);
    expect(
      store.ledger.movements({ accountId: account, limit: Number.NaN }).rows
    ).toHaveLength(4);
    expect(store.ledger.movements({ accountId: sourceId(1) })).toEqual({
      rows: [],
      total: 0,
    });
  });

  test("balance with what is overdue; a contact's accounts; an empty account", () => {
    const { store, account, ada } = ledger();
    expect(store.ledger.balance(account, { asOf: "2026-11-12" })).toEqual({
      accountId: account,
      currency: "TRY",
      debit: 6_000,
      credit: 1_500,
      balance: 4_500,
      debitBase: 6_000,
      creditBase: 1_500,
      balanceBase: 4_500,
      overdueDebit: 3_000,
      overdueCredit: 0,
    });
    const usd = store.accounts.save({ contactId: ada.id, currency: "USD" });
    expect(store.ledger.balance(usd.id)).toMatchObject({
      balance: 0,
      overdueDebit: 0,
    });
    expect(
      store.ledger.contactBalances(ada.id).map((b) => [b.currency, b.balance])
    ).toEqual([
      ["TRY", 4_500],
      ["USD", 0],
    ]);
  });

  test("figures of a past day are of the books as they stood that day", () => {
    const { store, account, ada } = setup();
    const { ledger: books } = store;
    invoice(store, account, 10_000, { date: "2026-03-01" });
    const wrong = invoice(store, account, 500, { date: "2026-03-05" });
    const post = (date: string, side: "debit" | "credit", amount: number) =>
      books.post({
        accountId: account,
        date,
        kind: side === "debit" ? "invoice" : "collection",
        side,
        amount: k(amount),
      });
    post("2026-05-10", "credit", 4_000);
    post("2026-06-01", "debit", 700);
    books.reverse(wrong.id, { date: "2026-06-15" });
    books.autoAllocate(account);

    const on = (asOf: string) => books.balance(account, { asOf });
    expect(on("2026-02-28")).toMatchObject({ balance: 0, overdueDebit: 0 });
    expect(on("2026-03-31")).toMatchObject({
      balance: 10_500,
      overdueDebit: 0,
    });
    // Everything fell due in 30 days; the payment of May was matched on its own day.
    expect(on("2026-04-30").overdueDebit).toBe(10_500);
    expect(on("2026-05-31")).toMatchObject({
      debit: 10_500,
      credit: 4_000,
      balance: 6_500,
      debitBase: 10_500,
      overdueDebit: 6_500,
    });
    expect(on("2026-06-20").balance).toBe(6_700);
    for (const day of ["2026-03-04", "2026-05-10", "2026-06-15", "2026-08-01"])
      expect(on(day).balance).toBe(
        books.statement({ accountId: account, to: day }).closing
      );
    expect(books.contactBalances(ada.id, { asOf: "2026-03-31" })).toEqual([
      on("2026-03-31"),
    ]);
    expect(books.balanceReport({ asOf: "2026-02-28" })).toEqual([]);
    expect(books.balanceReport({ asOf: "2026-03-31" })).toMatchObject([
      { balance: 10_500, name: "Ada Ltd." },
    ]);
    for (const accountIds of [undefined, [account]])
      expect(
        books.aging({
          asOf: "2026-05-31",
          ...(accountIds === undefined ? {} : { accountIds }),
        })
      ).toMatchObject([{ total: 6_500, notDue: 0 }]);
    expect(refusal(() => on("2026-02-30"))).toEqual({
      code: "INVALID",
      fields: ["asOf"],
    });
  });

  test("one account's figures are read by its index, not from every open item", () => {
    const { store, account, db } = setup();
    invoice(store, account, 1_000);
    const plans: string[] = [];
    const prepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      if (/open_amount/.test(sql) && sql.trimStart().startsWith("SELECT"))
        plans.push(
          ...(
            prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]
          ).map(({ detail }) => detail)
        );
      return prepare(sql);
    };
    store.ledger.balance(account);
    store.ledger.aging({ accountIds: [account] });
    expect(plans.length).toBeGreaterThan(0);
    expect(plans.filter((step) => /^SCAN [om]\b/.test(step))).toEqual([]);
  });

  test("the overdue accounts are found in the indexes, without the wide tables", () => {
    const { db } = setup();
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT a.id FROM party_account a WHERE COALESCE((
          SELECT SUM(o.open_amount) FROM party_open_item o
          JOIN party_movement m ON m.id = o.movement_id AND m.side = 'debit'
          LEFT JOIN party_item_due d ON d.movement_id = m.id AND d.deleted_at IS NULL
          WHERE o.account_id = a.id AND ${dueDaySql("terms")} < '2026-12-22'), 0) > 0`
      )
      .all() as { detail: string }[];
    const steps = plan.map(({ detail }) => detail);
    for (const name of ["o", "m"])
      expect(
        steps.find((step) => step.startsWith(`SEARCH ${name} `)),
        name
      ).toContain("COVERING INDEX");
  });

  test("the balance report filters by currency, kind, status and settled balances", () => {
    const { store, ada } = ledger();
    const supplier = store.contacts.save({
      kind: "supplier",
      name: "Bora A.Ş.",
    });
    const supplierAccount = store.accounts.forContact(supplier.id)[0] as {
      id: AccountId;
    };
    store.ledger.post({
      accountId: supplierAccount.id,
      date: "2026-11-01",
      kind: "invoice",
      side: "credit",
      amount: k(900),
    });
    expect(store.ledger.balanceReport().map((row) => row.name)).toEqual([
      "Ada Ltd.",
      "Bora A.Ş.",
    ]);
    expect(
      store.ledger
        .balanceReport({ kind: "customer" })
        .map((row) => row.contactId)
    ).toEqual([ada.id]);
    expect(
      store.ledger.balanceReport({ kind: "supplier" }).map((row) => row.balance)
    ).toEqual([-900]);
    expect(store.ledger.balanceReport({ currency: "USD" })).toEqual([]);
    expect(store.ledger.balanceReport({ status: "passive" })).toEqual([]);
    const settled = store.contacts.save({ kind: "customer", name: "Cem" });
    const cem = store.accounts.forContact(settled.id)[0] as { id: AccountId };
    invoice(store, cem.id, 10);
    store.ledger.post({
      accountId: cem.id,
      date: "2026-11-01",
      kind: "collection",
      side: "credit",
      amount: k(10),
    });
    expect(store.ledger.balanceReport().map((row) => row.name)).not.toContain(
      "Cem"
    );
    expect(
      store.ledger
        .balanceReport({ nonZeroOnly: false, asOf: "2026-11-12" })
        .map((row) => row.name)
    ).toContain("Cem");
  });

  test("statement with the balance brought forward, in the currency and in lira", () => {
    const { store, account } = ledger();
    const statement = store.ledger.statement({
      accountId: account,
      from: "2026-10-01",
      to: "2026-10-31",
    });
    expect(statement).toMatchObject({
      accountId: account,
      currency: "TRY",
      inBase: false,
      opening: 1_000,
      debitTotal: 2_000,
      closing: 3_000,
    });
    expect(statement.lines).toHaveLength(1);
    expect(store.ledger.statement({ accountId: account }).closing).toBe(4_500);
    expect(
      store.ledger.statement({ accountId: account, inBase: true }).currency
    ).toBe("TRY");
  });

  test("aging by account, receivables and payables, with bucket limits", () => {
    const { store, account, ada } = ledger();
    store.ledger.autoAllocate(account);
    const [row] = store.ledger.aging({ asOf: "2026-12-15" });
    expect(row).toMatchObject({
      accountId: account,
      contactId: ada.id,
      currency: "TRY",
      notDue: 0,
      total: 4_500,
      oldestDays: 45,
    });
    expect(row?.buckets).toEqual([3_000, 1_500, 0, 0]);
    expect(store.ledger.aging({ side: "credit" })).toEqual([]);
    expect(store.ledger.aging({ currency: "USD" })).toEqual([]);
    expect(store.ledger.aging({ accountIds: [] })).toEqual([]);
    expect(
      store.ledger.aging({ accountIds: [account], limits: [10] })
    ).toHaveLength(1);
    expect(() => store.ledger.aging({ limits: [30, 10] })).toThrow(RangeError);
  });

  test("due items by day, side, account, contact and overdue only", () => {
    const { store, account, ada, a, b } = ledger();
    const all = store.ledger.dueItems({ asOf: "2026-11-12" });
    expect(all.total).toBe(3);
    expect(all.rows.map((row) => [row.movement.id, row.daysOverdue])).toEqual([
      [all.rows[0]?.movement.id, 42],
      [a.id, 12],
      [b.id, -19],
    ]);
    expect(all.rows[0]?.code).toBe(ada.code);
    expect(
      store.ledger.dueItems({ asOf: "2026-11-12", overdueOnly: true }).total
    ).toBe(2);
    expect(
      store.ledger.dueItems({ from: "2026-11-01", to: "2026-11-30" }).total
    ).toBe(0);
    expect(store.ledger.dueItems({ side: "credit" }).total).toBe(0);
    expect(store.ledger.dueItems({ accountId: account }).total).toBe(3);
    expect(
      store.ledger.dueItems({ contactId: ada.id, limit: 1 }).rows
    ).toHaveLength(1);
    expect(store.ledger.dueItems({ offset: 5 }).rows).toEqual([]);
  });

  test("risk in the account's currency, and a block that refuses", () => {
    const { store, account, ada } = ledger();
    expect(store.ledger.checkRisk(account, { amount: k(10_000) })).toEqual({
      accountId: account,
      currency: "TRY",
      limit: 100_000,
      balance: 4_500,
      risk: 14_500,
      available: 85_500,
      exceeded: false,
      action: "warn",
    });
    const blocked = store.accounts.save({
      id: account,
      version: (store.accounts.get(account) as { version: number }).version,
      contactId: ada.id,
      creditLimit: k(5_000),
      riskAction: "block",
    });
    expect(
      store.ledger.checkRisk(blocked.id, {
        openOrders: k(100),
        chequeRisk: k(200),
      }).risk
    ).toBe(4_800);
    expect(store.ledger.assertRisk(blocked.id).exceeded).toBe(false);
    try {
      store.ledger.assertRisk(blocked.id, { amount: k(1_000) });
      throw new Error("expected BLOCKED");
    } catch (error) {
      expect(isPartyError(error) && error.code).toBe("BLOCKED");
      expect((error as Error).message).toBe(
        "Bu işlemle hesabın riski limiti 5,00 TL aşıyor (limit 50,00 TL)."
      );
    }
    const open = store.accounts.save({ contactId: ada.id, currency: "EUR" });
    expect(store.ledger.checkRisk(open.id)).toMatchObject({
      limit: 100_000,
      available: 100_000,
    });
    const unlimited = store.accounts.save({
      contactId: ada.id,
      currency: "GBP",
      creditLimit: null,
    });
    expect(store.ledger.checkRisk(unlimited.id)).toMatchObject({
      limit: null,
      available: null,
      exceeded: false,
    });
  });

  test("payment stats from the matches and the terms", () => {
    const { store, account } = ledger();
    expect(store.ledger.paymentStats(account)).toEqual({
      averageDelayDays: null,
      averageTermDays: 30,
      closedCount: 0,
      group: null,
      lastClosedOn: null,
      medianDelayDays: null,
      trendDays: null,
    });
    store.ledger.autoAllocate(account);
    expect(store.ledger.paymentStats(account).averageDelayDays).toBe(22);
  });
});

describe("rebuilding the derived tables", () => {
  test("finds nothing to fix after normal work, and repairs damage", () => {
    const { store, db, account } = setup();
    const debit = invoice(store, account, 1_000);
    const credit = store.ledger.post({
      accountId: account,
      date: "2026-11-05",
      kind: "collection",
      side: "credit",
      amount: k(400),
    });
    store.ledger.allocate(debit.id, credit.id);
    expect(store.ledger.rebuildBalances()).toEqual({ checked: 2, fixed: 0 });
    db.exec("UPDATE party_balance SET debit = 1");
    db.exec(
      `UPDATE party_open_item SET open_amount = 5 WHERE movement_id = '${debit.id}'`
    );
    db.exec(
      `INSERT INTO party_open_item VALUES ('${credit.id}', '${account}', 'TRY', 9, 'credit', '2026-01-01', '2026-01-01', 'collection')`
    );
    db.exec("DELETE FROM party_open_item WHERE 0");
    expect(store.ledger.rebuildBalances([account])).toEqual({
      checked: 2,
      fixed: 3,
    });
    expect(store.ledger.get(debit.id)?.openAmount).toBe(600);
    expect(store.ledger.get(credit.id)?.openAmount).toBe(0);
    expect(store.ledger.balance(account).debit).toBe(1_000);
    // A missing open item and a stray total come back and go.
    db.exec("DELETE FROM party_open_item");
    const other = store.accounts.save({
      contactId: (store.accounts.get(account) as { contactId: string })
        .contactId,
      currency: "TRY",
    });
    db.exec(
      `INSERT INTO party_balance VALUES ('${other.id}', 'TRY', 1, 0, 1, 0)`
    );
    expect(store.ledger.rebuildBalances()).toEqual({ checked: 2, fixed: 2 });
    expect(store.ledger.rebuildBalances([])).toEqual({ checked: 0, fixed: 0 });
  });
});

describe("guarding the contact", () => {
  test("a contact whose account has movements cannot be removed", () => {
    const { store, account, ada } = setup();
    invoice(store, account, 10);
    const current = store.contacts.get(ada.id) as Contact;
    expect(
      refusal(() => store.contacts.remove(ada.id, current.version))
    ).toEqual({
      code: "BLOCKED",
      fields: [],
    });
  });
});
