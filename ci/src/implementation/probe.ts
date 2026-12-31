import { Clock, Config, Effect, Option, Ref, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import {
  BuildReport,
  buildReportPath,
  objectsParameter,
  WorkerIdentity,
  type WorkerReport,
} from "@executor-js/hosted-cloud/release";
import { productionStage, productZone, testStagePrefix } from "@executor-js/hosted-cloud/stage";
import { ProbeTimedOut, type ObjectsResult, type ProbeResult } from "../contracts/deploy.ts";
import type { Deployment } from "./worker-plan.ts";

export const probeOrigins = (stage: string) =>
  Effect.gen(function* () {
    if (stage.startsWith(testStagePrefix)) {
      const domain = yield* Config.String("TEST_STAGE_DOMAIN").pipe(
        Config.withDefault("executor.engineering"),
      );
      const slug = stage.slice(testStagePrefix.length);
      return [`https://${slug}.${domain}`, `https://edge.${slug}.${domain}`];
    }
    if (stage === productionStage)
      return [
        new URL(yield* Config.NonEmptyString("BETTER_AUTH_URL")).origin,
        `https://${productZone}`,
      ];
    return [new URL(yield* Config.NonEmptyString("BETTER_AUTH_URL")).origin];
  }).pipe(Effect.orDie);

const readReport = (origin: string, query = "") =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.get(`${origin}${buildReportPath}${query}`).pipe(
        HttpClientRequest.setHeaders({
          "cache-control": "no-cache",
          "user-agent": "executor-ci-probe",
        }),
      ),
    );
    if (response.status !== 200) return Option.none<BuildReport>();
    return Option.some(
      yield* response.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(BuildReport))),
    );
  }).pipe(
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(() => Option.none<BuildReport>()),
  );

const observe = (origins: ReadonlyArray<string>) =>
  Effect.forEach(origins, (origin) => readReport(origin), { concurrency: "unbounded" }).pipe(
    Effect.map((reports) => {
      const merged: Record<string, BuildReport["workers"][string]> = {};
      for (const report of reports)
        if (Option.isSome(report)) Object.assign(merged, report.value.workers);
      return { merged, answered: reports.filter(Option.isSome).length };
    }),
  );

const isIdentity = Schema.is(WorkerIdentity);

const runs = (reported: WorkerReport | undefined, expected: Deployment | undefined) =>
  isIdentity(reported) &&
  reported.release === expected?.release &&
  reported.start === expected.start;

export const probe = (
  stage: string,
  expected: Readonly<Record<string, Deployment>>,
  options: { readonly timeoutSeconds: number; readonly since: number },
) =>
  Effect.gen(function* () {
    const origins = yield* probeOrigins(stage);
    let attempts = 0;
    let last = "no answer yet";
    const deadline = options.since + options.timeoutSeconds * 1000;
    while ((yield* Clock.currentTimeMillis) < deadline) {
      attempts += 1;
      const { merged, answered } = yield* observe(origins);
      const reported = Object.keys(expected).filter((worker) => merged[worker] !== undefined);
      const waiting = reported.filter((worker) => !runs(merged[worker], expected[worker]));
      if (answered === origins.length && reported.length > 0 && waiting.length === 0) {
        const servingAt = yield* Clock.currentTimeMillis;
        const observed: Record<string, WorkerIdentity> = {};
        for (const worker of reported) {
          const seen = merged[worker];
          if (isIdentity(seen)) observed[worker] = seen;
        }
        return {
          servingAt,
          result: {
            origins,
            servingAfterSeconds: Math.round(servingAt - options.since) / 1000,
            attempts,
            observed,
            unobservable: Object.keys(expected).filter((worker) => merged[worker] === undefined),
          } satisfies ProbeResult,
        };
      }
      last = `${answered}/${origins.length} origins answered; waiting on ${waiting.join(", ") || "any report"}`;
      yield* Effect.sleep("500 millis");
    }
    return yield* new ProbeTimedOut({
      message: `${stage} did not serve the expected releases within ${options.timeoutSeconds}s`,
      last,
    });
  });

type Adopted = ObjectsResult["adopted"];

export const objectsWatch = (
  stage: string,
  expected: Readonly<Record<string, Deployment>>,
  since: number,
) =>
  Effect.gen(function* () {
    const [origin = ""] = yield* probeOrigins(stage);
    const adopted = yield* Ref.make<Adopted>({});
    const waiting = Effect.map(Ref.get(adopted), (seen) =>
      Object.keys(expected).filter((name) => seen[name] === undefined),
    );
    const poll = Effect.gen(function* () {
      const report = yield* readReport(origin, `?${objectsParameter}=1`);
      const now = yield* Clock.currentTimeMillis;
      const objects = Option.isSome(report) ? (report.value.objects ?? {}) : {};
      yield* Ref.update(adopted, (seen) => {
        const next = { ...seen };
        for (const [name, deployment] of Object.entries(expected)) {
          const reported = objects[name];
          if (next[name] === undefined && isIdentity(reported) && runs(reported, deployment))
            next[name] = { ...reported, servingAfterSeconds: Math.round(now - since) / 1000 };
        }
        return next;
      });
      return (yield* waiting).length === 0;
    });
    return { adopted, waiting, poll };
  });

export const keepObjectsBusy = (watch: Effect.Success<ReturnType<typeof objectsWatch>>) =>
  Effect.forever(Effect.andThen(watch.poll, Effect.sleep("1 second")));

export const awaitObjects = <R>(
  watch: Effect.Success<ReturnType<typeof objectsWatch>>,
  options: {
    readonly hosts: Readonly<Record<string, string>>;
    readonly since: number;
    readonly deadline: number;
    readonly superseded: Effect.Effect<boolean, never, R>;
  },
) =>
  Effect.gen(function* () {
    let stoppedBecause: ObjectsResult["stoppedBecause"] = "timed-out";
    let polls = 0;
    while ((yield* Clock.currentTimeMillis) < options.deadline) {
      if (yield* watch.poll) {
        stoppedBecause = "adopted";
        break;
      }
      polls += 1;
      if (polls % 10 === 0 && (yield* options.superseded)) {
        stoppedBecause = "superseded";
        break;
      }
      yield* Effect.sleep("1 second");
    }
    const adopted = yield* Ref.get(watch.adopted);
    const waiting = yield* watch.waiting;
    const latest = Math.max(...Object.values(adopted).map((seen) => seen.servingAfterSeconds));
    const done = waiting.length === 0 && Object.keys(adopted).length > 0;
    return {
      hosts: options.hosts,
      adopted,
      waiting,
      servingAt: done ? new Date(options.since + latest * 1000).toISOString() : null,
      servingAfterSeconds: done ? latest : null,
      stoppedBecause,
    } satisfies ObjectsResult;
  });
