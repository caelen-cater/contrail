import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { banner } from "../src/banner.ts";
import { addressList, isLocalHost, type Machine } from "../src/machine.ts";
import { readSettings, SettingsError } from "../src/settings.ts";
import { selfSigned } from "../src/x509.ts";
import { tempDir } from "./helpers.ts";

describe("settings", () => {
  test("nothing has to be set", () => {
    expect(readSettings({})).toMatchObject({ origins: [], names: [], httpPort: 8080, httpsPort: 8443, turn: null, tlsFiles: null, logLevel: "info", ping: 30 });
    expect(readSettings({ PUBLIC_HOST: "", TURN_URLS: " ", LOG_LEVEL: "" })).toMatchObject({ names: [], turn: null, logLevel: "info" });
  });

  test("a public host is also reachable on the relay's own ports", () => {
    const { origins, names } = readSettings({ PUBLIC_HOST: "Relay.Example.org, http://192.168.1.5:8080" });
    expect(origins).toEqual(["https://relay.example.org", "http://192.168.1.5:8080"]);
    expect(names.toSorted()).toEqual(["192.168.1.5:8080", "relay.example.org", "relay.example.org:8080", "relay.example.org:8443"]);
    expect(readSettings({ PUBLIC_HOST: "https://relay.example.org:443/", HTTP_PORT: "off", HTTPS_PORT: "443" }).names).toEqual(["relay.example.org"]);
  });

  test("TURN needs a secret", () => {
    const TURN_URLS = "stun:t.example:3478,turn:t.example:3478?transport=udp,turns:t.example:5349";
    expect(() => readSettings({ TURN_URLS })).toThrow("TURN_SECRET");
    expect(() => readSettings({ TURN_URLS, TURN_SECRET: "" })).toThrow("TURN_SECRET");
    expect(readSettings({ TURN_URLS, TURN_SECRET: "x" }).turn).toMatchObject({ secret: "x", urls: { length: 3 } });
    expect(readSettings({ TURN_URLS: "stun:t.example:3478" }).turn).not.toBeNull();
  });

  const bad: [string, Record<string, string>][] = [
    ["HTTP_PORT", { HTTP_PORT: "eighty" }],
    ["HTTP_PORT", { HTTP_PORT: "70000" }],
    ["HTTPS_PORT", { HTTP_PORT: "off", HTTPS_PORT: "off" }],
    ["PUBLIC_HOST", { PUBLIC_HOST: "relay.example.org/path" }],
    ["PUBLIC_HOST", { PUBLIC_HOST: "ftp://relay.example.org" }],
    ["TLS_KEY_FILE", { TLS_CERT_FILE: "/cert.pem" }],
    ["TURN_URLS", { TURN_URLS: "turn.example.org", TURN_SECRET: "x" }],
    ["TRUST_PROXY", { TRUST_PROXY: "yes" }],
    ["TRUST_PROXY", { TRUST_PROXY: "10.0.0.0/40" }],
    ["LOG_LEVEL", { LOG_LEVEL: "loud" }],
    ["LIMIT_LOOKUPS_PER_MINUTE", { LIMIT_LOOKUPS_PER_MINUTE: "59" }],
    ["LIMIT_LOOKUPS_PER_MINUTE", { LIMIT_LOOKUPS_PER_MINUTE: "601" }],
    ["LIMIT_ROOM_SOCKETS", { LIMIT_ROOM_SOCKETS: "10" }],
    ["APPLE_APP_SITE_ASSOCIATION_FILE", { APPLE_APP_SITE_ASSOCIATION_FILE: "/nonexistent" }],
  ];
  test.each(bad)("a bad %s is named in the error", (name, env) => {
    expect(() => readSettings(env)).toThrow(SettingsError);
    expect(() => readSettings(env)).toThrow(name);
  });

  test("association files have to be JSON", () => {
    const file = join(tempDir(), "links.json");
    writeFileSync(file, "[ 1 ]");
    expect(readSettings({ ANDROID_ASSET_LINKS_FILE: file }).associations).toEqual({ android: "[1]" });
    writeFileSync(file, "[");
    expect(() => readSettings({ ANDROID_ASSET_LINKS_FILE: file })).toThrow("ANDROID_ASSET_LINKS_FILE");
  });
});

const machine: Machine = { names: ["box", "box.local", "box.example.net"], v4: ["203.0.113.5"], v6: ["2001:db8::5"] };

test("address lists", () => {
  const listed = addressList(["loopback", "192.0.2.0/25", "2001:db8:1::/48", "203.0.113.7"]);
  for (const address of ["127.0.0.1", "127.9.9.9", "::1", "::ffff:127.0.0.1", "192.0.2.127", "2001:db8:1:ffff::1", "203.0.113.7"]) {
    expect(listed(address)).toBe(true);
  }
  for (const address of ["192.0.2.128", "2001:db8:2::1", "203.0.113.8", "10.0.0.1", "", "nonsense"]) expect(listed(address)).toBe(false);
  expect(addressList(["private"])("10.1.2.3")).toBe(true);
  expect(addressList([])("127.0.0.1")).toBe(false);
});

test("without a public host the relay answers to local names only", () => {
  for (const host of [
    "localhost:8080", "127.0.0.1:8080", "[::1]:8443", "192.168.1.5:8443", "10.0.0.2", "172.31.0.1", "100.101.1.1:8443", "[fd00::1]:8443",
    "box:8443", "nas", "box.local:8443", "pi.lan", "shelf.home.arpa", "203.0.113.5:8443", "[2001:db8::5]:8443", "box.example.net",
  ]) {
    expect(isLocalHost(host, machine)).toBe(true);
  }
  for (const host of ["relay.example.org", "203.0.113.6", "8.8.8.8:8443", "[2001:db8::6]:8443", "local.example.org", "192.168.1.5.example.org"]) {
    expect(isLocalHost(host, machine)).toBe(false);
  }
});

describe("the message on start", () => {
  const { cert } = selfSigned(["localhost"], new Date(), new Date(Date.now() + 1e9));
  const home: Machine = { names: ["box", "box.local"], v4: ["192.168.1.20"], v6: [] };

  test("says which address to open from another computer", () => {
    const text = banner({ origins: [], tlsFiles: null }, { httpPort: 8080, httpsPort: 8443, certificate: cert }, home);
    expect(text).toContain("http://localhost:8080");
    expect(text).toContain("https://192.168.1.20:8443");
    expect(text).toContain("https://box.local:8443");
    expect(text).toContain("SHA-256");
  });

  test("shows the public address when there is one, and no fingerprint for a certificate from files", () => {
    const text = banner(
      { origins: ["https://relay.example.org"], tlsFiles: { cert: "a", key: "b" } },
      { httpPort: 8080, httpsPort: 443, certificate: cert },
      home,
    );
    expect(text).toContain("https://relay.example.org");
    expect(text).not.toContain("192.168.1.20");
    expect(text).not.toContain("SHA-256");
  });

  test("warns when nothing serves HTTPS", () => {
    const text = banner({ origins: [], tlsFiles: null }, { httpPort: 80, httpsPort: null, certificate: null }, home);
    expect(text).toContain("http://192.168.1.20\n");
    expect(text).toContain("only share a screen from an https address");
  });
});
