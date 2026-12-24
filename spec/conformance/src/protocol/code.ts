import { random } from "./bytes.ts";

export const ALPHABET = "23456789ACDEFGHJKMNPQRTVWXY";
const LOOKALIKES: Record<string, string> = { B: "8", S: "5", Z: "2", U: "V" };

export interface TypedCode {
  public: string;
  secret: string;
}

export const isPublicHalf = (text: unknown): text is string =>
  typeof text === "string" && /^[2-9AC-HJKMNP-RTV-Y]{2,12}$/.test(text);

export function parseCode(text: string): TypedCode {
  const cleaned = text
    .toUpperCase()
    .replace(/[\s\p{Zs}\p{Pd}]/gu, "")
    .replace(/[BSZU]/g, (c) => LOOKALIKES[c]!);
  for (const c of cleaned) if (!ALPHABET.includes(c)) throw new Error(`"${c}" is never in a code`);
  const code = { public: cleaned.slice(0, -4), secret: cleaned.slice(-4) };
  if (!isPublicHalf(code.public)) throw new Error("a code has 6 to 16 characters");
  return code;
}

export function randomCode(length: number): string {
  let out = "";
  while (out.length < length) {
    const b = random(1)[0]!;
    if (b < 27 * 9) out += ALPHABET[b % 27];
  }
  return out;
}
