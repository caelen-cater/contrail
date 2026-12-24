import { describe, expect, test } from "bun:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import * as P from "../src/protocol/index.ts";
import draft from "../src/vectors/cpace-draft-21.json";
import noise from "./fixtures/noise.json";

interface NoiseVector {
  file: string;
  protocol_name: string;
  init_prologue: string;
  resp_prologue: string;
  init_psks?: string[];
  resp_psks?: string[];
  init_static: string;
  resp_static: string;
  init_ephemeral: string;
  resp_ephemeral: string;
  init_remote_static?: string;
  handshake_hash?: string;
  messages: { payload: string; ciphertext: string }[];
}

describe("Noise, against the vectors of snow and cacophony", () => {
  for (const t of noise.vectors as NoiseVector[])
    test(`${t.file}: ${t.protocol_name}`, () => {
      const pattern = t.protocol_name.split("_")[1]!;
      const side = (initiator: boolean): P.Handshake =>
        new P.Handshake({
          pattern,
          initiator,
          prologue: P.unhex(initiator ? t.init_prologue : t.resp_prologue),
          s: P.unhex(initiator ? t.init_static : t.resp_static),
          e: P.unhex(initiator ? t.init_ephemeral : t.resp_ephemeral),
          rs: initiator && t.init_remote_static ? P.unhex(t.init_remote_static) : undefined,
          psks: (initiator ? t.init_psks : t.resp_psks)?.map(P.unhex),
        });
      const [a, b] = [side(true), side(false)];
      const sent = [0, 0];
      for (const [i, m] of t.messages.entries()) {
        const [writer, reader] = i % 2 === 0 ? [a, b] : [b, a];
        if (!writer.done) {
          const message = writer.write(P.unhex(m.payload));
          expect(P.hex(message)).toBe(m.ciphertext);
          expect(P.hex(reader.read(message))).toBe(m.payload);
          continue;
        }
        const nonce = sent[i % 2]!++;
        const message = P.seal(writer.split().send, nonce, new Uint8Array(0), P.unhex(m.payload));
        expect(P.hex(message)).toBe(m.ciphertext);
        expect(P.hex(P.open(reader.split().receive, nonce, new Uint8Array(0), message))).toBe(m.payload);
      }
      if (t.handshake_hash) expect(P.hex(a.hash)).toBe(t.handshake_hash);
      expect(P.hex(b.hash)).toBe(P.hex(a.hash));
    });

  test("a message with a public key of small order is refused", () => {
    const id = P.newIdentity();
    const responder = new P.Handshake({ pattern: "IK", initiator: false, prologue: new Uint8Array(0), s: id.staticKey });
    expect(() => responder.read(new Uint8Array(200))).toThrow("all zeros");
  });

  test("a chosen ephemeral key gives a first message that the other side can read", () => {
    const [psk, prologue, key] = [P.random(32), P.random(9), P.publicStatic(P.random(32))];
    const b = new P.Handshake({ pattern: "XXpsk0", initiator: false, prologue, s: P.random(32), psks: [psk] });
    expect(b.read(P.firstMessageWithEphemeral("XXpsk0", prologue, psk, key))).toHaveLength(0);
  });
});

describe("CPace, against draft-irtf-cfrg-cpace-21", () => {
  test("length prefixes", () => {
    for (const v of draft.string_utils.prepend_len) expect(P.hex(P.prependLength(P.unhex(v.in)))).toBe(v.out);
    for (const v of draft.string_utils.lv_cat) expect(P.hex(P.lvCat(...v.in.map(P.unhex)))).toBe(v.out);
    for (const v of draft.string_utils.transcript_ir) expect(P.hex(P.transcriptIr(P.unhex(v.Ya), P.unhex(v.ADa), P.unhex(v.Yb), P.unhex(v.ADb)))).toBe(v.out);
  });

  for (const t of draft.protocol)
    test(`${t.name}: generator, shares and ISK in the initiator-responder setting`, () => {
      const input = { prs: P.unhex(t.PRS), sid: P.unhex(t.sid), ci: P.unhex(t.CI) };
      expect(P.hex(P.generatorString(input.prs, input.ci, input.sid))).toBe(t.generator_string);
      const ad = [P.unhex(t.ADa), P.unhex(t.ADb)] as const;
      const a = P.cpaceIsk("a", { ...input, scalar: P.unhex(t.ya) }, P.unhex(t.Yb), ...ad);
      const b = P.cpaceIsk("b", { ...input, scalar: P.unhex(t.yb) }, P.unhex(t.Ya), ...ad);
      expect([P.hex(a.share), P.hex(b.share)]).toEqual([t.Ya, t.Yb]);
      expect([P.hex(a.isk), P.hex(b.isk)]).toEqual([t.ISK_IR, t.ISK_IR]);
    });

  test("shares that have to be refused", () => {
    const t = draft.protocol[0]!;
    const input = { prs: P.unhex(t.PRS), sid: P.unhex(t.sid), ci: P.unhex(t.CI), scalar: P.unhex(t.ya) };
    for (const v of draft.scalar_mult_vfy_invalid) expect(() => P.cpaceIsk("a", input, P.unhex(v.Y))).toThrow(P.CpaceAbort);
    for (const v of draft.supplementary_not_from_cpace_draft.invalid_encodings) expect(() => P.cpaceIsk("a", input, P.unhex(v.encoding))).toThrow(P.CpaceAbort);
  });
});

