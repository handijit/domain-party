import {
  fireEvent,
  render as renderBare,
  screen,
  within,
} from "@testing-library/react";
import { type ReactElement, type ReactNode, useState } from "react";
import { describe, expect, test, vi } from "vitest";

import type {
  AccountId,
  ContactDetail,
  ContactInput,
  ContactListRow,
} from "../../lib/index";
import {
  Amount,
  ContactCard,
  ContactForm,
  ContactList,
  LedgerTable,
  PartyTextsProvider,
  usePartyTexts,
} from "../../lib/react";
import { k, openStore } from "../support/db";
import { violationsInBothThemes } from "../support/dom";

// A screen sits in the program's main landmark.
const Main = ({ children }: { children: ReactNode }) => <main>{children}</main>;
const render = (ui: ReactElement) => renderBare(ui, { wrapper: Main });

/** A card with everything a card shows: people, a location tree, bonds, notes and movements. */
const world = () => {
  const { store } = openStore();
  const vip = store.tags.save({ name: "VIP", tone: "info" });
  // Saved before ui 4: the stored `ink` tone draws as `warning`.
  const old = store.tags.save({ name: "Eski bayi", tone: "ink" });
  const group = store.groups.save({ name: "Bayi" });
  const holding = store.contacts.save({
    kind: "customer",
    name: "Holding A.Ş.",
  });
  const ada = store.contacts.save({
    kind: "customer",
    name: "Ada Ltd.",
    taxOffice: "Kadıköy",
    taxNumber: "1000031676",
    phone: "0532 123 45 67",
    email: "muhasebe@ada.com.tr",
    address: "Bağdat Cad. 1",
    city: "İstanbul",
    preferredChannel: "whatsapp",
    source: "Fuar 2026",
    eInvoiceStatus: "einvoice",
    eInvoiceAlias: "urn:mail:pk@ada.com.tr",
    dueRule: { kind: "days", days: 30 },
    creditLimit: k(100_000),
    notes: "Önemli müşteri",
    status: "passive",
    tagIds: [vip.id, old.id],
    groupId: group.id,
    parentId: holding.id,
    parentKind: "corporate",
  });
  const site = store.addresses.save({
    contactId: ada.id,
    label: "Fabrika",
    address: "OSB 1",
    neighborhood: "Merkez",
    region: "Anadolu",
    accessNote: "Kapıdan arayın",
    isDelivery: true,
    isInvoice: true,
  });
  const floor = store.addresses.save({
    contactId: ada.id,
    parentId: site.id,
    label: "Kat 1",
    address: "OSB 1",
  });
  const room = store.addresses.save({
    contactId: ada.id,
    parentId: floor.id,
    label: "Oda",
    address: "OSB 1",
  });
  store.addresses.save({
    contactId: ada.id,
    parentId: room.id,
    label: "Dolap",
    address: "OSB 1",
  });
  const person = store.persons.save({
    contactId: ada.id,
    name: "Bora",
    title: "Müdür",
    phone: "0533 000 00 00",
    isReconciliation: true,
    isInvoice: true,
    startsOn: "2026-01-01",
  });
  store.persons.save({ contactId: ada.id, name: "Cem", endsOn: "2026-12-31" });
  store.persons.save({ contactId: ada.id, name: "Deniz" });
  const link = store.links.save({
    contactId: ada.id,
    relatedId: holding.id,
    kind: "fleet",
    notify: true,
    note: "Araçlar",
    startsOn: "2026-01-01",
  });
  store.links.save({ contactId: holding.id, relatedId: ada.id, kind: "koc" });
  store.notes.add({
    contactId: ada.id,
    text: "Cuma ödeyecek",
    promiseDate: "2026-11-20",
    promiseAmount: k(50_000),
  });
  store.notes.add({
    contactId: ada.id,
    text: "Aradı",
    promiseDate: "2026-11-21",
  });
  store.notes.add({ contactId: ada.id, text: "Not" });
  const account = (store.accounts.forContact(ada.id)[0] as { id: AccountId })
    .id;
  const invoice = store.ledger.post({
    accountId: account,
    date: "2026-09-01",
    kind: "invoice",
    side: "debit",
    amount: k(150_000),
    reference: "F-1",
    description: "Satış",
  });
  const collection = store.ledger.post({
    accountId: account,
    date: "2026-09-05",
    kind: "collection",
    side: "credit",
    amount: k(20_000),
  });
  store.ledger.reverse(collection.id);
  store.accounts.save({ contactId: ada.id, currency: "USD" });
  const detail = store.contacts.detail(ada.id) as ContactDetail;
  return {
    store,
    ada,
    detail,
    account,
    invoice,
    person,
    link,
    site,
    tags: store.tags.list(),
    notes: store.notes.list(ada.id),
    balances: store.ledger.contactBalances(ada.id, { asOf: "2026-11-12" }),
    risk: store.ledger.checkRisk(account),
    statement: store.ledger.statement({ accountId: account }),
  };
};

