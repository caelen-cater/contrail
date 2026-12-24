import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";

/** Nobody ever sees half a file, also when the power goes in between. */
export function replaceFile(path: string, content: string, mode: number): void {
  const draft = `${path}.${randomBytes(6).toString("hex")}`;
  const file = openSync(draft, "wx", mode);
  try {
    writeSync(file, content);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(draft, path);
}

export function makePrivateDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
}

/** Reads a secret, or makes one on the first run. */
export function secretFile(path: string): string {
  if (!existsSync(path)) {
    makePrivateDir(dirname(path));
    replaceFile(path, `${randomBytes(32).toString("hex")}\n`, 0o600);
  }
  const secret = readFileSync(path, "utf8").trim();
  if (secret.length < 32) throw new Error(`${path} should hold a secret of at least 32 characters. Delete it to get a new one.`);
  return secret;
}
