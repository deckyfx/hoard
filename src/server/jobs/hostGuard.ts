import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

import { Context, Layer } from "effect";

/** Whether the server may connect to a host, and at which addresses. */
export type HostVerdict =
  | { readonly status: "allowed"; readonly addresses: ReadonlyArray<string> }
  /** `refused`: it is a private address. `unresolved`: DNS gave no answer. */
  | { readonly status: "refused" | "unresolved"; readonly reason: string };

/** Resolves a host name to its addresses. */
export type Lookup = (host: string) => Promise<ReadonlyArray<string>>;

/** The SSRF rule, shared by the job core and the engine's proxy. */
export class HostGuard extends Context.Service<
  HostGuard,
  {
    /** Never rejects. `hostname` may be a name or an IP literal. */
    check(hostname: string): Promise<HostVerdict>;
  }
>()("hoard/HostGuard") {}

/** IPv4 ranges that are not the public internet. */
const PRIVATE_V4: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8], // unspecified, "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT, also Tailscale
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // protocol assignments
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved and broadcast
];

/** Parts of the IPv6 global unicast block that can lead somewhere else. */
const SPECIAL_V6: ReadonlyArray<readonly [string, number]> = [
  ["2001::", 23], // protocol assignments, including Teredo
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4, which embeds an IPv4 address
  ["3fff::", 20], // documentation
];

const blockList = (
  subnets: ReadonlyArray<readonly [string, number]>,
  family: "ipv4" | "ipv6",
): BlockList => {
  const list = new BlockList();
  for (const [network, prefix] of subnets) list.addSubnet(network, prefix, family);
  return list;
};

const privateV4 = blockList(PRIVATE_V4, "ipv4");
const mappedV4 = blockList([["::ffff:0:0", 96]], "ipv6");
const globalV6 = blockList([["2000::", 3]], "ipv6");
const specialV6 = blockList(SPECIAL_V6, "ipv6");

/**
 * Whether an IP address is on the public internet. IPv6 is allow-listed to
 * global unicast, so loopback, link-local, unique-local, unspecified, NAT64 and
 * multicast are all refused.
 */
export const isPublicAddress = (address: string): boolean => {
  const bare = address.split("%")[0] ?? "";
  switch (isIP(bare)) {
    case 4:
      return !privateV4.check(bare, "ipv4");
    case 6:
      // IPv4 rules apply to the IPv4-mapped form of an address.
      if (mappedV4.check(bare, "ipv6")) return !privateV4.check(bare, "ipv6");
      return globalV6.check(bare, "ipv6") && !specialV6.check(bare, "ipv6");
    default:
      return false;
  }
};

/** Lower case, without IPv6 brackets or a trailing dot. */
const normalizeHost = (host: string): string =>
  host
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");

const systemLookup: Lookup = async (host) =>
  (await dnsLookup(host, { all: true })).map((entry) => entry.address);

/**
 * Builds the SSRF rule. A host is refused when any of its addresses is not
 * public, unless it is in `allowedHosts`.
 */
export const hostGuardLayer = (
  allowedHosts: ReadonlyArray<string>,
  lookup: Lookup = systemLookup,
): Layer.Layer<HostGuard> => {
  const allowed = new Set(allowedHosts.map(normalizeHost));
  return Layer.succeed(HostGuard, {
    check: async (hostname) => {
      const host = normalizeHost(hostname);
      const addresses = isIP(host) ? [host] : await lookup(host).catch(() => []);
      if (addresses.length === 0) {
        return { status: "unresolved", reason: `Could not resolve ${host}` };
      }
      if (!allowed.has(host) && !addresses.every(isPublicAddress)) {
        return { status: "refused", reason: `${host} is a private or local address` };
      }
      return { status: "allowed", addresses };
    },
  });
};
