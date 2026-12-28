import { hmac } from "@noble/hashes/hmac.js";
import { sha1 } from "@noble/hashes/legacy.js";
import { toBase64, utf8 } from "./bytes.ts";
import type { Clock, IceServer, TurnGrant, TurnProvider } from "./host.ts";

/**
 * Credentials for a TURN server that shares a secret with the relay, such as
 * coturn with `use-auth-secret`. The user name is the time it stops working and
 * the device ID, which coturn's `user-quota` then counts by.
 */
export class SharedSecretTurn implements TurnProvider {
  readonly #stun: IceServer[];
  readonly #turn: readonly string[];

  constructor(
    urls: readonly string[],
    private readonly secret: string,
    private readonly clock: Clock,
    private readonly ttl: number,
  ) {
    const stun = urls.filter((url) => /^stuns?:/.test(url));
    this.#stun = stun.length > 0 ? [{ urls: stun }] : [];
    this.#turn = urls.filter((url) => /^turns?:/.test(url));
    if (this.#turn.length > 0 && secret === "") throw new Error("the TURN secret is empty");
  }

  get hasServer(): boolean {
    return this.#turn.length > 0;
  }

  issue(device: string): TurnGrant {
    if (this.#turn.length === 0) return { iceServers: this.#stun, ttl: this.ttl };
    const username = `${Math.floor(this.clock.now() / 1000) + this.ttl}:${device}`;
    const credential = toBase64(hmac(sha1, utf8(this.secret), utf8(username)));
    return { iceServers: [...this.#stun, { urls: this.#turn, username, credential }], ttl: this.ttl };
  }
}
