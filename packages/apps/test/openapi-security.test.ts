import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { compileOpenApiDocument } from "../src/implementation/openapi-compile.ts";
import { openapiToolsEffect } from "../src/implementation/openapi.ts";
import declarations from "./openapi-security.verifies.ts";

const seed = 20261210;

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const choose = <A>(items: ReadonlyArray<A>) =>
  between(0, items.length - 1).pipe(Arbitrary.map((position) => items[position] as A));

type Scheme = "bearer" | "key";

const secrets = { bearer: "bearer-secret", key: "key-secret" } as const;

const binding = (scheme: Scheme) => ({ scheme, field: scheme, part: "value", prefix: "" }) as const;

const heldByMethod = {
  bearer: ["bearer"],
  key: ["key"],
  both: ["bearer", "key"],
} as const satisfies Record<string, ReadonlyArray<Scheme>>;
type Method = keyof typeof heldByMethod;

const methods = Object.fromEntries(
  Object.entries(heldByMethod).map(([method, schemes]) => [method, schemes.map(binding)]),
);

const named = Arbitrary.array(
  choose<ReadonlyArray<Scheme>>([["bearer"], ["key"], ["bearer", "key"]]),
  {
    maxLength: 2,
  },
);

const securityWithEmptyAlternative = Arbitrary.all({ before: named, after: named }).pipe(
  Arbitrary.map(({ before, after }): ReadonlyArray<ReadonlyArray<Scheme>> => [
    ...before,
    [],
    ...after,
  ]),
);

const shown = (alternatives: ReadonlyArray<ReadonlyArray<Scheme>>) =>
  JSON.stringify(alternatives.map((schemes) => Object.fromEntries(schemes.map((s) => [s, []]))));

const sent = (alternatives: ReadonlyArray<ReadonlyArray<Scheme>>, method: Method | undefined) =>
  Effect.gen(function* () {
    const compiled = yield* compileOpenApiDocument(
      { name: "Optional security" },
      {
        openapi: "3.0.3",
        info: { title: "Optional security", version: "1" },
        servers: [{ url: "https://api.example.test" }],
        components: {
          securitySchemes: {
            bearer: { type: "http", scheme: "bearer" },
            key: { type: "apiKey", in: "header", name: "x-key" },
          },
        },
        paths: {
          "/whoami": {
            get: {
              operationId: "whoami",
              security: alternatives.map((schemes) =>
                Object.fromEntries(schemes.map((scheme) => [scheme, []])),
              ),
              responses: {
                "200": {
                  description: "The caller",
                  content: { "application/json": { schema: { type: "object" } } },
                },
              },
            },
          },
        },
      },
    );
    const headers: Array<Headers> = [];
    const fetch: typeof globalThis.fetch = (input, init) => {
      headers.push(new Request(input, init).headers);
      return Promise.resolve(Response.json({ ok: true }));
    };
    const account =
      method === undefined
        ? undefined
        : {
            method,
            fields: Object.fromEntries(
              heldByMethod[method].map((scheme) => [scheme, secrets[scheme]]),
            ),
          };
    const tools = yield* openapiToolsEffect({
      operations: compiled.operations,
      definitions: compiled.definitions,
      methods,
      oauth: [],
      ...(account === undefined ? {} : { account }),
      fetch,
    });
    const tool = Object.values(tools)[0];
    if (tool === undefined)
      return yield* new Violation({
        message: `${shown(alternatives)} is not listed for ${method ?? "no account"}`,
      });
    const answer = yield* Effect.result(tool.run(undefined, {}));
    if (answer._tag === "Failure")
      return yield* new Violation({
        message: `${shown(alternatives)} failed for ${method ?? "no account"}: ${String(answer.failure)}`,
      });
    const [request] = headers;
    if (request === undefined || headers.length !== 1)
      return yield* new Violation({
        message: `${shown(alternatives)} sent ${headers.length} requests for ${method ?? "no account"}`,
      });
    return { authorization: request.get("authorization"), key: request.get("x-key") };
  });

const spellings = {
  bearer: ["bearer", "Bearer", "BEARER"],
  basic: ["basic", "Basic", "BASIC"],
} as const;

const expectedAuthorization = { bearer: "Bearer secret", basic: `Basic ${btoa("user:secret")}` };

