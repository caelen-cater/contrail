import type { Bytes } from "./bytes.ts";
import { type CborMap, CborError, decodeMap, encode } from "./cbor.ts";

export const MAX_ENVELOPE = 65_536;
export const MAX_PLAINTEXT = 65_000;

export interface Envelope {
  v: number;
  from: string;
  to: string;
  type: string;
  seq: number;
  ch?: Bytes;
  body: Bytes;
}

export function encodeEnvelope(envelope: Envelope & CborMap): Bytes {
  const bytes = encode(envelope);
  if (bytes.length > MAX_ENVELOPE) throw new CborError("envelope too large");
  return bytes;
}

export const isUint = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** Accepts what a reader has to accept (section 2) and keeps only the fields of version 1. */
export function decodeEnvelope(bytes: Bytes): Envelope {
  if (bytes.length > MAX_ENVELOPE) throw new CborError("envelope too large");
  const m = decodeMap(bytes);
  const { v, from, to, type, seq, ch, body } = m;
  if (!isUint(v) || !isUint(seq)) throw new CborError("v and seq are unsigned integers");
  if (typeof from !== "string" || typeof to !== "string" || typeof type !== "string")
    throw new CborError("from, to and type are text");
  if (!(body instanceof Uint8Array)) throw new CborError("body is a byte string");
  if (ch !== undefined && !(ch instanceof Uint8Array && ch.length === 16)) throw new CborError("ch is 16 bytes");
  return { v, from, to, type, seq, body, ...(ch === undefined ? {} : { ch }) };
}

export interface Message {
  type: string;
  id?: number;
  re?: number;
  body: Record<string, unknown>;
}

export function encodeMessage(message: { type: string; id?: number; re?: number; body: CborMap } & CborMap): Bytes {
  return encode(message);
}

export function decodeMessage(bytes: Bytes): Message {
  const { type, id, re, body } = decodeMap(bytes);
  if (typeof type !== "string") throw new CborError("type is text");
  if (id !== undefined && !isUint(id)) throw new CborError("id is an unsigned integer");
  if (re !== undefined && !isUint(re)) throw new CborError("re is an unsigned integer");
  if (typeof body !== "object" || body === null || Array.isArray(body) || body instanceof Uint8Array)
    throw new CborError("body is a map");
  return {
    type,
    body: body as Record<string, unknown>,
    ...(id === undefined ? {} : { id }),
    ...(re === undefined ? {} : { re }),
  };
}
