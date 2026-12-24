/**
 * CBOR as PROTOCOL.md section 2 uses it. The writer is deterministic (RFC 8949,
 * section 4.2.1). The reader takes any well-formed CBOR with definite lengths,
 * because an old reader must be able to skip whatever a newer writer adds.
 */

/** Something this protocol never uses but has to be able to skip. */
export class Unused {
  constructor(
    readonly kind: "float" | "tag" | "simple",
    readonly value: number | bigint,
    readonly content?: Cbor,
  ) {}
}

export type Cbor =
  | number
  | bigint
  | string
  | boolean
  | null
  | undefined
  | Uint8Array
  | Unused
  | readonly Cbor[]
  | CborMap;
export type CborMap = ReadonlyMap<Cbor, Cbor>;

/** What the writer takes. Object fields that are `undefined` are left out. */
export type CborInput = Cbor | readonly CborInput[] | { readonly [key: string]: CborInput };

export class CborError extends Error {
  override name = "CborError";
}

/** Deep enough for anything real, shallow enough that no frame can exhaust the stack. */
const MAX_DEPTH = 64;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// ---------------------------------------------------------------- writing

class Writer {
  #bytes = new Uint8Array(256);
  #view = new DataView(this.#bytes.buffer);
  #length = 0;

  #reserve(extra: number): number {
    const start = this.#length;
    if (start + extra > this.#bytes.length) {
      const grown = new Uint8Array(Math.max(this.#bytes.length * 2, start + extra));
      grown.set(this.#bytes.subarray(0, start));
      this.#bytes = grown;
      this.#view = new DataView(grown.buffer);
    }
    this.#length = start + extra;
    return start;
  }

  #byte(value: number): void {
    // On two lines because `#reserve` can replace `#bytes`.
    const at = this.#reserve(1);
    this.#bytes[at] = value;
  }

  head(major: number, value: number | bigint): void {
    const type = major << 5;
    if (value < 24) {
      this.#byte(type | Number(value));
    } else if (value < 0x100) {
      const at = this.#reserve(2);
      this.#bytes[at] = type | 24;
      this.#bytes[at + 1] = Number(value);
    } else if (value < 0x1_0000) {
      const at = this.#reserve(3);
      this.#bytes[at] = type | 25;
      this.#view.setUint16(at + 1, Number(value));
    } else if (value < 0x1_0000_0000) {
      const at = this.#reserve(5);
      this.#bytes[at] = type | 26;
      this.#view.setUint32(at + 1, Number(value));
    } else {
      const at = this.#reserve(9);
      this.#bytes[at] = type | 27;
      this.#view.setBigUint64(at + 1, BigInt(value));
    }
  }

  raw(bytes: Uint8Array): void {
    const at = this.#reserve(bytes.length);
    this.#bytes.set(bytes, at);
  }

  simple(value: number): void {
    if (value < 32) {
      this.#byte(0xe0 | value);
    } else {
      const at = this.#reserve(2);
      this.#bytes[at] = 0xf8;
      this.#bytes[at + 1] = value;
    }
  }

  float(value: number): void {
    const at = this.#reserve(9);
    this.#bytes[at] = 0xfb;
    this.#view.setFloat64(at + 1, value);
  }

  finish(): Uint8Array<ArrayBuffer> {
    return this.#bytes.slice(0, this.#length);
  }
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i++) {
    const difference = a[i]! - b[i]!;
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

function writeEntries(out: Writer, entries: Iterable<readonly [CborInput, CborInput]>): void {
  const encoded = [];
  for (const [key, value] of entries) encoded.push({ key: encode(key), value });
  encoded.sort((a, b) => compareBytes(a.key, b.key));
  out.head(5, encoded.length);
  for (const { key, value } of encoded) {
    out.raw(key);
    write(out, value);
  }
}

function write(out: Writer, value: CborInput): void {
  switch (typeof value) {
    case "number":
      if (!Number.isSafeInteger(value)) throw new CborError("not an integer");
      if (value >= 0) out.head(0, value);
      else out.head(1, -1 - value);
      return;
    case "bigint":
      if (value > 0xffff_ffff_ffff_ffffn || value < -0x1_0000_0000_0000_0000n) throw new CborError("integer out of range");
      if (value >= 0n) out.head(0, value);
      else out.head(1, -1n - value);
      return;
    case "string": {
      const bytes = encoder.encode(value);
      out.head(3, bytes.length);
      out.raw(bytes);
      return;
    }
    case "boolean":
      out.simple(value ? 21 : 20);
      return;
    case "undefined":
      out.simple(23);
      return;
    case "object":
      break;
    default:
      throw new CborError(`cannot encode a ${typeof value}`);
  }
  if (value === null) {
    out.simple(22);
  } else if (value instanceof Uint8Array) {
    out.head(2, value.length);
    out.raw(value);
  } else if (value instanceof Unused) {
    if (value.kind === "float") {
      out.float(Number(value.value));
    } else if (value.kind === "simple") {
      out.simple(Number(value.value));
    } else {
      out.head(6, value.value);
      write(out, value.content);
    }
  } else if (Array.isArray(value)) {
    out.head(4, value.length);
    for (const item of value) write(out, item);
  } else if (value instanceof Map) {
    writeEntries(out, value);
  } else {
    writeEntries(
      out,
      Object.entries(value).filter(([, field]) => field !== undefined),
    );
  }
}

export function encode(value: CborInput): Uint8Array<ArrayBuffer> {
  const out = new Writer();
  write(out, value);
  return out.finish();
}

// ---------------------------------------------------------------- reading

class Reader {
  #at = 0;
  readonly #view: DataView;

  constructor(readonly bytes: Uint8Array) {
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get done(): boolean {
    return this.#at === this.bytes.length;
  }

  #take(count: number): number {
    const start = this.#at;
    if (count > this.bytes.length - start) throw new CborError("ends too early");
    this.#at = start + count;
    return start;
  }

  #argument(info: number): number | bigint {
    if (info < 24) return info;
    switch (info) {
      case 24:
        return this.#view.getUint8(this.#take(1));
      case 25:
        return this.#view.getUint16(this.#take(2));
      case 26:
        return this.#view.getUint32(this.#take(4));
      case 27: {
        const value = this.#view.getBigUint64(this.#take(8));
        return value <= Number.MAX_SAFE_INTEGER ? Number(value) : value;
      }
      default:
        throw new CborError(info === 31 ? "indefinite length" : "reserved length");
    }
  }

  #slice(length: number | bigint): Uint8Array {
    const start = this.#take(Number(length));
    return this.bytes.subarray(start, this.#at);
  }

  item(depth: number): Cbor {
    if (depth > MAX_DEPTH) throw new CborError("nested too deeply");
    const first = this.#view.getUint8(this.#take(1));
    const major = first >> 5;
    const info = first & 31;
    if (major === 7) return this.#simple(info);
    const argument = this.#argument(info);
    switch (major) {
      case 0:
        return argument;
      case 1: {
        if (typeof argument === "bigint") return -1n - argument;
        const value = -1 - argument;
        return Number.isSafeInteger(value) ? value : -1n - BigInt(argument);
      }
      case 2:
        return this.#slice(argument);
      case 3:
        try {
          return decoder.decode(this.#slice(argument));
        } catch (error) {
          if (error instanceof CborError) throw error;
          throw new CborError("text is not UTF-8");
        }
      case 4: {
        const items: Cbor[] = [];
        for (let i = 0; i < argument; i++) items.push(this.item(depth + 1));
        return items;
      }
      case 5:
        return this.#map(argument, depth);
      default:
        return new Unused("tag", argument, this.item(depth + 1));
    }
  }

  #map(size: number | bigint, depth: number): CborMap {
    const map = new Map<Cbor, Cbor>();
    let composite: Set<string> | undefined;
    for (let i = 0; i < size; i++) {
      const key = this.item(depth + 1);
      if (typeof key === "object" && key !== null) {
        const name = encode(key).toString();
        composite ??= new Set();
        if (composite.has(name)) throw new CborError("duplicate key");
        composite.add(name);
      } else if (map.has(key)) {
        throw new CborError("duplicate key");
      }
      map.set(key, this.item(depth + 1));
    }
    return map;
  }

  #simple(info: number): Cbor {
    switch (info) {
      case 20:
        return false;
      case 21:
        return true;
      case 22:
        return null;
      case 23:
        return undefined;
      case 24: {
        const value = this.#view.getUint8(this.#take(1));
        if (value < 32) throw new CborError("bad simple value");
        return new Unused("simple", value);
      }
      case 25: {
        const half = this.#view.getUint16(this.#take(2));
        const exponent = (half >> 10) & 31;
        const fraction = half & 1023;
        const size =
          exponent === 0
            ? fraction * 2 ** -24
            : exponent === 31
              ? fraction === 0
                ? Infinity
                : NaN
              : (1 + fraction / 1024) * 2 ** (exponent - 15);
        return new Unused("float", half & 0x8000 ? -size : size);
      }
      case 26:
        return new Unused("float", this.#view.getFloat32(this.#take(4)));
      case 27:
        return new Unused("float", this.#view.getFloat64(this.#take(8)));
      default:
        if (info < 20) return new Unused("simple", info);
        throw new CborError(info === 31 ? "break without a start" : "reserved value");
    }
  }
}

/** Byte strings in the result are views into `bytes`, not copies. */
export function decode(bytes: Uint8Array): Cbor {
  const reader = new Reader(bytes);
  const value = reader.item(0);
  if (!reader.done) throw new CborError("bytes after the end");
  return value;
}

export function decodeMap(bytes: Uint8Array): CborMap {
  const value = decode(bytes);
  if (!(value instanceof Map)) throw new CborError("not a map");
  return value;
}

export function isUint(value: Cbor): value is number | bigint {
  return typeof value === "bigint" ? value >= 0n : typeof value === "number" && value >= 0;
}

export function isBytes(value: Cbor, length?: number): value is Uint8Array {
  return value instanceof Uint8Array && (length === undefined || value.length === length);
}
