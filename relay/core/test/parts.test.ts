import { describe, expect, test } from "bun:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  clientKey,
  DEFAULT_LIMITS,
  deviceIdOf,
  hostValue,
  MemoryLimiter,
  parseAddress,
  SharedSecretTurn,
  shortAddress,
  signInInput,
  Tokens,
  verifySignIn,
  type Role,
} from "../src/index.ts";
import { fromBase64Url, toBase32, toBase64Url } from "../src/bytes.ts";
import { Device, FakeClock } from "./helpers.ts";

const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const P = 2n ** 255n - 19n;
const little = (value: bigint) => Uint8Array.from({ length: 32 }, (_, i) => Number((value >> BigInt(i * 8)) & 255n));
const number = (bytes: Uint8Array) => bytes.reduceRight((value, byte) => value * 256n + BigInt(byte), 0n);

describe("sign-in signatures", () => {
  const device = new Device();
  const signIn = { host: "relay.test", room: "a".repeat(20), role: "sender" as Role, nonce: new Uint8Array(32).fill(9) };
  const signature = device.sign(signInInput(signIn));

  test("a good one is accepted", () => {
    expect(verifySignIn(signature, signIn, device.key)).toBe(true);
  });

  test("every signed value matters", () => {
    for (const change of [{ host: "other.test" }, { room: "b".repeat(20) }, { role: "receiver" as Role }, { nonce: new Uint8Array(32) }]) {
      expect(verifySignIn(signature, { ...signIn, ...change }, device.key)).toBe(false);
    }
  });

  test("S has to be below the group order", () => {
    const s = number(signature.subarray(32));
    const malleated = new Uint8Array([...signature.subarray(0, 32), ...little(s + L)]);
    expect(verifySignIn(malleated, signIn, device.key)).toBe(false);
  });

  /**
   * With a small-order A, S = 0 and R chosen to match, the equation holds for a
   * share of all messages with no private key at all. The table is every point of
   * small order, canonical and not.
   */
  const identity = little(1n);
  const smallOrder: [string, Uint8Array][] = [
    ["the identity", identity],
    ["the point of order 2", little(P - 1n)],
    ["a point of order 4", little(0n)],
    ["the other point of order 4", little(1n << 255n)],
    ["a point of order 8", Uint8Array.from(Buffer.from("26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05", "hex"))],
    ["another point of order 8", Uint8Array.from(Buffer.from("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a", "hex"))],
    ["the identity, not canonical", little(P + 1n)],
    ["the identity with the sign bit set", little(1n | (1n << 255n))],
    ["order 4, not canonical", little(P)],
  ];
  test.each(smallOrder)("%s is not a key", (_name, key) => {
    let looseAccepts = 0;
    for (let i = 0; i < 64; i++) {
      const attempt = { ...signIn, nonce: new Uint8Array(32).fill(i) };
      const forged = new Uint8Array(64);
      forged.set(identity);
      if (ed25519.verify(forged, signInInput(attempt), key, { zip215: true })) looseAccepts++;
      expect(verifySignIn(forged, attempt, key)).toBe(false);
    }
    // The forgery is real: a verifier without the check does fall for it.
    expect(looseAccepts).toBeGreaterThan(0);
  });

  test("a key with y above the field prime is refused", () => {
    // y = 3 is on the curve. p + 3 names the same point and still fits in 255 bits.
    expect(ed25519.utils.isValidPublicKey(little(3n), true)).toBe(true);
    expect(ed25519.utils.isValidPublicKey(little(P + 3n), true)).toBe(true);
    expect(ed25519.utils.isValidPublicKey(little(P + 3n), false)).toBe(false);
    expect(verifySignIn(signature, signIn, little(P + 3n))).toBe(false);
  });

  test("a device ID is 20 characters of base32", () => {
    expect(device.id).toMatch(/^[a-z2-7]{20}$/);
    expect(deviceIdOf(device.key)).toBe(device.id);
    expect(deviceIdOf(new Device().key)).not.toBe(device.id);
  });
});

