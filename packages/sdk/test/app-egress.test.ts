import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import {
  appEgressSend,
  credentialFetch,
  credentialKey,
  type AppEgress,
} from "../src/implementation/credential-handles.ts";
import declarations from "./app-egress.verifies.ts";

const seed = 20261210;

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const choose = <A>(items: ReadonlyArray<A>) =>
  between(0, items.length - 1).pipe(Arbitrary.map((position) => items[position] as A));

const hosts = [
  { host: "127.0.0.1", private: true },
  { host: "0x7f.0.0.1", private: true },
  { host: "2130706433", private: true },
  { host: "[::ffff:127.0.0.1]", private: true },
  { host: "[::1]", private: true },
  { host: "localhost", private: true },
  { host: "169.254.169.254", private: true },
  { host: "[::ffff:169.254.169.254]", private: true },
  { host: "10.0.0.5", private: true },
  { host: "100.100.1.2", private: true },
  { host: "[fd00::1]", private: true },
  { host: "printer.lan", private: true },
  { host: "metadata.google.internal", private: true },
  { host: "my-mac.tailnet.example", private: false },
  { host: "api.example.com", private: false },
] as const;

const listings = ["exact", "other scheme", "other port", "prefix", "public"] as const;

const listed = (url: URL, entry: (typeof listings)[number]) => {
  const origin = new URL(url.origin);
  switch (entry) {
    case "exact":
      return url.origin;
    case "other scheme":
      origin.protocol = url.protocol === "https:" ? "http:" : "https:";
      return origin.origin;
    case "other port":
      origin.port = url.port === "8081" ? "8082" : "8081";
      return origin.origin;
    case "prefix":
      return url.origin.slice(0, -1);
    case "public":
      return "https://example.com";
  }
};

const request = Arbitrary.all({
  target: choose(hosts),
  scheme: choose(["https", "http"] as const),
  port: choose(["", ":8080", ":8443"] as const),
  path: choose(["/", "/mcp?x=1"] as const),
  host: choose(["self-host", "cloud"] as const),
  listing: Arbitrary.array(choose(listings), { maxLength: 3 }),
});

const escapes = [
  "http://127.0.0.1:8092/escaped",
  "https://127.0.0.1:8091/escaped",
  "http://localhost:8091/escaped",
  "http://[::ffff:127.0.0.1]:8092/escaped",
  "http://169.254.169.254/latest/meta-data/",
  "http://[fd00::1]/escaped",
  "http://10.0.0.5/escaped",
];

const redirect = Arbitrary.all({
  allowed: choose(["http://127.0.0.1:8091", "https://10.0.0.5:8443"] as const),
  escape: choose(escapes),
  status: choose([301, 302, 303, 307, 308] as const),
}).pipe(Arbitrary.filter(({ allowed, escape }) => new URL(escape).origin !== allowed));

const Refusal = Schema.Struct({
  _tag: Schema.Literal("NetworkRefused"),
  refusal: Schema.Struct({ reason: Schema.String }),
});

interface Sent {
  readonly network: "anyAddress" | "publicOnly";
  readonly url: string;
  readonly redirect: RequestRedirect;
}

const outbound = (egress: AppEgress, answer: (request: Request) => Response) =>
  Effect.gen(function* () {
    const key = yield* credentialKey("app egress test secret");
    const sent: Array<Sent> = [];
    const network = (name: Sent["network"]) => (request: Request) => {
      sent.push({ network: name, url: request.url, redirect: request.redirect });
      return Promise.resolve(answer(request));
    };
    const fetch = (url: string) =>
      Effect.promise(() =>
        credentialFetch(new Request(url), {
          app: "app_egress",
          key,
          egress,
          send: appEgressSend(egress, {
            anyAddress: network("anyAddress"),
            publicOnly: network("publicOnly"),
          }),
        }),
      );
    return { sent, fetch };
  });

const refusalReason = (response: Response) =>
  Effect.promise(() => response.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Refusal)),
    Effect.map((refused) => refused.refusal.reason),
    Effect.orDie,
  );

