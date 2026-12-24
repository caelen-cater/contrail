/** 4 bytes for IPv4 (also when it is written as `::ffff:a.b.c.d`), 16 for IPv6, null for anything else. */
export function parseAddress(text: string): Uint8Array | null {
  const bare = text.replace(/^\[(.*)\]$/, "$1").replace(/%.*$/, "");
  if (!bare.includes(":")) return parseV4(bare);
  const halves = bare.split("::");
  if (halves.length > 2) return null;
  const head = parseGroups(halves[0]!);
  const tail = halves.length === 2 ? parseGroups(halves[1]!) : [];
  if (!head || !tail) return null;
  const missing = 16 - head.length - tail.length;
  if (halves.length === 2 ? missing < 2 : missing !== 0) return null;
  const bytes = new Uint8Array(16);
  bytes.set(head);
  bytes.set(tail, 16 - tail.length);
  const mapped = bytes.subarray(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  return mapped ? bytes.slice(12) : bytes;
}

function parseV4(text: string): Uint8Array | null {
  const parts = text.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) < 256)) return null;
  return Uint8Array.from(parts, Number);
}

function parseGroups(text: string): number[] | null {
  if (text === "") return [];
  const bytes: number[] = [];
  const groups = text.split(":");
  for (const [index, group] of groups.entries()) {
    if (group.includes(".") && index === groups.length - 1) {
      const v4 = parseV4(group);
      if (!v4) return null;
      bytes.push(...v4);
    } else if (/^[0-9a-f]{1,4}$/i.test(group)) {
      const value = Number.parseInt(group, 16);
      bytes.push(value >> 8, value & 255);
    } else {
      return null;
    }
  }
  return bytes;
}

function groups(bytes: Uint8Array, count: number): string {
  return Array.from({ length: count }, (_, i) => ((bytes[i * 2]! << 8) | bytes[i * 2 + 1]!).toString(16)).join(":");
}

/** What a rate limit counts as one client: an IPv4 address or an IPv6 /64. */
export function clientKey(address: string): string {
  const bytes = parseAddress(address);
  if (!bytes) return "unknown";
  return bytes.length === 4 ? bytes.join(".") : `${groups(bytes, 4)}::/64`;
}

/** Enough to tell networks apart in a log, not enough to name a person. */
export function shortAddress(address: string): string {
  const bytes = parseAddress(address);
  if (!bytes) return "unknown";
  return bytes.length === 4 ? `${bytes.subarray(0, 3).join(".")}.x` : `${groups(bytes, 3)}::x`;
}

/** The host value of PROTOCOL.md section 5.1: lower case, without the scheme's default port. */
export function hostValue(scheme: "http" | "https", host: string): string | null {
  if (!/^[^\s/?#@\\]+$/.test(host)) return null;
  try {
    return new URL(`${scheme}://${host}`).host || null;
  } catch {
    return null;
  }
}
