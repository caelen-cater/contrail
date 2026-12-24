import { hostname, networkInterfaces } from "node:os";
import { parseAddress } from "@contrail/relay-core";

export interface Machine {
  /** `box`, `box.local` and, if the machine knows it, its full name. */
  readonly names: readonly string[];
  readonly v4: readonly string[];
  readonly v6: readonly string[];
}

/** Networks that only exist inside this machine. Nobody else can open an address on them. */
const VIRTUAL = /^(docker|br-|veth|virbr|cni|flannel|podman|lxc|lxd)/;

export function thisMachine(): Machine {
  const full = hostname().toLowerCase();
  const short = full.split(".")[0]!;
  const names = [short, `${short}.local`, full].filter((name) => /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/.test(name));
  const reachable = Object.entries(networkInterfaces())
    .filter(([name]) => !VIRTUAL.test(name))
    .flatMap(([, addresses]) => addresses ?? [])
    .filter((entry) => !entry.internal && !isLinkLocal(entry.address));
  const of = (family: string) => reachable.filter((entry) => entry.family === family).map((entry) => entry.address);
  return { names: [...new Set(names)], v4: of("IPv4"), v6: of("IPv6") };
}

type Range = readonly [string, number];

const LOOPBACK: readonly Range[] = [["127.0.0.0", 8], ["::1", 128]];
const LINK_LOCAL: readonly Range[] = [["169.254.0.0", 16], ["fe80::", 10]];
const PRIVATE: readonly Range[] = [
  ["10.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["100.64.0.0", 10],
  ["fc00::", 7],
];

export type AddressTest = (address: string) => boolean;

function inRanges(ranges: readonly Range[]): AddressTest {
  const parsed = ranges.map(([base, bits]) => ({ base: parseAddress(base)!, bits }));
  return (address) => {
    const bytes = parseAddress(address);
    return bytes !== null && parsed.some(({ base, bits }) => base.length === bytes.length && samePrefix(base, bytes, bits));
  };
}

function samePrefix(a: Uint8Array, b: Uint8Array, bits: number): boolean {
  for (let i = 0; i * 8 < bits; i++) {
    const mask = bits - i * 8 >= 8 ? 0xff : (0xff << (8 - (bits - i * 8))) & 0xff;
    if ((a[i]! & mask) !== (b[i]! & mask)) return false;
  }
  return true;
}

const isLinkLocal = inRanges(LINK_LOCAL);
const isLocalAddress = inRanges([...LOOPBACK, ...LINK_LOCAL, ...PRIVATE]);

/** Turns `loopback, private, 203.0.113.7, 2001:db8::/32` into a test. Throws on anything it cannot read. */
export function addressList(entries: readonly string[]): AddressTest {
  return inRanges(
    entries.flatMap((entry): readonly Range[] => {
      if (entry === "loopback") return LOOPBACK;
      if (entry === "private") return [...LOOPBACK, ...PRIVATE];
      const [, base = "", size] = /^([^/]+)(?:\/(\d{1,3}))?$/.exec(entry) ?? [];
      const bytes = parseAddress(base);
      const bits = size === undefined ? (bytes?.length ?? 0) * 8 : Number(size);
      if (!bytes || bits > bytes.length * 8) throw new Error(`"${entry}" is not an address or a range such as 10.0.0.0/8`);
      return [[base, bits]];
    }),
  );
}

/**
 * Whether a host value can only mean something on a home or office network, or is
 * this very machine. A relay without a `PUBLIC_HOST` answers to those and no
 * others, because accepting any name would let another relay pass on a sign-in.
 */
export function isLocalHost(host: string, machine: Machine): boolean {
  const name = new URL(`http://${host}`).hostname.replace(/^\[(.*)\]$/, "$1");
  if (parseAddress(name)) return isLocalAddress(name) || machine.v4.includes(name) || machine.v6.includes(name);
  return (
    !name.includes(".") ||
    /\.(local|lan|home|internal|localdomain|home\.arpa)$/.test(name) ||
    machine.names.includes(name)
  );
}
