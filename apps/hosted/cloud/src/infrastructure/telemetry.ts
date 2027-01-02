import { TelemetryConfig, telemetryConfig } from "@executor-js/telemetry";
import { IsolateTelemetryConfig, isolateTelemetry } from "@executor-js/telemetry/isolate";
import { CurrentRuntimeContext } from "alchemy/RuntimeContext";
import { AlchemyContext } from "alchemy/AlchemyContext";
import * as Axiom from "alchemy/Axiom";
import * as Output from "alchemy/Output";
import { adopt } from "alchemy/AdoptPolicy";
import { retain } from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import * as Telemetry from "alchemy/Telemetry";
import { Config, Effect, Layer, Option, Redacted, Schema } from "effect";
import { productionStage, testStage } from "./stage.ts";
import { InvocationTelemetry } from "./invocation-telemetry.ts";
import { sqlTracing } from "../implementation/sql-tracing.ts";
import { workerRelease } from "./release.ts";

const binding = "EXECUTOR_TELEMETRY";

export const telemetryDatasets = Effect.gen(function* () {
  const shared = Option.isSome(yield* testStage.pipe(Effect.orDie));
  const owner = shared ? "test" : yield* Stage;
  return {
    shared,
    names: {
      traces: `executor-next-${owner}-traces`,
      logs: `executor-next-${owner}-logs`,
      metrics: `executor-next-${owner}-metrics`,
      security: `executor-next-${owner}-security`,
    },
  };
});

export const telemetryExport = Effect.gen(function* () {
  if (Option.isNone(yield* testStage)) return true;
  const telemetry = yield* Config.Literals(["export", "off"], "TEST_STAGE_TELEMETRY").pipe(
    Config.withDefault("off"),
  );
  return telemetry === "export";
}).pipe(Effect.orDie);

const detailRetentionDays = 180;
const securityRetentionDays = 400;

const unsizedLoss = 100;
const tolerableLoss = 500;

export const telemetryResources = Effect.gen(function* () {
  const stage = yield* Stage;
  const { shared, names } = yield* telemetryDatasets;
  const dataset = (
    id: string,
    name: string,
    kind: "otel:traces:v1" | "otel:logs:v1" | "otel:metrics:v1",
    retention: Pick<Axiom.DatasetProps, "retentionDays" | "useRetentionPeriod"> = {},
  ) => Axiom.Dataset(id, { name, kind, ...retention }).pipe(adopt(shared), retain());
  const detail =
    stage === productionStage
      ? { retentionDays: detailRetentionDays, useRetentionPeriod: true }
      : {};
  const traces = yield* dataset("TelemetryTraces", names.traces, "otel:traces:v1", detail);
  const logs = yield* dataset("TelemetryLogs", names.logs, "otel:logs:v1", detail);
  yield* dataset("TelemetryMetrics", names.metrics, "otel:metrics:v1");
  const monitors: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly query: string;
    readonly threshold?: number;
  }> = [
    {
      id: "AppTelemetryRejected",
      title: "app telemetry rejected",
      query: `['${names.traces}'] | where ['resource.deployment.environment.name'] == '${stage}' | where ['attributes.url.path'] startswith '/_executor/api/telemetry/' | where ['attributes.http.response.status_code'] >= 400 | summarize count()`,
    },
    {
      id: "AppBrowserFailures",
      title: "app browser failures",
      query: `['${names.traces}'] | where ['resource.deployment.environment.name'] == '${stage}' | where name == 'ui.app.failure' | summarize count()`,
    },
    {
      id: "AppTraceContextMissing",
      title: "app trace context missing",
      query: `['${names.traces}'] | where ['resource.deployment.environment.name'] == '${stage}' | where name == 'ui.app.result.receive' and ['attributes.custom']['executor.trace.context_valid'] == false | summarize count()`,
    },
    {
      id: "RunnerFallback",
      title: "database call runner fallback",
      query: `['${names.traces}'] | where ['resource.deployment.environment.name'] == '${stage}' | where isnotempty(tostring(['attributes.custom']['executor.runner.fallback'])) | summarize count()`,
    },
    {
      id: "SupervisorRefusals",
      title: "data supervisor refusals",
      query: `['${names.traces}'] | where ['resource.deployment.environment.name'] == '${stage}' | where isnotempty(tostring(['attributes.custom']['executor.runner.refused'])) or isnotempty(tostring(['attributes.custom']['executor.supervisor.refused'])) | summarize count()`,
    },
    {
      id: "TelemetryExportFailures",
      title: "telemetry export failures",
      query: `['${names.logs}'] | where ['resource.deployment.environment.name'] == '${stage}' | where body == 'Telemetry export failed' | extend records = toint(['attributes.executor.telemetry.rejected_records']) | summarize sum(iff(records > 0, records, ${unsizedLoss}))`,
      threshold: tolerableLoss,
    },
  ];
  for (const monitor of monitors) {
    yield* Axiom.Monitor(monitor.id, {
      name: `Executor ${stage}: ${monitor.title}`,
      type: "Threshold",
      aplQuery: monitor.query,
      operator: "Above",
      threshold: monitor.threshold ?? 0,
      intervalMinutes: 5,
      rangeMinutes: 5,
      alertOnNoData: false,
      resolvable: true,
      notifierIds: [],
    });
  }
  // external: Alchemy replaces an Axiom token when any of its settings change, and Workers still on
  // the previous version would then lose traces and logs. Workers send no metrics, but the metrics
  // dataset and its capability stay for that reason.
  const ingest = yield* Axiom.ApiToken("TelemetryIngest", {
    name: `executor-next-${stage}-ingest`,
    datasetCapabilities: {
      [names.traces]: { ingest: ["create"] },
      [names.logs]: { ingest: ["create"] },
      [names.metrics]: { ingest: ["create"] },
    },
  });
  const security = yield* Axiom.Dataset("SecurityLog", {
    name: names.security,
    kind: "otel:logs:v1",
    retentionDays: securityRetentionDays,
    useRetentionPeriod: true,
  }).pipe(adopt(shared), retain());
  const securityIngest = yield* Axiom.ApiToken("SecurityIngest", {
    name: `executor-next-${stage}-security-ingest`,
    datasetCapabilities: { [names.security]: { ingest: ["create"] } },
  });
  return { names, traces, logs, ingest, security, securityIngest };
});