describe("Amount", () => {
  test("marks a credit balance; a debit and nothing read as normal", () => {
    const { container } = render(
      <>
        <Amount value={k(1_000)} currency="TRY" isSigned />
        <Amount value={k(-1_000)} currency="TRY" isSigned />
        <Amount value={k(0)} currency="TRY" isSigned />
        <Amount value={k(-5)} currency="USD" />
      </>
    );
    const classes = [...container.querySelectorAll("span")].map(
      (s) => s.className
    );
    expect(classes).toEqual([
      "hd-party-amount hd-party-amount--debit",
      "hd-party-amount hd-party-amount--credit",
      "hd-party-amount",
      "hd-party-amount",
    ]);
    expect(container.textContent).toContain("10,00");
  });
});

describe("PartyTextsProvider", () => {
  test("lays a program's words over the defaults", () => {
    const Probe = () => <span>{usePartyTexts().ui.newContact}</span>;
    render(
      <PartyTextsProvider texts={{ ui: { newContact: "Yeni üye" } }}>
        <Probe />
      </PartyTextsProvider>
    );
    expect(screen.getByText("Yeni üye")).toBeTruthy();
    render(<Probe />);
    expect(screen.getByText("Yeni cari")).toBeTruthy();
  });
});

describe("ContactList", () => {
  const rows = (): ContactListRow[] => {
    const { store } = world();
    return store.contacts.list({ status: "all" }).rows;
  };

  test("searches, filters by kind, opens a row and tells why it is empty", async () => {
    const onQueryChange = vi.fn();
    const onKindChange = vi.fn();
    const all = rows();
    const view = render(
      <ContactList
        rows={all}
        total={all.length}
        query=""
        onQueryChange={onQueryChange}
        kind="all"
        onKindChange={onKindChange}
        onOpen={vi.fn()}
        testId="list"
      />
    );
    expect(screen.getByText("Ada Ltd.")).toBeTruthy();
    expect(screen.getAllByText("Pasif").length).toBeGreaterThan(0);
    fireEvent.change(screen.getByRole("searchbox", { name: "Carilerde ara" }), {
      target: { value: "ada" },
    });
    expect(onQueryChange).toHaveBeenCalledWith("ada");
    fireEvent.click(screen.getByRole("radio", { name: "Tedarikçi" }));
    expect(onKindChange).toHaveBeenCalledWith("supplier");
    expect(await violationsInBothThemes()).toEqual([]);
    view.rerender(
      <ContactList
        rows={[]}
        query="zzz"
        onQueryChange={onQueryChange}
        kind="all"
        onKindChange={onKindChange}
        onOpen={vi.fn()}
      />
    );
    expect(screen.getByText("Aramaya uyan cari yok")).toBeTruthy();
    view.rerender(
      <ContactList
        rows={[]}
        query=""
        onQueryChange={onQueryChange}
        kind="all"
        onKindChange={onKindChange}
        onOpen={vi.fn()}
        emptyAction={<button type="button">Ekle</button>}
      />
    );
    expect(screen.getByText("Henüz cari yok")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ekle" })).toBeTruthy();
    view.rerender(
      <ContactList
        rows={[]}
        query=""
        onQueryChange={onQueryChange}
        kind="all"
        onKindChange={onKindChange}
        onOpen={vi.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: "Ekle" })).toBeNull();
  });
});

