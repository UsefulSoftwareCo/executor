import { Effect } from "effect";
import { parseUrl } from "@executor-js/utils/url";
import { isLoopbackHostname, isPrivateHostname } from "@executor-js/utils/url-policy";
import type { AppDescription } from "../../../apps-next/src/contract.ts";
import { privateAddressAdvice, type AddressAnswer } from "../contracts/private-address.ts";
import { addressesIn, short, type Surroundings } from "./quoted-addresses.ts";

export const privateAddressesNamed = 5;
const longestPath = 200;
const longestName = 80;
const longestAddress = 300;
const hostsRead = 100;
export const addressAnswerMs = 2_000;

const quotedAddress =
  /["'`](https?:\/\/(?:[a-z0-9._-]{1,253}|\[[0-9a-f:.]{2,45}\])(?::\d{1,5})?)(?=[/?#"'`]|\$\{)/giu;

const quotedText = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/gsu;

const isOpenAt = (text: string, from: number) => {
  let depth = 1;
  for (const character of text.slice(from).replace(quotedText, "")) {
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    if (depth === 0) return false;
  }
  return depth === 1;
};
const isBaseOfUrl = (before: string) =>
  /,\s*$/u.test(before) &&
  [...before.matchAll(/\bnew URL\(/gu)].some((call) =>
    isOpenAt(before, call.index + call[0].length),
  );
const isContinued = (after: string) => /^(?:\$\{|["'`]\s*(?:\+|\.concat\())/u.test(after);

const isPlaceholder = (url: URL, { before, after }: Surroundings) =>
  isBaseOfUrl(before) || (url.port === "" && isContinued(after));

const isRealService = (url: URL) =>
  isPrivateHostname(url.hostname) &&
  (url.port !== "" ||
    !(
      isLoopbackHostname(url.hostname) ||
      (!url.hostname.includes(".") && !url.hostname.startsWith("["))
    ));

interface Named {
  readonly said: string;
  readonly origins: ReadonlyArray<string>;
  readonly where: string;
}

const inCode = (files: Readonly<Record<string, string>>): ReadonlyArray<Named> =>
  [
    ...addressesIn(files, {
      quoted: quotedAddress,
      isWanted: isRealService,
      keyOf: (url) => url.origin,
      isPlaceholder,
    }).values(),
  ].map(({ path, url }) => ({
    said: url.origin,
    origins: [url.origin],
    where: `${short(path, longestPath)} names`,
  }));

const firstHosts = (accounts: AppDescription["accounts"]) => {
  const first: Array<{ readonly host: string; readonly provider: string }> = [];
  for (const { provider } of accounts)
    for (const host of provider.hosts ?? []) {
      if (first.length === hostsRead) return first;
      first.push({ host, provider: provider.name });
    }
  return first;
};

const inHosts = (accounts: AppDescription["accounts"]): ReadonlyArray<Named> =>
  firstHosts(accounts).flatMap(({ host, provider }) => {
    const urls = host.startsWith("*.")
      ? []
      : ["http", "https"].flatMap((scheme) => parseUrl(`${scheme}://${host}`) ?? []);
    const [address] = urls;
    return address === undefined || !isPrivateHostname(address.hostname)
      ? []
      : [
          {
            said: host,
            origins: [...new Set(urls.map(({ origin }) => origin))],
            where: `The provider “${short(provider, longestName)}” lists`,
          },
        ];
  });

const messageOf = ({ said, origins, where }: Named, { canBeAllowed }: AddressAnswer) =>
  `${where} ${short(said, longestAddress)}, a private address that this Executor does not let apps reach. If the app calls it, the call is refused. ${privateAddressAdvice(origins, canBeAllowed)}`;

export const privateAddressWarnings = (
  accounts: AppDescription["accounts"],
  files: Readonly<Record<string, string>>,
  ask: (addresses: ReadonlyArray<string>) => Effect.Effect<AddressAnswer, unknown>,
): Effect.Effect<ReadonlyArray<string>> =>
  Effect.gen(function* () {
    const code = inCode(files);
    const listed = inHosts(accounts).filter(
      ({ origins }) => !code.some(({ said }) => origins.includes(said)),
    );
    const named = [...code, ...listed];
    if (named.length === 0) return [];
    const answer = yield* ask([...new Set(named.flatMap(({ origins }) => origins))]).pipe(
      Effect.timeout(addressAnswerMs),
    );
    const refused = named.filter(({ origins }) =>
      origins.every((origin) => answer.refused.includes(origin)),
    );
    const more = refused.length - privateAddressesNamed;
    return [
      ...refused.slice(0, privateAddressesNamed).map((one) => messageOf(one, answer)),
      ...(more > 0
        ? [
            `The app names at least ${more} more private ${more === 1 ? "address" : "addresses"} that this Executor does not let apps reach.`,
          ]
        : []),
    ];
  }).pipe(Effect.catchCause(() => Effect.succeed([])));
