import type { AppDescription } from "../../../apps-next/src/contract.ts";
import { hostMatches } from "../../../apps-next/src/internal/host-matches.ts";
import { addressesIn, codeCharacters, short } from "./quoted-addresses.ts";

export const hostPortCharacters = codeCharacters;
export const hostsCompared = 100;
const longestHost = 260;
const quotedWithPort =
  /["'`](https?:\/\/(?:[a-z0-9.-]{1,253}|\[[0-9a-f:.]{2,45}\]):\d{1,5})(?!\d)/giu;

const withoutPort = (address: URL) => {
  const url = new URL(address);
  url.port = "";
  return url;
};

export const addressesNamed = 5;
const longestHosts = 200;
const longestName = 80;
const longestPath = 200;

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
  const addresses = addressesIn(files, {
    quoted: quotedWithPort,
    isWanted: (url) => url.port !== "" && isUnlisted(url),
    keyOf: (url) => url.host,
  });
  const found = [...addresses].flatMap(([address, { path, url }]) => {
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
