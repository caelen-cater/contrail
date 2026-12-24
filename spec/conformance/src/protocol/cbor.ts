import { type Bytes, concat, utf8 } from "./bytes.ts";

export type Value = null | boolean | number | bigint | string | Bytes | Value[] | CborMap;
export interface CborMap {
  [key: string]: Value | undefined;
}

/** Values version 1 never writes but a reader has to get past: tags, floats and simple values. */
export class Foreign {
  constructor(
    readonly kind: "tag" | "float" | "simple",
    readonly value: unknown,
  ) {}
}

export class CborError extends Error {}

function head(major: number, argument: number | bigint): Bytes {
  const n = BigInt(argument);
  const m = major << 5;
  if (n < 24n) return Uint8Array.of(m | Number(n));
  const width = n < 0x100n ? 1 : n < 0x10000n ? 2 : n < 0x100000000n ? 4 : 8;
  if (n >= 1n << 64n) throw new CborError("integer too large");
  const out = new Uint8Array(1 + width);
  out[0] = m | { 1: 24, 2: 25, 4: 26, 8: 27 }[width]!;
  for (let i = 0; i < width; i++) out[1 + i] = Number((n >> BigInt(8 * (width - 1 - i))) & 0xffn);
  return out;
}

export function compareBytes(a: Bytes, b: Bytes): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/** RFC 8949, section 4.2.1. */
export function encode(value: Value | undefined): Bytes {
  if (value === null) return Uint8Array.of(0xf6);
  if (value === true) return Uint8Array.of(0xf5);
  if (value === false) return Uint8Array.of(0xf4);
  if (typeof value === "number" || typeof value === "bigint") {
    if (typeof value === "number" && !Number.isSafeInteger(value)) throw new CborError(`not an integer: ${value}`);
    return value >= 0 ? head(0, value) : head(1, -1n - BigInt(value));
  }
  if (typeof value === "string") {
    const text = utf8(value);
    return concat(head(3, text.length), text);
  }
  if (value instanceof Uint8Array) return concat(head(2, value.length), value);
  if (Array.isArray(value)) return concat(head(4, value.length), ...value.map(encode));
  if (typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [encode(k), encode(v)] as const)
      .sort(([a], [b]) => compareBytes(a, b));
    return concat(head(5, entries.length), ...entries.flat());
  }
  throw new CborError(`cannot encode ${typeof value}`);
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const MAX_DEPTH = 128;

class Reader {
  at = 0;
  constructor(readonly bytes: Bytes) {}

  take(n: number): Bytes {
    if (n > this.bytes.length - this.at) throw new CborError("truncated");
    const out = this.bytes.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }

  value(depth: number): unknown {
    if (depth > MAX_DEPTH) throw new CborError("nested too deeply");
    const first = this.take(1)[0]!;
    const major = first >> 5;
    const info = first & 31;
    if (info === 31) throw new CborError("indefinite length");
    if (info > 27) throw new CborError("reserved length");
    let argument = BigInt(info);
    let extra: Bytes = new Uint8Array(0);
    if (info >= 24) {
      extra = this.take(1 << (info - 24));
      argument = 0n;
      for (const b of extra) argument = (argument << 8n) | BigInt(b);
    }
    const count = argument > BigInt(Number.MAX_SAFE_INTEGER) ? Number.POSITIVE_INFINITY : Number(argument);
    switch (major) {
      case 0:
        return shrink(argument);
      case 1:
        return shrink(-1n - argument);
      case 2:
        return this.take(count).slice();
      case 3:
        try {
          return strictUtf8.decode(this.take(count));
        } catch (e) {
          throw e instanceof CborError ? e : new CborError("text is not UTF-8");
        }
      case 4: {
        const out: unknown[] = [];
        for (let i = 0; i < count; i++) out.push(this.value(depth + 1));
        return out;
      }
      case 5: {
        const out = new Map<unknown, unknown>();
        const seen = new Set<string>();
        for (let i = 0; i < count; i++) {
          const key = this.value(depth + 1);
          const id = keyIdentity(key);
          if (seen.has(id)) throw new CborError(`duplicate key ${id}`);
          seen.add(id);
          out.set(key, this.value(depth + 1));
        }
        return toObject(out);
      }
      case 6:
        return new Foreign("tag", this.value(depth + 1));
      default:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        if (info < 24) return new Foreign("simple", info);
        if (info === 24) {
          if (argument < 32n) throw new CborError("simple value below 32 in two bytes");
          return new Foreign("simple", Number(argument));
        }
        return new Foreign("float", extra.slice());
    }
  }
}

const shrink = (n: bigint): number | bigint => {
  const small = Number(n);
  return Number.isSafeInteger(small) ? small : n;
};

const keyIdentity = (key: unknown): string => {
  if (typeof key === "string") return `t${key}`;
  if (typeof key === "number" || typeof key === "bigint") return `i${key}`;
  if (key instanceof Uint8Array) return `b${key}`;
  return `o${JSON.stringify(key, (_, v) => (typeof v === "bigint" ? `${v}n` : v))}`;
};

function toObject(map: Map<unknown, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null);
  for (const [k, v] of map) if (typeof k === "string") out[k] = v;
  return out;
}

export function decode(bytes: Bytes): unknown {
  const reader = new Reader(bytes);
  const out = reader.value(0);
  if (reader.at !== bytes.length) throw new CborError("bytes after the end");
  return out;
}

export const isMap = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !(v instanceof Foreign);

export function decodeMap(bytes: Bytes): Record<string, unknown> {
  const v = decode(bytes);
  if (!isMap(v)) throw new CborError("not a map");
  return v;
}
