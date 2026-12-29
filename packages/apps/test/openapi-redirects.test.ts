import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { compileOpenApiDocument } from "../src/implementation/openapi-compile.ts";
import { openapiToolsEffect } from "../src/implementation/openapi.ts";
import { defaultOpenapiResponseLimits } from "../src/contracts/openapi.ts";
import declarations from "./openapi-redirects.verifies.ts";

const seed = 20261226;

const choose = <A>(items: ReadonlyArray<A>) =>
  Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: items.length - 1 })),
  ).pipe(Arbitrary.map((position) => items[position] as A));

const api = "https://api.example.test";
const elsewhere = "https://downloads.example.test";
const secrets = { token: "bearer-secret", key: "key-secret" } as const;
const archive = Uint8Array.from([31, 139, 8, 0, 255, 0, 1, 2]);

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string;
}

const called = (operation: "download" | "upload", status: number, locations: string[]) =>
  Effect.gen(function* () {
    const compiled = yield* compileOpenApiDocument(
      { name: "Redirects" },
      {
        openapi: "3.0.3",
        info: { title: "Redirects", version: "1" },
        servers: [{ url: api }],
        components: {
          securitySchemes: {
            bearer: { type: "http", scheme: "bearer" },
            key: { type: "apiKey", in: "header", name: "x-key" },
          },
        },
        security: [{ bearer: [], key: [] }],
        paths: {
          "/archive": {
            get: { operationId: "download", responses: { "302": { description: "Found" } } },
          },
          "/uploads": {
            post: {
              operationId: "upload",
              requestBody: {
                content: { "application/json": { schema: { type: "object" } } },
              },
              responses: { "302": { description: "Found" } },
            },
          },
        },
      },
    );
    const seen: Array<Seen> = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      seen.push({
        url: request.url,
        method: request.method,
        headers: request.headers,
        body: await request.text(),
      });
      const location = locations[seen.length - 1];
      if (location !== undefined && new URL(request.url).origin === api)
        return new Response("<a>Found</a>", {
          status,
          headers: { location, "content-type": "text/html" },
        });
      return new Response(archive, { headers: { "content-type": "application/x-gzip" } });
    };
    const tools = yield* openapiToolsEffect({
      operations: compiled.operations,
      definitions: compiled.definitions,
      methods: {
        both: [
          { scheme: "bearer", field: "token", part: "value", prefix: "" },
          { scheme: "key", field: "key", part: "value", prefix: "" },
        ],
      },
      oauth: [],
      account: { method: "both", fields: secrets },
      fetch,
    });
    const tool = Object.entries(tools).find(([name]) =>
      name.toLowerCase().endsWith(operation),
    )?.[1];
    if (tool === undefined)
      return yield* new Violation({ message: `${operation} is not listed: ${Object.keys(tools)}` });
    const input = operation === "upload" ? { body: { name: "notes" } } : {};
    const answer = yield* Effect.result(tool.run(undefined, input));
    return { answer, seen };
  });

const credentialOf = (headers: Headers) => ({
  authorization: headers.get("authorization"),
  key: headers.get("x-key"),
});

const signedDownloadQuery = choose([
  "",
  "?token=AB%2Bcd%3D%3D",
  "?X-Amz-Signature=a1b2&X-Amz-Credential=c%2F20261226%2Fus-east-1%2Fs3",
  "?sig=a+b&e=%7E&empty=&list=1,2",
]);

