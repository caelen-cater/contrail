import { createPrivateKey, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAddress, type Log } from "@contrail/relay-core";
import { makePrivateDir, replaceFile } from "./files.ts";
import { thisMachine, type Machine } from "./machine.ts";
import { selfSigned, type KeyAndCertificate } from "./x509.ts";

const DAY = 86_400_000;
/** Apple's limit for a certificate is 397 days (13 months). */
const LIFETIME = 396 * DAY;
const RENEW_BEFORE = 14 * DAY;

export interface CertificateSource {
  /** Throws when there is none to be had. */
  load(): KeyAndCertificate;
}

/** SHA-256 in the form that browsers show. */
export function fingerprint(cert: string): string {
  return new X509Certificate(cert).fingerprint256;
}

/** A certificate that something else looks after, such as certbot. */
export class CertificateFiles implements CertificateSource {
  constructor(private readonly files: { readonly cert: string; readonly key: string }) {}

  load(): KeyAndCertificate {
    const cert = readFileSync(this.files.cert, "utf8");
    const key = readFileSync(this.files.key, "utf8");
    if (!new X509Certificate(cert).checkPrivateKey(createPrivateKey(key))) {
      throw new Error("TLS_KEY_FILE is not the key of TLS_CERT_FILE");
    }
    return { cert, key };
  }
}

/** A certificate that the relay makes for itself and keeps in its data folder. */
export class OwnCertificate implements CertificateSource {
  readonly #dir: string;

  constructor(
    dataDir: string,
    private readonly publicNames: readonly string[],
    private readonly log: Log,
    private readonly machine: () => Machine = thisMachine,
    private readonly now: () => number = Date.now,
  ) {
    this.#dir = join(dataDir, "tls");
  }

  load(): KeyAndCertificate {
    const { names, v4, v6 } = this.machine();
    // Global IPv6 addresses change every day on most machines. They are worth
    // having in a certificate, but not worth a new browser warning each time.
    const needed = [...new Set(this.publicNames.length > 0 ? this.publicNames : ["localhost", "127.0.0.1", ...names, ...v4])];
    const stored = this.#read();
    const reason = stored ? this.#fault(stored, needed) : "there is none yet";
    if (stored && reason === null) return stored;

    const all = [...new Set([...needed, "localhost", "127.0.0.1", "::1", ...names, ...v4, ...v6])];
    const from = this.now() - DAY;
    const made = selfSigned(all, new Date(from), new Date(from + LIFETIME));
    makePrivateDir(this.#dir);
    replaceFile(join(this.#dir, "key.pem"), made.key, 0o600);
    replaceFile(join(this.#dir, "cert.pem"), made.cert, 0o644);
    this.log("info", "certificate_made", { reason: reason ?? "" });
    return made;
  }

  #read(): KeyAndCertificate | null {
    try {
      return {
        key: readFileSync(join(this.#dir, "key.pem"), "utf8"),
        cert: readFileSync(join(this.#dir, "cert.pem"), "utf8"),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** Why the stored one will not do, or null. */
  #fault({ key, cert }: KeyAndCertificate, needed: readonly string[]): string | null {
    try {
      const parsed = new X509Certificate(cert);
      if (!parsed.checkPrivateKey(createPrivateKey(key))) return "the key is not its key";
      if (parsed.validFromDate.getTime() > this.now()) return "it is not valid yet";
      if (parsed.validToDate.getTime() - this.now() < RENEW_BEFORE) return "it runs out";
      const covers = (name: string) => (parseAddress(name) ? parsed.checkIP(name) : parsed.checkHost(name)) !== undefined;
      return needed.every(covers) ? null : "the names or addresses of this machine changed";
    } catch {
      return "it cannot be read";
    }
  }
}