test("base32 and base64url follow RFC 4648", () => {
  const text = (value: string) => new TextEncoder().encode(value);
  expect(["", "f", "fo", "foo", "foob", "fooba", "foobar"].map((value) => toBase32(text(value)))).toEqual([
    "", "my", "mzxq", "mzxw6", "mzxw6yq", "mzxw6ytb", "mzxw6ytboi",
  ]);
  expect(toBase64Url(new Uint8Array([255, 254, 253, 252]))).toBe("__79_A");
  expect(fromBase64Url("__79_A")).toEqual(new Uint8Array([255, 254, 253, 252]));
  for (const bad of ["__79_B", "__79_A==", "__79/A", "a", "a b"]) expect(fromBase64Url(bad)).toBeNull();
});

describe("tokens", () => {
  const claims = { id: "a".repeat(20), role: "sender", room: "b".repeat(20) } as const;
  const make = (secret = 1, clock = new FakeClock()) => ({ clock, tokens: new Tokens(new Uint8Array(32).fill(secret), clock, 3600) });

  test("one works until it expires, on any server with the secret", () => {
    const { clock, tokens } = make();
    const { token, expires } = tokens.issue(claims);
    expect(expires).toBe(clock.wall + 3_600_000);
    clock.advance(3_599_999);
    expect(make(1, clock).tokens.check(token)).toEqual(claims);
    clock.advance(1);
    expect(tokens.check(token)).toBeNull();
  });

  test("a fresh one does not cancel an older one", () => {
    const { clock, tokens } = make();
    const first = tokens.issue(claims).token;
    clock.advance(1_000);
    expect(tokens.issue(claims).token).not.toBe(first);
    expect(tokens.check(first)).toEqual(claims);
  });

  test("anything changed, cut or made with another secret is refused", () => {
    const { clock, tokens } = make();
    const { token } = tokens.issue(claims);
    for (let i = 0; i < token.length; i++) {
      const other = token[i] === "A" ? "B" : "A";
      expect(tokens.check(token.slice(0, i) + other + token.slice(i + 1))).toBeNull();
    }
    for (const bad of ["", "x", token.slice(1), token.slice(0, -1), `${token}A`, `${token}=`, "A".repeat(100_000)]) {
      expect(tokens.check(bad)).toBeNull();
    }
    expect(make(2, clock).tokens.check(token)).toBeNull();
  });
});

describe("the limiter", () => {
  const rate = { limit: 60, per: 60 };
  const rates = { ...DEFAULT_LIMITS.rates, opens: rate, lookups: rate, pakes: { limit: 60, per: 3600 } };

  test("a client that keeps to the rate is never refused", () => {
    const clock = new FakeClock();
    const limiter = new MemoryLimiter(rates, clock);
    // The worst pattern that keeps to 60 in any minute: all at once, every minute.
    for (let minute = 0; minute < 5; minute++) {
      for (let i = 0; i < 60; i++) expect(limiter.take("opens", "a")).toBe(0);
      clock.advance(60_000);
    }
  });

  test("over the rate it says how long to wait, and that is true", () => {
    const clock = new FakeClock();
    const limiter = new MemoryLimiter(rates, clock);
    for (let i = 0; i < 60; i++) limiter.take("pakes", "a");
    const wait = limiter.take("pakes", "a");
    expect(wait).toBe(60);
    clock.advance((wait - 1) * 1000);
    expect(limiter.take("pakes", "a")).toBeGreaterThan(0);
    clock.advance(1000);
    expect(limiter.take("pakes", "a")).toBe(0);
  });

  test("clients and limits do not share", () => {
    const limiter = new MemoryLimiter(rates, new FakeClock());
    for (let i = 0; i < 61; i++) limiter.take("opens", "a");
    expect(limiter.take("opens", "a")).toBeGreaterThan(0);
    expect(limiter.take("opens", "b")).toBe(0);
    expect(limiter.take("lookups", "a")).toBe(0);
  });

  test("it forgets clients, so that it cannot be made to fill the memory", () => {
    const clock = new FakeClock();
    const limiter = new MemoryLimiter(rates, clock, 1000);
    for (let i = 0; i < 5000; i++) limiter.take("opens", String(i));
    expect(limiter.size).toBeLessThanOrEqual(1000);
    clock.advance(60_000);
    limiter.sweep();
    expect(limiter.size).toBe(0);
  });
});

