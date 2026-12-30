import {
  endpointShapes,
  fixedAnswer,
  localHostWith,
  oneOf,
  property,
  requestArbitrary,
  sendRequest,
  startFixedServer,
  tests,
  Violation,
  type Answer,
  type GeneratedRequest,
} from "@executor-js/lab";
import { LocalExecutorApi } from "@executor-js/local-server/management";
import { Arbitrary, Effect, Predicate, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./local-api-generated.verifies.ts";

const seed = 20261125;
const shapes = endpointShapes(LocalExecutorApi);
const byName = new Map(shapes.map((shape) => [shape.name, shape]));
const known = { app: 1, account: 1, owner: 1 };
const [first, ...rest] = shapes.map(
  (shape, position) => requestArbitrary(shape, { seed: seed + position, known }).arbitrary,
);
const request = first === undefined ? Arbitrary.Constant(undefined) : oneOf(first, rest);

const Listed = Schema.Array(Schema.Struct({ id: Schema.String }));

const verdict = (answer: Answer) => {
  if (answer.outcome === undefined) return `undeclared ${answer.status}`;
  if (answer.status >= 500) return answer.outcome;
  if (answer.accepted && answer.outcome === "400 RequestInvalid")
    return "schema-valid request refused as RequestInvalid";
  if (!answer.accepted && (answer.status < 400 || answer.outcome.endsWith("success")))
    return `schema-invalid request answered ${answer.outcome}`;
  return undefined;
};

const containsNul = (generated: GeneratedRequest) => JSON.stringify(generated).includes("\\u0000");
const onBuiltInApp = (generated: GeneratedRequest) =>
  generated.params.app !== undefined && "existing" in generated.params.app;

type DefectId = keyof (typeof declarations)["tests"]["declared-responses-only"]["knownDefects"];

const knownDefects: Readonly<
  Record<
    DefectId,
    {
      readonly answers: string;
      readonly applies: (route: string, generated: GeneratedRequest) => boolean;
      readonly smallest: GeneratedRequest;
    }
  >
> = {
  "built-in-app-guard-undeclared-403": {
    answers: "undeclared 403",
    applies: (route, generated) =>
      (route === "DELETE /v1/apps/:app" || route === "PATCH /v1/apps/:app/name") &&
      onBuiltInApp(generated),
    smallest: {
      endpoint: "apps.remove",
      change: "as generated",
      params: { app: { existing: 0 } },
      query: {},
    },
  },
  "scheduled-run-approval-undeclared-403": {
    answers: "undeclared 403",
    applies: (route) =>
      route === "GET /v1/scheduled-runs/:run/approval" ||
      route === "POST /v1/scheduled-runs/:run/approval",
    smallest: {
      endpoint: "schedules.approval",
      change: "as generated",
      params: { run: { generated: "x" } },
      query: {},
    },
  },
  "nul-in-stored-text-is-storage-error": {
    answers: "500 StorageError",
    applies: (_route, generated) => containsNul(generated),
    smallest: {
      endpoint: "apps.get",
      change: "as generated",
      params: { app: { existing: 0 } },
      query: { owner: "a\u0000" },
    },
  },
  "unknown-workflow-is-server-error": {
    answers: "500 WorkflowFailure",
    applies: (route) =>
      route.startsWith("POST /v1/apps/:app/workflow-runs") ||
      route.startsWith("GET /v1/apps/:app/workflow-runs"),
    smallest: {
      endpoint: "appWorkflowRuns.start",
      change: "as generated",
      params: { app: { existing: 0 } },
      query: {},
      body: { workflow: "nope", input: [] },
    },
  },
  "subscribe-account-choice-undeclared": {
    answers: "undeclared 400",
    applies: (route, generated) =>
      route === "POST /v1/app-data/subscribe" &&
      Predicate.isObject(generated.body) &&
      "accounts" in generated.body,
    smallest: {
      endpoint: "appData.subscribe",
      change: "as generated",
      params: {},
      query: {},
      body: { app: "app_x", name: "x", input: null, accounts: ["acc_x"] },
    },
  },
  "built-in-app-fails-to-evaluate": {
    answers: "502 AppEvaluationFailed",
    applies: (_route, generated) => onBuiltInApp(generated),
    smallest: {
      endpoint: "schedules.configure",
      change: "as generated",
      params: { app: { existing: 0 }, name: { generated: "x" } },
      query: {},
      body: { enabled: false },
    },
  },
};

const setup = Effect.gen(function* () {
  const registry = yield* startFixedServer(
    {},
    { otherwise: fixedAnswer(503, { error: "registry unavailable" }) },
  );
  const host = yield* localHostWith({ registryUrl: registry.url });
  const client = yield* host.http();
  const ids = (path: string) =>
    client.execute(HttpClientRequest.get(path)).pipe(
      Effect.flatMap((response) => response.text),
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Listed))),
      Effect.map((items) => items.map((item) => item.id)),
      Effect.orDie,
    );
  const existing = {
    app: yield* ids("/v1/apps"),
    account: yield* ids("/v1/accounts?owner=local"),
    owner: ["local"],
  };
  return { host, client, existing };
});

tests(declarations, {
  "declared-responses-only": property(
    { request },
    ({ request: generated }, context) =>
      Effect.gen(function* () {
        const { host, client, existing } = context.setup;
        if (generated === undefined)
          return yield* new Violation({ message: "the Local API declares no endpoints" });
        const shape = byName.get(generated.endpoint);
        if (shape === undefined)
          return yield* new Violation({ message: `no endpoint ${generated.endpoint}` });
        const route = `${shape.method} ${shape.path}`;
        const answer = yield* sendRequest(client, shape, generated, existing);
        context.trace({
          request: generated,
          status: answer.status,
          outcome: answer.outcome ?? "undeclared",
          body: host.normaliser.text(answer.body.slice(0, 4000)),
        });
        context.reached(`http local ${route}`);
        const found = verdict(answer);
        if (found === undefined) {
          context.count(`${route} → ${answer.outcome ?? "undeclared"}`);
          return;
        }
        const defect = Object.entries(knownDefects).find(
          ([, entry]) => entry.answers === found && entry.applies(route, generated),
        );
        if (defect !== undefined) return yield* context.known(defect[0]);
        return yield* new Violation({ message: `${route}: ${found}` });
      }),
    {
      runs: 7 * shapes.length,
      seed,
      setup,
      mustReach: declarations.tests["declared-responses-only"].verifies,
      known: Object.fromEntries(
        Object.entries(knownDefects).map(([id, entry]) => [id, { request: entry.smallest }]),
      ),
    },
  ),
});
