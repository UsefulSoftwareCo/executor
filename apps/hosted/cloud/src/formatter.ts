import { formatSources } from "@executor-js/app-management/source-format";
import { SourceTextFile as SourceFile } from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { withRemoteSpan } from "@executor-js/telemetry";
import { Effect, Schema } from "effect";
import { Formatter } from "./infrastructure/formatter-worker.ts";
import {
  cloudObservability,
  cloudTelemetry,
  telemetryBindings,
} from "./infrastructure/telemetry.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";
import { identityBindings } from "./infrastructure/release.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";
import { workerIdentity } from "./implementation/worker-identity.ts";

export default Formatter.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    return {
      ...(yield* workerCode("Formatter", import.meta.url, workerBuild("formatter"))),
      ...(yield* cloudObservability),
      workersDev: false,
      compatibility: { date: "2026-09-08", flags: ["nodejs_compat", "no_brotli_content_encoding"] },
      env: {
        ...(yield* telemetryBindings("Formatter")),
        ...(yield* identityBindings("Formatter")),
      },
    };
  }),
  Effect.gen(function* () {
    const identity = yield* workerIdentity;
    return Formatter.of({
      build: () => Effect.succeed(identity),
      format: (files, headers) =>
        Schema.decodeUnknownEffect(Schema.Array(SourceFile))(files).pipe(
          Effect.flatMap(formatSources),
          Effect.orDie,
          withRemoteSpan(new Request("https://formatter.internal", { headers }), "source.format"),
        ),
      markdown: (texts, headers) =>
        Schema.decodeUnknownEffect(Schema.Array(Schema.String))(texts).pipe(
          Effect.flatMap(markdownRefusals),
          Effect.orDie,
          withRemoteSpan(new Request("https://formatter.internal", { headers }), "markdown.parse"),
        ),
    });
  }).pipe(Effect.provide(cloudTelemetry)),
);
