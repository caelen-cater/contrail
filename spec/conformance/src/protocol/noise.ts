import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { type Bytes, concat, random, utf8 } from "./bytes.ts";
import { encode } from "./cbor.ts";

const EMPTY = new Uint8Array(0);
const DHLEN = 32;
const TAGLEN = 16;

type Token = "e" | "s" | "ee" | "es" | "se" | "ss" | "psk";

interface Pattern {
  /** Whether the responder's static key is known to the initiator beforehand. */
  preS: boolean;
  messages: Token[][];
}

const PATTERNS: Record<string, Pattern> = {
  XX: { preS: false, messages: [["e"], ["e", "ee", "s", "es"], ["s", "se"]] },
  XXpsk0: { preS: false, messages: [["psk", "e"], ["e", "ee", "s", "es"], ["s", "se"]] },
  XXpsk3: { preS: false, messages: [["e"], ["e", "ee", "s", "es"], ["s", "se", "psk"]] },
  "XXpsk0+psk1": { preS: false, messages: [["psk", "e", "psk"], ["e", "ee", "s", "es"], ["s", "se"]] },
  IK: { preS: true, messages: [["e", "es", "s", "ss"], ["e", "ee", "se"]] },
};

export class NoiseError extends Error {}

function dh(privateKey: Bytes, publicKey: Bytes): Bytes {
  try {
    return x25519.getSharedSecret(privateKey, publicKey);
  } catch {
    throw new NoiseError("the X25519 result is all zeros");
  }
}

function nonceBytes(n: number | bigint): Bytes {
  const out = new Uint8Array(12);
  new DataView(out.buffer).setBigUint64(4, BigInt(n), true);
  return out;
}

export const seal = (key: Bytes, n: number | bigint, ad: Bytes, plaintext: Bytes): Bytes =>
  chacha20poly1305(key, nonceBytes(n), ad).encrypt(plaintext);

export function open(key: Bytes, n: number | bigint, ad: Bytes, ciphertext: Bytes): Bytes {
  if (ciphertext.length < TAGLEN) throw new NoiseError("too short to decrypt");
  try {
    return chacha20poly1305(key, nonceBytes(n), ad).decrypt(ciphertext);
  } catch {
    throw new NoiseError("does not decrypt");
  }
}

/** HKDF of section 4.3 of the specification: outputs of 32 bytes each. */
const noiseHkdf = (chainingKey: Bytes, material: Bytes, outputs: 2 | 3): Bytes[] => {
  const okm = hkdf(sha256, material, chainingKey, EMPTY, 32 * outputs);
  return Array.from({ length: outputs }, (_, i) => okm.slice(32 * i, 32 * (i + 1)));
};

export interface HandshakeOptions {
  pattern: string;
  initiator: boolean;
  prologue: Bytes;
  s: Bytes;
  e?: Bytes | undefined;
  rs?: Bytes | undefined;
  psks?: Bytes[] | undefined;
}

export class Handshake {
  private ck: Bytes;
  private h: Bytes;
  private k: Bytes | null = null;
  private n = 0;
  private e: Bytes | null = null;
  private re: Bytes | null = null;
  rs: Bytes | null;
  private step = 0;
  private readonly pattern: Pattern;
  private readonly psks: Bytes[];
  private readonly usesPsk: boolean;

  constructor(private readonly o: HandshakeOptions) {
    const pattern = PATTERNS[o.pattern];
    if (!pattern) throw new NoiseError(`unknown pattern ${o.pattern}`);
    this.pattern = pattern;
    this.usesPsk = o.pattern.includes("psk");
    this.psks = [...(o.psks ?? [])];
    this.rs = o.rs ?? null;
    const name = utf8(`Noise_${o.pattern}_25519_ChaChaPoly_SHA256`);
    if (name.length <= 32) {
      this.h = new Uint8Array(32);
      this.h.set(name);
    } else {
      this.h = sha256(name);
    }
    this.ck = this.h;
    this.mixHash(o.prologue);
    if (pattern.preS) this.mixHash(o.initiator ? o.rs! : x25519.getPublicKey(o.s));
  }

  get hash(): Bytes {
    return this.h;
  }
  get done(): boolean {
    return this.step === this.pattern.messages.length;
  }
  get myTurn(): boolean {
    return !this.done && (this.step % 2 === 0) === this.o.initiator;
  }

