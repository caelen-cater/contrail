import { describe, expect, test } from "bun:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import { ModelDriver } from "../src/model/driver.ts";
import * as P from "../src/protocol/index.ts";
import { generate, serialise } from "../src/vectors/generate.ts";
import { vectorTests } from "../src/vectors/mode.ts";
import { staleFiles } from "../src/vectors/write.ts";

const FUNCTIONS = "identity verify_proof relay_auth envelope.encode envelope.decode message.encode message.decode code.parse link.parse link.build relay.host_value psk cpace cpace.ci noise".split(" ");

describe("the vector files", () => {
  test("are what the generator makes, every time", async () => {
    expect(await staleFiles()).toEqual([]);
    const [one, two] = [generate(), generate()];
    for (const [name, file] of one) expect(serialise(two.get(name)!)).toBe(serialise(file));
  });

  test("cover every function of the driver protocol, with cases that must fail wherever a function can", () => {
    const files = [...generate().values()];
    expect(new Set(files.map((f) => f.do))).toEqual(new Set(FUNCTIONS));
    const canFail = new Set(files.filter((f) => f.cases.some((c) => c.error)).map((f) => f.do));
    for (const f of ["envelope.decode", "message.decode", "code.parse", "link.parse", "cpace", "relay.host_value"]) expect(canFail).toContain(f);
    expect(files.find((f) => f.do === "verify_proof")!.cases.some((c) => c.out!["valid"] === false)).toBe(true);
  });

  test("have one stable id per case", async () => {
    const ids = (await vectorTests()).map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("have small-order keys whose signatures a lenient check would take", () => {
    const cases = generate().get("verify_proof.json")!.cases.filter((c) => c.name.includes("lenient"));
    const taken = cases.filter((c) => {
      const [idk, xpk, proof] = ["idk", "xpk", "proof"].map((k) => P.unhex(String(c.in[k]))) as [P.Bytes, P.Bytes, P.Bytes];
      try {
        return ed25519.verify(proof, P.proofInput(xpk), idk, { zip215: true });
      } catch {
        return false;
      }
    });
    expect(cases.length).toBe(12);
    // The library refuses only the identity with the sign bit set, which has no x to be negative.
    expect(taken.length).toBeGreaterThanOrEqual(11);
  });

  test("notice a client that is wrong", async () => {
    const tests = await vectorTests();
    const model = new ModelDriver();
    const broken = {
      events: model.events,
      stop: async () => {},
      call: async (what: string, fields?: Record<string, unknown>) => {
        const answer = await model.call(what, fields);
        return what === "psk" ? { psk: "00".repeat(32) } : what === "verify_proof" ? { valid: true } : what === "link.build" ? { url: String(answer["url"]).replace(/k=./, "k=A") } : answer;
      },
    };
    const failed = new Set<string>();
    for (const t of tests)
      await t.run(broken, { log: () => {}, onEnd: () => {} }).catch(() => failed.add(t.id.split(".")[1]!));
    expect(failed).toEqual(new Set(["psk", "verify_proof", "link"]));
  });

  test("allow a link to be percent encoded in another way", async () => {
    const tests = (await vectorTests()).filter((t) => t.id.startsWith("vectors.link.build"));
    const model = new ModelDriver();
    const encoded = {
      events: model.events,
      stop: async () => {},
      call: async (what: string, fields?: Record<string, unknown>) => {
        const { url } = await model.call(what, fields);
        return { url: String(url).replace(/([?&][ra]=)([^&#]*)/g, (_, k, v) => k + encodeURIComponent(v)) };
      },
    };
    for (const t of tests) await t.run(encoded, { log: () => {}, onEnd: () => {} });
  });
});
