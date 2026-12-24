import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { parseAddress } from "@contrail/relay-core";

/** Just enough DER to write one kind of certificate. */
function tlv(tag: number, ...parts: readonly Uint8Array[]): Buffer {
  const body = Buffer.concat(parts);
  const { length } = body;
  const size = length < 0x80 ? [length] : length < 0x100 ? [0x81, length] : [0x82, length >> 8, length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
}

const sequence = (...parts: readonly Uint8Array[]) => tlv(0x30, ...parts);
const oid = (hex: string) => tlv(0x06, Buffer.from(hex, "hex"));

const COMMON_NAME = oid("550403");
const ECDSA_WITH_SHA256 = sequence(oid("2a8648ce3d040302"));
const TRUE = tlv(0x01, Buffer.from([0xff]));

function time(date: Date): Buffer {
  const text = `${date.toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z`;
  // RFC 5280: UTCTime up to 2049, GeneralizedTime after that.
  return date.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(text.slice(2))) : tlv(0x18, Buffer.from(text));
}

function extension(id: string, critical: boolean, value: Uint8Array): Buffer {
  return sequence(oid(id), ...(critical ? [TRUE] : []), tlv(0x04, value));
}

function altName(name: string): Buffer {
  const address = parseAddress(name);
  return address ? tlv(0x87, address) : tlv(0x82, Buffer.from(name, "ascii"));
}

export interface KeyAndCertificate {
  readonly key: string;
  readonly cert: string;
}

/** A P-256 certificate that vouches for itself, for a server that goes by `names` (DNS names and addresses). */
export function selfSigned(names: readonly string[], from: Date, to: Date): KeyAndCertificate {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40;
  const subject = sequence(tlv(0x31, sequence(COMMON_NAME, tlv(0x0c, Buffer.from("Contrail relay")))));
  // An uncompressed P-256 point, which is what the identifier is a hash of, is the last 65 bytes.
  const keyId = createHash("sha1").update(spki.subarray(-65)).digest();

  const body = sequence(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, serial),
    ECDSA_WITH_SHA256,
    subject,
    sequence(time(from), time(to)),
    subject,
    spki,
    tlv(
      0xa3,
      sequence(
        extension("551d13", true, sequence()), // basicConstraints: not a CA
        extension("551d0f", true, Buffer.from([0x03, 0x02, 0x07, 0x80])), // keyUsage: digitalSignature
        extension("551d25", false, sequence(oid("2b06010505070301"))), // extKeyUsage: serverAuth
        extension("551d11", false, sequence(...names.map(altName))),
        extension("551d0e", false, tlv(0x04, keyId)),
      ),
    ),
  );
  const signature = tlv(0x03, Buffer.from([0]), sign("sha256", body, privateKey));
  const lines = sequence(body, ECDSA_WITH_SHA256, signature).toString("base64").match(/.{1,64}/g)!;
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    cert: `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`,
  };
}