  private mixHash(data: Bytes): void {
    this.h = sha256(concat(this.h, data));
  }
  private mixKey(material: Bytes): void {
    const [ck, k] = noiseHkdf(this.ck, material, 2);
    this.ck = ck!;
    this.k = k!;
    this.n = 0;
  }
  private mixPsk(): void {
    const psk = this.psks.shift();
    if (psk?.length !== 32) throw new NoiseError("a 32 byte psk is needed");
    const [ck, h, k] = noiseHkdf(this.ck, psk, 3);
    this.ck = ck!;
    this.mixHash(h!);
    this.k = k!;
    this.n = 0;
  }
  private encryptAndHash(plaintext: Bytes): Bytes {
    const out = this.k ? seal(this.k, this.n++, this.h, plaintext) : plaintext;
    this.mixHash(out);
    return out;
  }
  private decryptAndHash(ciphertext: Bytes): Bytes {
    const out = this.k ? open(this.k, this.n++, this.h, ciphertext) : ciphertext;
    this.mixHash(ciphertext);
    return out;
  }
  private mixDh(token: "ee" | "es" | "se" | "ss"): void {
    const mine = token[this.o.initiator ? 0 : 1] === "e" ? this.e! : this.o.s;
    const theirs = token[this.o.initiator ? 1 : 0] === "e" ? this.re! : this.rs!;
    this.mixKey(dh(mine, theirs));
  }

  write(payload: Bytes): Bytes {
    if (!this.myTurn) throw new NoiseError("not this side's turn to write");
    const parts: Bytes[] = [];
    for (const token of this.pattern.messages[this.step]!) {
      if (token === "e") {
        this.e = this.o.e ?? random(32);
        const pub = x25519.getPublicKey(this.e);
        parts.push(pub);
        this.mixHash(pub);
        if (this.usesPsk) this.mixKey(pub);
      } else if (token === "s") {
        parts.push(this.encryptAndHash(x25519.getPublicKey(this.o.s)));
      } else if (token === "psk") {
        this.mixPsk();
      } else {
        this.mixDh(token);
      }
    }
    parts.push(this.encryptAndHash(payload));
    this.step++;
    return concat(...parts);
  }

  read(message: Bytes): Bytes {
    if (this.done || this.myTurn) throw new NoiseError("not this side's turn to read");
    let rest = message;
    const take = (n: number): Bytes => {
      if (rest.length < n) throw new NoiseError("handshake message too short");
      const out = rest.slice(0, n);
      rest = rest.subarray(n);
      return out;
    };
    for (const token of this.pattern.messages[this.step]!) {
      if (token === "e") {
        this.re = take(DHLEN);
        this.mixHash(this.re);
        if (this.usesPsk) this.mixKey(this.re);
      } else if (token === "s") {
        this.rs = this.decryptAndHash(take(DHLEN + (this.k ? TAGLEN : 0)));
      } else if (token === "psk") {
        this.mixPsk();
      } else {
        this.mixDh(token);
      }
    }
    const payload = this.decryptAndHash(rest);
    this.step++;
    return payload;
  }

  /** The two transport keys: what this side sends with, and what it reads with. */
  split(): { send: Bytes; receive: Bytes } {
    if (!this.done) throw new NoiseError("the handshake is not done");
    const [first, second] = noiseHkdf(this.ck, EMPTY, 2);
    return this.o.initiator ? { send: first!, receive: second! } : { send: second!, receive: first! };
  }
}

/**
 * An hs.1 with a chosen ephemeral public key that nobody has the private key
 * of, which works for patterns whose first message does no Diffie-Hellman.
 */
export function firstMessageWithEphemeral(pattern: "XXpsk0", prologue: Bytes, psk: Bytes, publicKey: Bytes): Bytes {
  let h: Bytes = sha256(utf8(`Noise_${pattern}_25519_ChaChaPoly_SHA256`));
  let ck: Bytes = h;
  h = sha256(concat(h, prologue));
  const [ck1, h1] = noiseHkdf(ck, psk, 3);
  ck = ck1!;
  h = sha256(concat(h, h1!));
  h = sha256(concat(h, publicKey));
  const [, k] = noiseHkdf(ck, publicKey, 2);
  return concat(publicKey, seal(k!, 0, h, EMPTY));
}

export type HandshakeKind = "qr" | "code" | "ik";

export const patternFor = (p: HandshakeKind): string => (p === "ik" ? "IK" : "XXpsk0");

export const prologue = (p: string, sender: string, receiver: string, ch: Bytes): Bytes =>
  encode(["contrail noise v1", p, sender, receiver, ch]);
