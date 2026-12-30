import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { DestinationRefused, safeLookup } from "../src/safe-fetch.ts";
import { parseDestination, withoutUrlSecrets, type UrlPolicy } from "../src/url-policy.ts";
import declarations from "./url-policy.verifies.ts";

interface Resolved {
  readonly address: string;
  readonly family: number;
}

const seed = 20261127;

const strict: UrlPolicy = { allowLoopbackHttp: false, allowedHttpOrigins: [] };
const local: UrlPolicy = { allowLoopbackHttp: true, allowedHttpOrigins: [] };

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const choose = <A>(items: ReadonlyArray<A>) =>
  between(0, items.length - 1).pipe(Arbitrary.map((position) => items[position] as A));

const privateV4 = [
  { range: "this network", base: 0x00000000, size: 2 ** 24, loopback: false },
  { range: "private 10/8", base: 0x0a000000, size: 2 ** 24, loopback: false },
  { range: "shared 100.64/10", base: 0x64400000, size: 2 ** 22, loopback: false },
  { range: "loopback 127/8", base: 0x7f000000, size: 2 ** 24, loopback: true },
  { range: "link-local 169.254/16", base: 0xa9fe0000, size: 2 ** 16, loopback: false },
  { range: "private 172.16/12", base: 0xac100000, size: 2 ** 20, loopback: false },
  { range: "IETF 192.0.0/24", base: 0xc0000000, size: 2 ** 8, loopback: false },
  { range: "private 192.168/16", base: 0xc0a80000, size: 2 ** 16, loopback: false },
  { range: "benchmarking 198.18/15", base: 0xc6120000, size: 2 ** 17, loopback: false },
  { range: "multicast 224/4", base: 0xe0000000, size: 2 ** 28, loopback: false },
  { range: "reserved 240/4", base: 0xf0000000, size: 2 ** 28, loopback: false },
] as const;

const privateV6 = [
  { range: "loopback ::1", address: "::1", loopback: true },
  { range: "unspecified ::", address: "::", loopback: false },
  { range: "link-local fe80::/10", address: "fe80::1", loopback: false },
  { range: "unique-local fc00::/7", address: "fd12:3456:789a::1", loopback: false },
  { range: "site-local fec0::/10", address: "fec0::1", loopback: false },
  { range: "multicast ff00::/8", address: "ff02::1", loopback: false },
] as const;

