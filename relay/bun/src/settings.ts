import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DEFAULT_LIMITS,
  DEFAULT_PING,
  hostValue,
  LIMIT_FLOOR,
  type EnvelopeRate,
  type LimitName,
  type Limits,
  type LogLevel,
  type Rate,
} from "@contrail/relay-core";
import { isLogLevel } from "./log.ts";
import { addressList, type AddressTest } from "./machine.ts";

export interface Settings {
  /** Origins the relay is reached at, the main one first. Empty when the operator named none. */
  readonly origins: readonly string[];
  /** The host values of those origins, and the same names on the relay's own ports. */
  readonly names: readonly string[];
  readonly bind: string | null;
  /** Null turns a listener off. 0 takes any free port. */
  readonly httpPort: number | null;
  readonly httpsPort: number | null;
  readonly tlsFiles: { readonly cert: string; readonly key: string } | null;
  readonly dataDir: string;
  readonly webDir: string;
  readonly trustProxy: AddressTest;
  readonly turn: { readonly urls: readonly string[]; readonly secret: string | { readonly file: string } } | null;
  readonly associations: { readonly apple?: string; readonly android?: string };
  readonly logLevel: LogLevel;
  readonly ping: number;
  readonly limits: Limits;
}

export class SettingsError extends Error {
  override name = "SettingsError";
}

type Env = Readonly<Record<string, string | undefined>>;

const WEB_DIR = resolve(import.meta.dir, "../../../apps/web/dist");

export function readSettings(env: Env): Settings {
  const text = (name: string) => env[name]?.trim() || undefined;
  const list = (name: string) => (text(name) ?? "").split(/[\s,]+/).filter((entry) => entry !== "");

  const whole = (name: string, fallback: number, least: number, most: number): number => {
    const value = text(name);
    if (value === undefined) return fallback;
    if (!/^\d+$/.test(value) || Number(value) < least || Number(value) > most) {
      throw new SettingsError(`${name} has to be a whole number from ${least} to ${most}, not "${value}"`);
    }
    return Number(value);
  };
  const port = (name: string, fallback: number) => (text(name) === "off" ? null : whole(name, fallback, 0, 65_535));

  const httpPort = port("HTTP_PORT", 8080);
  const httpsPort = port("HTTPS_PORT", 8443);
  if (httpPort === null && httpsPort === null) throw new SettingsError("HTTP_PORT and HTTPS_PORT cannot both be off");

  const origins = list("PUBLIC_HOST").map(readOrigin);
  const names = new Set(origins.map((origin) => new URL(origin).host));
  for (const { hostname, port: named } of origins.map((origin) => new URL(origin))) {
    if (named !== "") continue;
    if (httpPort) names.add(hostValue("http", `${hostname}:${httpPort}`)!);
    if (httpsPort) names.add(hostValue("https", `${hostname}:${httpsPort}`)!);
  }

  const [cert, key] = [text("TLS_CERT_FILE"), text("TLS_KEY_FILE")];
  if ((cert === undefined) !== (key === undefined)) throw new SettingsError("TLS_CERT_FILE and TLS_KEY_FILE go together");

  const rate = (name: string, limit: LimitName): Rate => {
    const { limit: floor, per } = LIMIT_FLOOR.rates[limit];
    return { per, limit: whole(name, DEFAULT_LIMITS.rates[limit].limit, floor, floor * 10) };
  };
  const envelopes = (name: string, fallback: EnvelopeRate): EnvelopeRate => {
    const { perSecond: floor, burst } = LIMIT_FLOOR.sender;
    const perSecond = whole(name, fallback.perSecond, floor, floor * 10);
    return { perSecond, burst: (perSecond * burst) / floor };
  };
  const roomSockets = whole("LIMIT_ROOM_SOCKETS", DEFAULT_LIMITS.roomSockets, LIMIT_FLOOR.roomSockets, 10_000);

  const logLevel = text("LOG_LEVEL") ?? "info";
  if (!isLogLevel(logLevel)) throw new SettingsError("LOG_LEVEL has to be debug, info, warn or error");

  let trustProxy: AddressTest;
  try {
    trustProxy = addressList(list("TRUST_PROXY"));
  } catch (error) {
    throw new SettingsError(`TRUST_PROXY: ${(error as Error).message}`);
  }

  const apple = readJson("APPLE_APP_SITE_ASSOCIATION_FILE", text("APPLE_APP_SITE_ASSOCIATION_FILE"));
  const android = readJson("ANDROID_ASSET_LINKS_FILE", text("ANDROID_ASSET_LINKS_FILE"));

  return {
    origins,
    names: [...names],
    bind: text("BIND") ?? null,
    httpPort,
    httpsPort,
    tlsFiles: cert !== undefined && key !== undefined ? { cert, key } : null,
    dataDir: resolve(text("DATA_DIR") ?? "data"),
    webDir: resolve(text("WEB_DIR") ?? WEB_DIR),
    trustProxy,
    turn: readTurn(list("TURN_URLS"), text("TURN_SECRET"), text("TURN_SECRET_FILE")),
    associations: { ...(apple !== undefined && { apple }), ...(android !== undefined && { android }) },
    logLevel,
    ping: whole("PING_SECONDS", DEFAULT_PING, 1, 60),
    limits: {
      rates: {
        ...DEFAULT_LIMITS.rates,
        opens: rate("LIMIT_OPENS_PER_MINUTE", "opens"),
        lookups: rate("LIMIT_LOOKUPS_PER_MINUTE", "lookups"),
        pakes: rate("LIMIT_CODE_TRIES_PER_HOUR", "pakes"),
        codes: rate("LIMIT_NEW_CODES_PER_10_MINUTES", "codes"),
        turns: rate("LIMIT_TURN_PER_MINUTE", "turns"),
      },
      sender: envelopes("LIMIT_SENDER_ENVELOPES_PER_SECOND", DEFAULT_LIMITS.sender),
      receiver: envelopes("LIMIT_RECEIVER_ENVELOPES_PER_SECOND", DEFAULT_LIMITS.receiver),
      roomSockets,
      senderSockets: whole("LIMIT_SENDER_SOCKETS", DEFAULT_LIMITS.senderSockets, LIMIT_FLOOR.senderSockets, 1_000),
      pendingSockets: roomSockets,
    },
  };
}

