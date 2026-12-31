import { expect } from "@effect/vitest";
import { isolateFetch, property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { appNetworkModule } from "../src/implementation/app-network.ts";
import declarations from "./app-fetch-redirects.verifies.ts";

interface Sent {
  readonly url: string;
  readonly method: string;
  readonly redirect: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const hold = Schema.decodeUnknownSync(
  Schema.declare(
    (value): value is (values: ReadonlyArray<string>) => void => typeof value === "function",
  ),
);

const service = "http://service.example";
const elsewhere = "https://elsewhere.example";
const secret = "dummy-plain-credential";

const appFetch = (options: {
  readonly plain: boolean;
  readonly status: number;
  readonly location: string | ReadonlyArray<string>;
  readonly held?: string;
}) =>
  Effect.gen(function* () {
    const locations = typeof options.location === "string" ? [options.location] : options.location;
    const sent: Array<Sent> = [];
    const platform = async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const location = locations[sent.length];
      sent.push({
        url: request.url,
        method: request.method,
        redirect: request.redirect,
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
      });
      return location === undefined
        ? new Response("answered")
        : new Response(null, { status: options.status, headers: { location } });
    };
    const isolate = yield* isolateFetch(appNetworkModule, platform);
    if (options.plain) hold(isolate.module.holdPlainCredentials)([options.held ?? secret]);
    return {
      sent,
      fetch: (init: RequestInit) => Effect.promise(() => isolate.fetch(`${service}/items`, init)),
    };
  });

const Status = Schema.Literals([301, 302, 303, 307, 308]);
const HeaderName = Schema.Literals(["X-Api-Key", "Api-Key", "PRIVATE-TOKEN", "Authorization"]);

tests(declarations, {
  "plain-credential": property(
    { status: Status, name: HeaderName, writes: Schema.Boolean },
    ({ status, name, writes }) =>
      Effect.gen(function* () {
        const app = yield* appFetch({ plain: true, status, location: `${elsewhere}/items` });
        const response = yield* app.fetch({
          method: writes ? "POST" : "GET",
          headers: {
            [name]: secret,
            Accept: "text/plain",
            "Content-Type": `text/plain; note=${secret}`,
            "User-Agent": `app/${encodeURIComponent(secret)}`,
          },
          ...(writes ? { body: secret } : {}),
        });
        const [, ...redirected] = app.sent;
        expect(JSON.stringify(redirected)).not.toContain(secret);
        if (writes && (status === 307 || status === 308)) {
          expect(redirected).toEqual([]);
          expect(response.status).toBe(status);
          return;
        }
        expect(redirected).toMatchObject([
          { url: `${elsewhere}/items`, method: "GET", headers: { accept: "text/plain" }, body: "" },
        ]);
        expect(response.redirected).toBe(true);
      }),
  ),
  "same-origin": property(
    { status: Schema.Literals([307, 308]), upgrade: Schema.Boolean },
    ({ status, upgrade }) =>
      Effect.gen(function* () {
        const location = upgrade ? "https://service.example/items/" : "/items/";
        const app = yield* appFetch({ plain: true, status, location });
        yield* app.fetch({ method: "POST", headers: { "X-Api-Key": secret }, body: "note" });
        expect(app.sent[1]).toMatchObject({
          url: new URL(location, service).href,
          method: "POST",
          headers: { "x-api-key": secret },
          body: "note",
        });
      }),
  ),
  "other-apps": property({ status: Status }, ({ status }) =>
    Effect.gen(function* () {
      const handle = "exsec_00ff_";
      const sealed = yield* appFetch({ plain: false, status, location: `${elsewhere}/items` });
      const answer = yield* sealed.fetch({ headers: { "X-Api-Key": handle } });
      expect(answer.status).toBe(status);
      expect(sealed.sent).toHaveLength(1);
      expect(sealed.sent[0]?.redirect).toBe("follow");
      const mixed = yield* appFetch({ plain: true, status, location: `${elsewhere}/items` });
      yield* mixed.fetch({ headers: { "X-Api-Key": handle, "X-Other": secret } });
      expect(mixed.sent[1]?.headers["x-api-key"]).toBe(handle);
      expect(mixed.sent[1]?.headers["x-other"]).toBeUndefined();
    }),
  ),
  "credential-address": property(
    {
      held: Schema.String.check(Schema.isBetweenLength(1, 12), Schema.isPattern(/^[!-~]*$/u)),
      place: Schema.Literals(["query", "form", "path", "base64", "twice", "user", "password"]),
    },
    ({ held, place }) =>
      Effect.gen(function* () {
        const written = encodeURIComponent(held);
        const location = {
          query: `${elsewhere}/items?k=${written}`,
          form: `${elsewhere}/items?${new URLSearchParams({ k: held })}`,
          path: `${elsewhere}/items/${written}/x`,
          base64: `${elsewhere}/items?k=${encodeURIComponent(btoa(held))}`,
          twice: `${elsewhere}/items?k=${encodeURIComponent(written)}`,
          user: `https://${written}@elsewhere.example/items`,
          password: `https://name:${written}@elsewhere.example/items`,
        }[place];
        const app = yield* appFetch({ plain: true, status: 302, location, held });
        const outcome = yield* Effect.exit(app.fetch({}));
        expect(app.sent).toHaveLength(1);
        expect(outcome._tag).toBe("Failure");
        expect(String(outcome)).not.toContain(location);
      }),
  ),
  chain: property({ status: Schema.Literals([301, 302]) }, ({ status }) =>
    Effect.gen(function* () {
      const app = yield* appFetch({
        plain: true,
        status,
        location: [
          `${service}/two`,
          "https://name:word@elsewhere.example/three?page=2",
          `${elsewhere}/four`,
          `${service}/five`,
        ],
      });
      yield* app.fetch({ headers: { "X-Api-Key": secret } });
      expect(app.sent.map(({ url, headers }) => [url, headers["x-api-key"] === secret])).toEqual([
        [`${service}/items`, true],
        [`${service}/two`, true],
        [`${elsewhere}/three?page=2`, false],
        [`${elsewhere}/four`, false],
        [`${service}/five`, false],
      ]);
      expect(app.sent.some(({ headers }) => headers.authorization !== undefined)).toBe(false);
    }),
  ),
});
