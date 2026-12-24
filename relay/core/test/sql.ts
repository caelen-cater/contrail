import { Database } from "bun:sqlite";
import type { Sql } from "../src/index.ts";

export function memorySql(): Sql {
  const db = new Database(":memory:", { strict: true });
  return {
    all: (query, ...values) => db.query(query).all(...values) as Record<string, unknown>[],
    transaction: (work) => db.transaction(work)(),
  };
}
