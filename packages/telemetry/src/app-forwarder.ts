import { Effect } from "effect";
import { AppTelemetryBuffer } from "./app-buffer.ts";
import { recordExportFailure } from "./measurements.ts";
import { makeTelemetryForwarder, type TelemetryBatch, type TelemetrySource } from "./relay.ts";

const recordTruncated = (records: number) =>
  records === 0
    ? Effect.void
    : Effect.logInfo("App telemetry truncated").pipe(
        Effect.annotateLogs({ "executor.telemetry.rejected_records": records }),
      );

export const makeAppTelemetryForwarder = Effect.map(
  makeTelemetryForwarder,
  (perRequest) => (batch: TelemetryBatch, traceId: string, source: TelemetrySource) =>
    Effect.flatMap(AppTelemetryBuffer, (buffer) =>
      buffer === undefined
        ? perRequest(batch, traceId, source)
        : Effect.andThen(
            recordTruncated(batch.dropped),
            Effect.suspend(() =>
              buffer({ batch, traceId, source })
                ? Effect.void
                : recordExportFailure("app", "capacity"),
            ),
          ),
    ),
);
