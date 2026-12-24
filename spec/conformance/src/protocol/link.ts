import { type Bytes, base64url, unbase64url } from "./bytes.ts";
import { isDeviceId } from "./identity.ts";

export interface PairingLink {
  deviceId: string;
  /** Relay host as in section 5.1, or null when the receiver has none. */
  relay: string | null;
  direct: string[];
  secret: Bytes;
}

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The origin a relay host stands for (section 5.1). */
export function relayOrigin(relay: string): URL {
  let url: URL;
  if (/^https?:\/\//i.test(relay)) {
    url = new URL(relay);
  } else {
    if (/[/?#@\\\s]/.test(relay) || relay === "") throw new Error(`not a relay host: ${relay}`);
    const host = new URL(`https://${relay}`).hostname;
    url = new URL(`${LOCAL.has(host) ? "http" : "https"}://${relay}`);
  }
  if (url.hostname === "" || url.pathname !== "/" || url.search || url.hash || url.username || url.password)
    throw new Error(`not a relay host: ${relay}`);
  return url;
}

export const hostValue = (relay: string): string => relayOrigin(relay).host;

export const socketUrl = (relay: string, room: string): string => {
  const origin = relayOrigin(relay);
  return `${origin.protocol === "https:" ? "wss" : "ws"}://${origin.host}/v1/ws?room=${room}`;
};

/** The shortest relay host for an origin: without the scheme when it is the one clients assume. */
export function relayHostOf(origin: URL): string {
  const usual = LOCAL.has(origin.hostname) ? "http:" : "https:";
  return origin.protocol === usual ? origin.host : origin.origin;
}

export function parseLink(text: string): PairingLink {
  const url = new URL(text);
  const app = url.protocol === "contrail:";
  if (!app && url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`not a pairing link: ${url.protocol}`);
  const path = app ? `/${url.host}${url.pathname}` : url.pathname;
  const deviceId = /^\/c\/([^/]*)$/.exec(path)?.[1];
  if (!isDeviceId(deviceId)) throw new Error("no device ID in the link");
  const fragment = new URLSearchParams(url.hash.slice(1));
  const k = fragment.get("k");
  if (k === null || !/^[A-Za-z0-9_-]{22}$/.test(k)) throw new Error("no pairing secret in the link");
  const r = url.searchParams.get("r");
  if (r === null && app) throw new Error("r has to be in a contrail link");
  const relay = r === null ? relayHostOf(url) : r === "" ? null : r;
  if (relay !== null) relayOrigin(relay);
  return { deviceId, relay, direct: url.searchParams.getAll("a"), secret: unbase64url(k) };
}

export function buildLink(link: PairingLink): string {
  const origin = link.relay === null ? "https://contrail.sh" : relayOrigin(link.relay).origin;
  const query = [`r=${link.relay ?? ""}`, ...link.direct.map((a) => `a=${a}`)].join("&");
  return `${origin}/c/${link.deviceId}?${query}#k=${base64url(link.secret)}`;
}
