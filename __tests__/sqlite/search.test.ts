import { describe, expect, test } from "vitest";

import { openStore } from "../support/db";

// Data contract §8.1: the query is folded like the text, each word matches the start of a word
// and the words are joined with AND.

describe("search (data contract §8.1)", () => {
  test("each word matches the start of a word, never the middle of one", () => {
    const { store } = openStore();
    store.contacts.save({
      kind: "customer",
      name: "Çelik Ticaret",
      city: "İzmir",
    });
    const contacts = (query: string) =>
      store.contacts.list({ query }).rows.map((c) => c.name);
    const accounts = (query: string) => store.accounts.list({ query }).total;
    expect(contacts("lik")).toEqual([]);
    expect(contacts("caret")).toEqual([]);
    expect(contacts("zmir")).toEqual([]);
    expect(accounts("lik")).toBe(0);
    expect(accounts("caret")).toBe(0);
    expect(contacts("cel")).toEqual(["Çelik Ticaret"]);
    expect(contacts("TİC çel")).toEqual(["Çelik Ticaret"]);
    expect(contacts("tic izm")).toEqual(["Çelik Ticaret"]);
    expect(contacts("tic ankara")).toEqual([]);
    expect(accounts("çelik tic")).toBe(1);
  });

  test("the first word of the text counts as a word start too", () => {
    const { store } = openStore();
    store.contacts.save({ kind: "customer", name: "Şişe Cam" });
    expect(store.contacts.list({ query: "SISE" }).total).toBe(1);
    expect(store.contacts.list({ query: "ise" }).total).toBe(0);
  });

  test("an account's words match its own text or its contact's, each word on its own", () => {
    const { store } = openStore();
    const ada = store.contacts.save({ kind: "customer", name: "Ada Gıda" });
    store.accounts.save({
      contactId: ada.id,
      currency: "USD",
      name: "Döviz Hesabı",
    });
    const total = (query: string) => store.accounts.list({ query }).total;
    expect(total("ada doviz")).toBe(1);
    expect(total("ada")).toBe(2);
    expect(total("oviz")).toBe(0);
    expect(total("ida")).toBe(0);
    expect(total("ada hes")).toBe(1);
    expect(total("gida doviz hes")).toBe(1);
    expect(total("bora doviz")).toBe(0);
  });
});