const octets = (value: number) => [
  value >>> 24,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
const hex = (value: number) => value.toString(16);

const v4Spellings = [
  "dotted",
  "trailing dot",
  "decimal integer",
  "hex integer",
  "octal octets",
  "hex octets",
  "two parts",
  "IPv4-mapped IPv6",
  "IPv4-mapped IPv6 in hex",
  "IPv4-compatible IPv6",
  "NAT64 IPv6",
  "6to4 IPv6",
] as const;

const spell = (value: number, spelling: (typeof v4Spellings)[number]) => {
  const [a = 0, b = 0, c = 0, d = 0] = octets(value);
  const dotted = `${a}.${b}.${c}.${d}`;
  const high = hex((a << 8) | b);
  const low = hex((c << 8) | d);
  switch (spelling) {
    case "dotted":
      return dotted;
    case "trailing dot":
      return `${dotted}.`;
    case "decimal integer":
      return String(value >>> 0);
    case "hex integer":
      return `0x${hex(value >>> 0)}`;
    case "octal octets":
      return [a, b, c, d].map((octet) => `0${octet.toString(8)}`).join(".");
    case "hex octets":
      return [a, b, c, d].map((octet) => `0x${hex(octet)}`).join(".");
    case "two parts":
      return `${a}.${(value & 0xffffff) >>> 0}`;
    case "IPv4-mapped IPv6":
      return `[::ffff:${dotted}]`;
    case "IPv4-mapped IPv6 in hex":
      return `[::ffff:${high}:${low}]`;
    case "IPv4-compatible IPv6":
      return `[::${dotted}]`;
    case "NAT64 IPv6":
      return `[64:ff9b::${dotted}]`;
    case "6to4 IPv6":
      return `[2002:${high}:${low}::1]`;
  }
};

const embedded = new Set<string>(["IPv4-compatible IPv6", "NAT64 IPv6", "6to4 IPv6"]);

const privateHost = Arbitrary.all({
  v6: between(0, 3),
  v4: choose(privateV4),
  offset: between(0, 2 ** 24 - 1),
  spelling: choose(v4Spellings),
  ipv6: choose(privateV6),
}).pipe(
  Arbitrary.map(({ v6, v4, offset, spelling, ipv6 }) =>
    v6 === 0
      ? {
          range: ipv6.range,
          spelling: "IPv6",
          host: `[${ipv6.address}]`,
          canonical: ipv6.address,
          loopback: ipv6.loopback,
        }
      : {
          range: v4.range,
          spelling,
          host: spell((v4.base + (offset % v4.size)) >>> 0, spelling),
          canonical: spelling.endsWith("IPv6")
            ? new URL(
                `http://${spell((v4.base + (offset % v4.size)) >>> 0, spelling)}`,
              ).hostname.slice(1, -1)
            : octets((v4.base + (offset % v4.size)) >>> 0).join("."),
          loopback:
            (v4.loopback && !embedded.has(spelling)) ||
            (spelling === "IPv4-compatible IPv6" && (v4.base + (offset % v4.size)) >>> 0 === 1),
        },
  ),
);

const destination = Arbitrary.all({
  target: privateHost,
  scheme: choose(["https", "http"]),
  port: choose(["", ":443", ":8080"]),
  path: choose(["", "/", "/api/v1?x=1"]),
});

const publicV4 = [0x08080800, 0x01010100, 0x5db8d800] as const;

const resolved = Arbitrary.array(
  Arbitrary.all({
    private: between(0, 2),
    target: privateHost,
    base: choose(publicV4),
    last: between(1, 254),
  }).pipe(
    Arbitrary.map((entry) =>
      entry.private === 0
        ? { address: entry.target.canonical, loopback: entry.target.loopback, public: false }
        : {
            address: octets((entry.base + entry.last) >>> 0).join("."),
            loopback: false,
            public: true,
          },
    ),
  ),
  { minLength: 1, maxLength: 4 },
);

const lookup = (policy: UrlPolicy, addresses: ReadonlyArray<Resolved>) =>
  Effect.callback<ReadonlyArray<Resolved>, Error>((resume) => {
    safeLookup(policy, (_hostname, _options, callback) => callback(null, [...addresses]))(
      "service.example.com",
      { all: true },
      (error, found) => {
        resume(
          error !== null
            ? Effect.fail(error)
            : Array.isArray(found)
              ? Effect.succeed(found)
              : Effect.die(`expected every address, got ${String(found)}`),
        );
      },
    );
  });

const marker = "S3CR3TVALUE";

const secretUrl = Arbitrary.all({
  scheme: choose(["https", "http", "HTTPS", "postgres", "redis", "git+ssh"]),
  userinfo: choose([
    "",
    "user@",
    `user:${marker}@`,
    `:${marker}@`,
    `${marker}@`,
    `us@er:${marker}@`,
  ]),
  host: choose(["example.com", "github.com", "127.0.0.1:8080", "[::1]:5394"]),
  path: choose(["", "/", "/a", "/a@b", "/@x", "/v1/x"]),
  query: choose(["", `?token=${marker}`, `?a=1&key=${marker}`, "?a=1"]),
  fragment: choose(["", `#${marker}`, `#access_token=${marker}`]),
  before: choose(["", " ", "see ", "(", '"', "<", "url="]),
  after: choose(["", ".", ")", '".', ">", " and more", "\n", "'"]),
}).pipe(
  Arbitrary.filter((parts) => `${parts.userinfo}${parts.query}${parts.fragment}`.includes(marker)),
);

const ipv4Compatible = (text: string) => {
  const host = URL.parse(`http://[${text.replace(/^\[|\]$/gu, "")}]`)?.hostname.slice(1, -1);
  return host !== undefined && host !== "::1" && /^::(?:[0-9a-f]{1,4}:)?[0-9a-f]{1,4}$/u.test(host);
};

const ipv4CompatibleDefect = "ipv4-compatible-address-counts-as-public";

tests(declarations, {
  "no-private-destination": property(
    { destination },
    ({ destination: { target, scheme, port, path } }, context) =>
      Effect.gen(function* () {
        const url = `${scheme}://${target.host}${port}${path}`;
        for (const [name, policy] of [
          ["loopback disallowed", strict],
          ["only loopback allowed", local],
        ] as const) {
          const admitted = parseDestination(url, policy);
          if (admitted === undefined || (policy.allowLoopbackHttp && target.loopback)) continue;
          if (ipv4Compatible(target.host) && !target.loopback)
            return yield* context.known(ipv4CompatibleDefect);
          return yield* new Violation({
            message: `${url} (${target.range}, ${target.spelling}) is admitted as ${admitted.href} with ${name}`,
          });
        }
      }),
    {
      seed,
      runs: 2000,
      known: {
        [ipv4CompatibleDefect]: {
          destination: {
            target: {
              range: "link-local 169.254/16",
              spelling: "IPv4-compatible IPv6",
              host: "[::169.254.169.254]",
              canonical: "::a9fe:a9fe",
              loopback: false,
            },
            scheme: "https",
            port: "",
            path: "",
          },
        },
      },
    },
  ),
  "no-private-resolution": property(
    { resolved },
    ({ resolved: entries }, context) =>
      Effect.gen(function* () {
        const addresses = entries.map((entry) => ({
          address: entry.address,
          family: entry.address.includes(":") ? 6 : 4,
        }));
        for (const [name, policy] of [
          ["loopback disallowed", strict],
          ["loopback allowed", local],
        ] as const) {
          const permitted = entries.every(
            (entry) => entry.public || (policy.allowLoopbackHttp && entry.loopback),
          );
          const outcome = yield* lookup(policy, addresses).pipe(Effect.result);
          if (permitted && outcome._tag === "Failure")
            return yield* new Violation({
              message: `${JSON.stringify(entries.map((entry) => entry.address))} refused with ${name}: ${outcome.failure.message}`,
            });
          if (
            permitted ||
            (outcome._tag === "Failure" && outcome.failure instanceof DestinationRefused)
          )
            continue;
          const knownOnly = entries.every(
            (entry) =>
              entry.public ||
              (policy.allowLoopbackHttp && entry.loopback) ||
              ipv4Compatible(entry.address),
          );
          if (knownOnly && outcome._tag === "Success")
            return yield* context.known(ipv4CompatibleDefect);
          return yield* new Violation({
            message: `${JSON.stringify(entries.map((entry) => entry.address))} admitted with ${name}`,
          });
        }
      }),
    {
      seed,
      runs: 1000,
      known: {
        [ipv4CompatibleDefect]: {
          resolved: [{ address: "::a9fe:a9fe", loopback: false, public: false }],
        },
      },
    },
  ),
  "url-secrets-removed": property(
    { parts: secretUrl },
    ({ parts }) =>
      Effect.gen(function* () {
        const text = `${parts.before}${parts.scheme}://${parts.userinfo}${parts.host}${parts.path}${parts.query}${parts.fragment}${parts.after}`;
        const cleaned = withoutUrlSecrets(text);
        if (cleaned.includes(marker))
          return yield* new Violation({
            message: `${JSON.stringify(text)} is cleaned to ${JSON.stringify(cleaned)}, which still holds the secret`,
          });
      }),
    { seed, runs: 2000 },
  ),
});
