import { Database } from "bun:sqlite";
import type { Sql } from "@contrail/relay-core";

export interface Store extends Sql {
  close(): void;
}

export function openStore(path: string): Store {
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  // A code that was handed out has to be there after a power cut too.
  db.run("PRAGMA synchronous = FULL");
  db.run("PRAGMA busy_timeout = 5000");
  return {
    all: (query, ...values) => db.query(query).all(...values) as Record<string, unknown>[],
    transaction: (work) => db.transaction(work).immediate(),
    close: () => db.close(),
  };
}
