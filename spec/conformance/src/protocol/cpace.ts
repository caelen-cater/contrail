import { ristretto255, ristretto255_hasher } from "@noble/curves/ed25519.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { type Bytes, concat, equal, random, utf8 } from "./bytes.ts";
import { encode } from "./cbor.ts";
import { L, littleEndian } from "./identity.ts";

const DSI = utf8("CPaceRistretto255");
const EMPTY = new Uint8Array(0);
const S_IN_BYTES = 128;

export class CpaceAbort extends Error {}

/** LEB128 length, then the bytes. */
export function prependLength(bytes: Bytes): Bytes {
  const size: number[] = [];
  let n = bytes.length;
  do {
    size.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0));
    n >>= 7;
  } while (n > 0);
  return concat(Uint8Array.from(size), bytes);
}

export const lvCat = (...parts: Bytes[]): Bytes => concat(...parts.map(prependLength));

export function generatorString(prs: Bytes, ci: Bytes, sid: Bytes): Bytes {
  const pad = Math.max(0, S_IN_BYTES - prependLength(prs).length - prependLength(DSI).length - 1);
  return lvCat(DSI, prs, new Uint8Array(pad), ci, sid);
}

export const transcriptIr = (ya: Bytes, ada: Bytes, yb: Bytes, adb: Bytes): Bytes =>
  concat(lvCat(ya, ada), lvCat(yb, adb));

export const cpaceCi = (sender: string, receiver: string, publicHalf: string): Bytes =>
  encode(["contrail cpace v1", sender, receiver, publicHalf]);

export function sampleScalar(): Bytes {
  const s = random(32);
  s[31]! &= 0x0f;
  return s;
}

export interface CpaceInput {
  prs: Bytes;
  sid: Bytes;
  ci: Bytes;
  scalar: Bytes;
}

export function cpaceShare({ prs, sid, ci, scalar }: CpaceInput): Bytes {
  const generator = ristretto255_hasher.deriveToCurve!(sha512(generatorString(prs, ci, sid)));
  return generator.multiply(littleEndian(scalar) % L).toBytes();
}

export function cpaceIsk(
  role: "a" | "b",
  input: CpaceInput,
  peer: Bytes,
  ada: Bytes = EMPTY,
  adb: Bytes = EMPTY,
): { share: Bytes; isk: Bytes } {
  const share = cpaceShare(input);
  let point: InstanceType<typeof ristretto255.Point>;
  try {
    if (peer.length !== 32) throw new Error("length");
    point = ristretto255.Point.fromBytes(peer);
  } catch {
    throw new CpaceAbort("the peer's share does not decode");
  }
  if (point.is0()) throw new CpaceAbort("the peer's share is the identity");
  const k = point.multiply(littleEndian(input.scalar) % L).toBytes();
  if (equal(k, new Uint8Array(32))) throw new CpaceAbort("the shared point is the identity");
  const transcript = role === "a" ? transcriptIr(share, ada, peer, adb) : transcriptIr(peer, ada, share, adb);
  return { share, isk: sha512(concat(lvCat(concat(DSI, utf8("_ISK")), input.sid, k), transcript)) };
}
