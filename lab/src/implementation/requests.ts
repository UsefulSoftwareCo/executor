import { Arbitrary, Context, Effect, Exit, Predicate, Schema, type SchemaAST } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApi, type HttpApiEndpoint, type HttpApiGroup } from "effect/http-api";
import { decodes, tagOf } from "./conformance.ts";

export type ParamValue = { readonly generated: string } | { readonly existing: number };
export type QueryValue = string | ReadonlyArray<string> | { readonly existing: number };
export type Existing = Readonly<Record<string, ReadonlyArray<string>>>;

export interface GeneratedRequest {
  readonly endpoint: string;
  readonly change: string;
  readonly params: Readonly<Record<string, ParamValue>>;
  readonly query: Readonly<Record<string, QueryValue>>;
  readonly body?: unknown;
}

export interface EndpointShape {
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly endpoint: HttpApiEndpoint.Top;
  readonly successes: ReadonlyMap<number, ReadonlyArray<Schema.Top>>;
  readonly errors: ReadonlyMap<number, ReadonlyArray<Schema.Top>>;
  readonly payload: Schema.Top | undefined;
  readonly payloadEncoding: string | undefined;
  readonly parseOptions: {
    readonly params: SchemaAST.ParseOptions | undefined;
    readonly query: SchemaAST.ParseOptions | undefined;
    readonly payload: SchemaAST.ParseOptions | undefined;
  };
  readonly streams: boolean;
}

export interface Answer {
  readonly status: number;
  readonly outcome: string | undefined;
  readonly body: string;
  readonly accepted: boolean;
}

export const malformedBodies: ReadonlyArray<unknown> = [
  {},
  null,
  [],
  "text",
  42,
  { unexpected: true },
];

export const endpointShapes = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>,
) => {
  const shapes: Array<EndpointShape> = [];
  HttpApi.reflect(api, {
    onGroup: () => {},
    onEndpoint: ({ group, endpoint, successes, errors, mergedAnnotations }) => {
      const [payload] = [...endpoint.payload.values()];
      const encoding = payload?.encoding._tag;
      shapes.push({
        name: `${group.identifier}.${endpoint.identifier}`,
        method: endpoint.method,
        path: endpoint.path,
        endpoint,
        successes,
        errors,
        payload:
          payload !== undefined && "schemas" in payload ? Schema.Union(payload.schemas) : undefined,
        payloadEncoding: encoding,
        parseOptions: {
          params:
            Context.getOrUndefined(mergedAnnotations, HttpApi.ParamsParseOptions) ??
            Context.getOrUndefined(mergedAnnotations, HttpApi.ParseOptions),
          query:
            Context.getOrUndefined(mergedAnnotations, HttpApi.QueryParseOptions) ??
            Context.getOrUndefined(mergedAnnotations, HttpApi.ParseOptions),
          payload:
            Context.getOrUndefined(mergedAnnotations, HttpApi.PayloadParseOptions) ??
            Context.getOrUndefined(mergedAnnotations, HttpApi.ParseOptions),
        },
        streams: successes.size === 0,
      });
    },
  });
  return shapes;
};

const index = (size: number) =>
  Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: Math.max(0, size - 1) })),
  );

export const pick = <A>(items: readonly [A, ...Array<A>]) =>
  index(items.length).pipe(Arbitrary.map((position) => items[position] ?? items[0]));

const spread = (value: number) => {
  let mixed = Math.imul(value ^ (value >>> 16), 0x85ebca6b);
  mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35);
  return (mixed ^ (mixed >>> 16)) >>> 0;
};

const uniformIndex = (size: number) =>
  index(2 ** 31).pipe(Arbitrary.map((drawn) => spread(drawn) % Math.max(1, size)));

export const oneOf = <A>(
  first: Arbitrary.Arbitrary<A>,
  rest: ReadonlyArray<Arbitrary.Arbitrary<A>>,
) =>
  uniformIndex(rest.length + 1).pipe(Arbitrary.flatMap((position) => rest[position - 1] ?? first));

const derive = (schema: Schema.Top | undefined, seed: number) => {
  if (schema === undefined) return { arbitrary: Arbitrary.Constant(undefined), sampled: true };
  const derived = Effect.runSync(
    Effect.try({
      try: () => Arbitrary.schema(Schema.toEncoded(schema)),
      catch: () => "not derivable" as const,
    }).pipe(Effect.option),
  );
  if (derived._tag === "None") return { arbitrary: undefined, sampled: false };
  const probe = Effect.runSync(
    Arbitrary.checkEffect(derived.value, () => true, { seed, runs: 30 }).pipe(
      Effect.map((result) => result._tag === "Passed"),
    ),
  );
  return { arbitrary: probe ? derived.value : undefined, sampled: probe };
};

