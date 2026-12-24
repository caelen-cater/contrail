import { describe, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CertificateFiles, OwnCertificate } from "../src/certificate.ts";
import type { Machine } from "../src/machine.ts";
import { selfSigned } from "../src/x509.ts";
import { Device, signIn, start, tempDir } from "./helpers.ts";

const DAY = 86_400_000;
const box: Machine = { names: ["box", "box.local"], v4: ["192.168.1.20"], v6: ["2001:db8::20"] };

/** One data folder, seen by a machine and a clock that the test can change. */
function setUp(publicNames: string[] = []) {
  const state = { machine: box, now: Date.now() };
  const dir = tempDir();
  const reasons: unknown[] = [];
  const load = () =>
    new X509Certificate(
      new OwnCertificate(dir, publicNames, (_level, _event, fields) => reasons.push(fields?.["reason"]), () => state.machine, () => state.now).load().cert,
    );
  return { state, dir, reasons, load };
}

describe("the relay's own certificate", () => {
  test("names this machine in every way it can be reached", () => {
    const cert = setUp().load();
    for (const name of ["localhost", "box", "box.local"]) expect(cert.checkHost(name)).toBeDefined();
    for (const address of ["127.0.0.1", "::1", "192.168.1.20", "2001:db8::20"]) expect(cert.checkIP(address)).toBeDefined();
    expect(cert.checkHost("other")).toBeUndefined();
    expect(cert.checkIP("192.168.1.21")).toBeUndefined();
  });

  test("lasts at most 397 days, signs for itself and cannot sign for others", () => {
    const cert = setUp().load();
    expect(cert.validToDate.getTime() - cert.validFromDate.getTime()).toBeLessThanOrEqual(397 * DAY);
    expect(cert.validFromDate.getTime()).toBeLessThan(Date.now());
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(cert.ca).toBe(false);
  });

  test("is kept for as long as it will do, with a key that only the relay can read", () => {
    const { state, dir, reasons, load } = setUp();
    const first = load();
    state.now += 300 * DAY;
    expect(load().fingerprint256).toBe(first.fingerprint256);
    expect(reasons).toHaveLength(1);
    expect(statSync(join(dir, "tls/key.pem")).mode & 0o777).toBe(0o600);
  });

  test("is replaced when it runs out", () => {
    const { state, load } = setUp();
    const first = load();
    state.now += 390 * DAY;
    const second = load();
    expect(second.fingerprint256).not.toBe(first.fingerprint256);
    expect(second.validToDate.getTime()).toBeGreaterThan(state.now + 300 * DAY);
  });

  test("is replaced when the clock was wrong while it was made", () => {
    const { state, load } = setUp();
    const { now } = state;
    state.now = now + 1000 * DAY;
    const ahead = load();
    state.now = now;
    expect(load().fingerprint256).not.toBe(ahead.fingerprint256);
  });

  test("is replaced for a new address or name, but not for one that went or for a new IPv6 address", () => {
    const { state, load } = setUp();
    const first = load();
    state.machine = { ...box, v6: ["2001:db8::99"], names: ["box"] };
    expect(load().fingerprint256).toBe(first.fingerprint256);
    state.machine = { ...box, v4: ["192.168.1.77"] };
    const second = load();
    expect(second.checkIP("192.168.1.77")).toBeDefined();
    state.machine = { ...box, v4: ["192.168.1.77"], names: ["shelf", "shelf.local"] };
    expect(load().checkHost("shelf.local")).toBeDefined();
  });

  test("goes by PUBLIC_HOST when there is one, whatever happens to the machine's own", () => {
    const { state, load } = setUp(["relay.example.org", "203.0.113.9"]);
    const first = load();
    expect(first.checkHost("relay.example.org")).toBeDefined();
    expect(first.checkIP("203.0.113.9")).toBeDefined();
    state.machine = { ...box, v4: ["10.0.0.9"] };
    expect(load().fingerprint256).toBe(first.fingerprint256);
  });

  test("is made again when the files are damaged or do not fit together", () => {
    const { dir, load } = setUp();
    const first = load();
    writeFileSync(join(dir, "tls/key.pem"), selfSigned(["x"], new Date(), new Date(Date.now() + DAY)).key);
    const second = load();
    expect(second.fingerprint256).not.toBe(first.fingerprint256);
    writeFileSync(join(dir, "tls/cert.pem"), "nonsense");
    expect(load().fingerprint256).not.toBe(second.fingerprint256);
  });
});

