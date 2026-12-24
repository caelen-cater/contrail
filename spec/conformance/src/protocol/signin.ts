import type { Bytes } from "./bytes.ts";
import { encode } from "./cbor.ts";
import { sign, verify } from "./identity.ts";

export const relayAuthInput = (host: string, room: string, role: string, nonce: Bytes): Bytes =>
  encode(["contrail relay auth v1", host, room, role, nonce]);

export const signRelayAuth = (idSeed: Bytes, host: string, room: string, role: string, nonce: Bytes): Bytes =>
  sign(idSeed, relayAuthInput(host, room, role, nonce));

export const verifyRelayAuth = (
  idk: Bytes,
  host: string,
  room: string,
  role: string,
  nonce: Bytes,
  sig: Bytes,
): boolean => verify(idk, relayAuthInput(host, room, role, nonce), sig);
