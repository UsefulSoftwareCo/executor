import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { RuntimeContext } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { AppId } from "@executor-js/sdk/core";
import { HostPaths } from "@executor-js/apps-host/contracts/host-api";
import { GiveBackInput, giveBackApps } from "../implementation/organization-app-data.ts";
import {
  type ErasureAlreadyRunning,
  type ErasureListUnknown,
  ErasureInput,
  ErasureStoreFailed,
  ErasureStores,
  type StoredFile,
} from "../contracts/app-erasure.ts";
import { eraseApps, erasureStepTimeout, type ErasureStep } from "../implementation/app-erasure.ts";
import { cloudSentry } from "../implementation/error-reporting.ts";
import { readR2Object } from "../implementation/r2-read.ts";
import { appDataSupervisors } from "./app-data.ts";
import { ArtifactsCredentials } from "./artifacts-credentials-worker.ts";
import { ArtifactsTokenCoordinator } from "./artifacts-tokens.ts";
import { AppBuilds } from "./blobs.ts";
import { HeldAppData } from "./held-app-data.ts";

const runningKey = "running";

type BucketClient = Effect.Success<ReturnType<typeof Cloudflare.R2.ReadWriteBucket>>;

const from =
  (store: ErasureStoreFailed["store"]) =>
  <A, E>(work: Effect.Effect<A, E, RuntimeContext>) =>
    work.pipe(
      Effect.provide(RuntimeContext.phantom),
      Effect.tapCause((cause) => Effect.logError("App erasure store failed", cause)),
      Effect.mapError(() => new ErasureStoreFailed({ store })),
    );

const fileStore = (bucket: BucketClient) => ({
  list: (folder: string) =>
    Effect.gen(function* () {
      const files: Array<StoredFile> = [];
      let cursor: string | undefined;
      do {
        const page = yield* bucket
          .list({ prefix: `${folder}/`, ...(cursor === undefined ? {} : { cursor }) })
          .pipe(readR2Object);
        files.push(
          ...page.objects.map(({ key, size, etag }) => ({ key, bytes: size, checksum: etag })),
        );
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor !== undefined);
      return files;
    }).pipe(from("files")),
});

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
      ...fileStore(held),
      remove: (keys) => held.delete([...keys]).pipe(from("files")),
      copy: (key, to) => copyFile(bucket, key, held, to),
      take: (key, to) => moveFile(bucket, key, held, to),
      copyBack: (key, to) => copyFile(held, key, bucket, to),
      giveBack: (key, to) => moveFile(held, key, bucket, to),
      read: (key) =>
        Effect.gen(function* () {
          const object = yield* held.get(key);
          return object === null ? null : yield* object.text();
        }).pipe(from("records")),
      write: (key, text) => held.put(key, text).pipe(Effect.asVoid, from("records")),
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

const appsHostGiveBack = (environment: unknown) => (app: AppId) =>
  Effect.gen(function* () {
    const host = yield* Schema.decodeUnknownEffect(AppsHostBindings)(environment);
    const response = yield* Effect.tryPromise(() =>
      host.APPS_HOST.fetch(
        new Request(`http://apps-host.internal${HostPaths.giveBack(app)}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${host.APPS_HOST_AUTH}`,
            "content-type": "application/json",
          },
          body: "{}",
        }),
      ),
    );
    return yield* Schema.decodeUnknownEffect(Schema.Union([GivenBack, NotGivenBack]))(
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
    const giveBackHost = appsHostGiveBack(yield* Cloudflare.WorkerEnvironment);
    return (input: unknown) =>
      Schema.decodeUnknownEffect(Schema.Union([ErasureInput, GiveBackInput]))(input).pipe(
        Effect.flatMap(
          (
            request,
          ): Effect.Effect<
            unknown,
            ErasureStoreFailed | ErasureListUnknown | ErasureAlreadyRunning,
            Cloudflare.Workflows.WorkflowStep
          > =>
            request.mode === "give-back"
              ? giveBackApps(request, step, giveBackHost)
              : eraseApps(request, step),
        ),
        reportErrors,
        Effect.orDie,
      );
  }),
) {}
