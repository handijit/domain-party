import { defineTable, schemaTable } from "@handijitcom/data";
import type { TableSpec } from "@handijitcom/data";

const PREFIX = "party_";

// The module's tables as `@handijitcom/data`'s table registry knows them (data contract §1, §14):
// the class of each, its columns with their types and scales, the bond column of the ledgers
// and the fields folded into `search`. The store, the sync, the export archive and the contract
// gate read these declarations; `PARTY_SCHEMA_V1_SQL` makes the same tables.

const group = defineTable({
  name: "party_group",
  prefix: PREFIX,
  class: "main",
  columns: {
    name: { type: "text", specName: "grup_adi" },
    name_key: { type: "text", businessKey: "name" },
    name_sort: { type: "text" },
  },
  description:
    "A contact group (bayi, perakende); its name is unique among live groups.",
});

const tag = defineTable({
  name: "party_tag",
  prefix: PREFIX,
  class: "main",
  columns: {
    name: { type: "text", specName: "etiket" },
    name_key: { type: "text", businessKey: "name" },
    name_sort: { type: "text" },
    tone: { type: "text" },
  },
  description: "A free label on contacts; its name is unique among live tags.",
});

const contact = defineTable({
  name: "party_contact",
  prefix: PREFIX,
  class: "main",
  columns: {
    kind: { type: "text", specName: "tur" },
    entity: { type: "text", specName: "kisi_turu" },
    code: { type: "text", specName: "cari_kodu" },
    code_key: { type: "text", businessKey: "code" },
    name: { type: "text", specName: "unvan" },
    name_key: { type: "text" },
    name_sort: { type: "text" },
    code_sort: { type: "text" },
    city_sort: { type: "text" },
    first_name: { type: "text", specName: "ad" },
    last_name: { type: "text", specName: "soyad" },
    tax_office: { type: "text", specName: "vergi_dairesi" },
    tax_number: { type: "text", specName: "vergi_no" },
    phone: { type: "text", specName: "telefon" },
    phone_e164: { type: "text" },
    email: { type: "text", specName: "eposta" },
    address: { type: "text", specName: "adres" },
    district: { type: "text", specName: "ilce" },
    city: { type: "text", specName: "il" },
    country: { type: "text", specName: "ulke" },
    postal_code: { type: "text", specName: "posta_kodu" },
    iban: { type: "text", specName: "iban" },
    currency: { type: "text", specName: "para_birimi" },
    due_rule: { type: "text", nullable: true, specName: "vade_kurali" },
    due_value: { type: "integer", nullable: true, specName: "vade_gun" },
    credit_limit: {
      type: "integer",
      nullable: true,
      scale: "kurus",
      specName: "risk_limiti",
    },
    risk_action: { type: "text", specName: "risk_davranisi" },
    discount_rate: { type: "integer", scale: "pct2", specName: "iskonto" },
    einvoice_status: { type: "text", specName: "efatura_durumu" },
    einvoice_alias: { type: "text", specName: "efatura_etiketi" },
    despatch_alias: { type: "text", specName: "eirsaliye_etiketi" },
    einvoice_checked_at: { type: "instant", nullable: true },
    group_id: {
      type: "id",
      nullable: true,
      references: "party_group",
      specName: "grup_id",
    },
    notes: { type: "text", specName: "notlar" },
    status: { type: "text", specName: "durum" },
    parent_id: {
      type: "id",
      nullable: true,
      references: "party_contact",
      specName: "ust_hesap_id",
    },
    parent_kind: { type: "text", nullable: true, specName: "ust_hesap_turu" },
    tax_profile: { type: "text", specName: "vergi_profili" },
    language: { type: "text", specName: "dil" },
    roles: { type: "json", specName: "roller" },
    lifecycle: { type: "text", nullable: true, specName: "yasam_dongusu" },
    person_no: { type: "text", specName: "kisi_no" },
    person_no_key: { type: "text", businessKey: "person_no" },
    card_no: { type: "text", businessKey: true, specName: "kart_no" },
    qr_code: { type: "text", businessKey: true, specName: "qr_kodu" },
    birth_date: { type: "date", nullable: true, specName: "dogum_tarihi" },
    parts_changes: { type: "integer" },
    preferred_channel: { type: "text", specName: "tercih_kanali" },
    source: { type: "text", specName: "kaynak" },
  },
  search: [
    "name",
    "code",
    "tax_number",
    "phone",
    "phone_e164",
    "email",
    "city",
    "person_no",
    "card_no",
  ],
  description:
    "A contact (kişi): a person, firm or household with its card; the defaults of its new accounts.",
});

