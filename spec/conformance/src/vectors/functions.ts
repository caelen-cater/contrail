import * as P from "../protocol/index.ts";

/** The driver protocol's stateless functions, answered by this suite's own code. */
export type Fields = Record<string, unknown>;

const text = (fields: Fields, key: string): string => {
  const v = fields[key];
  if (typeof v !== "string") throw new Error(`${key} is missing`);
  return v;
};
const bytes = (fields: Fields, key: string, length?: number): P.Bytes => {
  const out = P.unhex(text(fields, key));
  if (length !== undefined && out.length !== length) throw new Error(`${key} is not ${length} bytes`);
  return out;
};

interface NoiseSide {
  static: string;
  ephemeral: string;
  payloads: string[];
}

export const FUNCTIONS: Record<string, (fields: Fields) => Fields> = {
  identity(f) {
    const id = P.identityFrom(bytes(f, "idSeed", 32), bytes(f, "staticKey", 32));
    return {
      idk: P.hex(id.idk),
      xpk: P.hex(id.xpk),
      deviceId: id.deviceId,
      fingerprint: P.fingerprintOf(id.idk),
      proof: P.hex(id.proof),
    };
  },
  verify_proof: (f) => ({ valid: P.verifyProof(bytes(f, "idk"), bytes(f, "xpk"), bytes(f, "proof")) }),
  relay_auth: (f) => ({
    sig: P.hex(
      P.signRelayAuth(bytes(f, "idSeed", 32), text(f, "host"), text(f, "room"), text(f, "role"), bytes(f, "nonce", 32)),
    ),
  }),
  "envelope.encode": (f) => ({ bytes: P.hex(P.encodeEnvelope(P.fromJson(f["envelope"]) as never)) }),
  "envelope.decode": (f) => ({ envelope: P.toJson(P.decodeEnvelope(bytes(f, "bytes"))) }),
  "message.encode": (f) => ({ bytes: P.hex(P.encodeMessage(P.fromJson(f["message"]) as never)) }),
  "message.decode": (f) => ({ message: P.toJson(P.decodeMessage(bytes(f, "bytes"))) }),
  "code.parse": (f) => ({ ...P.parseCode(text(f, "text")) }),
  "link.parse"(f) {
    const link = P.parseLink(text(f, "url"));
    return { deviceId: link.deviceId, relay: link.relay, direct: link.direct, secret: P.hex(link.secret) };
  },
  "link.build": (f) => ({
    url: P.buildLink({
      deviceId: text(f, "deviceId"),
      relay: f["relay"] === null ? null : text(f, "relay"),
      direct: f["direct"] as string[],
      secret: bytes(f, "secret", 16),
    }),
  }),
  "relay.host_value": (f) => ({ host: P.hostValue(text(f, "relay")) }),
  psk(f) {
    const kind = text(f, "kind");
    if (kind !== "qr" && kind !== "code") throw new Error("kind is qr or code");
    return { psk: P.hex(P.psk(kind, bytes(f, "ikm"))) };
  },
  cpace(f) {
    const role = text(f, "role");
    if (role !== "a" && role !== "b") throw new Error("role is a or b");
    const input = { prs: bytes(f, "prs"), sid: bytes(f, "sid"), ci: bytes(f, "ci"), scalar: bytes(f, "scalar", 32) };
    const out = P.cpaceIsk(role, input, bytes(f, "peer"));
    return { share: P.hex(out.share), isk: P.hex(out.isk) };
  },
  "cpace.ci": (f) => ({ ci: P.hex(P.cpaceCi(text(f, "sender"), text(f, "receiver"), text(f, "public"))) }),
  noise(f) {
    const p = text(f, "p");
    if (p !== "qr" && p !== "code" && p !== "ik") throw new Error("p is qr, code or ik");
    const initiator = f["initiator"] as NoiseSide;
    const responder = f["responder"] as NoiseSide;
    const prologue = P.prologue(p, text(f, "sender"), text(f, "receiver"), bytes(f, "ch", 16));
    const side = (which: NoiseSide, isInitiator: boolean) =>
      new P.Handshake({
        pattern: P.patternFor(p),
        initiator: isInitiator,
        prologue,
        s: P.unhex(which.static),
        e: P.unhex(which.ephemeral),
        rs: isInitiator && p === "ik" ? P.publicStatic(P.unhex(responder.static)) : undefined,
        psks: p === "ik" ? [] : [bytes(f, "psk", 32)],
      });
    const a = side(initiator, true);
    const b = side(responder, false);
    const payloads = { a: [...initiator.payloads], b: [...responder.payloads] };
    const messages: string[] = [];
    while (!a.done) {
      const [writer, reader, mine] = a.myTurn ? ([a, b, payloads.a] as const) : ([b, a, payloads.b] as const);
      const message = writer.write(P.unhex(mine.shift() ?? ""));
      reader.read(message);
      messages.push(P.hex(message));
    }
    const hello = P.utf8("hello");
    const none = new Uint8Array(0);
    return {
      messages,
      hash: P.hex(a.hash),
      transport: [P.hex(P.seal(a.split().send, 0, none, hello)), P.hex(P.seal(b.split().send, 0, none, hello))],
    };
  },
};
