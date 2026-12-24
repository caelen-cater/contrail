import { decodeMap, encode, isBytes, isUint, type CborInput, type CborMap } from "./cbor.ts";

export const MAX_ENVELOPE = 65_536;
export const PROTOCOLS = [1] as const;

export interface Envelope {
  readonly v: number | bigint;
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly seq: number | bigint;
  readonly ch: Uint8Array | undefined;
  readonly body: Uint8Array;
}

/** Null when the frame is not an envelope (PROTOCOL.md section 5.2, rule 2). */
export function readEnvelope(frame: Uint8Array): Envelope | null {
  const map = readMap(frame);
  if (!map) return null;
  const v = map.get("v");
  const from = map.get("from");
  const to = map.get("to");
  const type = map.get("type");
  const seq = map.get("seq");
  const ch = map.get("ch");
  const body = map.get("body");
  if (!isUint(v) || !isUint(seq) || !isBytes(body)) return null;
  if (typeof from !== "string" || typeof to !== "string" || typeof type !== "string") return null;
  return { v, from, to, type, seq, ch: isBytes(ch, 16) ? ch : undefined, body };
}

export function readMap(bytes: Uint8Array): CborMap | null {
  try {
    return decodeMap(bytes);
  } catch {
    return null;
  }
}

export function relayEnvelope(
  to: string,
  type: string,
  seq: number,
  body: { readonly [key: string]: CborInput },
): Uint8Array<ArrayBuffer> {
  return encode({ v: 1, from: "relay", to, type, seq, body: encode(body) });
}