const pathParams = (path: string) =>
  [...path.matchAll(/:([A-Za-z]+)/gu)].map((match) => match[1] ?? "");

const swapType = (value: unknown): unknown =>
  Predicate.isString(value) ? 7 : Predicate.isNumber(value) ? "seven" : value === null ? 7 : null;

const changeBody = (body: unknown, change: string, which: number): unknown => {
  if (change === "malformed body") return malformedBodies[which % malformedBodies.length];
  if (!Predicate.isObject(body) || Array.isArray(body)) return body;
  const keys = Object.keys(body).sort();
  const key = keys[which % Math.max(1, keys.length)];
  if (key === undefined) return body;
  const record: Record<string, unknown> = { ...body };
  if (change === "drop field") {
    delete record[key];
    return record;
  }
  if (change === "swap field type") return { ...record, [key]: swapType(record[key]) };
  return body;
};

const stringQuery = (value: unknown): Readonly<Record<string, string | ReadonlyArray<string>>> => {
  if (!Predicate.isObject(value)) return {};
  const out: Record<string, string | ReadonlyArray<string>> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    out[key] = Array.isArray(entry)
      ? entry.map((item) => (Predicate.isString(item) ? item : JSON.stringify(item)))
      : Predicate.isString(entry)
        ? entry
        : JSON.stringify(entry);
  }
  return out;
};

export const requestArbitrary = (
  shape: EndpointShape,
  options: {
    readonly seed: number;
    readonly known: Readonly<Record<string, number>>;
  },
) => {
  const names = pathParams(shape.path);
  const params = derive(shape.endpoint.params, options.seed);
  const query = derive(shape.endpoint.query, options.seed + 1);
  const jsonBody = shape.payloadEncoding === "Json" ? shape.payload : undefined;
  const body = derive(jsonBody, options.seed + 2);
  const unsampled = [
    ...(params.sampled ? [] : ["params"]),
    ...(query.sampled ? [] : ["query"]),
    ...(body.sampled ? [] : ["payload"]),
    ...(shape.payload !== undefined && jsonBody === undefined
      ? [`${shape.payloadEncoding ?? "unknown"} payload`]
      : []),
  ];
  const bodyless = jsonBody !== undefined && body.arbitrary === undefined;
  const changes: [string, ...Array<string>] = bodyless ? ["malformed body"] : ["as generated"];
  if (jsonBody !== undefined && !bodyless)
    changes.push("malformed body", "drop field", "swap field type");
  if (names.length > 0) changes.push("unknown id", "bad param");
  const paramArbitrary = Arbitrary.all(
    Object.fromEntries(
      names.map((name) => {
        const known = options.known[name] ?? 0;
        const generated =
          params.arbitrary === undefined
            ? Arbitrary.Constant<ParamValue>({ generated: "x" })
            : params.arbitrary.pipe(
                Arbitrary.map((value): ParamValue => {
                  const raw: unknown = Predicate.isObject(value)
                    ? Reflect.get(value, name)
                    : undefined;
                  return { generated: Predicate.isString(raw) ? raw : "x" };
                }),
              );
        return [
          name,
          known === 0
            ? generated
            : index(known + 1).pipe(
                Arbitrary.flatMap((position) =>
                  position < known
                    ? Arbitrary.Constant<ParamValue>({ existing: position })
                    : generated,
                ),
              ),
        ] as const;
      }),
    ),
  );
  const arbitrary = Arbitrary.all({
    change: pick(changes),
    which: index(16),
    params: paramArbitrary,
    query: query.arbitrary ?? Arbitrary.Constant(undefined),
    body: body.arbitrary ?? Arbitrary.Constant(undefined),
  }).pipe(
    Arbitrary.map(
      ({
        change,
        which,
        params: generatedParams,
        query: generatedQuery,
        body: generatedBody,
      }): GeneratedRequest => {
        const paramValues: Record<string, ParamValue> = { ...generatedParams };
        const target = names[which % Math.max(1, names.length)];
        if (target !== undefined && change === "bad param")
          paramValues[target] = { generated: "~" };
        if (target !== undefined && change === "unknown id") {
          const value = paramValues[target];
          if (value !== undefined && "existing" in value) paramValues[target] = { generated: "x" };
        }
        const sentBody =
          jsonBody === undefined ? undefined : changeBody(generatedBody, change, which);
        const queryValues: Record<string, QueryValue> = { ...stringQuery(generatedQuery) };
        if ((which & 1) === 1)
          for (const key of Object.keys(queryValues))
            if ((options.known[key] ?? 0) > 0) queryValues[key] = { existing: 0 };
        return {
          endpoint: shape.name,
          change,
          params: paramValues,
          query: queryValues,
          ...(jsonBody === undefined ? {} : { body: sentBody }),
        };
      },
    ),
  );
  return { arbitrary, unsampled };
};

