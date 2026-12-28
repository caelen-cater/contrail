import { describe, expect, test } from "bun:test";
import { CODE_ALPHABET, isPublicHalf, SqlCodes } from "../src/index.ts";
import { FakeClock } from "./helpers.ts";
import { memorySql } from "./sql.ts";

const MINUTE = 60_000;

function setUp() {
  const clock = new FakeClock();
  const sql = memorySql();
  const codes = new SqlCodes(sql, clock);
  return { clock, sql, codes };
}

describe("picking", () => {
  test("a new code is two characters, resolves at once and lasts ten minutes", () => {
    const { clock, codes } = setUp();
    const { code, ttl } = codes.pick("tv", true);
    expect(code).toHaveLength(2);
    expect(isPublicHalf(code)).toBe(true);
    expect(ttl).toBe(600);
    expect(codes.resolve(code)).toBe("tv");
    clock.advance(10 * MINUTE - 1);
    expect(codes.resolve(code)).toBe("tv");
    clock.advance(1);
    expect(codes.resolve(code)).toBeNull();
  });

  test("picking again stops the old one at once", () => {
    const { codes } = setUp();
    const first = codes.pick("tv", true).code;
    const second = codes.pick("tv", true).code;
    expect(second).not.toBe(first);
    expect(codes.resolve(first)).toBeNull();
    expect(codes.resolve(second)).toBe("tv");
  });

  test("codes are spread over the whole alphabet", () => {
    const { codes } = setUp();
    const seen = new Set<string>();
    for (let i = 0; i < 360; i++) for (const character of codes.pick(`tv${i}`, true).code) seen.add(character);
    expect([...seen].toSorted().join("")).toBe(CODE_ALPHABET);
  });

  test("no two devices get the same code, and length grows when a length is half full", () => {
    const { codes } = setUp();
    const given = Array.from({ length: 1000 }, (_, i) => codes.pick(`tv${i}`, true).code);
    expect(new Set(given).size).toBe(1000);
    // 729 codes of two characters: the 366th would find the length half full.
    expect(given.slice(0, 365).every((code) => code.length === 2)).toBe(true);
    expect(given.slice(365).every((code) => code.length === 3)).toBe(true);
    given.forEach((code, i) => expect(codes.resolve(code)).toBe(`tv${i}`));
  });

  test("the longest length counts codes that are resting, and starts at two", () => {
    const { clock, codes } = setUp();
    expect(codes.longest()).toBe(2);
    for (let i = 0; i < 366; i++) codes.pick(`tv${i}`, true);
    expect(codes.longest()).toBe(3);
    clock.advance(21 * MINUTE);
    codes.pick("tv0", true);
    expect(codes.longest()).toBe(2);
  });

  test("it says that codes may get longer well before they do, and no more once they have", () => {
    const { codes } = setUp();
    const grows = Array.from({ length: 366 }, (_, i) => (codes.pick(`tv${i}`, true), codes.mayGrow()));
    expect(grows.indexOf(true)).toBe(182);
    expect(grows.slice(182, 365).every((may) => may)).toBe(true);
    expect([codes.longest(), codes.mayGrow()]).toEqual([3, false]);
  });

  test("resting codes count as taken, so one busy device cannot use a length up", () => {
    const { clock, codes } = setUp();
    const given = Array.from({ length: 800 }, () => codes.pick("tv", true).code);
    expect(new Set(given).size).toBe(800);
    expect(given.filter((code) => code.length === 2)).toHaveLength(365);
    clock.advance(10 * MINUTE);
    expect(codes.pick("other", true).code).toHaveLength(2);
  });

  test("a released code goes to nobody else for ten minutes, and then it can", () => {
    const { clock, codes } = setUp();
    const released = codes.pick("tv", true).code;
    codes.pick("tv", true);
    clock.advance(10 * MINUTE - 1);
    const others = Array.from({ length: 360 }, (_, i) => codes.pick(`a${i}`, true).code);
    expect(others).not.toContain(released);

    clock.advance(1);
    let again = false;
    for (let i = 0; i < 4000 && !again; i++) again = codes.pick(`b${i}`, true).code === released;
    clock.advance(20 * MINUTE);
    for (let round = 0; round < 40 && !again; round++) {
      for (let i = 0; i < 360 && !again; i++) again = codes.pick(`c${round}-${i}`, true).code === released;
      clock.advance(20 * MINUTE);
    }
    expect(again).toBe(true);
  });

  test("an expired code rests for ten minutes too", () => {
    const { clock, codes } = setUp();
    const expired = codes.pick("tv", true).code;
    clock.advance(20 * MINUTE - 1);
    const others = Array.from({ length: 360 }, (_, i) => codes.pick(`a${i}`, true).code);
    expect(others).not.toContain(expired);
    expect(codes.resolve(expired)).toBeNull();
  });
});

