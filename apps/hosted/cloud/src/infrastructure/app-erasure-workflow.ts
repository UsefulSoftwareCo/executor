import { HostedExecutor, OrganizationRemovals } from "@executor-js/hosted-server";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { AppId } from "@executor-js/sdk/core";
import { HostPaths } from "@executor-js/apps-host/contracts/host-api";
import {
  EraseAgainInput,
  eraseAppsAgain,
  GiveBackInput,
  giveBackApps,
  organizationAppData,
  ReleaseBrakeInput,
} from "../implementation/organization-app-data.ts";
import { eraseBrake } from "../implementation/erase-brake.ts";
import { OrganizationEraseMode } from "../contracts/organization-erase.ts";
import {
  type ErasureAlreadyRunning,
  type ErasureListUnknown,
  ErasureInput,
  ErasureStoreFailed,
  ErasureStores,
} from "../contracts/app-erasure.ts";
import { eraseApps, erasureStepTimeout, type ErasureStep } from "../implementation/app-erasure.ts";
import { cloudSentry } from "../implementation/error-reporting.ts";
import { hostRestorePointKey } from "../implementation/held-host-data.ts";
import { appDataSupervisors } from "./app-data.ts";
import { ArtifactsCredentials } from "./artifacts-credentials-worker.ts";
import { ArtifactsTokenCoordinator } from "./artifacts-tokens.ts";
import { AppBuilds } from "./blobs.ts";
import { fileStore, from, heldTexts, type BucketClient } from "./held-texts.ts";
import { HeldAppData } from "./held-app-data.ts";

const runningKey = "running";

const copyFile = (source: BucketClient, key: string, target: BucketClient, to: string) =>
  Effect.gen(function* () {
    const object = yield* source.get(key);
    if (object === null) return yield* new ErasureStoreFailed({ store: "files" });
    const { etag, httpMetadata, customMetadata } = object;
    yield* target.put(to, yield* object.bytes(), {
      ...(httpMetadata === undefined ? {} : { httpMetadata }),
      ...(customMetadata === undefined ? {} : { customMetadata }),
    });
    if ((yield* target.head(to))?.etag !== etag)
      return yield* new ErasureStoreFailed({ store: "files" });
  }).pipe(from("files"));

const moveFile = (source: BucketClient, key: string, target: BucketClient, to: string) =>
  Effect.andThen(copyFile(source, key, target, to), source.delete(key).pipe(from("files")));

export const erasureStores = Effect.gen(function* () {
  const databases = yield* appDataSupervisors;
  const repositories = yield* ArtifactsTokenCoordinator.from(ArtifactsCredentials);
  const bucket = yield* Cloudflare.R2.ReadWriteBucket(AppBuilds);
  const held = yield* Cloudflare.R2.ReadWriteBucket(HeldAppData);
  return ErasureStores.of({
    database: (app) => {
      const supervisor = Effect.sync(() => databases.getByName(app));
      return {
        stored: Effect.flatMap(supervisor, (object) => object.stored()).pipe(from("database")),
        erase: Effect.flatMap(supervisor, (object) => object.erase()).pipe(from("database")),
        restore: (restorePoint) =>
          Effect.flatMap(supervisor, (object) => object.restore(restorePoint)).pipe(
            from("database"),
          ),
      };
    },
    repository: (code) => ({
      stored: Effect.suspend(() => repositories.getByName(code).stored(code)).pipe(
        from("repository"),
      ),
      erase: Effect.suspend(() => repositories.getByName(code).erase(code)).pipe(
        from("repository"),
      ),
    }),
    files: fileStore(bucket),
    held: {
      remove: (keys) => held.delete([...keys]).pipe(from("files")),
      copy: (key, to) => copyFile(bucket, key, held, to),
      take: (key, to) => moveFile(bucket, key, held, to),
      copyBack: (key, to) => copyFile(held, key, bucket, to),
      giveBack: (key, to) => moveFile(held, key, bucket, to),
      ...heldTexts(held),
      running: Effect.gen(function* () {
        const mark = yield* held.get(runningKey);
        return mark === null
          ? null
          : { run: yield* mark.text(), at: mark.uploaded.getTime(), tag: mark.etag };
      }).pipe(from("records")),
      markRunning: (run, replacing) =>
        held
          .put(runningKey, run, {
            onlyIf:
              replacing === null
                ? new Headers({ "if-none-match": "*" })
                : { etagMatches: replacing.tag },
          })
          .pipe(
            Effect.map((marked) => marked !== null),
            from("records"),
          ),
    },
  });
}).pipe(Effect.provide(Cloudflare.R2.ReadWriteBucketBinding));

