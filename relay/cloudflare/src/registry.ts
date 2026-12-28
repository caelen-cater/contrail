import { DurableObject } from "cloudflare:workers";
import { SqlCodes, type CodeGrant, type CodeStore, type Sql } from "@contrail/relay-core";
import { clock, type Env } from "./env.ts";
import { workerLog } from "./log.ts";
import type { TurnLedger, TurnShare } from "./turn.ts";

const MEASURE_EVERY = 5 * 60_000;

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
  }

  keep(device: string, code: string): CodeGrant | null {
    return this.#codes.keep(device, code);
  }

  pick(device: string, replace: boolean): CodeGrant {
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
    const allowed = this.#sql.transaction(() => this.#give(today, `${month}-01`, device, address));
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

  get #mostBytes(): number {
    return this.env.TURN_GIGABYTES_PER_MONTH * 1e9;
  }

  #traffic(month: string): Traffic {
    const known = this.ctx.storage.kv.get<Traffic>("traffic");
    return known?.month === month ? known : { month, bytes: 0, asked: 0 };
  }

  /** Counts one credential, if there is one left for the device, for its address, for today and for the month. */
  #give(today: string, first: string, device: string, address: string): boolean {
    const {
      TURN_CREDENTIALS_PER_DEVICE_AND_DAY: perDevice,
      TURN_CREDENTIALS_PER_ADDRESS_AND_DAY: perAddress,
      TURN_CREDENTIALS_PER_DAY: daily,
      TURN_CREDENTIALS_PER_MONTH: monthly,
    } = this.env;
    // Of days that are over, only what everybody got together still matters, until the end of the month.
    this.#sql.all("DELETE FROM credentials WHERE day < ? AND (who <> '' OR day < ?)", today, first);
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
