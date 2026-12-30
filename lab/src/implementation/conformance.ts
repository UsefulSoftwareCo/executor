import { Arbitrary, Effect, Exit, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApi, HttpApiError, type HttpApiEndpoint, type HttpApiGroup } from "effect/http-api";

export interface ConformanceCaller {
  readonly name: string;
  readonly client: HttpClient.HttpClient;
}

export interface UndeclaredResponse {
  readonly endpoint: string;
  readonly sample: number;
  readonly caller: string;
  readonly input: unknown;
  readonly status: number;
  readonly body: string;
}

export interface ConformanceReport {
  readonly seed: number;
  readonly outcomes: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly undeclared: ReadonlyArray<UndeclaredResponse>;
  readonly unsampled: ReadonlyArray<string>;
}

const malformedPayloads: ReadonlyArray<unknown> = [{}, null, [], "text", 42, { unexpected: true }];

const mix = (seed: number, index: number) =>
  Math.imul(seed ^ Math.imul(index + 1, 0x9e3779b9), 0x85ebca6b) >>> 0;

export const decodes = (schema: Schema.Top, body: string) => {
  const parsed = (() => {
    if (body === "") return Exit.succeed(undefined);
    try {
      return Exit.succeed(JSON.parse(body) as unknown);
    } catch {
      return Exit.fail("not json");
    }
  })();
  if (Exit.isFailure(parsed)) return false;
  return Exit.isSuccess(
    Schema.decodeUnknownExit(Schema.toCodecJson(schema as Schema.Codec<unknown, unknown>))(
      parsed.value,
    ),
  );
};

export const tagOf = (body: string, status: number) => {
  const tag = Schema.decodeUnknownOption(
    Schema.fromJsonString(Schema.Struct({ _tag: Schema.String })),
  )(body);
  return `${status} ${tag._tag === "Some" ? tag.value._tag : "declared"}`;
};

const classify = (
  endpoint: {
    readonly successes: ReadonlyMap<number, ReadonlyArray<Schema.Top>>;
    readonly errors: ReadonlyMap<number, ReadonlyArray<Schema.Top>>;
    readonly decodesInput: boolean;
  },
  status: number,
  body: string,
) => {
  for (const schema of endpoint.successes.get(status) ?? [])
    if (decodes(schema, body)) return `${status} success`;
  for (const schema of endpoint.errors.get(status) ?? [])
    if (decodes(schema, body)) return tagOf(body, status);
  if (
    status === 400 &&
    endpoint.decodesInput &&
    (body === "" || decodes(HttpApiError.BadRequest, body))
  )
    return "400 schema rejected the request";
  return undefined;
};

export const conformance = <Id extends string, Groups extends HttpApiGroup.Constraint>(options: {
  readonly api: HttpApi.HttpApi<Id, Groups>;
  readonly callers: ReadonlyArray<ConformanceCaller>;
  readonly seed: number;
  readonly samples: number;
  readonly params?: Readonly<Record<string, string>>;
  readonly endpointParams?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}) =>
  Effect.gen(function* () {
    const endpoints: Array<{
      readonly endpoint: HttpApiEndpoint.Top;
      readonly successes: ReadonlyMap<number, ReadonlyArray<Schema.Top>>;
      readonly errors: ReadonlyMap<number, ReadonlyArray<Schema.Top>>;
      readonly decodesInput: boolean;
    }> = [];
    HttpApi.reflect(options.api, {
      onGroup: () => {},
      onEndpoint: ({ endpoint, successes, errors }) => {
        endpoints.push({
          endpoint,
          successes,
          errors,
          decodesInput:
            endpoint.payload.size > 0 ||
            endpoint.params !== undefined ||
            endpoint.query !== undefined ||
            endpoint.headers !== undefined,
        });
      },
    });
    const outcomes: Record<string, Record<string, number>> = {};
    const undeclared: Array<UndeclaredResponse> = [];
    const unsampled: Array<string> = [];
    for (const [position, entry] of endpoints.entries()) {
      const { endpoint } = entry;
      const name = `${endpoint.method} ${endpoint.path}`;
      const payloadSchemas = [...endpoint.payload.values()].flatMap((payload) =>
        "schemas" in payload ? payload.schemas : [],
      );
      const generated =
        payloadSchemas.length === 0
          ? []
          : yield* Effect.forEach(payloadSchemas, (schema, index) =>
              Arbitrary.sampleEffect(Arbitrary.schema(Schema.toEncoded(schema)), {
                seed: mix(options.seed, position * 31 + index),
                count: options.samples,
              }).pipe(
                Effect.catchTag("SampleError", () =>
                  Effect.sync(() => {
                    unsampled.push(name);
                    return [];
                  }),
                ),
              ),
            ).pipe(Effect.map((all) => all.flat()));
      const payloads =
        payloadSchemas.length === 0 ? [undefined] : [...generated, ...malformedPayloads];
      for (let sample = 0; sample < options.samples; sample++) {
        const pick = mix(options.seed, position * 1009 + sample);
        const caller = options.callers[pick % options.callers.length]!;
        const input = payloads[(pick >>> 8) % payloads.length];
        const path = endpoint.path.replace(
          /:([A-Za-z]+)/gu,
          (segment, param: string) =>
            options.endpointParams?.[name]?.[param] ?? options.params?.[param] ?? segment,
        );
        const base = HttpClientRequest.make(endpoint.method)(path);
        const request = input === undefined ? base : HttpClientRequest.bodyJsonUnsafe(base, input);
        const response = yield* caller.client.execute(request).pipe(Effect.orDie);
        const body = yield* response.text.pipe(Effect.orDie);
        const outcome = classify(entry, response.status, body);
        if (outcome === undefined) {
          undeclared.push({
            endpoint: name,
            sample,
            caller: caller.name,
            input,
            status: response.status,
            body,
          });
          continue;
        }
        const counts = (outcomes[name] ??= {});
        counts[`${caller.name} → ${outcome}`] = (counts[`${caller.name} → ${outcome}`] ?? 0) + 1;
      }
    }
    const report: ConformanceReport = { seed: options.seed, outcomes, undeclared, unsampled };
    return report;
  });