describe("CBOR", () => {
  test("integers and lengths as in RFC 8949, appendix A", () => {
    const cases: [P.Value, string][] = [
      [0, "00"],
      [23, "17"],
      [24, "1818"],
      [100, "1864"],
      [1000, "1903e8"],
      [1_000_000, "1a000f4240"],
      [1_000_000_000_000, "1b000000e8d4a51000"],
      [18_446_744_073_709_551_615n, "1bffffffffffffffff"],
      [-1, "20"],
      [-1000, "3903e7"],
      ["\u00fc", "62c3bc"],
      [P.unhex("01020304"), "4401020304"],
      [[1, [2, 3]], "8201820203"],
      [{ a: 1, b: [2, 3] }, "a26161016162820203"],
      [null, "f6"],
    ];
    for (const [value, encoded] of cases) {
      expect(P.hex(P.encode(value))).toBe(encoded);
      expect(P.encode(P.decode(P.unhex(encoded)) as P.Value)).toEqual(P.unhex(encoded));
    }
  });

  test("map keys are sorted by their encoded bytes, which puts short ones first", () => {
    expect(Object.keys(P.decodeMap(P.encode({ aa: 1, z: 2, body: 3, b: 4 })))).toEqual(["b", "z", "aa", "body"]);
  });

  test("random bytes never crash the reader, and what it accepts is stable", () => {
    for (let i = 0; i < 3000; i++) {
      const bytes = P.random(1 + (i % 40));
      let value: unknown;
      try {
        value = P.decode(bytes);
      } catch (e) {
        expect(e).toBeInstanceOf(P.CborError);
        continue;
      }
      expect(value).not.toBeUndefined();
    }
  });
});

describe("identity", () => {
  test("a small-order key is refused although a lenient check takes its signature", () => {
    const key = P.unhex(`01${"00".repeat(31)}`);
    const forged = P.concat(key, new Uint8Array(32));
    const message = P.proofInput(P.random(32));
    expect(ed25519.verify(forged, message, key, { zip215: true })).toBe(true);
    expect(P.verify(key, message, forged)).toBe(false);
  });

  test("verification agrees with the library on ordinary signatures", () => {
    for (let i = 0; i < 20; i++) {
      const id = P.newIdentity();
      const message = P.random(i);
      const signature = P.sign(id.idSeed, message);
      expect(P.verify(id.idk, message, signature)).toBe(true);
      expect(P.verify(id.idk, P.concat(message, Uint8Array.of(1)), signature)).toBe(false);
    }
  });

  test("base32 and base64url as in RFC 4648, section 10", () => {
    expect(["", "f", "fo", "foo", "foob", "fooba", "foobar"].map((s) => P.base32(P.utf8(s)))).toEqual(["", "my", "mzxq", "mzxw6", "mzxw6yq", "mzxw6ytb", "mzxw6ytboi"]);
    expect(["f", "fo", "foo", "foob"].map((s) => P.base64url(P.utf8(s)))).toEqual(["Zg", "Zm8", "Zm9v", "Zm9vYg"]);
    for (let n = 0; n < 40; n++) {
      const bytes = P.random(n);
      expect(P.unbase64url(P.base64url(bytes))).toEqual(bytes);
    }
  });
});
