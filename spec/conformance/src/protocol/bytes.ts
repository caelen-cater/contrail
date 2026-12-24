export type Bytes = Uint8Array;

const encoder = new TextEncoder();

export const utf8 = (text: string): Bytes => encoder.encode(text);

export function hex(bytes: Bytes): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export function unhex(text: string): Bytes {
  if (text.length % 2 !== 0 || /[^0-9a-f]/i.test(text)) throw new Error(`not hex: ${text}`);
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function concat(...parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function equal(a: Bytes, b: Bytes): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export const random = (length: number): Bytes => crypto.getRandomValues(new Uint8Array(length));

function toBase(bytes: Bytes, alphabet: string, bits: number): string {
  let out = "";
  let held = 0;
  let count = 0;
  for (const b of bytes) {
    held = (held << 8) | b;
    count += 8;
    while (count >= bits) {
      count -= bits;
      out += alphabet[(held >> count) & ((1 << bits) - 1)];
    }
    held &= (1 << count) - 1;
  }
  if (count > 0) out += alphabet[(held << (bits - count)) & ((1 << bits) - 1)];
  return out;
}

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export const base32 = (bytes: Bytes): string => toBase(bytes, BASE32, 5);
export const base64url = (bytes: Bytes): string => toBase(bytes, BASE64URL, 6);

export function unbase64url(text: string): Bytes {
  if (text.length % 4 === 1) throw new Error("impossible base64url length");
  const out = new Uint8Array(Math.floor((text.length * 6) / 8));
  let held = 0;
  let count = 0;
  let at = 0;
  for (const c of text) {
    const value = BASE64URL.indexOf(c);
    if (value < 0) throw new Error("not base64url");
    held = ((held << 6) | value) & 0xffff;
    count += 6;
    if (count >= 8) {
      count -= 8;
      out[at++] = (held >> count) & 0xff;
    }
  }
  return out;
}
