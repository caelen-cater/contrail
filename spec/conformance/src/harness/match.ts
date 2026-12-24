/**
 * Compares JSON values. Fields that `expected` does not have are ignored at any
 * depth, because a reader may keep or drop what it does not know.
 * Returns what differs, or null.
 */
export function difference(expected: unknown, actual: unknown, path = ""): string | null {
  const at = path === "" ? "the answer" : path;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${at} is ${show(actual)}, expected ${show(expected)}`;
    if (actual.length !== expected.length) return `${at} has ${actual.length} items, expected ${expected.length}`;
    for (let i = 0; i < expected.length; i++) {
      const d = difference(expected[i], actual[i], `${path}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (typeof expected === "object" && expected !== null) {
    if (typeof actual !== "object" || actual === null || Array.isArray(actual))
      return `${at} is ${show(actual)}, expected ${show(expected)}`;
    for (const [k, v] of Object.entries(expected)) {
      const where = path === "" ? k : `${path}.${k}`;
      if (!(k in actual)) return `${where} is missing, expected ${show(v)}`;
      const d = difference(v, (actual as Record<string, unknown>)[k], where);
      if (d) return d;
    }
    return null;
  }
  return Object.is(expected, actual) ? null : `${at} is ${show(actual)}, expected ${show(expected)}`;
}

export function show(value: unknown): string {
  const text =
    typeof value === "string"
      ? JSON.stringify(value)
      : (JSON.stringify(value, (_, v) =>
          v instanceof Uint8Array ? `h'${Buffer.from(v).toString("hex")}'` : typeof v === "bigint" ? `${v}` : v,
        ) ?? String(value));
  return text.length > 300 ? `${text.slice(0, 300)}… (${text.length} characters)` : text;
}
