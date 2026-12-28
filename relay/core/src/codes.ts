import { CODE_REST, CODE_TTL } from "./config.ts";
import type { Clock, CodeGrant, CodeStore } from "./host.ts";

/** The little of SQLite that both bun:sqlite and a Durable Object's `ctx.storage.sql` offer. */
export interface Sql {
  all(query: string, ...values: readonly (string | number)[]): readonly Readonly<Record<string, unknown>>[];
  transaction<T>(work: () => T): T;
}

/** Characters that only the two devices know. The relay never sees them. */
export const SECRET_HALF = 4;
export const CODE_ALPHABET = "23456789ACDEFGHJKMNPQRTVWXY";
const SHORTEST = 2;

export function isPublicHalf(text: string): boolean {
  return /^[2-9AC-HJKMNP-RTV-Y]{2,12}$/.test(text);
}

function randomCode(length: number): string {
  let code = "";
  while (code.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      // 243 is the largest multiple of 27 in a byte. Going on would favour the first characters.
      if (byte < 243 && code.length < length) code += CODE_ALPHABET[byte % 27];
    }
  }
  return code;
}

/**
 * Allocation of public halves (PROTOCOL.md section 5.3).
 *
 * A row is a code that is not free. It resolves until `ends`, and rests for
 * `CODE_REST` after that. `released` marks one its device has given up, which
 * therefore cannot be renewed, unlike one that has only run out.
 */
export class SqlCodes implements CodeStore {
  constructor(
    private readonly sql: Sql,
    private readonly clock: Clock,
    private readonly ttl = CODE_TTL,
    private readonly rest = CODE_REST,
  ) {
    sql.all(
      `CREATE TABLE IF NOT EXISTS codes (
        code TEXT PRIMARY KEY,
        length INTEGER NOT NULL,
        device TEXT NOT NULL,
        ends INTEGER NOT NULL,
        released INTEGER NOT NULL DEFAULT 0
      )`,
    );
    sql.all("CREATE INDEX IF NOT EXISTS codes_device ON codes (device)");
    sql.all("CREATE INDEX IF NOT EXISTS codes_length ON codes (length)");
    // A display renews its code every five minutes. With an index on `ends` that would write two rows, not one.
    sql.all("DROP INDEX IF EXISTS codes_ends");
  }

  keep(device: string, code: string): CodeGrant | null {
    return this.sql.transaction(() => {
      const current = this.#current(device);
      if (current !== null) return this.#extend(current);
      const [own] = this.sql.all(
        "SELECT code FROM codes WHERE code = ? AND device = ? AND released = 0 AND ends > ?",
        code,
        device,
        this.clock.now() - this.rest * 1000,
      );
      return own ? this.#extend(code) : null;
    });
  }

  pick(device: string, replace: boolean): CodeGrant {
    return this.sql.transaction(() => {
      this.#purge();
      const current = this.#current(device);
      if (current !== null && !replace) return this.#extend(current);
      const now = this.clock.now();
      this.sql.all("UPDATE codes SET released = 1, ends = MIN(ends, ?) WHERE device = ?", now, device);
      const code = this.#free();
      this.sql.all(
        "INSERT INTO codes (code, length, device, ends) VALUES (?, ?, ?, ?)",
        code,
        code.length,
        device,
        now + this.ttl * 1000,
      );
      return { code, ttl: this.ttl };
    });
  }

  resolve(code: string): string | null {
    const [row] = this.sql.all(
      "SELECT device FROM codes WHERE code = ? AND released = 0 AND ends > ?",
      code,
      this.clock.now(),
    );
    return row ? String(row["device"]) : null;
  }

  longest(): number {
    return Number(this.sql.all("SELECT MAX(length) AS longest FROM codes")[0]?.["longest"] ?? SHORTEST);
  }

  /** Whether a code longer than `longest()` could be given out within a minute or so. */
  mayGrow(): boolean {
    const length = this.longest();
    return this.#taken(length) * 4 >= CODE_ALPHABET.length ** length;
  }

  /** Forgets the codes whose rest is over. Returns when the next one's will be, or null when no code is left. */
  sweep(): number | null {
    this.#purge();
    const ends = this.sql.all("SELECT MIN(ends) AS ends FROM codes")[0]?.["ends"] ?? null;
    return ends === null ? null : Number(ends) + this.rest * 1000;
  }

  #current(device: string): string | null {
    const [row] = this.sql.all(
      "SELECT code FROM codes WHERE device = ? AND released = 0 AND ends > ?",
      device,
      this.clock.now(),
    );
    return row ? String(row["code"]) : null;
  }

  #extend(code: string): CodeGrant {
    this.sql.all("UPDATE codes SET ends = ? WHERE code = ?", this.clock.now() + this.ttl * 1000, code);
    return { code, ttl: this.ttl };
  }

  #free(): string {
    let length = SHORTEST;
    while (this.#taken(length) * 2 >= CODE_ALPHABET.length ** length) length++;
    for (;;) {
      const code = randomCode(length);
      if (this.sql.all("SELECT 1 FROM codes WHERE code = ?", code).length === 0) return code;
    }
  }

  #taken(length: number): number {
    return Number(this.sql.all("SELECT COUNT(*) AS taken FROM codes WHERE length = ?", length)[0]?.["taken"] ?? 0);
  }

  #purge(): void {
    this.sql.all("DELETE FROM codes WHERE ends <= ?", this.clock.now() - this.rest * 1000);
  }
}