test("a certificate past 2049 and one with many names are still well formed", () => {
  const names = Array.from({ length: 300 }, (_, i) => `host-${i}.example.org`);
  const { cert } = selfSigned(names, new Date("2049-12-31T00:00:00Z"), new Date("2051-01-31T00:00:00Z"));
  const parsed = new X509Certificate(cert);
  expect(parsed.validToDate.toISOString()).toBe("2051-01-31T00:00:00.000Z");
  expect(parsed.checkHost("host-299.example.org")).toBeDefined();
  expect(parsed.verify(parsed.publicKey)).toBe(true);
});

describe("HTTPS", () => {
  test("the page and the socket work over it, on the same relay as plain HTTP", async () => {
    const relay = await start({ HTTPS_PORT: "0" });
    const ca = relay.certificate!;
    const origin = `https://localhost:${relay.httpsPort}`;
    expect((await fetch(`${origin}/healthz`, { tls: { ca } })).status).toBe(200);
    expect(await fetch(`${origin}/healthz`).then(() => "trusted", () => "refused")).toBe("refused");

    const [tv, phone] = [new Device(), new Device()];
    await signIn(relay.http, tv, tv.id);
    const sender = await signIn(origin, phone, tv.id, {}, { tls: { ca } });
    expect(sender.ready).toMatchObject({ online: true });
  });

  test("certificate files are used, and a new one is taken over without dropping anybody", async () => {
    const dir = tempDir();
    const [TLS_CERT_FILE, TLS_KEY_FILE] = [join(dir, "cert.pem"), join(dir, "key.pem")];
    const write = () => {
      const made = selfSigned(["localhost"], new Date(Date.now() - DAY), new Date(Date.now() + DAY));
      writeFileSync(TLS_CERT_FILE, made.cert);
      writeFileSync(TLS_KEY_FILE, made.key);
      return made.cert;
    };
    const first = write();
    const relay = await start({ HTTPS_PORT: "0", TLS_CERT_FILE, TLS_KEY_FILE });
    const origin = `https://localhost:${relay.httpsPort}`;
    const { id } = new Device();
    const early = await signIn(origin, new Device(), id, {}, { tls: { ca: first } });

    const second = write();
    await relay.refreshCertificate();
    expect(relay.certificate).toBe(second);
    expect((await fetch(`${origin}/healthz`, { tls: { ca: second } })).status).toBe(200);
    early.send("ping");
    expect(await early.next()).toBe("pong");

    writeFileSync(TLS_CERT_FILE, "half a fi");
    await relay.refreshCertificate();
    expect(relay.certificate).toBe(second);
    expect(relay.logs.at(-1)).toMatchObject({ level: "error", event: "certificate_unusable" });

    await relay.stop();
    expect(await early.closed).toBe(1001);
  });

  test("a key that does not belong to the certificate is refused", () => {
    const dir = tempDir();
    const [a, b] = [1, 2].map(() => selfSigned(["localhost"], new Date(), new Date(Date.now() + DAY)));
    writeFileSync(join(dir, "cert.pem"), a!.cert);
    writeFileSync(join(dir, "key.pem"), b!.key);
    expect(() => new CertificateFiles({ cert: join(dir, "cert.pem"), key: join(dir, "key.pem") }).load()).toThrow("not the key");
  });
});
