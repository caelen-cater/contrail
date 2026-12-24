import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { type Bytes, base32, base64url, concat, equal, random } from "./bytes.ts";
import { encode } from "./cbor.ts";

export interface Identity {
  idSeed: Bytes;
  staticKey: Bytes;
  idk: Bytes;
  xpk: Bytes;
  deviceId: string;
  proof: Bytes;
}

export const deviceIdOf = (idk: Bytes): string =>
  base32(sha256(encode(["contrail device id v1", idk]))).slice(0, 20);

export const fingerprintOf = (idk: Bytes): string => base64url(sha256(idk));

export const isDeviceId = (text: unknown): text is string => typeof text === "string" && /^[a-z2-7]{20}$/.test(text);

export const sign = (idSeed: Bytes, message: Bytes): Bytes => ed25519.sign(message, idSeed);

export const proofInput = (xpk: Bytes): Bytes => encode(["contrail static key v1", xpk]);

export const publicStatic = (staticKey: Bytes): Bytes => x25519.getPublicKey(staticKey);

export function identityFrom(idSeed: Bytes, staticKey: Bytes): Identity {
  const idk = ed25519.getPublicKey(idSeed);
  const xpk = publicStatic(staticKey);
  return { idSeed, staticKey, idk, xpk, deviceId: deviceIdOf(idk), proof: sign(idSeed, proofInput(xpk)) };
}

export const newIdentity = (): Identity => identityFrom(random(32), random(32));

const Point = ed25519.Point;
export const L = Point.Fn.ORDER;

export function littleEndian(bytes: Bytes): bigint {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]!);
  return n;
}

export function toLittleEndian(n: bigint, length = 32): Bytes {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = Number((n >> BigInt(8 * i)) & 0xffn);
  return out;
}

/**
 * Verification as section 3 wants it: canonical encodings only, no small-order
 * keys, and the cofactorless equation of RFC 8032, section 5.1.7.
 */
export function verify(idk: Bytes, message: Bytes, signature: Bytes): boolean {
  if (idk.length !== 32 || signature.length !== 64) return false;
  let key: InstanceType<typeof Point>;
  try {
    key = Point.fromBytes(idk, false);
  } catch {
    return false;
  }
  if (!equal(key.toBytes(), idk) || key.isSmallOrder()) return false;
  const r = signature.subarray(0, 32);
  const s = littleEndian(signature.subarray(32));
  if (s >= L) return false;
  const k = littleEndian(sha512(concat(r, idk, message))) % L;
  const minusKa = key.negate().multiplyUnsafe(k);
  const expected = Point.BASE.multiplyUnsafe(s).add(minusKa);
  return equal(expected.toBytes(), r);
}

export const verifyProof = (idk: Bytes, xpk: Bytes, proof: Bytes): boolean => verify(idk, proofInput(xpk), proof);
