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
export class ContrailRegistry extends DurableObject<Env> implements CodeStore, TurnLedger {
  readonly #sql: Sql;
  readonly #codes: SqlCodes;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#sql = {
      all: (query, ...values) => ctx.storage.sql.exec(query, ...values).toArray(),
      transaction: (work) => ctx.storage.transactionSync(work),
    };
    this.#codes = new SqlCodes(this.#sql, clock);
    // A month, or a day and a device. The month's row has no device.
    this.#sql.all(
      `CREATE TABLE IF NOT EXISTS turn (
        period TEXT NOT NULL,
        device TEXT NOT NULL,
        given INTEGER NOT NULL,
        PRIMARY KEY (period, device)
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

  longest(): number {
    return this.#codes.longest();
  }

  share(device: string): TurnShare {
    const { TURN_CREDENTIALS_PER_DEVICE_AND_DAY: daily, TURN_CREDENTIALS_PER_MONTH: monthly } = this.env;
    const today = new Date(clock.now()).toISOString().slice(0, 10);
    const month = today.slice(0, 7);
    const allowed = this.#sql.transaction(() => {
      if (this.#given(month, "") >= monthly || this.#given(today, device) >= daily) return false;
      // "2026-12" sorts after everything of November, and before its own days.
      this.#sql.all("DELETE FROM turn WHERE period < ? OR (period > ? AND period < ?)", month, month, today);
      for (const [period, who] of [[month, ""], [today, device]] as const) {
        this.#sql.all(
          "INSERT INTO turn (period, device, given) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET given = given + 1",
          period,
          who,
        );
      }
      if (this.#given(month, "") === monthly) this.#warn("turn_credentials_used_up", { month, given: monthly });
      return true;
    });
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

  #given(period: string, device: string): number {
    const [row] = this.#sql.all("SELECT given FROM turn WHERE period = ? AND device = ?", period, device);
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