const person = defineTable({
  name: "party_contact_person",
  prefix: PREFIX,
  class: "main",
  columns: {
    contact_id: { type: "id", references: "party_contact" },
    name: { type: "text", specName: "ad_soyad" },
    name_key: { type: "text" },
    title: { type: "text", specName: "gorev" },
    phone: { type: "text", specName: "telefon" },
    phone_e164: { type: "text" },
    email: { type: "text", specName: "eposta" },
    preferred_channel: { type: "text", specName: "tercih_kanal" },
    is_reconciliation: { type: "boolean", specName: "mutabakat_yetkilisi" },
    is_invoice: { type: "boolean", specName: "fatura_yetkilisi" },
    notes: { type: "text", specName: "notlar" },
    starts_on: { type: "date", nullable: true, specName: "baslangic" },
    ends_on: { type: "date", nullable: true, specName: "bitis" },
    location_id: {
      type: "id",
      nullable: true,
      references: "party_contact_address",
      specName: "lokasyon_id",
    },
  },
  search: ["name", "phone", "phone_e164", "email"],
  description:
    "A contact's person (yetkili) for a period, with an E.164 phone for caller recognition.",
});

const address = defineTable({
  name: "party_contact_address",
  prefix: PREFIX,
  class: "main",
  columns: {
    contact_id: { type: "id", references: "party_contact" },
    parent_id: {
      type: "id",
      nullable: true,
      references: "party_contact_address",
      specName: "ust_lokasyon_id",
    },
    label: { type: "text", specName: "adres_adi" },
    address: { type: "text", specName: "adres" },
    neighborhood: { type: "text", specName: "mahalle" },
    district: { type: "text", specName: "ilce" },
    city: { type: "text", specName: "il" },
    country: { type: "text", specName: "ulke" },
    postal_code: { type: "text", specName: "posta_kodu" },
    region: { type: "text", specName: "bolge" },
    coordinates: { type: "text", specName: "koordinat" },
    access_note: { type: "text", specName: "erisim_notu" },
    is_delivery: { type: "boolean", specName: "teslimat_adresi" },
    is_invoice: { type: "boolean", specName: "fatura_adresi" },
    kind: { type: "text", specName: "lokasyon_turu" },
  },
  search: ["label", "address", "neighborhood", "district", "city", "region"],
  description:
    "A contact's location (lokasyon): a further address, a node of its location tree.",
});

const link = defineTable({
  name: "party_contact_link",
  prefix: PREFIX,
  class: "main",
  columns: {
    contact_id: {
      type: "id",
      references: "party_contact",
      specName: "kisi_id",
    },
    related_id: {
      type: "id",
      references: "party_contact",
      specName: "bagli_kisi_id",
    },
    kind: { type: "text", specName: "baglanti_turu" },
    notify: { type: "boolean", specName: "bildirim_alir" },
    starts_on: { type: "date", nullable: true, specName: "baslangic" },
    ends_on: { type: "date", nullable: true, specName: "bitis" },
    note: { type: "text", specName: "not" },
    can_be_informed: { type: "boolean", specName: "bilgi_alabilir" },
    can_consent: { type: "boolean", specName: "riza_verebilir" },
    is_payer: { type: "boolean", specName: "odeyen" },
    is_primary: { type: "boolean", specName: "iletisim_kisisi" },
  },
  description:
    "A bond between two contacts (veli, hane, firma çalışanı) for a period.",
});

const contactTag = defineTable({
  name: "party_contact_tag",
  prefix: PREFIX,
  class: "main",
  columns: {
    contact_id: { type: "id", references: "party_contact" },
    tag_id: { type: "id", references: "party_tag" },
  },
  description: "A tag on a contact; one live row per contact and tag.",
});