describe("addresses", () => {
  test("parsing", () => {
    const text = (address: string) => {
      const bytes = parseAddress(address);
      return bytes && Buffer.from(bytes).toString("hex");
    };
    expect(text("192.168.1.20")).toBe("c0a80114");
    expect(text("::ffff:192.168.1.20")).toBe("c0a80114");
    expect(text("::ffff:c0a8:114")).toBe("c0a80114");
    expect(text("::1")).toBe(`${"00".repeat(15)}01`);
    expect(text("::")).toBe("00".repeat(16));
    expect(text("[2001:db8::5]")).toBe("20010db8000000000000000000000005");
    expect(text("fe80::1%eth0")).toBe("fe800000000000000000000000000001");
    expect(text("1:2:3:4:5:6:7:8")).toBe("00010002000300040005000600070008");
    for (const bad of ["", "1.2.3", "1.2.3.256", "01.2.3.4", "1:2:3", "1::2::3", "1:2:3:4:5:6:7:8:9", "1:2:3:4:5:6:7::8:9", "g::", "a.b.c.d", "1.2.3.4:80"]) {
      expect(parseAddress(bad)).toBeNull();
    }
  });

  test("an IPv6 client is its /64", () => {
    expect(clientKey("2001:db8:1:2:aaaa::1")).toBe(clientKey("2001:db8:1:2:bbbb::2"));
    expect(clientKey("2001:db8:1:2::1")).not.toBe(clientKey("2001:db8:1:3::1"));
    expect(clientKey("::ffff:192.0.2.1")).toBe(clientKey("192.0.2.1"));
    expect(clientKey("192.0.2.1")).not.toBe(clientKey("192.0.2.2"));
  });

  test("a logged address is cut short", () => {
    expect(shortAddress("192.0.2.77")).toBe("192.0.2.x");
    expect(shortAddress("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1::x");
  });

  test("host values", () => {
    expect(hostValue("https", "Relay.Example:443")).toBe("relay.example");
    expect(hostValue("http", "box.lan:80")).toBe("box.lan");
    expect(hostValue("https", "box.lan:80")).toBe("box.lan:80");
    expect(hostValue("http", "192.168.1.5:8080")).toBe("192.168.1.5:8080");
    expect(hostValue("https", "[::1]:8443")).toBe("[::1]:8443");
    for (const bad of ["", "a/b", "user@host", "a b", "host:99999", "host?x"]) expect(hostValue("https", bad)).toBeNull();
  });
});

describe("TURN credentials", () => {
  test("they are what coturn's use-auth-secret expects", async () => {
    const clock = new FakeClock(1_700_000_000_500);
    const turn = new SharedSecretTurn(["stun:t.example:3478", "turn:t.example:3478?transport=udp"], "north", clock, 3600);
    const { iceServers, ttl } = turn.issue("a".repeat(20));
    const username = `1700003600:${"a".repeat(20)}`;
    const key = await crypto.subtle.importKey("raw", Buffer.from("north"), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
    const credential = Buffer.from(await crypto.subtle.sign("HMAC", key, Buffer.from(username))).toString("base64");
    expect(ttl).toBe(3600);
    expect(iceServers).toEqual([
      { urls: ["stun:t.example:3478"] },
      { urls: ["turn:t.example:3478?transport=udp"], username, credential },
    ]);
  });

  test("an empty secret is refused, and STUN alone needs none", () => {
    expect(() => new SharedSecretTurn(["turn:t.example"], "", new FakeClock(), 3600)).toThrow();
    expect(new SharedSecretTurn(["stun:t.example"], "", new FakeClock(), 3600).issue("a").iceServers).toEqual([{ urls: ["stun:t.example"] }]);
  });
});