const GivenBack = Schema.Struct({
  ok: Schema.Literal(true),
  value: Schema.Struct({ left: Schema.Boolean }),
});
const NotGivenBack = Schema.Struct({
  ok: Schema.Literal(false),
  error: Schema.Struct({ message: Schema.String }),
});
const AppsHostBindings = Schema.Struct({
  APPS_HOST: Schema.declare(
    (value): value is { fetch(request: Request): Promise<Response> } =>
      typeof value === "object" && value !== null && "fetch" in value,
  ),
  APPS_HOST_AUTH: Schema.String,
});

const Removed = Schema.Struct({
  ok: Schema.Literal(true),
  value: Schema.Struct({ removed: Schema.Boolean }),
});

const appsHostAnswer = <A>(environment: unknown, path: string, answer: Schema.Decoder<A>) =>
  Effect.gen(function* () {
    const host = yield* Schema.decodeUnknownEffect(AppsHostBindings)(environment);
    const response = yield* Effect.tryPromise(() =>
      host.APPS_HOST.fetch(
        new Request(`http://apps-host.internal${path}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${host.APPS_HOST_AUTH}`,
            "content-type": "application/json",
          },
          body: "{}",
        }),
      ),
    );
    return yield* Schema.decodeUnknownEffect(answer)(
      yield* Effect.tryPromise(() => response.json()),
    );
  }).pipe(from("database"));

const retries = { limit: 5, delay: "5 seconds", backoff: "exponential" } as const;

export class AppErasure extends Cloudflare.Workflow<AppErasure>()(
  "AppErasure",
  Effect.gen(function* () {
    const stores = yield* erasureStores;
    const database = yield* GroupDatabase;
    const reportErrors = yield* cloudSentry;
    const step: ErasureStep<Cloudflare.Workflows.WorkflowStep> = (name, work) =>
      Cloudflare.Workflows.task(
        name,
        Effect.gen(function* () {
          return yield* work.pipe(Effect.provideService(SqlClient.SqlClient, yield* database));
        }).pipe(
          Effect.catchTag("GroupsUnavailable", () =>
            Effect.fail(new ErasureStoreFailed({ store: "records" })),
          ),
          Effect.provideService(ErasureStores, stores),
          Effect.withSpan("app.erasure.step"),
        ),
        { retries, timeout: erasureStepTimeout },
      );
    const environment = yield* Cloudflare.WorkerEnvironment;
    const giveBackHost = (app: AppId) =>
      appsHostAnswer(environment, HostPaths.giveBack(app), Schema.Union([GivenBack, NotGivenBack]));
    const appData = organizationAppData({
      mode: yield* OrganizationEraseMode,
      database,
      removals: yield* OrganizationRemovals,
      executor: yield* HostedExecutor,
      stores,
    });
    const operatorStep = <A>(name: string, work: Effect.Effect<A, unknown>) =>
      step(
        name,
        work.pipe(
          Effect.tapCause((cause) => Effect.logError("An operator's step failed", cause)),
          Effect.mapError(() => new ErasureStoreFailed({ store: "records" })),
        ),
      );
    return (input: unknown) =>
      Schema.decodeUnknownEffect(
        Schema.Union([ErasureInput, GiveBackInput, EraseAgainInput, ReleaseBrakeInput]),
      )(input).pipe(
        Effect.flatMap(
          (
            request,
          ): Effect.Effect<
            unknown,
            ErasureStoreFailed | ErasureListUnknown | ErasureAlreadyRunning,
            Cloudflare.Workflows.WorkflowStep
          > => {
            switch (request.mode) {
              case "give-back":
                return giveBackApps(request, step, giveBackHost);
              case "erase-again":
                return eraseAppsAgain(request, operatorStep, appData, {
                  hosted: (app) =>
                    Effect.map(
                      stores.held.read(hostRestorePointKey(app)),
                      (point) => point !== null,
                    ),
                  remove: (app) =>
                    Effect.map(
                      appsHostAnswer(environment, HostPaths.remove(app), Removed),
                      ({ value }) => value.removed,
                    ),
                });
              case "release-brake":
                return operatorStep(
                  "release",
                  eraseBrake(stores.held).release(request.stop, request.upTo),
                );
              default:
                return eraseApps(request, step);
            }
          },
        ),
        reportErrors,
        Effect.orDie,
      );
  }),
) {}
