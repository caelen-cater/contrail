import { hex, unhex } from "./bytes.ts";
import { Foreign, type Value } from "./cbor.ts";

/** CBOR as the driver protocol writes it in JSON: byte strings are {"$bytes": hex}. */
export function toJson(value: unknown): unknown {
  if (value instanceof Uint8Array) return { $bytes: hex(value) };
  if (value instanceof Foreign) return { $foreign: value.kind };
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(toJson);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, toJson(v)]),
    );
  return value;
}

export function fromJson(value: unknown): Value {
  if (Array.isArray(value)) return value.map(fromJson);
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value);
    if (entries.length === 1 && entries[0]![0] === "$bytes") return unhex(String(entries[0]![1]));
    return Object.fromEntries(entries.map(([k, v]) => [k, fromJson(v)]));
  }
  return value as Value;
}
