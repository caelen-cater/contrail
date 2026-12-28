import { DurableObject } from "cloudflare:workers";
import { CODE_REST, SqlCodes, type CodeGrant, type CodeStore, type Sql } from "@contrail/relay-core";
import { clock, type Env } from "./env.ts";
import { workerLog } from "./log.ts";
import type { TurnLedger, TurnShare } from "./turn.ts";

const MEASURE_EVERY = 5 * 60_000;

/**
 * How long a code may stay after its rest is over, and so the least time between two times of clearing up. Each of
 * them is a request and a row, for all displays together. README.md says when things are gone.
 */
const LATE = 5 * 60_000;
const REST = CODE_REST * 1000;
const DAY = 86_400_000;

interface Traffic {
  readonly month: string;
  readonly bytes: number;
  /** When it was last asked for, whether or not an answer came. */
  readonly asked: number;
}

/** What has to be known in one place: who has which code, and how much TURN has been given out. */
export class ContrailRegistry extends DurableObject<Env> implements Omit<CodeStore, "longest">, TurnLedger {
  readonly #sql: Sql;
  readonly #codes: SqlCodes;
  #sweepAt: number | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#sql = {
      all: (query, ...values) => ctx.storage.sql.exec(query, ...values).toArray(),
      transaction: (work) => ctx.storage.transactionSync(work),
    };
    this.#codes = new SqlCodes(this.#sql, clock);
    // `who` is a device, the number that stands for an address, or nothing for everybody together.
    this.#sql.all(
      `CREATE TABLE IF NOT EXISTS credentials (
        day TEXT NOT NULL,
        who TEXT NOT NULL,
        given INTEGER NOT NULL,
        PRIMARY KEY (day, who)
      ) WITHOUT ROWID`,
    );
    void ctx.blockConcurrencyWhile(async () => {
      this.#sweepAt = await ctx.storage.getAlarm();
    });
  }

  keep(device: string, code: string): CodeGrant | null {
    this.#sweepBy(clock.now() + REST + LATE);
    return this.#codes.keep(device, code);
  }

  pick(device: string, replace: boolean): CodeGrant {
    this.#sweepBy(clock.now() + REST + LATE);
    return this.#codes.pick(device, replace);
  }

  resolve(code: string): string | null {
    return this.#codes.resolve(code);
  }

  codeLength(): { length: number; mayGrow: boolean } {
    return { length: this.#codes.longest(), mayGrow: this.#codes.mayGrow() };
  }

  share(device: string, address: string): TurnShare {
    const today = new Date(clock.now()).toISOString().slice(0, 10);
    const month = today.slice(0, 7);
    const allowed = this.#sql.transaction(() => this.#give(today, device, address));
    this.#sweepBy(Date.parse(today) + DAY);
    if (!this.env.TURN_ANALYTICS_TOKEN) return { allowed, measure: null };

    const known = this.#traffic(month);
    const isOld = clock.now() - known.asked >= MEASURE_EVERY;
    if (isOld) this.ctx.storage.kv.put<Traffic>("traffic", { ...known, asked: clock.now() });
    return { allowed: allowed && known.bytes < this.#mostBytes, measure: isOld ? month : null };
  }

  measured(month: string, bytes: number): void {
    const before = this.#traffic(month);
    this.ctx.storage.kv.put<Traffic>("traffic", { ...before, bytes });
    if (before.bytes < this.#mostBytes && bytes >= this.#mostBytes) this.#warn("turn_traffic_used_up", { month, bytes });
  }

  /** Clears away what is over, and comes back for the rest of it. With nothing left there is no next time. */
  override alarm(): void {
    this.#sweepAt = null;
    const now = clock.now();
    const codesDue = this.#codes.sweep();
    // A code that ends from now on is not due before the later of these two, so no new end has to move the alarm.
    if (codesDue !== null) this.#sweepBy(Math.min(Math.max(codesDue, now + LATE), now + REST + LATE));

    const today = new Date(now).toISOString().slice(0, 10);
    this.#forget(today);
    const [left] = this.#sql.all("SELECT COUNT(*) AS days, TOTAL(who <> '') AS people FROM credentials");
    if (Number(left!["people"]) > 0) this.#sweepBy(Date.parse(today) + DAY);
    // Date.UTC counts months from 0, so this one's number is the next one's.
    else if (Number(left!["days"]) > 0) this.#sweepBy(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7))));
  }

  #sweepBy(time: number): void {
    if (this.#sweepAt !== null && this.#sweepAt <= time) return;
    this.#sweepAt = time;
    void this.ctx.storage.setAlarm(time);
  }

  /** Of days that are over, only what everybody got together still matters, until the end of the month. */
  #forget(today: string): void {
    this.#sql.all("DELETE FROM credentials WHERE day < ? AND (who <> '' OR day < ?)", today, `${today.slice(0, 7)}-01`);
  }

  get #mostBytes(): number {
    return this.env.TURN_GIGABYTES_PER_MONTH * 1e9;
  }

  #traffic(month: string): Traffic {
    const known = this.ctx.storage.kv.get<Traffic>("traffic");
    return known?.month === month ? known : { month, bytes: 0, asked: 0 };
  }

  /** Counts one credential, if there is one left for the device, for its address, for today and for the month. */
  #give(today: string, device: string, address: string): boolean {
    const {
      TURN_CREDENTIALS_PER_DEVICE_AND_DAY: perDevice,
      TURN_CREDENTIALS_PER_ADDRESS_AND_DAY: perAddress,
      TURN_CREDENTIALS_PER_DAY: daily,
      TURN_CREDENTIALS_PER_MONTH: monthly,
    } = this.env;
    this.#forget(today);
    const [before] = this.#sql.all("SELECT TOTAL(given) AS given FROM credentials WHERE day < ?", today);
    const earlier = Number(before!["given"]);
    const most = Math.min(daily, monthly - earlier);
    const given = this.#given(today, "");
    if (given >= most || this.#given(today, device) >= perDevice || this.#given(today, address) >= perAddress) return false;
    for (const who of ["", device, address]) {
      this.#sql.all("INSERT INTO credentials (day, who, given) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET given = given + 1", today, who);
    }
    if (given + 1 === most) this.#warn("turn_credentials_used_up", { day: today, given: most, month: earlier + most });
    return true;
  }

  #given(day: string, who: string): number {
    const [row] = this.#sql.all("SELECT given FROM credentials WHERE day = ? AND who = ?", day, who);
    return Number(row?.["given"] ?? 0);
  }

  #warn(event: string, fields: Record<string, string | number>): void {
    workerLog(this.env.LOG_LEVEL)("warn", event, fields);
  }
}

/** The one registry. It is made in the middle of the network's traffic, not where the first device happens to be. */
export function registry({ CONTRAIL_REGISTRY: registries }: Env): DurableObjectStub<ContrailRegistry> {
  return registries.getByName("contrail", { locationHint: "enam" });
}
