import { CloudflareClient, Scope, createTransport } from "@sentry/cloudflare";
import { createStackParser, nodeStackLineParser } from "@sentry/core";
import { CurrentRuntimeContext } from "alchemy/RuntimeContext";
import {
  Cause,
  Context,
  Effect,
  ErrorReporter,
  Option,
  Random,
  Schema,
  SchemaAST,
  Tracer,
} from "effect";
import { CurrentUserId, CurrentOrganization } from "@executor-js/hosted-server";
import { isRequestRejection } from "@executor-js/telemetry/http";
import { recordedError } from "@executor-js/telemetry/recorded-failure";
import { isBodyTooLarge } from "@executor-js/utils/request-body";
import { expectedFailure, sampleOf } from "./expected-failure.ts";

const isClientRejection = (error: unknown) => {
  if (isRequestRejection(error) || isBodyTooLarge(error)) return true;
  if (!(error instanceof Error) || !Schema.isSchema(error.constructor)) return false;
  const status = SchemaAST.resolveAt<unknown>("httpApiStatus")(error.constructor.ast);
  return typeof status === "number" && status >= 400 && status < 500;
};

const [stackPriority, parseStackLine] = nodeStackLineParser();
const workerStackParser = createStackParser([
  stackPriority,
  (line) => {
    const frame = parseStackLine(line);
    if (!frame) return frame;
    return {
      ...frame,
      ...(frame.filename === undefined
        ? {}
        : { abs_path: frame.filename.startsWith("/") ? frame.filename : `/${frame.filename}` }),
      in_app: frame.filename !== undefined,
    };
  },
]);

const Settings = Schema.Struct({
  dsn: Schema.String,
  environment: Schema.String,
  release: Schema.String,
});
export class SentryTransportFailed extends Schema.TaggedError<SentryTransportFailed>()(
  "SentryTransportFailed",
  {},
) {}
interface Reporter {
  readonly capture: (cause: Cause.Cause<unknown>) => Effect.Effect<void>;
}
const Reporter = Context.Reference<Reporter>("cloud/SentryReporter", {
  defaultValue: () => ({ capture: () => Effect.void }),
});

export const reportCloudFailure = (cause: Cause.Cause<unknown>) =>
  Effect.flatMap(Reporter, (reporter) => reporter.capture(cause));

export const withCloudSentry = <A, E, R>(
  handler: Effect.Effect<A, E, R>,
  settings: Effect.Effect<unknown>,
) =>
  Effect.gen(function* () {
    const value = yield* settings;
    if (value === undefined || value === null) return yield* handler;
    const config = yield* Schema.decodeUnknownEffect(Settings)(value).pipe(Effect.orDie);
    const client = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const client = new CloudflareClient({
          ...config,
          integrations: [],
          tracesSampleRate: 0,
          sendDefaultPii: false,
          stackParser: workerStackParser,
          transport: (options) =>
            createTransport(options, async (request) => {
              const response = await fetch(options.url, {
                method: "POST",
                body:
                  typeof request.body === "string" ? request.body : new Uint8Array(request.body),
                ...(options.headers === undefined ? {} : { headers: options.headers }),
              });
              await response.arrayBuffer();
              return {
                statusCode: response.status,
                headers: {
                  "x-sentry-rate-limits": response.headers.get("x-sentry-rate-limits"),
                  "retry-after": response.headers.get("retry-after"),
                },
              };
            }),
        });
        client.init();
        return client;
      }),
      (client) =>
        Effect.tryPromise({
          try: () => client.flush(2000),
          catch: () => new SentryTransportFailed(),
        }).pipe(
          Effect.flatMap((flushed) =>
            flushed ? Effect.void : Effect.logWarning("Sentry error export timed out"),
          ),
          Effect.catch(() => Effect.logWarning("Sentry error export failed")),
          Effect.ensuring(Effect.sync(() => client.dispose())),
        ),
    );
    const seen = new Set<unknown>();
    const captureIn = (cause: Cause.Cause<unknown>, context: Context.Context<never>) => {
      const reasons = cause.reasons.filter(
        (reason) =>
          reason._tag !== "Interrupt" &&
          !isClientRejection(reason._tag === "Fail" ? reason.error : reason.defect),
      );
      if (reasons.length === 0) return;
      const exception = Cause.squash(Cause.fromReasons(reasons));
      if (ErrorReporter.isIgnored(exception) || seen.has(exception)) return;
      seen.add(exception);
      const span = Context.getOption(context, Tracer.ParentSpan);
      const expected = expectedFailure(exception);
      if (expected && Context.get(context, Random.Random).nextDoubleUnsafe() * sampleOf >= 1)
        return;
      const scope = new Scope();
      scope.setClient(client);
      scope.setTag("product_version", "v2");
      scope.setTag(
        "executor_test",
        config.environment.startsWith("test-") || config.environment === "verification",
      );
      const actor = Context.get(context, CurrentUserId);
      if (actor !== undefined) scope.setUser({ id: actor });
      const organization = Context.getOption(context, CurrentOrganization);
      if (Option.isSome(organization))
        scope.setTag("organization_id", organization.value.organization);
      if (expected) scope.setTag("sampled", `1 in ${sampleOf}`);
      if (Option.isSome(span)) {
        scope.setContext("trace", { trace_id: span.value.traceId, span_id: span.value.spanId });
        if (span.value._tag === "Span") {
          for (const key of [
            "executor.app.id",
            "executor.deployment.id",
            "executor.run.id",
            "executor.operation.id",
            "executor.attempt.id",
          ]) {
            const value = span.value.attributes.get(key);
            if (typeof value === "string") scope.setTag(key, value);
          }
        }
      }
      client.captureException(recordedError(exception), undefined, scope);
    };
    const capture = (cause: Cause.Cause<unknown>) =>
      Effect.withFiber((fiber) => Effect.sync(() => captureIn(cause, fiber.context)));
    const nativeReporter = ErrorReporter.make(({ cause, fiber }) =>
      captureIn(cause, fiber.context),
    );
    return yield* handler.pipe(
      Effect.tapCause(capture),
      Effect.provideService(Reporter, { capture }),
      Effect.provide(ErrorReporter.layer([nativeReporter], { mergeWithExisting: true })),
    );
  });

export const cloudSentry = Effect.gen(function* () {
  const context = yield* CurrentRuntimeContext;
  const settings = context ? context.get<unknown>("EXECUTOR_SENTRY") : Effect.succeed(undefined);
  return <A, E, R>(handler: Effect.Effect<A, E, R>) => withCloudSentry(handler, settings);
});