const wellFormed = (value: string) => value.replace(/\p{Cs}/gu, "\uFFFD");

const resolveQuery = (request: GeneratedRequest, existing: Existing) => {
  const out: Record<string, string | ReadonlyArray<string>> = {};
  for (const [name, value] of Object.entries(request.query))
    out[name] =
      Predicate.isString(value) || Array.isArray(value)
        ? value
        : "existing" in value
          ? (existing[name]?.[value.existing] ?? "x")
          : "x";
  return out;
};

const resolveParams = (request: GeneratedRequest, existing: Existing) =>
  Object.fromEntries(
    Object.entries(request.params).map(([name, value]) => [
      name,
      "existing" in value ? (existing[name]?.[value.existing] ?? "x") : wellFormed(value.generated),
    ]),
  );

export const acceptedBySchema = (
  shape: EndpointShape,
  request: GeneratedRequest,
  existing: Existing,
) => {
  const params = resolveParams(request, existing);
  const checks = [
    shape.endpoint.params === undefined
      ? true
      : Exit.isSuccess(
          Schema.decodeUnknownExit(
            shape.endpoint.params as Schema.Codec<unknown, unknown>,
            shape.parseOptions.params,
          )(params),
        ),
    shape.endpoint.query === undefined
      ? true
      : Exit.isSuccess(
          Schema.decodeUnknownExit(
            Schema.toCodecArrayFromSingle(shape.endpoint.query as Schema.Codec<unknown, unknown>),
            shape.parseOptions.query,
          )(resolveQuery(request, existing)),
        ),
    shape.payload === undefined || shape.payloadEncoding !== "Json"
      ? true
      : Exit.isSuccess(
          Schema.decodeUnknownExit(
            shape.payload as Schema.Codec<unknown, unknown>,
            shape.parseOptions.payload,
          )(request.body === undefined ? null : JSON.parse(JSON.stringify(request.body))),
        ),
  ];
  return checks.every(Boolean);
};

const empty = (schema: Schema.Top) => schema.ast._tag === "Void" || schema.ast._tag === "Undefined";

export const classifyAnswer = (shape: EndpointShape, status: number, body: string) => {
  for (const schema of shape.successes.get(status) ?? [])
    if ((body === "" && empty(schema)) || decodes(schema, body)) return `${status} success`;
  for (const schema of shape.errors.get(status) ?? [])
    if (decodes(schema, body)) return tagOf(body, status);
  return undefined;
};

const isStream = (contentType: string | undefined) =>
  contentType !== undefined &&
  (contentType.includes("text/event-stream") || contentType.includes("ndjson"));

export const sendRequest = (
  client: HttpClient.HttpClient,
  shape: EndpointShape,
  request: GeneratedRequest,
  existing: Existing,
) =>
  Effect.gen(function* () {
    const params = resolveParams(request, existing);
    if (Object.values(params).some((value) => value === "." || value === ".."))
      return {
        status: 0,
        outcome: "not sendable: a dot segment as a path parameter",
        body: "",
        accepted: acceptedBySchema(shape, request, existing),
      } satisfies Answer;
    const path = shape.path.replace(/:([A-Za-z]+)/gu, (_segment, name: string) =>
      encodeURIComponent(params[name] ?? "x"),
    );
    const base = HttpClientRequest.make(shape.method as "GET")(path).pipe(
      HttpClientRequest.setUrlParams(resolveQuery(request, existing)),
    );
    const sent = "body" in request ? HttpClientRequest.bodyJsonUnsafe(base, request.body) : base;
    const response = yield* client.execute(sent).pipe(Effect.orDie);
    const streaming = isStream(response.headers["content-type"]);
    const body = streaming ? "" : yield* response.text.pipe(Effect.orDie);
    const outcome = streaming
      ? response.status === 200 && shape.streams
        ? "200 stream"
        : undefined
      : classifyAnswer(shape, response.status, body);
    const answer: Answer = {
      status: response.status,
      outcome,
      body,
      accepted: acceptedBySchema(shape, request, existing),
    };
    return answer;
  }).pipe(Effect.scoped);