function readOrigin(entry: string): string {
  const [, scheme = "https", host = ""] = /^(?:(https?):\/\/)?([^/]+)\/?$/i.exec(entry) ?? [];
  const value = hostValue(scheme.toLowerCase() as "http" | "https", host);
  if (value === null) {
    throw new SettingsError(`PUBLIC_HOST: "${entry}" is not a host such as relay.example.org, box.lan:8443 or http://192.168.1.5:8080`);
  }
  return `${scheme.toLowerCase()}://${value}`;
}

function readTurn(urls: readonly string[], secret: string | undefined, file: string | undefined): Settings["turn"] {
  if (urls.length === 0) return null;
  for (const url of urls) {
    if (!/^(stuns?:[^?]+|turns?:[^?]+(\?transport=(udp|tcp))?)$/.test(url)) {
      throw new SettingsError(`TURN_URLS: "${url}" is not an address such as turn:turn.example.org:3478?transport=udp`);
    }
  }
  if (secret !== undefined) return { urls, secret };
  if (file !== undefined) return { urls, secret: { file: resolve(file) } };
  if (urls.every((url) => url.startsWith("stun"))) return { urls, secret: "" };
  throw new SettingsError("TURN_URLS needs TURN_SECRET or TURN_SECRET_FILE, the secret that the TURN server has too");
}

function readJson(name: string, path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  try {
    return JSON.stringify(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    throw new SettingsError(`${name}: ${(error as Error).message}`);
  }
}

export function hasWebSender(webDir: string): boolean {
  return existsSync(join(webDir, "index.html"));
}
