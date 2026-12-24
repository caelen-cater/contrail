import { describe, expect, test } from "bun:test";
import { CborError, decode, encode, readEnvelope, Unused, type Cbor, type CborInput } from "../src/index.ts";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const bytes = (text: string) => new Uint8Array(Buffer.from(text.replaceAll(" ", ""), "hex"));

describe("writing", () => {
  // RFC 8949, appendix A, the parts this protocol uses.
  const examples: [CborInput, string][] = [
    [0, "00"],
    [23, "17"],
    [24, "1818"],
    [255, "18ff"],
    [256, "190100"],
    [65_535, "19ffff"],
    [65_536, "1a00010000"],
    [4_294_967_295, "1affffffff"],
    [4_294_967_296, "1b0000000100000000"],
    [1_000_000_000_000, "1b000000e8d4a51000"],
    [18446744073709551615n, "1bffffffffffffffff"],
    [-1, "20"],
    [-1000, "3903e7"],
    [-18446744073709551616n, "3bffffffffffffffff"],
    [false, "f4"],
    [true, "f5"],
    [null, "f6"],
    [new Uint8Array([1, 2, 3, 4]), "4401020304"],
    ["", "60"],
    ["\u00fc", "62c3bc"],
    ["\u6c34", "63e6b0b4"],
    [[1, [2, 3], [4, 5]], "8301820203820405"],
    [{}, "a0"],
    [{ a: 1, b: [2, 3] }, "a26161016162820203"],
  ];
  test.each(examples)("%p", (value, expected) => {
    expect(hex(encode(value))).toBe(expected);
    expect(hex(encode(decode(bytes(expected))))).toBe(expected);
  });

  test("keys are sorted by their encoded bytes, so shorter ones come first", () => {
    expect(hex(encode({ type: 1, v: 2, to: 3, from: 4, a: 5 }))).toBe(
      "a5 6161 05 6176 02 62746f 03 6466726f6d 04 6474797065 01".replaceAll(" ", ""),
    );
  });

  test("fields without a value are left out", () => {
    expect(hex(encode({ a: undefined, b: 1 }))).toBe("a1616201");
  });

  test("floats and integers a double cannot hold exactly are refused", () => {
    expect(() => encode(1.5)).toThrow(CborError);
    expect(() => encode(2 ** 53)).toThrow(CborError);
    expect(() => encode(2n ** 64n)).toThrow(CborError);
  });
});

describe("reading", () => {
  test("takes what a deterministic writer would not make", () => {
    expect(decode(bytes("1b0000000000000001"))).toBe(1);
    expect(decode(bytes("a2 6162 01 6161 02"))).toEqual(new Map([["b", 1], ["a", 2]]));
    expect(decode(bytes("5900 03 010203"))).toEqual(new Uint8Array([1, 2, 3]));
  });

  test("steps over floats, tags and simple values", () => {
    expect(decode(bytes("83 f93e00 fb3ff199999999999a c11a514b67b0"))).toEqual([
      new Unused("float", 1.5),
      new Unused("float", 1.1),
      new Unused("tag", 1, 1363896240),
    ]);
    expect(decode(bytes("82 f7 f8ff"))).toEqual([undefined, new Unused("simple", 255)]);
  });

  test("keeps a byte order mark in text", () => {
    expect(decode(bytes("64 efbbbf61"))).toBe("\ufeffa");
  });

  const malformed: [string, string][] = [
    ["nothing at all", ""],
    ["bytes after the end", "0000"],
    ["a key that is a number", "a1 01 00"],
    ["a key that is a map", "a1 a0 00"],
    ["a cut-off integer", "19 01"],
    ["a cut-off string", "63 6161"],
    ["a cut-off array", "82 01"],
    ["a cut-off map", "a1 6161"],
    ["a length far beyond the end", "9b ffffffffffffffff 00"],
    ["a string length far beyond the end", "5b ffffffffffffffff 00"],
    ["an indefinite byte string", "5f 4101 ff"],
    ["indefinite text", "7f 6161 ff"],
    ["an indefinite array", "9f 01 ff"],
    ["an indefinite map", "bf 6161 01 ff"],
    ["a break on its own", "ff"],
    ["a reserved length", "1c"],
    ["a reserved simple value", "fc"],
    ["a two-byte simple value under 32", "f8 18"],
    ["text that is not UTF-8", "62 c328"],
    ["a surrogate in text", "63 eda080"],
    ["a duplicate text key", "a2 6161 01 6161 02"],
    ["a duplicate key written two ways", "a2 01 01 1801 02"],
    ["a duplicate byte-string key", "a2 4101 01 4101 02"],
    ["a duplicate key further in", "a1 6161 82 00 a2 6162 01 6162 01"],
    ["nesting without end", "81".repeat(5000) + "00"],
  ];
  test.each(malformed)("refuses %s", (_what, input) => {
    expect(() => decode(bytes(input))).toThrow(CborError);
  });
});

/** Small and seeded, so that a failure can be run again. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

describe("fuzzing", () => {
  test("random bytes give a value or a CborError, nothing else", () => {
    const next = random(1);
    for (let i = 0; i < 50_000; i++) {
      const input = Uint8Array.from({ length: next(40) }, () => next(256));
      try {
        decode(input);
      } catch (error) {
        expect(error).toBeInstanceOf(CborError);
      }
    }
  });

  test("a damaged envelope is an envelope or null, never a crash", () => {
    const next = random(2);
    const whole = encode({
      v: 1, from: "a".repeat(20), to: "b".repeat(20), type: "msg", seq: 77, ch: new Uint8Array(16), body: new Uint8Array(40),
    });
    let refused = 0;
    for (let i = 0; i < 50_000; i++) {
      const damaged = whole.slice(0, next(4) === 0 ? next(whole.length) : whole.length);
      for (let flips = next(4); flips >= 0 && damaged.length > 0; flips--) damaged[next(damaged.length)]! ^= 1 << next(8);
      if (readEnvelope(damaged) === null) refused++;
    }
    expect(refused).toBeGreaterThan(10_000);
  });

  test("random values survive a round trip and always encode the same way", () => {
    const next = random(3);
    const make = (depth: number): Cbor => {
      switch (next(depth > 3 ? 5 : 7)) {
        case 0:
          return next(2 ** 32) * next(2 ** 20);
        case 1:
          return -1 - next(1000);
        case 2:
          return "\u00e9x\u6c34".repeat(next(12));
        case 3:
          return Uint8Array.from({ length: next(300) }, () => next(256));
        case 4:
          return [true, false, null][next(3)]!;
        case 5:
          return Array.from({ length: next(5) }, () => make(depth + 1));
        default:
          return new Map(Array.from({ length: next(5) }, () => [`k${next(1000)}`, make(depth + 1)] as const));
      }
    };
    for (let i = 0; i < 3_000; i++) {
      const value = make(0);
      const written = encode(value);
      const back = decode(written);
      expect(back).toEqual(value);
      expect(hex(encode(back))).toBe(hex(written));
    }
  });
});
