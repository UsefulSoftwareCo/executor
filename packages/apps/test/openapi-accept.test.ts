import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { isOpenapiJsonMedia, OpenapiOperation } from "../src/contracts/openapi.ts";
import { createRequest } from "../src/implementation/openapi-request.ts";
import declarations from "./openapi-accept.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const choose = <A>(items: ReadonlyArray<A>) =>
  between(0, items.length - 1).pipe(Arbitrary.map((position) => items[position] as A));

const media = [
  "application/json",
  "application/vnd.github+json",
  "application/vnd.github.diff",
  "application/vnd.github.patch",
  "application/vnd.github.sha",
  "application/hujson",
  "application/problem+json",
  "text/plain",
  "text/csv",
  "application/octet-stream",
] as const;

const statuses = ["200", "201", "202", "2XX", "302", "404", "4XX", "default"] as const;

type Responses = Readonly<Record<string, ReadonlyArray<string>>>;

const responses = Arbitrary.array(
  Arbitrary.all({
    status: choose(statuses),
    types: Arbitrary.array(choose(media), { maxLength: 4 }),
  }),
  { maxLength: 4 },
).pipe(
  Arbitrary.map((entries): Responses =>
    Object.fromEntries(entries.map(({ status, types }) => [status, types])),
  ),
);

const getCommit: Responses = {
  "200": [
    "application/json",
    "application/vnd.github.diff",
    "application/vnd.github.patch",
    "application/vnd.github.sha",
  ],
  "404": ["application/json"],
  "422": ["application/json"],
};
const getPolicyFile: Responses = { "200": ["application/json", "application/hujson"] };

const operation = Schema.decodeUnknownSync(OpenapiOperation);
const call = (input: {
  readonly responses: Responses;
  readonly header: string | undefined;
  readonly value: string | undefined;
}) =>
  Effect.gen(function* () {
    const sent: Array<string | null> = [];
    const op = operation({
      name: "items.get",
      description: "Get an item",
      method: "GET",
      path: "/items",
      baseUrl: "https://api.example.test",
      openapi: "3.1.0",
      securitySchemes: {},
      request: {
        parameters:
          input.header === undefined
            ? []
            : [{ name: input.header, in: "header", schema: { type: "string" } }],
        security: [],
        responses: Object.fromEntries(
          Object.entries(input.responses).map(([status, types]) => [
            status,
            { content: Object.fromEntries(types.map((type) => [type, {}])) },
          ]),
        ),
      },
      input: { type: "object" },
    });
    const args =
      input.header === undefined || input.value === undefined
        ? {}
        : { headers: { [input.header]: input.value } };
    yield* createRequest({ methods: {}, oauth: [] })
      .call(op, args, undefined, [])
      .pipe(
        Effect.provideService(FetchHttpClient.Fetch, (url, init) => {
          sent.push(new Request(url, init).headers.get("accept"));
          return Promise.resolve(Response.json({}));
        }),
      );
    return sent;
  });

const successTypes = (responses: Responses) =>
  Object.entries(responses)
    .filter(([status]) => /^2(?:\d\d|XX)$/i.test(status))
    .flatMap(([, types]) => [...new Set(types)]);

const seed = 20261210;

tests(declarations, {
  "one-answer-type": property(
    {
      responses,
      header: choose([undefined, "Accept", "accept", "X-Accept"]),
      value: choose([undefined, "", "application/hujson"]),
    },
    (input, context) =>
      Effect.gen(function* () {
        const names =
          input.header?.toLowerCase() === "accept" &&
          input.value !== undefined &&
          input.value !== "";
        if (names) return;
        const sent = yield* call(input);
        const types = successTypes(input.responses);
        const expected = types.find(isOpenapiJsonMedia) ?? types[0] ?? null;
        if (new Set(types).size > 1) context.reached("several success types");
        if (types.length > 0 && !types.some(isOpenapiJsonMedia)) context.reached("no JSON type");
        if (types.some(isOpenapiJsonMedia) && !isOpenapiJsonMedia(types[0] ?? ""))
          context.reached("JSON declared after another type");
        if (types.length === 0) context.reached("no success type");
        if (input.header === "X-Accept" && input.value !== undefined)
          context.reached("another header");
        if (sent.length !== 1)
          return yield* new Violation({ message: `${sent.length} requests were sent` });
        if (sent[0] !== expected)
          return yield* new Violation({
            message: `successes ${JSON.stringify(input.responses)} sent Accept ${JSON.stringify(sent[0])}, not ${JSON.stringify(expected)}`,
          });
      }),
    {
      seed,
      runs: 300,
      regressions: {
        "GitHub getCommit": { responses: getCommit, header: undefined, value: undefined },
        "Tailscale policy file without a choice": {
          responses: getPolicyFile,
          header: "Accept",
          value: undefined,
        },
        "empty Accept value": { responses: getPolicyFile, header: "Accept", value: "" },
      },
      mustReach: [
        "several success types",
        "no JSON type",
        "JSON declared after another type",
        "no success type",
        "another header",
      ],
    },
  ),
  "declared-accept-sent": property(
    {
      responses,
      header: choose(["Accept", "accept", "ACCEPT"]),
      value: choose([
        "application/hujson",
        "application/vnd.github.diff",
        "text/csv",
        "application/json, text/plain;q=0.5",
      ]),
    },
    (input, context) =>
      Effect.gen(function* () {
        const sent = yield* call(input);
        if (!successTypes(input.responses).includes(input.value))
          context.reached("a type the successes do not declare");
        if (input.header !== "Accept") context.reached("another case");
        if (sent.length !== 1)
          return yield* new Violation({ message: `${sent.length} requests were sent` });
        if (sent[0] !== input.value)
          return yield* new Violation({
            message: `the declared ${input.header} header ${JSON.stringify(input.value)} sent Accept ${JSON.stringify(sent[0])}`,
          });
      }),
    {
      seed,
      runs: 200,
      regressions: {
        "Tailscale HuJSON": {
          responses: getPolicyFile,
          header: "Accept",
          value: "application/hujson",
        },
        "GitHub diff": {
          responses: getCommit,
          header: "Accept",
          value: "application/vnd.github.diff",
        },
      },
      mustReach: ["a type the successes do not declare", "another case"],
    },
  ),
});
