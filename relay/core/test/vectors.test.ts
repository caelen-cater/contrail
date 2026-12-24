import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ed25519 } from "@noble/curves/ed25519.js";
import { deviceIdOf, encode, readEnvelope, signInInput, verifySignature, verifySignIn, type CborInput, type Role } from "../src/index.ts";

/** The shared vectors that cover something a relay does too. */
interface Case {
  readonly name: string;
  readonly in: Record<string, any>;
  readonly out?: Record<string, any>;
  readonly error?: true;
}
const cases = (name: string): Case[] =>
  (JSON.parse(readFileSync(join(import.meta.dir, `../../../spec/vectors/${name}.json`), "utf8")) as { cases: Case[] }).cases;
const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, "hex"));
const hex = (value: Uint8Array) => Buffer.from(value).toString("hex");

/** `{"$bytes": "00ff"}` stands for a byte string. */
function fromJson(value: any): CborInput {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map(fromJson);
  if (typeof value.$bytes === "string") return bytes(value.$bytes);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fromJson(item)]));
}

describe("vectors", () => {
  test("device IDs", () => {
    const usable = cases("identity").filter(({ out }) => out?.["deviceId"]);
    expect(usable.length).toBeGreaterThan(0);
    for (const { out } of usable) expect(deviceIdOf(bytes(out!["idk"]))).toBe(out!["deviceId"]);
  });

  test("relay sign-in", () => {
    for (const { in: { idSeed, host, room, role, nonce }, out } of cases("relay_auth")) {
      const signIn = { host, room, role: role as Role, nonce: bytes(nonce) };
      const key = ed25519.getPublicKey(bytes(idSeed));
      expect(hex(ed25519.sign(signInInput(signIn), bytes(idSeed)))).toBe(out!["sig"]);
      expect(verifySignIn(bytes(out!["sig"]), signIn, key)).toBe(true);
    }
  });

  test.each(cases("verify_proof").map((item) => [item.name, item] as const))("signature: %s", (_name, { in: { idk, xpk, proof }, out }) => {
    expect(verifySignature(bytes(proof), encode(["contrail static key v1", bytes(xpk)]), bytes(idk))).toBe(out!["valid"]);
  });

  test("writing envelopes", () => {
    for (const { in: { envelope }, out } of cases("envelope.encode")) expect(hex(encode(fromJson(envelope)))).toBe(out!["bytes"]);
  });

  test.each(cases("envelope.decode").map((item) => [item.name, item] as const))("reading an envelope: %s", (name, item) => {
    const read = readEnvelope(bytes(item.in["bytes"]));
    if (item.out) {
      const { v, from, to, type, seq, ch, body } = fromJson(item.out["envelope"]) as Record<string, any>;
      expect(read).toEqual({ v, from, to, type, seq, ch, body });
    } else if (name.startsWith("a channel ")) {
      // Only devices look at `ch`. For a relay it is not among the fields of rule 2.
      expect(read).toMatchObject({ ch: undefined });
    } else {
      expect(read).toBeNull();
    }
  });
});