const sentForHttpScheme = (kind: keyof typeof spellings, spelling: string) =>
  Effect.gen(function* () {
    const compiled = yield* compileOpenApiDocument(
      { name: "HTTP scheme" },
      {
        openapi: "3.0.3",
        info: { title: "HTTP scheme", version: "1" },
        servers: [{ url: "https://api.example.test" }],
        components: {
          securitySchemes: {
            auth: { type: "http", scheme: spelling },
            malformed: { type: "http", scheme: { toString: 0 } },
          },
        },
        security: [{ auth: [] }],
        paths: {
          "/whoami": {
            get: {
              operationId: "whoami",
              responses: {
                "200": {
                  description: "The caller",
                  content: { "application/json": { schema: { type: "object" } } },
                },
              },
            },
          },
        },
      },
    ).pipe(
      Effect.mapError(
        (error) =>
          new Violation({ message: `scheme ${spelling} did not import: ${String(error)}` }),
      ),
    );
    const headers: Array<Headers> = [];
    const fetch: typeof globalThis.fetch = (input, init) => {
      headers.push(new Request(input, init).headers);
      return Promise.resolve(Response.json({ ok: true }));
    };
    const tools = yield* openapiToolsEffect({
      operations: compiled.operations,
      definitions: compiled.definitions,
      methods: compiled.methods,
      oauth: [],
      account: {
        method: Object.keys(compiled.methods)[0] ?? "",
        fields: kind === "bearer" ? { token: "secret" } : { username: "user", password: "secret" },
      },
      fetch,
    });
    const tool = Object.values(tools)[0];
    if (tool === undefined)
      return yield* new Violation({ message: `scheme ${spelling} left the operation out` });
    yield* tool.run(undefined, {});
    return headers[0]?.get("authorization");
  });

tests(declarations, {
  "http-scheme-any-case": property(
    {
      scheme: choose(
        (["bearer", "basic"] as const).flatMap((kind) =>
          spellings[kind].map((spelling) => ({ kind, spelling })),
        ),
      ),
    },
    ({ scheme: { kind, spelling } }) =>
      Effect.gen(function* () {
        const actual = yield* sentForHttpScheme(kind, spelling);
        if (actual !== expectedAuthorization[kind])
          return yield* new Violation({
            message: `scheme ${spelling} sent ${String(actual)}, not ${expectedAuthorization[kind]}`,
          });
      }),
    {
      seed,
      runs: 30,
      regressions: {
        "Bearer as the IANA registry spells it": {
          scheme: { kind: "bearer", spelling: "Bearer" },
        },
        "Basic as the IANA registry spells it": { scheme: { kind: "basic", spelling: "Basic" } },
      },
    },
  ),
  "account-credential-over-empty-alternative": property(
    {
      alternatives: securityWithEmptyAlternative,
      method: choose<Method>(["bearer", "key", "both"]),
    },
    ({ alternatives, method }) =>
      Effect.gen(function* () {
        const holds: ReadonlyArray<Scheme> = heldByMethod[method];
        const met = alternatives.find(
          (schemes) => schemes.length > 0 && schemes.every((scheme) => holds.includes(scheme)),
        );
        const expected = {
          authorization: met?.includes("bearer") ? `Bearer ${secrets.bearer}` : null,
          key: met?.includes("key") ? secrets.key : null,
        };
        const actual = yield* sent(alternatives, method);
        if (actual.authorization !== expected.authorization || actual.key !== expected.key)
          return yield* new Violation({
            message: `${shown(alternatives)} with a ${method} account sent ${JSON.stringify(actual)}, not the first alternative it meets that names a scheme: ${JSON.stringify(expected)}`,
          });
      }),
    {
      seed,
      runs: 200,
      regressions: {
        "anonymous first": { alternatives: [[], ["bearer"]], method: "bearer" },
        "anonymous last": { alternatives: [["bearer"], []], method: "bearer" },
        "incomplete combination": { alternatives: [["bearer", "key"], []], method: "bearer" },
        "first complete combination": {
          alternatives: [[], ["bearer", "key"], ["key"]],
          method: "both",
        },
      },
    },
  ),
  "no-account-calls-anonymously": property(
    { alternatives: securityWithEmptyAlternative },
    ({ alternatives }) =>
      Effect.gen(function* () {
        const actual = yield* sent(alternatives, undefined);
        if (actual.authorization !== null || actual.key !== null)
          return yield* new Violation({
            message: `${shown(alternatives)} without an account sent ${JSON.stringify(actual)}`,
          });
      }),
    { seed, runs: 100 },
  ),
});
