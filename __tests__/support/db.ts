import { DatabaseSync } from "node:sqlite";

import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import type { DataContext, WriteEvent } from "@handijitcom/data/sqlite";
import { asKurus, asRate6 } from "@handijitcom/decimal";
import type { Kurus, Rate6 } from "@handijitcom/decimal";

import type { PartyStoreOptions } from "../../lib/sqlite";
import { createPartyStore, migratePartySchema } from "../../lib/sqlite";

/** Thursday 12 November 2026, 10:00 in Istanbul. */
const NOW = Date.parse("2026-11-12T07:00:00.000Z");

/** A fresh in-memory database with data's tables and this module's. */
const openDb = (): DatabaseSync => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  migrateDataTables(db);
  migratePartySchema(db);
  return db;
};

/**
 * The store over a fresh database, a clock at `start` that moves 1 ms a read (or to where a test
 * sets it with `setNow`), signed in as `actor`.
 */
const openStore = (
  options: PartyStoreOptions = {},
  {
    actor = "u1" as string | null,
    start = NOW,
    beforeWrite,
  }: {
    actor?: string | null;
    start?: number;
    beforeWrite?: (event: WriteEvent) => void;
  } = {}
) => {
  const db = openDb();
  let now = start;
  const data: DataContext = createDataContext(db, {
    now: () => (now += 1),
    actor: () => actor,
    ...(beforeWrite === undefined ? {} : { beforeWrite }),
  });
  const store = createPartyStore(data, options);
  /** Moves the clock to an instant (UTC text). */
  const setNow = (instant: string): void => {
    now = Date.parse(instant);
  };
  return { db, data, store, setNow };
};

/** An amount in kuruş. */
const k = (value: number): Kurus => asKurus(value);

/** A rate at six decimals. */
const r = (value: number): Rate6 => asRate6(value);

/** A well-formed id no record has (UUIDv7 text, numbered). */
const sourceId = <T extends string = string>(n: number): T =>
  `0193a3c4-7e21-7a3b-9c4d-${String(n).padStart(12, "0")}` as T;

export { k, NOW, openDb, openStore, r, sourceId };