tests(declarations, {
  "private-network-only-for-listed-origins": property(
    { request },
    ({ request: { target, scheme, port, path, host, listing } }, context) =>
      Effect.gen(function* () {
        const url = new URL(`${scheme}://${target.host}${port}${path}`);
        const egress: AppEgress = {
          refusePrivateAddresses: true,
          selfOrigin: undefined,
          privateOrigins: host === "cloud" ? [] : listing.map((entry) => listed(url, entry)),
        };
        const { sent, fetch } = yield* outbound(egress, () => new Response("reached"));
        const response = yield* fetch(url.href);
        const exact = egress.privateOrigins.includes(url.origin);
        const sameHost = egress.privateOrigins.some(
          (origin) => URL.parse(origin)?.hostname === url.hostname,
        );
        const described = `${url.href} on ${host} with ${JSON.stringify(egress.privateOrigins)}`;
        if (exact) {
          context.reached("listed origin sent on the private network");
          if (sent.length !== 1 || sent[0]?.network !== "anyAddress")
            return yield* new Violation({
              message: `${described} was sent ${JSON.stringify(sent)}, not once on the private network`,
            });
          if (sent[0].redirect !== "manual")
            return yield* new Violation({
              message: `${described} went out on the private network following redirects itself`,
            });
          return;
        }
        if (sent.some((entry) => entry.network === "anyAddress"))
          return yield* new Violation({
            message: `${described} went out on the private network although its origin is not listed`,
          });
        if (target.private || sameHost) {
          context.reached(
            host === "cloud"
              ? "private address refused on Cloud"
              : sameHost
                ? "listed host at another origin refused"
                : "unlisted private address refused",
          );
          if (sent.length > 0)
            return yield* new Violation({
              message: `${described} was sent ${JSON.stringify(sent)} instead of being refused`,
            });
          if (response.status !== 421 || (yield* refusalReason(response)) !== "private_address")
            return yield* new Violation({
              message: `${described} answered ${response.status}, not a private_address refusal`,
            });
          return;
        }
        context.reached("public-looking name sent on the public network");
        if (sent.length !== 1 || sent[0]?.network !== "publicOnly")
          return yield* new Violation({
            message: `${described} was sent ${JSON.stringify(sent)}, not once on the public network`,
          });
      }),
    {
      seed,
      runs: 1000,
      mustReach: [
        "listed origin sent on the private network",
        "listed host at another origin refused",
        "unlisted private address refused",
        "private address refused on Cloud",
        "public-looking name sent on the public network",
      ],
    },
  ),
  "listed-origin-redirects-come-back": property(
    { redirect },
    ({ redirect: { allowed, escape, status } }, context) =>
      Effect.gen(function* () {
        const { sent, fetch } = yield* outbound(
          { refusePrivateAddresses: true, selfOrigin: undefined, privateOrigins: [allowed] },
          () => new Response(null, { status, headers: { location: escape } }),
        );
        const redirected = yield* fetch(`${allowed}/redirect`);
        const first = [{ network: "anyAddress", url: `${allowed}/redirect`, redirect: "manual" }];
        if (
          redirected.status !== status ||
          redirected.headers.get("location") !== escape ||
          JSON.stringify(sent) !== JSON.stringify(first)
        )
          return yield* new Violation({
            message: `a ${status} from ${allowed} to ${escape} answered ${redirected.status} after sending ${JSON.stringify(sent)}, not the redirect itself after one manual request`,
          });
        const next = yield* fetch(new URL(escape, allowed).href);
        if (
          next.status !== 421 ||
          (yield* refusalReason(next)) !== "private_address" ||
          sent.length !== 1
        )
          return yield* new Violation({
            message: `the next hop from ${allowed} to ${escape} answered ${next.status} after sending ${JSON.stringify(sent)}, not a private_address refusal`,
          });
        context.reached(escape);
      }),
    { seed, runs: 200, mustReach: escapes },
  ),
});
