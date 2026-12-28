import { waitUntil } from "cloudflare:workers";
import { TURN_TTL, type IceServer, type Log, type TurnGrant, type TurnProvider } from "@contrail/relay-core";
import type { Env } from "./env.ts";
import { numberOf } from "./limiter.ts";

export interface TurnShare {
  /** Whether there is a credential left for this device, at this address, today. This counts one. */
  readonly allowed: boolean;
  /** The month whose traffic should be looked up again, or null. */
  readonly measure: string | null;
}

export interface TurnLedger {
  share(device: string, address: string): TurnShare | Promise<TurnShare>;
  measured(month: string, bytes: number): void | Promise<void>;
}

/** Devices wait two seconds for an answer, and this is not all that happens in them. */
const PATIENCE = 1_200;

/**
 * Credentials for Cloudflare's TURN servers. Without a key, over a limit, or when
 * the service does not answer, devices get STUN alone.
 */
export class CloudflareTurn implements TurnProvider {
  constructor(
    private readonly env: Env,
    private readonly ledger: () => TurnLedger,
    private readonly log: Log,
  ) {}

  get hasServer(): boolean {
    return Boolean(this.env.TURN_KEY_ID && this.env.TURN_KEY_API_TOKEN);
  }

  async issue(device: string, client: string): Promise<TurnGrant> {
    const { STUN_URLS, TURN_API, TURN_KEY_ID, TURN_KEY_API_TOKEN } = this.env;
    // Free, and often enough: it shows two devices behind home routers a way to each other.
    const stunOnly = { iceServers: [{ urls: STUN_URLS.split(" ") }], ttl: TURN_TTL };
    if (!this.hasServer) return stunOnly;
    const { allowed, measure } = await this.ledger().share(device, numberOf(this.env, client));
    if (measure !== null) waitUntil(this.#measure(measure));
    if (!allowed) return stunOnly;
    try {
      const answer = await fetch(`${TURN_API}/v1/turn/keys/${TURN_KEY_ID}/credentials/generate-ice-servers`, {
        method: "POST",
        headers: { Authorization: `Bearer ${TURN_KEY_API_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl: TURN_TTL }),
        signal: AbortSignal.timeout(PATIENCE),
      });
      if (!answer.ok) throw new Error(`the TURN service answered ${answer.status}`);
      return { iceServers: readIceServers(await answer.json()), ttl: TURN_TTL };
    } catch (error) {
      this.log("error", "turn_failed", { error: String(error) });
      return stunOnly;
    }
  }

  /** What Cloudflare charges for is the traffic to devices, which only its analytics know. */
  async #measure(month: string): Promise<void> {
    const { ACCOUNT_ID, TURN_KEY_ID, TURN_ANALYTICS_API, TURN_ANALYTICS_TOKEN } = this.env;
    const [year, number] = month.split("-").map(Number);
    const until = new Date(Date.UTC(year!, number!, 0)).toISOString().slice(0, 10);
    try {
      const answer = await fetch(TURN_ANALYTICS_API, {
        method: "POST",
        headers: { Authorization: `Bearer ${TURN_ANALYTICS_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          query: `query ($account: string!, $key: string!, $from: Date!, $until: Date!) {
            viewer { accounts(filter: { accountTag: $account }) {
              callsTurnUsageAdaptiveGroups(limit: 1, filter: { keyId: $key, date_geq: $from, date_leq: $until }) {
                sum { egressBytes }
              }
            } }
          }`,
          variables: { account: ACCOUNT_ID, key: TURN_KEY_ID, from: `${month}-01`, until },
        }),
        signal: AbortSignal.timeout(10_000),
      });
      await this.ledger().measured(month, readTraffic(await answer.json()));
    } catch (error) {
      this.log("error", "turn_traffic_unknown", { error: String(error) });
    }
  }
}

export function readIceServers(answer: unknown): IceServer[] {
  const list = (answer as { iceServers?: unknown } | null)?.iceServers;
  if (!Array.isArray(list)) throw new Error("the TURN service sent no list of servers");
  return list.flatMap((entry: { urls?: unknown; username?: unknown; credential?: unknown } | null) => {
    const urls = [entry?.urls].flat().filter((url): url is string => typeof url === "string");
    // Browsers refuse to talk to port 53, and wait for it in vain.
    const good = urls.filter((url) => /^(stun|turn)s?:/.test(url) && !/:53(\?|$)/.test(url));
    if (good.length === 0) return [];
    const { username, credential } = entry!;
    const isSigned = typeof username === "string" && typeof credential === "string";
    return [{ urls: good, ...(isSigned && { username, credential }) }];
  });
}

function readTraffic(answer: unknown): number {
  const { data, errors } = answer as {
    data?: { viewer?: { accounts?: { callsTurnUsageAdaptiveGroups?: { sum?: { egressBytes?: number } }[] }[] } } | null;
    errors?: { message?: string }[] | null;
  };
  const account = data?.viewer?.accounts?.[0];
  if (!account) throw new Error(errors?.[0]?.message ?? "the analytics know no such account");
  return account.callsTurnUsageAdaptiveGroups?.[0]?.sum?.egressBytes ?? 0;
}