describe("LedgerTable", () => {
  test("lists the lines with the running balance and opens one", async () => {
    const { statement } = world();
    const onOpen = vi.fn();
    render(<LedgerTable statement={statement} onOpen={onOpen} />);
    expect(screen.getAllByText("Tahsilat (Ters kayıt)").length).toBe(1);
    expect(screen.getByText(/Devreden bakiye/)).toBeTruthy();
    const cell = screen.getByText("F-1");
    fireEvent.doubleClick(cell);
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ reference: "F-1" })
    );
    expect(await violationsInBothThemes()).toEqual([]);
  });

  test("an account without movements says so", () => {
    const { statement } = world();
    render(<LedgerTable statement={{ ...statement, lines: [] }} />);
    expect(screen.getByText("Bu carinin henüz hareketi yok.")).toBeTruthy();
  });
});

describe("ContactCard", () => {
  test("shows who the contact is, its balances, limit, people, places, bonds and notes", async () => {
    const w = world();
    const calls = {
      onAddPerson: vi.fn(),
      onEditPerson: vi.fn(),
      onAddAddress: vi.fn(),
      onEditAddress: vi.fn(),
      onAddLink: vi.fn(),
      onEditLink: vi.fn(),
      onAddNote: vi.fn(),
      onTabChange: vi.fn(),
    };
    render(
      <ContactCard
        contact={w.detail}
        balances={w.balances}
        risk={{ ...w.risk, exceeded: true }}
        statement={w.statement}
        notes={w.notes}
        tags={w.tags}
        groupName="Bayi"
        actions={<button type="button">Düzenle</button>}
        {...calls}
        testId="card"
      />
    );
    const card = screen.getByTestId("card");
    expect(
      within(card).getByRole("heading", { name: "Ada Ltd." })
    ).toBeTruthy();
    expect(screen.getByText("Holding A.Ş. (Kurumsal)")).toBeTruthy();
    expect(await screen.findByText("WhatsApp")).toBeTruthy();
    expect(screen.getByText("Fuar 2026")).toBeTruthy();
    expect(screen.getByText("30 gün vadeli")).toBeTruthy();
    expect(screen.getByText(/e-Fatura mükellefi/)).toBeTruthy();
    expect(screen.getByText("Önemli müşteri")).toBeTruthy();
    expect(within(card).getByText("Eski bayi")).toBeTruthy();
    expect(screen.getByText(/Vadesi geçen/)).toBeTruthy();
    expect(screen.getByText("Kullanılabilir")).toBeTruthy();
    expect(await violationsInBothThemes()).toEqual([]);

    fireEvent.click(screen.getByRole("tab", { name: /Yetkililer/ }));
    expect(calls.onTabChange).toHaveBeenCalledWith("persons");
    expect(screen.getByText("Bora")).toBeTruthy();
    expect(screen.getByText("01.01.2026 – devam ediyor")).toBeTruthy();
    expect(screen.getByText("başlangıçtan – 31.12.2026")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yetkili ekle" }));
    expect(calls.onAddPerson).toHaveBeenCalled();
    fireEvent.click(
      screen.getAllByRole("button", { name: "Düzenle" })[1] as HTMLElement
    );
    expect(calls.onEditPerson).toHaveBeenCalledWith(w.person.id);
    expect(await violationsInBothThemes()).toEqual([]);

    fireEvent.click(screen.getByRole("tab", { name: /Adresler/ }));
    const items = [...document.querySelectorAll(".hd-party-card__item")].map(
      (item) => item.className
    );
    expect(items).toEqual([
      "hd-party-card__item",
      "hd-party-card__item hd-party-card__item--depth-1",
      "hd-party-card__item hd-party-card__item--depth-2",
      "hd-party-card__item hd-party-card__item--depth-3",
    ]);
    expect(screen.getByText("Bölge: Anadolu")).toBeTruthy();
    expect(screen.getByText("Erişim notu: Kapıdan arayın")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Adres ekle" }));
    fireEvent.click(
      screen.getAllByRole("button", { name: "Düzenle" })[1] as HTMLElement
    );
    expect(calls.onAddAddress).toHaveBeenCalled();
    expect(calls.onEditAddress).toHaveBeenCalledWith(w.site.id);

    fireEvent.click(screen.getByRole("tab", { name: /Bağlantılar/ }));
    expect(screen.getByText("Araçlar")).toBeTruthy();
    expect(screen.getByText("Bildirim alır")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Bağlantı ekle" }));
    fireEvent.click(
      screen.getAllByRole("button", { name: "Düzenle" })[1] as HTMLElement
    );
    expect(calls.onAddLink).toHaveBeenCalled();
    expect(calls.onEditLink).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("tab", { name: /Notlar/ }));
    expect(screen.getByText(/Ödeme sözü: 20\.11\.2026 · 500,00/)).toBeTruthy();
    expect(screen.getByText("Ödeme sözü: 21.11.2026")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Not ekle" }));
    expect(calls.onAddNote).toHaveBeenCalled();
    expect(await violationsInBothThemes()).toEqual([]);

    fireEvent.click(screen.getByRole("tab", { name: /Hareketler/ }));
    expect(screen.getByText("F-1")).toBeTruthy();
  });

  test("a bare card: no limit, no movements, nothing added, a tab held by the screen", () => {
    const { store } = openStore();
    const bare = store.contacts.save({
      kind: "supplier",
      name: "Bora",
      openAccount: false,
    });
    const detail = store.contacts.detail(bare.id) as ContactDetail;
    const view = render(
      <ContactCard contact={detail} balances={[]} tab="summary" />
    );
    expect(screen.getByText("Hareket yok")).toBeTruthy();
    expect(screen.getByText("Peşin")).toBeTruthy();
    view.rerender(
      <ContactCard contact={detail} balances={[]} tab="movements" />
    );
    expect(screen.getByText("Bu carinin henüz hareketi yok.")).toBeTruthy();
    for (const [tab, empty] of [
      ["persons", "Yetkili eklenmemiş."],
      ["addresses", "Ek adres yok; kartın adresi kullanılıyor."],
      ["links", "Kişi bağlantısı yok."],
      ["notes", "Not yok."],
    ] as const) {
      view.rerender(<ContactCard contact={detail} balances={[]} tab={tab} />);
      expect(screen.getByText(empty)).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
    }
    // A balance of an account the card does not list is named by its currency; no limit, no line.
    const { store: other } = openStore();
    const cem = other.contacts.save({ kind: "customer", name: "Cem" });
    const account = (other.accounts.forContact(cem.id)[0] as { id: AccountId })
      .id;
    const balance = other.ledger.balance(account);
    view.rerender(
      <ContactCard
        contact={detail}
        balances={[balance]}
        risk={other.ledger.checkRisk(account)}
        tab="summary"
      />
    );
    expect(screen.getByText("TRY")).toBeTruthy();
    expect(screen.queryByText("Kullanılabilir")).toBeNull();
  });
});

describe("ContactForm", () => {
  const Harness = ({
    initial,
    onSubmit,
    ...rest
  }: {
    initial: ContactInput;
    onSubmit: (value: ContactInput) => void;
  } & Partial<Parameters<typeof ContactForm>[0]>) => {
    const [value, setValue] = useState(initial);
    return (
      <ContactForm
        value={value}
        onChange={setValue}
        onSubmit={onSubmit}
        {...rest}
      />
    );
  };
  const input = (name: string | RegExp) =>
    screen.getByRole("textbox", { name }) as HTMLInputElement;
  const type = (name: string | RegExp, text: string) =>
    fireEvent.change(input(name), { target: { value: text } });
  const choose = (field: string | RegExp, option: string) => {
    fireEvent.click(screen.getByRole("combobox", { name: field }));
    fireEvent.click(screen.getByRole("option", { name: option }));
  };

  test("fills a card, checks it and hands it over", async () => {
    const { store } = openStore();
    const vip = store.tags.save({ name: "VIP" });
    const late = store.tags.save({ name: "Geç öder" });
    const group = store.groups.save({ name: "Bayi" });
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(
      <Harness
        initial={{ kind: "customer", tagIds: [late.id], groupId: group.id }}
        onSubmit={onSubmit}
        onCancel={onCancel}
        tags={store.tags.list()}
        groups={store.groups.list()}
        errors={[{ field: "code", message: "Bu cari kodu kullanılıyor." }]}
      />
    );
    expect(screen.getByText("Bu cari kodu kullanılıyor.")).toBeTruthy();
    // Nothing typed: the title is asked for.
    fireEvent.click(screen.getByRole("button", { name: "Kaydet" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Unvanı yazın.")).toBeTruthy();
    expect(await violationsInBothThemes()).toEqual([]);

    type(/^Unvan/, "Ada Ltd.");
    type(/^Vergi \/ T\.C\. kimlik no/, "1000031676");
    type(/^Telefon/, "0532 123 45 67");
    type(/^Ülke/, "tr");
    type(/^Para birimi/, "usd");
    type(/^Risk limiti/, "1.250,50");
    type(/^İskonto/, "12,5");
    type(/^IBAN/, "TR33 0006 1005 1978 6457 8413 26");
    type(/^e-Fatura etiketi/, "urn:mail:pk@ada.com.tr");
    type(/^Not$/, "Önemli");
    choose(/^Tür/, "Tedarikçi");
    choose(/^Tercih kanalı/, "SMS");
    type(/^Kaynak/, "Tavsiye");
    choose(/^Limit aşılınca/, "Satışı engelle");
    choose(/^e-Fatura durumu/, "e-Fatura mükellefi");
    choose(/^Grup/, "–");
    choose(/^Vade kuralı/, "Ayın belirli günü");
    type(/^Gün/, "15");
    fireEvent.click(screen.getByRole("checkbox", { name: "VIP" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Geç öder" }));
    fireEvent.click(screen.getByRole("radio", { name: "Pasif" }));
    fireEvent.click(screen.getByRole("button", { name: "Kaydet" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "supplier",
        name: "Ada Ltd.",
        country: "TR",
        currency: "USD",
        creditLimit: 125_050,
        discountRate: 1_250,
        riskAction: "block",
        eInvoiceStatus: "einvoice",
        groupId: null,
        dueRule: { kind: "day-of-month", day: 15 },
        tagIds: [vip.id],
        status: "passive",
        notes: "Önemli",
        preferredChannel: "sms",
        source: "Tavsiye",
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "Vazgeç" }));
    expect(onCancel).toHaveBeenCalled();
  });

  test("a person's names, the due rules, a group, and unreadable numbers", () => {
    const { store } = openStore();
    const group = store.groups.save({ name: "Bayi" });
    const onSubmit = vi.fn();
    render(
      <Harness
        initial={{
          kind: "customer",
          currency: "XYZ",
          creditLimit: k(5_000),
          discountRate: 500 as never,
          dueRule: { kind: "days", days: 30 },
        }}
        onSubmit={onSubmit}
        groups={store.groups.list()}
        isSaving
      />
    );
    // A currency that is no code shows amounts in lira.
    expect(input(/^Risk limiti/).value).toBe("50,00");
    expect(input(/^İskonto/).value).toBe("5");
    expect(input(/^Gün/).value).toBe("30");
    fireEvent.click(screen.getByRole("radio", { name: "Gerçek kişi" }));
    type(/^Ad(?!res)/, "Ada");
    type(/^Soyad/, "Yılmaz");
    choose(/^Grup/, "Bayi");
    choose(/^Vade kuralı/, "Ay sonundan gün sonra");
    type(/^Gün/, "");
    type(/^Risk limiti/, "abc");
    type(/^İskonto/, "x");
    type(/^Para birimi/, "TRY");
    fireEvent.submit(
      screen
        .getByRole("button", { name: /Kaydet/ })
        .closest("form") as HTMLFormElement
    );
    expect(onSubmit).not.toHaveBeenCalled();
    type(/^Risk limiti/, "");
    type(/^İskonto/, "");
    choose(/^Vade kuralı/, "Peşin");
    expect(screen.queryByRole("textbox", { name: /^Gün/ })).toBeNull();
    fireEvent.submit(
      screen
        .getByRole("button", { name: /Kaydet/ })
        .closest("form") as HTMLFormElement
    );
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: "person",
        firstName: "Ada",
        lastName: "Yılmaz",
        groupId: group.id,
        dueRule: null,
        creditLimit: null,
        discountRate: 0,
      })
    );
  });

  test("a draft without the optional parts starts empty", () => {
    render(
      <Harness
        initial={{
          kind: "customer",
          dueRule: { kind: "day-of-month", day: 5 },
        }}
        onSubmit={vi.fn()}
      />
    );
    expect(input(/^Risk limiti/).value).toBe("");
    expect(input(/^İskonto/).value).toBe("");
    expect(input(/^Gün/).value).toBe("5");
    expect(screen.queryByRole("group", { name: "Etiketler" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Vazgeç" })).toBeNull();
  });
});

describe("the screens' quieter states", () => {
  test("a card without edit buttons, a limit not passed, places out of order", () => {
    const w = world();
    const detail: ContactDetail = {
      ...w.detail,
      addresses: [...w.detail.addresses].reverse(),
      links: w.detail.links.map((link) => ({
        ...link,
        startsOn: null,
        endsOn: null,
        notify: false,
        note: "",
      })),
    };
    const view = render(
      <ContactCard
        contact={detail}
        balances={w.balances}
        risk={{ ...w.risk, exceeded: false }}
        tab="summary"
      />
    );
    // Only the overdue balance is marked; the available limit reads as normal.
    expect(document.querySelectorAll(".hd-party-card__overdue")).toHaveLength(
      1
    );
    for (const tab of ["persons", "addresses", "links"] as const) {
      view.rerender(
        <ContactCard
          contact={detail}
          balances={w.balances}
          risk={w.risk}
          tab={tab}
        />
      );
      expect(screen.queryByRole("button", { name: "Düzenle" })).toBeNull();
    }
    expect(screen.queryByText("Bildirim alır")).toBeNull();
  });

  test("the form's address and a draft without tags", () => {
    const { store } = openStore();
    store.tags.save({ name: "VIP" });
    const onChange = vi.fn();
    render(
      <ContactForm
        value={{ kind: "customer" }}
        onChange={onChange}
        onSubmit={vi.fn()}
        tags={store.tags.list()}
      />
    );
    fireEvent.change(screen.getByRole("textbox", { name: /^Adres/ }), {
      target: { value: "Bağdat Cad." },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      kind: "customer",
      address: "Bağdat Cad.",
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "VIP" }));
    expect(onChange).toHaveBeenLastCalledWith({
      kind: "customer",
      tagIds: [store.tags.list()[0]?.id],
    });
  });
});
