import { parseUrl } from "@executor-js/utils/url";
import type { AppDescription } from "../../../apps-next/src/contract.ts";
import { hostMatches } from "../../../apps-next/src/internal/host-matches.ts";

export const hostPortCharacters = 1_000_000;
export const hostsCompared = 100;
const longestHost = 260;
const addressesRead = 5_000;
const addressesCompared = 500;
const lineRead = 300;

const isServerCode = (path: string) =>
  /\.[cm]?[jt]sx?$/u.test(path) &&
  !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path) &&
  !path.startsWith("ui/");

const quotedAddress =
  /["'`](https?:\/\/(?:[a-z0-9.-]{1,253}|\[[0-9a-f:.]{2,45}\]):\d{1,5})(?!\d)/giu;

const isAfterLineComment = (text: string, at: number) => {
  const before = text.slice(Math.max(0, at - lineRead), at);
  return /(?:^|\s)\/\//u.test(before.slice(before.lastIndexOf("\n") + 1));
};

const blockComments = (text: string) => {
  const opening = /(?:^|[\s;,(){}[\]])\/\*/gu;
  const closing = /\*\//gu;
  let inside = false;
  const nextFrom = (index: number) => {
    const edge = inside ? closing : opening;
    edge.lastIndex = index;
    return edge.exec(text) === null ? Number.POSITIVE_INFINITY : edge.lastIndex;
  };
  let next = nextFrom(0);
  return (at: number) => {
    while (next <= at) {
      const from = next;
      inside = !inside;
      next = nextFrom(from);
    }
    return inside;
  };
};

interface Address {
  readonly path: string;
  readonly url: URL;
}

const addressesOf = (
  files: Readonly<Record<string, string>>,
  isUnlisted: (address: URL) => boolean,
) => {
  const addresses = new Map<string, Address>();
  const code = Object.entries(files).filter(([path]) => isServerCode(path));
  if (code.reduce((sum, [, text]) => sum + text.length, 0) > hostPortCharacters) return addresses;
  const unlisted = new Map<string, URL | undefined>();
  let read = 0;
  for (const [path, text] of code) {
    const isInBlockComment = blockComments(text);
    for (const found of text.matchAll(quotedAddress)) {
      read += 1;
      if (read > addressesRead) return addresses;
      const written = (found[1] ?? "").toLowerCase();
      if (!unlisted.has(written)) {
        if (unlisted.size === addressesCompared) return addresses;
        const url = parseUrl(written);
        unlisted.set(written, url !== null && url.port !== "" && isUnlisted(url) ? url : undefined);
      }
      const url = unlisted.get(written);
      if (url === undefined || addresses.has(url.host)) continue;
      if (!isInBlockComment(found.index) && !isAfterLineComment(text, found.index))
        addresses.set(url.host, { path, url });
    }
  }
  return addresses;
};

const withoutPort = (address: URL) => {
  const url = new URL(address);
  url.port = "";
  return url;
};

export const addressesNamed = 5;
const longestHosts = 200;
const longestName = 80;
const longestPath = 200;

const short = (text: string, longest: number) =>
  text.length > longest ? `${text.slice(0, longest)}…` : text;

const changeOf = (hosts: ReadonlyArray<string>, missing: ReadonlyArray<string>) => {
  const listed = [...hosts, ...missing].map((host) => JSON.stringify(host)).join(", ");
  return listed.length > longestHosts
    ? `add ${missing.map((host) => JSON.stringify(host)).join(", ")} to its hosts`
    : `write hosts: [${listed}]`;
};

const namedPorts = (
  accounts: AppDescription["accounts"],
  files: Readonly<Record<string, string>>,
): ReadonlyArray<string> => {
  const providers = accounts
    .map(({ provider }) => ({ name: provider.name, hosts: provider.hosts ?? [] }))
    .filter(({ hosts }) => hosts.length > 0);
  if (providers.length === 0) return [];
  if (providers.reduce((sum, { hosts }) => sum + hosts.length, 0) > hostsCompared) return [];
  if (providers.some(({ hosts }) => hosts.some((host) => host.length > longestHost))) return [];
  const listing = (url: URL) =>
    providers.find(({ hosts }) => hosts.some((host) => hostMatches(host, url)));
  const isUnlisted = (url: URL) =>
    listing(url) === undefined && listing(withoutPort(url)) !== undefined;
  const found = [...addressesOf(files, isUnlisted)].flatMap(([address, { path, url }]) => {
    const provider = listing(withoutPort(url));
    return provider === undefined ? [] : [{ address, path, provider }];
  });
  const named = found.slice(0, addressesNamed);
  const more = found.length - named.length;
  return [
    ...named.map(({ address, path, provider }) => {
      const missing = named.filter((other) => other.provider === provider);
      const change = changeOf(
        provider.hosts,
        missing.map((other) => other.address),
      );
      return `${short(path, longestPath)} names ${address}, but the provider “${short(provider.name, longestName)}” lists that host without the port, and a host matches only with its port. A call to ${address} through account.http is refused before it is sent. In that provider, ${change} and deploy again.`;
    }),
    ...(more > 0
      ? [
          `The code names at least ${more} more ${more === 1 ? "address" : "addresses"} whose host a provider lists only without the port. Add each to that provider's hosts the same way.`,
        ]
      : []),
  ];
};

export const unlistedPorts: typeof namedPorts = (accounts, files) => {
  try {
    return namedPorts(accounts, files);
  } catch {
    return [];
  }
};