const platformLogs = {
  enabled: true,
  redactQueryString: true,
  logs: { enabled: true, invocationLogs: true, persist: true },
};

// external: With invocation logs off, Cloudflare still stores a Worker's exceptions and console
// output. A tail Worker's invocation log says "ok" even when the run threw.
export const tailObservability = Effect.gen(function* () {
  if ((yield* AlchemyContext).dev) return {};
  return {
    observability: { ...platformLogs, logs: { ...platformLogs.logs, invocationLogs: false } },
  };
});

export const platformObservability = Effect.gen(function* () {
  if ((yield* AlchemyContext).dev) return {};
  return { observability: platformLogs };
});

const tracedObservability = (headSamplingRate: number) =>
  Effect.gen(function* () {
    if ((yield* AlchemyContext).dev) return {};
    const observability = {
      ...platformLogs,
      traces: { enabled: true, headSamplingRate, persist: true, destinations: [] },
    };
    if (!(yield* telemetryExport)) return { observability };
    return { tailConsumers: [yield* InvocationTelemetry], observability };
  }).pipe(Effect.orDie);

export const cloudObservability = tracedObservability(1);

export const sampledCloudObservability = tracedObservability(0.01);

export const telemetryBindings = (worker: string) =>
  Effect.gen(function* () {
    if ((yield* AlchemyContext).dev) {
      const config = yield* telemetryConfig("executor-cloud");
      const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(TelemetryConfig))(config);
      return { [binding]: Output.asOutput(Redacted.make(encoded)) };
    }
    const version = yield* workerRelease(worker);
    const environment = yield* Stage;
    if (!(yield* telemetryExport)) {
      const config = {
        service: "executor-cloud",
        clock: "cloudflare-io" as const,
        version,
        environment,
      };
      const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(TelemetryConfig))(config);
      return { [binding]: Output.asOutput(Redacted.make(encoded)) };
    }
    const { names, traces, logs, ingest, security, securityIngest } = yield* telemetryResources;
    return {
      [binding]: Output.all(
        traces.otelTracesEndpoint,
        logs.otelLogsEndpoint,
        ingest.token,
        security.otelLogsEndpoint,
        securityIngest.token,
      ).pipe(
        Output.map(([traceUrl, logUrl, token, securityUrl, securityToken]) => {
          const target = (url: string, dataset: string, token: Redacted.Redacted<string>) => ({
            url,
            headers: {
              Authorization: `Bearer ${Redacted.value(token)}`,
              "X-Axiom-Dataset": dataset,
            },
          });
          return Redacted.make(
            JSON.stringify({
              service: "executor-cloud",
              clock: "cloudflare-io",
              version,
              environment,
              traces: target(traceUrl, names.traces, token),
              logs: target(logUrl, names.logs, token),
              audit: target(securityUrl, names.security, securityToken),
            }),
          );
        }),
      ),
    };
  }).pipe(Effect.orDie);

export const cloudTelemetry = Layer.unwrap(
  Effect.gen(function* () {
    if (!globalThis.__ALCHEMY_RUNTIME__) return Layer.empty;
    const context = yield* CurrentRuntimeContext;
    if (context === undefined)
      return yield* Effect.die(new Error("Telemetry requires an Alchemy runtime"));
    const bound = yield* context.get<unknown>(binding);
    const value = Redacted.isRedacted(bound) ? Redacted.value(bound) : bound;
    const config = yield* Schema.decodeUnknownEffect(
      Schema.Union([Schema.fromJsonString(IsolateTelemetryConfig), IsolateTelemetryConfig]),
    )(value).pipe(Effect.catch(() => Effect.die(new Error("Invalid telemetry configuration"))));
    const { waitUntil } = yield* Effect.promise(() => import("cloudflare:workers"));
    const exporters = yield* isolateTelemetry({ ...config, clock: "cloudflare-io" }, waitUntil);
    return Telemetry.layer(Layer.mergeAll(exporters, sqlTracing));
  }),
);