const note = defineTable({
  name: "party_note",
  prefix: PREFIX,
  class: "main",
  columns: {
    contact_id: { type: "id", references: "party_contact" },
    at: { type: "instant", specName: "zaman" },
    user_id: { type: "text", nullable: true, specName: "kullanici_id" },
    text: { type: "text", specName: "not" },
    promise_date: { type: "date", nullable: true, specName: "soz_tarihi" },
    promise_amount: {
      type: "integer",
      nullable: true,
      scale: "kurus",
      specName: "soz_tutari",
    },
    currency: { type: "text", specName: "para_birimi" },
    channel: { type: "text", specName: "kanal" },
    outcome: { type: "text", specName: "sonuc" },
    permission: { type: "text", specName: "izin_anahtari" },
  },
  description:
    "A dated note or talk on a contact, with an optional payment promise and the permission that hides it.",
});

const account = defineTable({
  name: "party_account",
  prefix: PREFIX,
  class: "main",
  columns: {
    contact_id: {
      type: "id",
      references: "party_contact",
      specName: "kisi_id",
    },
    code: { type: "text", specName: "hesap_kodu" },
    code_key: { type: "text", businessKey: "code" },
    code_sort: { type: "text" },
    name: { type: "text", specName: "hesap_adi" },
    currency: { type: "text", specName: "para_birimi" },
    due_rule: { type: "text", nullable: true, specName: "vade_kurali" },
    due_value: { type: "integer", nullable: true, specName: "vade_gun" },
    credit_limit: {
      type: "integer",
      nullable: true,
      scale: "kurus",
      specName: "risk_limiti",
    },
    risk_action: { type: "text", specName: "risk_davranisi" },
    status: { type: "text", specName: "durum" },
    kind: { type: "text", nullable: true, specName: "hesap_turu" },
    responsible_id: {
      type: "id",
      nullable: true,
      references: "party_contact",
      specName: "sorumlu_kisi_id",
    },
  },
  search: ["code", "name"],
  description:
    "A cari hesap: a contact's account in one currency, with its due rule and credit limit.",
});

const member = defineTable({
  name: "party_account_member",
  prefix: PREFIX,
  class: "main",
  columns: {
    account_id: {
      type: "id",
      references: "party_account",
      specName: "hesap_id",
    },
    contact_id: {
      type: "id",
      references: "party_contact",
      specName: "kisi_id",
    },
    role: { type: "text", specName: "rol" },
    starts_on: { type: "date", nullable: true, specName: "baslangic" },
    ends_on: { type: "date", nullable: true, specName: "bitis" },
  },
  description:
    "Another contact answerable for an account's debt (family, household, a firm's employee).",
});

const movement = defineTable({
  name: "party_movement",
  prefix: PREFIX,
  class: "ledger",
  columns: {
    account_id: {
      type: "id",
      references: "party_account",
      specName: "hesap_id",
    },
    date: { type: "date", specName: "tarih" },
    due_date: { type: "date", specName: "vade" },
    kind: { type: "text", specName: "islem_turu" },
    side: { type: "text", specName: "borc_alacak" },
    amount: { type: "integer", scale: "kurus", specName: "tutar" },
    currency: { type: "text", specName: "para_birimi" },
    rate: { type: "integer", scale: "rate6", specName: "kur" },
    rate_date: { type: "date", nullable: true, specName: "kur_tarihi" },
    amount_base: { type: "integer", scale: "kurus", specName: "tl_tutar" },
    source_type: { type: "text", nullable: true, specName: "kaynak_turu" },
    source_id: { type: "text", nullable: true, specName: "kaynak_id" },
    reference: { type: "text", specName: "belge_no" },
    description: { type: "text", specName: "aciklama" },
    origin: { type: "text" },
    reversal_of: {
      type: "id",
      nullable: true,
      references: "party_movement",
      specName: "ters_kayit_id",
    },
    reversed_by: {
      type: "id",
      nullable: true,
      references: "party_movement",
      link: true,
    },
    created_by: { type: "text", nullable: true, specName: "olusturan" },
    part_id: { type: "text", nullable: true },
    counts_from: { type: "date", nullable: true },
  },
  description:
    "The ledger: movements written to an account, only ever added; a mistake is reversed.",
});

