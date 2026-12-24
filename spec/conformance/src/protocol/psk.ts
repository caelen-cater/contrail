import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { type Bytes, utf8 } from "./bytes.ts";

export const psk = (kind: "qr" | "code", ikm: Bytes): Bytes =>
  hkdf(sha256, ikm, utf8("contrail psk v1"), utf8(kind), 32);
