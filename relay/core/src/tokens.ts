import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concat, fromBase64Url, sameBytes, toBase64Url } from "./bytes.ts";
import { encode, isUint } from "./cbor.ts";
import { readMap } from "./envelope.ts";
import type { Clock } from "./host.ts";
import type { Role } from "./identity.ts";

export interface Claims {
  readonly id: string;
  readonly role: Role;
  readonly room: string;
}

export interface IssuedToken {
  readonly token: string;
  /** Unix milliseconds. */
  readonly expires: number;
}

const MAC_LENGTH = 32;

/** Signed, not stored, so that a token works on any server that knows the secret. */
export class Tokens {
  constructor(
    private readonly secret: Uint8Array,
    private readonly clock: Clock,
    private readonly ttl: number,
  ) {
    if (secret.length < 32) throw new Error("the token secret has to be at least 32 bytes");
  }

  issue({ id, role, room }: Claims): IssuedToken {
    const expires = this.clock.now() + this.ttl * 1000;
    const claims = encode({ id, role, room, expires });
    return { token: toBase64Url(concat(claims, this.#mac(claims))), expires };
  }

  check(token: string): Claims | null {
    const bytes = token.length <= 512 ? fromBase64Url(token) : null;
    if (!bytes || bytes.length <= MAC_LENGTH) return null;
    const claims = bytes.subarray(0, -MAC_LENGTH);
    if (!sameBytes(this.#mac(claims), bytes.subarray(-MAC_LENGTH))) return null;
    const map = readMap(claims);
    const id = map?.get("id");
    const role = map?.get("role");
    const room = map?.get("room");
    const expires = map?.get("expires");
    if (typeof id !== "string" || typeof room !== "string" || !isUint(expires)) return null;
    if (role !== "receiver" && role !== "sender") return null;
    return expires > this.clock.now() ? { id, role, room } : null;
  }

  #mac(claims: Uint8Array): Uint8Array {
    return hmac(sha256, this.secret, encode(["contrail relay token v1", claims]));
  }
}