describe("renewing", () => {
  test("a device keeps its code for as long as it renews", () => {
    const { clock, codes } = setUp();
    const { code } = codes.pick("tv", true);
    for (let i = 0; i < 20; i++) {
      clock.advance(5 * MINUTE);
      expect(codes.keep("tv", code)).toEqual({ code, ttl: 600 });
    }
    clock.advance(10 * MINUTE - 1);
    expect(codes.resolve(code)).toBe("tv");
  });

  test("it gets an expired code back for ten minutes, and not after", () => {
    const { clock, codes } = setUp();
    const { code } = codes.pick("tv", true);
    clock.advance(20 * MINUTE - 1);
    expect(codes.resolve(code)).toBeNull();
    expect(codes.keep("tv", code)).toEqual({ code, ttl: 600 });
    expect(codes.resolve(code)).toBe("tv");
    clock.advance(20 * MINUTE);
    expect(codes.keep("tv", code)).toBeNull();
  });

  test("asking for any other code gives the one it has", () => {
    const { codes } = setUp();
    const released = codes.pick("tv", true).code;
    const { code } = codes.pick("tv", true);
    const theirs = codes.pick("other", true).code;
    for (const wish of [released, theirs, "ZZ", "ACDEFGHJKMNP"]) {
      expect(codes.keep("tv", wish)).toEqual({ code, ttl: 600 });
    }
    expect(codes.resolve(theirs)).toBe("other");
    expect(codes.resolve(released)).toBeNull();
  });

  test("a device without a code cannot name one", () => {
    const { clock, codes } = setUp();
    expect(codes.keep("tv", "K7")).toBeNull();
    const theirs = codes.pick("other", true).code;
    expect(codes.keep("tv", theirs)).toBeNull();
    clock.advance(10 * MINUTE);
    expect(codes.keep("tv", theirs)).toBeNull();
  });

  test("a late renewal of a released code does not bring it back", () => {
    const { clock, codes } = setUp();
    const released = codes.pick("tv", true).code;
    const { code } = codes.pick("tv", true);
    expect(codes.keep("tv", released)!.code).toBe(code);
    // Also when the newer one has run out in the meantime.
    clock.advance(9 * MINUTE);
    codes.keep("tv", code);
    clock.advance(10 * MINUTE);
    expect(codes.keep("tv", released)).toBeNull();
    expect(codes.resolve(released)).toBeNull();
  });

  test("an expired code that was passed over for a new one is given up", () => {
    const { clock, codes } = setUp();
    const old = codes.pick("tv", true).code;
    clock.advance(11 * MINUTE);
    const { code } = codes.pick("tv", false);
    expect(code).not.toBe(old);
    expect(codes.keep("tv", old)!.code).toBe(code);
  });

  test("picking without replacing gives the code there is", () => {
    const { codes } = setUp();
    const { code } = codes.pick("tv", false);
    expect(codes.pick("tv", false).code).toBe(code);
  });
});

test("a second server on the same database knows everything the first did", () => {
  const { clock, sql, codes } = setUp();
  const released = codes.pick("tv", true).code;
  const { code } = codes.pick("tv", true);
  const after = new SqlCodes(sql, clock);
  expect(after.resolve(code)).toBe("tv");
  expect(after.resolve(released)).toBeNull();
  expect(after.keep("tv", code)?.code).toBe(code);
});

describe("clearing up", () => {
  test("a code goes when its rest is over, and each time says when to come back", () => {
    const { clock, codes, sql } = setUp();
    expect(codes.sweep()).toBeNull();
    const started = clock.now();
    codes.pick("tv", true);
    clock.advance(MINUTE);
    codes.pick("tv", true);
    // The first one ended when the second was picked, and the second lasts for ten minutes.
    expect(codes.sweep()).toBe(started + 11 * MINUTE);
    clock.advance(10 * MINUTE - 1);
    codes.sweep();
    expect(sql.all("SELECT 1 FROM codes")).toHaveLength(2);
    clock.advance(1);
    expect(codes.sweep()).toBe(started + 21 * MINUTE);
    expect(sql.all("SELECT 1 FROM codes")).toHaveLength(1);
    clock.advance(10 * MINUTE);
    expect(codes.sweep()).toBeNull();
    expect(sql.all("SELECT 1 FROM codes")).toHaveLength(0);
  });
});
