import { Effect, Option, Predicate, Schema } from "effect";
import { HttpServerError, HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApi, HttpApiGroup, OpenApi } from "effect/http-api";
import type { Scope } from "effect";
import type {
  CallerOutcome,
  ServedHost,
  ServedRoute,
  TypedOperation,
} from "../../contracts/surface.ts";
import { runOnProbeClock } from "./probe-clock.ts";
import type { RecordedRoute, RouteRecorder, TypedEndpoint } from "./route-recorder.ts";

export type Caller = {
  readonly label: string;
  readonly headers: Readonly<Record<string, string>>;
};

export type HostCandidate = {
  readonly label: string;
  readonly host: string;
};

export type ProbeSetup = {
  readonly callers: Readonly<Record<string, ReadonlyArray<Caller>>>;
  readonly parameters: Readonly<Record<string, string>>;
};

export type ProbeRequest = (options: {
  readonly host: string;
  readonly method: string;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}) => Effect.Effect<Response>;

const readOnlyMethods = new Set(["GET", "HEAD", "*"]);

const wellFormedIds: Readonly<Record<string, string>> = {
  app: "app_probe",
  appId: "app_probe",
  account: "acc_probe",
  subscription: "whk_probe",
  subscriptionId: "whk_probe",
  connection: "con_probe",
  version: "dpl_probe",
  requestId: "apr_probe",
  provider: "prv_probe",
  commit: "0".repeat(40),
  key: "0".repeat(64),
};

const probePath = (path: string, parameters: Readonly<Record<string, string>>) =>
  path === "*"
    ? "/surface-probe"
    : path
        .split("/")
        .map((segment) =>
          segment.startsWith(":")
            ? (parameters[segment.slice(1)] ?? wellFormedIds[segment.slice(1)] ?? "probe")
            : segment === "*"
              ? "surface-probe"
              : segment,
        )
        .join("/") || "/";

export const describeTyped = ({ group, endpoint }: TypedEndpoint): TypedOperation => {
  const spec = OpenApi.fromApi(HttpApi.make("surface").add(HttpApiGroup.make(group).add(endpoint)));
  const items = Object.values(spec.paths);
  const item = items[0];
  const operation = item === undefined ? undefined : Object.values(item).find(Predicate.isObject);
  if (items.length !== 1 || operation === undefined)
    throw new Error(
      `${group}.${endpoint.identifier} did not produce exactly one OpenAPI operation`,
    );
  return {
    group,
    endpoint: endpoint.identifier,
    middleware: [...endpoint.middlewares].map((middleware) => middleware.key).sort(),
    operation: JSON.parse(JSON.stringify(operation)),
    schemas: JSON.parse(JSON.stringify(spec.components.schemas)),
  };
};

const rejected = new Set([401, 403]);

const taggedBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ _tag: Schema.String })),
);
const errorTag = (body: string) =>
  Option.match(taggedBody(body), { onNone: () => "", onSome: (parsed) => ` ${parsed._tag}` });

const servedFromTheDashboardBuild = new Set(["/favicon.png"]);

const outcomeOf = (
  sent: { readonly value: Response; readonly waitedMillis: number },
  path: string,
) =>
  Effect.gen(function* () {
    const { status } = sent.value;
    const waited =
      sent.waitedMillis === 0 ? "" : ` after waiting ${sent.waitedMillis} ms on the clock`;
    if (servedFromTheDashboardBuild.has(path) && !rejected.has(status)) return `admitted${waited}`;
    if (status < 400) return `admitted ${status}${waited}`;
    const tag = errorTag(yield* Effect.promise(() => sent.value.text()));
    return `${rejected.has(status) ? "rejected" : "admitted"} ${status}${tag}${waited}`;
  });

export const describeServedHost = <E>(options: {
  readonly recorder: RouteRecorder;
  readonly handler: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E,
    HttpServerRequest.HttpServerRequest | Scope.Scope
  >;
  readonly hosts: ReadonlyArray<HostCandidate>;
  readonly setup: (request: ProbeRequest) => Effect.Effect<ProbeSetup>;
  readonly longPolls: ReadonlyArray<number>;
}) =>
  Effect.gen(function* () {
    yield* options.recorder.stopRecording;
    const recorded = options.recorder.routes();
    const longPolls = new Set(options.longPolls);
    const request = (
      host: string,
      method: string,
      path: string,
      headers: Readonly<Record<string, string>> = {},
      body?: string,
    ) =>
      options.handler.pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request(`http://${host}${path}`, {
              method,
              headers: { ...headers, host },
              ...(body === undefined ? {} : { body }),
            }),
          ),
        ),
        Effect.catchCause((cause) =>
          HttpServerError.causeResponse(cause).pipe(Effect.map(([response]) => response)),
        ),
        Effect.map((response) => HttpServerResponse.toWeb(response)),
        Effect.scoped,
        (work) => runOnProbeClock(work, `${method} ${path} on ${host}`, longPolls),
      );
    const labels = new Map<number, string>();
    const dispatchers = new Set<number>();
    for (const candidate of options.hosts) {
      const { routers } = yield* options.recorder.routersVisitedBy(
        request(candidate.host, "GET", "/surface-probe"),
      );
      const leaf = routers.at(-1);
      if (leaf === undefined) throw new Error(`No router served the host ${candidate.label}`);
      for (const router of routers.slice(0, -1)) dispatchers.add(router);
      labels.set(leaf, candidate.label);
    }
    const setup = yield* options.setup((sent) =>
      request(sent.host, sent.method, sent.path, sent.headers, sent.body).pipe(
        Effect.map((response) => response.value),
      ),
    );
    const hostOf = new Map(options.hosts.map((candidate) => [candidate.label, candidate.host]));
    const callersOf = (label: string): ReadonlyArray<Caller> => [
      { label: "anonymous", headers: {} },
      ...(setup.callers[label] ?? []),
    ];
    const served: Array<ServedRoute> = [];
    const unreached: Array<RecordedRoute> = [];
    for (const route of recorded) {
      if (dispatchers.has(route.router)) continue;
      const label = labels.get(route.router);
      const host = label === undefined ? undefined : hostOf.get(label);
      if (label === undefined || host === undefined) {
        unreached.push(route);
        continue;
      }
      const method = route.method === "*" ? "GET" : route.method;
      const path = probePath(route.path, setup.parameters);
      const access: Array<CallerOutcome> = [];
      for (const caller of callersOf(label))
        if (caller.label === "anonymous" || readOnlyMethods.has(route.method))
          access.push({
            caller: caller.label,
            outcome: yield* outcomeOf(yield* request(host, method, path, caller.headers), path),
          });
      served.push({
        host: label,
        method: route.method,
        path: route.path,
        routerMiddleware: route.routerMiddleware,
        access,
        typed: route.typed === undefined ? undefined : describeTyped(route.typed),
      });
    }
    if (unreached.length > 0)
      throw new Error(
        `Routes registered on a router no host reaches: ${unreached
          .map((route) => `${route.method} ${route.path}`)
          .join(", ")}`,
      );
    const result: ServedHost = {
      hosts: options.hosts.map((candidate) => ({
        label: candidate.label,
        callers: callersOf(candidate.label).map((caller) => caller.label),
      })),
      dispatchRoutes: recorded.filter((route) => dispatchers.has(route.router)).length,
      registered: recorded.length,
      routes: served,
    };
    return result;
  });
