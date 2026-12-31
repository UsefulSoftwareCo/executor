import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { RuntimeContext } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import { retain } from "alchemy/RemovalPolicy";
import { Clock, Duration, Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  ErasureInput,
  ErasureStoreFailed,
  ErasureStores,
  type StoredFile,
} from "../contracts/app-erasure.ts";
import { eraseApps, type ErasureStep } from "../implementation/app-erasure.ts";
import { cloudSentry } from "../implementation/error-reporting.ts";
import { readR2Object } from "../implementation/r2-read.ts";
import { appDataSupervisors } from "./app-data.ts";
import { ArtifactsCredentials } from "./artifacts-credentials-worker.ts";
import { ArtifactsTokenCoordinator } from "./artifacts-tokens.ts";
import { AppBuilds } from "./blobs.ts";
import { testStage } from "./stage.ts";

const deletedPerRequest = 1_000;
const runningKey = "running";
const abandonedAfter = Duration.toMillis("1 hour");

export const HeldAppData = Cloudflare.R2.Bucket(
  "HeldAppData",
  testStage.pipe(
    Effect.map((stage) => ({
      forceDestroy: Option.isSome(stage),
      lifecycleRules: [
        {
          id: "expire",
          deleteObjectsTransition: {
            condition: { type: "Age" as const, maxAge: Duration.toSeconds("30 days") },
          },
        },
      ],
    })),
    Effect.orDie,
  ),
).pipe(retain(testStage.pipe(Effect.map(Option.isNone), Effect.orDie)));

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

const moveFile = (source: BucketClient, key: string, target: BucketClient, to: string) =>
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
    yield* source.delete(key);
  }).pipe(from("files"));

const erasureStores = Effect.gen(function* () {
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
      remove: (keys) =>
        Effect.gen(function* () {
          for (let at = 0; at < keys.length; at += deletedPerRequest)
            yield* held.delete(keys.slice(at, at + deletedPerRequest));
        }).pipe(from("files")),
      take: (key, to) => moveFile(bucket, key, held, to),
      giveBack: (key, to) => moveFile(held, key, bucket, to),
      read: (key) =>
        Effect.gen(function* () {
          const object = yield* held.get(key);
          return object === null ? null : yield* object.text();
        }).pipe(from("records")),
      write: (key, text) => held.put(key, text).pipe(Effect.asVoid, from("records")),
      claim: (run) =>
        Effect.gen(function* () {
          const current = yield* held.get(runningKey);
          if (current === null)
            return (
              (yield* held.put(runningKey, run, {
                onlyIf: new Headers({ "if-none-match": "*" }),
              })) !== null
            );
          const mine = (yield* current.text()) === run;
          const age = (yield* Clock.currentTimeMillis) - current.uploaded.getTime();
          if (!mine && age < abandonedAfter) return false;
          return (
            (yield* held.put(runningKey, run, { onlyIf: { etagMatches: current.etag } })) !== null
          );
        }).pipe(from("records")),
      release: (run) =>
        Effect.gen(function* () {
          const current = yield* held.get(runningKey);
          if (current !== null && (yield* current.text()) === run) yield* held.delete(runningKey);
        }).pipe(from("records")),
    },
  });
}).pipe(Effect.provide(Cloudflare.R2.ReadWriteBucketBinding));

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
        { retries },
      );
    return (input: unknown) =>
      Schema.decodeUnknownEffect(ErasureInput)(input).pipe(
        Effect.flatMap((request) => eraseApps(request, step)),
        reportErrors,
        Effect.orDie,
      );
  }),
) {}
