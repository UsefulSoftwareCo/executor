import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { edgeForwardsFor, forwardsToV2 } from "./contracts/edge-paths.ts";
import { postHogSettings } from "./infrastructure/posthog.ts";
import { sentrySettings } from "./infrastructure/sentry.ts";
import { siteTelemetryBinding } from "./infrastructure/site-telemetry.ts";
import { Marketing } from "./infrastructure/marketing-worker.ts";
import { Edge } from "./infrastructure/edge-worker.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";
import { platformObservability } from "./infrastructure/telemetry.ts";
import { identityBindings } from "./infrastructure/release.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";
import { buildReportPath } from "./contracts/release.ts";
import { extendBuildReport, workerIdentity } from "./implementation/worker-identity.ts";

const SiteTelemetry = Schema.fromJsonString(
  Schema.Struct({
    analyticsProxy: Schema.NullOr(Schema.String),
    errorTunnel: Schema.NullOr(Schema.String),
  }),
);

interface ServiceBinding {
  readonly fetch: (request: Request) => Promise<Response>;
}

export default Edge.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    return {
      ...(yield* workerCode("Edge", import.meta.url, workerBuild("edge"))),
      workersDev: false,
      compatibility: { date: "2026-09-08", flags: ["nodejs_compat", "no_brotli_content_encoding"] },
      env: {
        ...siteTelemetryBinding(
          (yield* postHogSettings).analyticsProxy,
          (yield* sentrySettings).errorTunnel,
        ),
        ...(yield* identityBindings("Edge")),
      },
      ...(yield* platformObservability),
    };
  }),
  Effect.gen(function* () {
    yield* Cloudflare.Workers.bindWorker(Marketing);
    const identity = yield* workerIdentity;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const environment = yield* Cloudflare.WorkerEnvironment;
        const telemetry = yield* Schema.decodeUnknownEffect(SiteTelemetry)(
          (environment as unknown as Record<string, unknown>).EXECUTOR_SITE_TELEMETRY,
        ).pipe(Effect.orDie);
        const forwards = edgeForwardsFor({
          analyticsProxy: Option.fromNullishOr(telemetry.analyticsProxy),
          errorTunnel: Option.fromNullishOr(telemetry.errorTunnel),
        });
        const reportsBuild = new URL(request.originalUrl).pathname === buildReportPath;
        if (!reportsBuild && !forwardsToV2(forwards, new URL(request.originalUrl)))
          return HttpServerResponse.text("Executor v1 serves this path.", {
            status: 404,
            headers: { "cache-control": "no-store" },
          });
        const binding = (environment as unknown as Record<string, ServiceBinding | undefined>)[
          Marketing.LogicalId
        ];
        if (binding === undefined)
          return yield* Effect.die(new Error("The edge has no binding to the marketing Worker"));
        const web = yield* HttpServerRequest.toWeb(request).pipe(Effect.orDie);
        const response = yield* Effect.promise(() => binding.fetch(web));
        if (reportsBuild) return yield* extendBuildReport(response, { Edge: identity });
        return HttpServerResponse.fromWeb(response, { raw: true });
      }),
    };
  }),
);
