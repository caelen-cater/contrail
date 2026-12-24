import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { toBase32 } from "./bytes.ts";
import { encode } from "./cbor.ts";

export type Role = "receiver" | "sender";

export function isDeviceId(text: string): boolean {
  return /^[a-z2-7]{20}$/.test(text);
}

export function deviceIdOf(identityKey: Uint8Array): string {
  return toBase32(sha256(encode(["contrail device id v1", identityKey]))).slice(0, 20);
}

export interface SignIn {
  readonly host: string;
  readonly room: string;
  readonly role: Role;
  readonly nonce: Uint8Array;
}

export function signInInput({ host, room, role, nonce }: SignIn): Uint8Array {
  return encode(["contrail relay auth v1", host, room, role, nonce]);
}

/**
 * Not WebCrypto: what it accepts differs between platforms, and none of them
 * turn down small-order keys. `zip215: false` is the strict reading that
 * PROTOCOL.md section 3 asks for: canonical `A`, `R` and `S`, no small-order `A`.
 */
export function verifySignature(signature: Uint8Array, message: Uint8Array, identityKey: Uint8Array): boolean {
  return ed25519.verify(signature, message, identityKey, { zip215: false });
}

export function verifySignIn(signature: Uint8Array, signIn: SignIn, identityKey: Uint8Array): boolean {
  return verifySignature(signature, signInInput(signIn), identityKey);
}