// An allocation's amounts are in its account's currency (data contract §7.1), so the table
// names the table its currency is kept in (read by the contract gate) instead of a copy of it.
const allocationSpec = {
  name: "party_allocation",
  prefix: PREFIX,
  class: "ledger",
  currencyOf: "party_account",
  columns: {
    account_id: {
      type: "id",
      references: "party_account",
      specName: "hesap_id",
    },
    debit_id: { type: "id", references: "party_movement" },
    credit_id: { type: "id", references: "party_movement" },
    amount: { type: "integer", scale: "kurus", specName: "tutar" },
    date: { type: "date", specName: "tarih" },
    debit_base: { type: "integer", scale: "kurus" },
    credit_base: { type: "integer", scale: "kurus" },
    reversal_of: {
      type: "id",
      nullable: true,
      references: "party_allocation",
    },
    reversed_by: {
      type: "id",
      nullable: true,
      references: "party_allocation",
      link: true,
    },
    created_by: { type: "text", nullable: true },
  },
  description:
    "A debit matched with a credit of one account (kapama), with the lira value of each part; taken back by a reversing row.",
} satisfies TableSpec & { currencyOf: string };
const allocation = defineTable(allocationSpec);

const itemDue = defineTable({
  name: "party_item_due",
  prefix: PREFIX,
  class: "main",
  columns: {
    movement_id: { type: "id", references: "party_movement" },
    account_id: {
      type: "id",
      references: "party_account",
      specName: "hesap_id",
    },
    due_on: { type: "date", specName: "odeme_tarihi" },
    parts: { type: "json", nullable: true, specName: "odeme_parcalari" },
  },
  description:
    "The payment day (vade) agreed for an open debt: one live row per movement, moved to the debt's new movement when its amount is set again; the parts it is due in, when it is due on several days.",
});

const balance = defineTable({
  name: "party_balance",
  prefix: PREFIX,
  class: "derived",
  key: ["account_id"],
  columns: {
    account_id: { type: "id", references: "party_account" },
    currency: { type: "text" },
    debit: { type: "integer", scale: "kurus" },
    credit: { type: "integer", scale: "kurus" },
    debit_base: { type: "integer", scale: "kurus" },
    credit_base: { type: "integer", scale: "kurus" },
  },
  description:
    "An account's totals, rebuilt from its movements on every computer (never synced).",
});

const openItem = defineTable({
  name: "party_open_item",
  prefix: PREFIX,
  class: "derived",
  key: ["movement_id"],
  columns: {
    movement_id: { type: "id", references: "party_movement" },
    account_id: { type: "id", references: "party_account" },
    currency: { type: "text" },
    open_amount: { type: "integer", scale: "kurus", specName: "acik_tutar" },
    side: { type: "text" },
    date: { type: "date" },
    due_date: { type: "date" },
    kind: { type: "text" },
  },
  description:
    "What a movement has not yet matched, with the movement's own side, days and kind, rebuilt from the movements and allocations (never synced).",
});

const duePart = defineTable({
  name: "party_due_part",
  prefix: PREFIX,
  class: "derived",
  key: ["movement_id", "due_on"],
  columns: {
    movement_id: { type: "id", references: "party_movement" },
    due_on: { type: "date" },
    amount: { type: "integer", scale: "kurus" },
    after: { type: "integer", scale: "kurus" },
  },
  description:
    "The parts a debt is due in, one by one, and what those due after each hold together; written by the triggers of party_item_due (never synced).",
});

const paymentStat = defineTable({
  name: "party_payment_stat",
  prefix: PREFIX,
  class: "derived",
  key: ["account_id"],
  columns: {
    account_id: { type: "id", references: "party_account" },
    as_of: { type: "date" },
    closed_count: { type: "integer" },
    average_delay_tenths: { type: "integer", nullable: true },
    average_term_tenths: { type: "integer", nullable: true },
    median_delay_tenths: { type: "integer", nullable: true },
    trend_tenths: { type: "integer", nullable: true },
    last_closed_on: { type: "date", nullable: true },
  },
  description:
    "An account's payment figures for a day (paymentStats' cache, in tenths of a day), rebuilt from the allocations (never synced).",
});

/**
 * The module's tables (data contract §1): register them with `@handijitcom/data`'s
 * `createTableRegistry` after `DATA_TABLES`. `schema` is the version table `migratePartySchema`
 * keeps.
 */
const PARTY_TABLES = Object.freeze({
  group,
  tag,
  contact,
  person,
  address,
  link,
  contactTag,
  note,
  account,
  member,
  movement,
  allocation,
  itemDue,
  balance,
  openItem,
  duePart,
  paymentStat,
  schema: schemaTable(PREFIX),
});

export { PARTY_TABLES };