tests(declarations, {
  "credential-stays-with-its-origin": property(
    {
      status: choose([301, 302, 303, 307, 308]),
      to: choose(["same", "other"] as const),
      query: signedDownloadQuery,
    },
    ({ status, to, query }) =>
      Effect.gen(function* () {
        const location =
          to === "same" ? `/v2/archive${query}` : `${elsewhere}/legacy.tar.gz${query}`;
        const expected = to === "same" ? `${api}/v2/archive${query}` : location;
        const { answer, seen } = yield* called("download", status, [location]);
        const shown = `${status} to ${JSON.stringify(location)}`;
        if (answer._tag === "Failure")
          return yield* new Violation({
            message: `${shown} failed: ${JSON.stringify(answer.failure)}`,
          });
        const want = { base64: Base64.encode(archive), contentType: "application/x-gzip" };
        if (JSON.stringify(answer.success) !== JSON.stringify(want))
          return yield* new Violation({
            message: `${shown} answered ${JSON.stringify(answer.success)}, not the archive it leads to`,
          });
        const [, next, ...more] = seen;
        if (next === undefined || more.length > 0)
          return yield* new Violation({ message: `${shown} sent ${seen.length} requests, not 2` });
        if (next.url !== expected || next.method !== "GET")
          return yield* new Violation({
            message: `${shown} sent ${next.method} ${next.url}, not GET ${expected}`,
          });
        const credential = credentialOf(next.headers);
        const kept = { authorization: `Bearer ${secrets.token}`, key: secrets.key };
        const carried = JSON.stringify(credential);
        if (to === "same" ? carried !== JSON.stringify(kept) : carried.includes("secret"))
          return yield* new Violation({
            message: `${shown} sent the redirect ${carried}`,
          });
        const sentElsewhere = [...next.headers].map(([name, value]) => `${name}: ${value}`);
        if (to === "other" && sentElsewhere.some((header) => header.includes("secret")))
          return yield* new Violation({
            message: `${shown} sent another origin ${JSON.stringify(sentElsewhere)}`,
          });
        if (next.headers.get("user-agent") !== "Executor")
          return yield* new Violation({ message: `${shown} dropped the user agent` });
      }),
    {
      seed,
      runs: 100,
      regressions: {
        "GitHub's archive link": {
          status: 302,
          to: "other",
          query: "?token=AB%2Bcd%3D%3D",
        },
        "a moved path": { status: 301, to: "same", query: "" },
      },
    },
  ),
  "unsafe-redirect-not-followed": property(
    {
      redirect: choose([
        {
          why: "a secret in its query",
          operation: "download",
          status: 302,
          at: `${elsewhere}/x?key=${secrets.key}`,
        },
        {
          why: "an encoded secret",
          operation: "download",
          status: 307,
          at: `${elsewhere}/x?t=bearer%2Dsecret`,
        },
        {
          why: "a secret in its path",
          operation: "download",
          status: 301,
          at: `${elsewhere}/${secrets.token}/x`,
        },
        {
          why: "a user and password",
          operation: "download",
          status: 302,
          at: "https://name:word@downloads.example.test/x",
        },
        {
          why: "not http",
          operation: "download",
          status: 302,
          at: "ftp://downloads.example.test/x",
        },
        { why: "the body elsewhere", operation: "upload", status: 307, at: `${elsewhere}/uploads` },
        { why: "the body elsewhere", operation: "upload", status: 308, at: `${elsewhere}/uploads` },
        { why: "a loop", operation: "download", status: 302, at: "/archive" },
      ] as const),
    },
    ({ redirect }) =>
      Effect.gen(function* () {
        const loop = redirect.why === "a loop";
        const hops = loop ? defaultOpenapiResponseLimits.maxRedirects + 1 : 1;
        const { answer, seen } = yield* called(
          redirect.operation,
          redirect.status,
          Array.from({ length: hops }, () => redirect.at),
        );
        const shown = `${redirect.status} to ${redirect.at} (${redirect.why})`;
        const reason = loop ? "limit" : "not_followed";
        if (
          answer._tag !== "Failure" ||
          !(answer.failure instanceof Error) ||
          !("redirect" in answer.failure) ||
          answer.failure.redirect !== reason
        )
          return yield* new Violation({
            message: `${shown} ended ${JSON.stringify(answer)}, not a ${reason} redirect failure`,
          });
        if (seen.length !== hops || seen.some((request) => !request.url.startsWith(api)))
          return yield* new Violation({
            message: `${shown} sent ${JSON.stringify(seen.map((request) => request.url))}`,
          });
      }),
    { seed, runs: 40 },
  ),
});
