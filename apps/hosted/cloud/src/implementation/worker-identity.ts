import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import {
  BuildReport,
  identityFrom,
  WorkerIdentity,
  type WorkerReport,
} from "../contracts/release.ts";

export const workerIdentity = Effect.flatMap(Cloudflare.WorkerEnvironment, identityFrom);

export const releaseOf = (report: WorkerReport) =>
  Schema.is(WorkerIdentity)(report) ? report.release : "development";

const reportTimeout = "5 seconds";

export const gatherBuildReport = (
  reporters: Readonly<Record<string, Effect.Effect<WorkerReport, unknown>>>,
) =>
  Effect.forEach(
    Object.entries(reporters),
    ([worker, report]) =>
      report.pipe(
        Effect.timeoutOrElse({
          duration: reportTimeout,
          orElse: () =>
            Effect.succeed<WorkerReport>({ unavailable: `No answer within ${reportTimeout}` }),
        }),
        Effect.catchCause(() =>
          Effect.succeed<WorkerReport>({ unavailable: "The build call failed" }),
        ),
        Effect.map((value) => [worker, value] as const),
      ),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((entries): BuildReport => ({ workers: Object.fromEntries(entries) })));

export const buildReportResponse = (report: BuildReport) =>
  HttpServerResponse.json(report, { headers: { "cache-control": "no-store" } }).pipe(Effect.orDie);

export const extendBuildReport = (
  downstream: Response,
  own: Readonly<Record<string, WorkerReport>>,
) =>
  Effect.tryPromise(() => downstream.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(BuildReport)),
    Effect.map((report): BuildReport => ({ ...report, workers: { ...report.workers, ...own } })),
    Effect.orElseSucceed((): BuildReport => ({
      workers: { ...own, downstream: { unavailable: `HTTP ${downstream.status}` } },
    })),
    Effect.flatMap(buildReportResponse),
  );
