import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { randomUUID } from "node:crypto";
import {
  Config,
  Console,
  Effect,
  FileSystem,
  Option,
  Path,
  Redacted,
  Schedule,
  Schema,
} from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import apps from "../../packages/apps/package.json" with { type: "json" };
import {
  AppsReleaseMismatch,
  differingFiles,
  integrityOf,
  listFiles,
  pack,
  staged,
  stagedVersion,
  unpack,
} from "./apps-package.ts";
import { appsPublicationAllowed, npmPublish } from "../../ci/src/implementation/npm-publish.ts";

const npm = "https://registry.npmjs.org";
const allowUnpublished = process.argv.includes("--allow-unpublished");
const publish = process.argv.includes("--publish");
const awaitPublication = process.argv.includes("--await");
const interruptAfterPublish = process.argv.includes("--interrupt-after-publish");
const Published = Schema.Struct({
  version: Schema.String,
  dist: Schema.Struct({ tarball: Schema.String, integrity: Schema.String }),
});
const Tags = Schema.Record(Schema.String, Schema.String);

const archiveWait = Schedule.spaced(10_000);
const archiveAttempts = 42;

class NotServed extends Schema.TaggedError<NotServed>()("NotServed", {
  status: Schema.Number,
}) {}

NodeRuntime.runMain(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const http = yield* HttpClient.HttpClient;
    const version = apps.version;
    const registry = yield* Config.String("APPS_REGISTRY").pipe(Config.withDefault(npm));
    if (publish && !appsPublicationAllowed(registry, process.env))
      return yield* new AppsReleaseMismatch({
        message: "Publish apps from main with the Apps publish workflow in GitHub Actions.",
      });
    if (registry !== npm && awaitPublication)
      return yield* new AppsReleaseMismatch({
        message: `--await checks only ${npm}, not APPS_REGISTRY ${registry}.`,
      });

    const built = yield* stagedVersion(staged);
    if (built !== version)
      return yield* new AppsReleaseMismatch({
        message: `${staged} holds apps@${built}, not ${version}; run bun run apps:build again.`,
      });

    const attempts =
      registry === npm
        ? archiveAttempts
        : yield* Config.Int("APPS_ARCHIVE_ATTEMPTS").pipe(Config.withDefault(archiveAttempts));
    const directory = yield* fs.makeTempDirectoryScoped();
    const local = yield* pack(staged, path.join(directory, "local"));
    const lookup = Effect.gen(function* () {
      const response = yield* http.get(`${registry}/apps/${version}`);
      if (response.status !== 200) {
        yield* response.text;
        return yield* new NotServed({ status: response.status });
      }
      return yield* response.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Published)));
    });
    const tags = http.get(`${registry}/-/package/apps/dist-tags`).pipe(
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(Tags)),
    );

    const existing = yield* (
      awaitPublication
        ? lookup.pipe(
            Effect.timeout(15_000),
            Effect.tapError(() => Console.log(`Waiting for npm to serve apps@${version}`)),
            Effect.retry({ schedule: Schedule.spaced(10_000), times: 60 }),
          )
        : lookup
    ).pipe(
      Effect.map((published) => ({ published })),
      Effect.catchTag("NotServed", (missing) => Effect.succeed({ missing })),
    );
    const unpublished = (status: number) =>
      `apps@${version} is not published on npm (status ${status}). The deploy from main publishes it; see notes/apps-publishing.md.`;
    if ("missing" in existing && allowUnpublished)
      return yield* Console.log(`::warning::${unpublished(existing.missing.status)}`);

    const publishNew = (status: number) =>
      Effect.gen(function* () {
        if (!publish || status !== 404)
          return yield* new AppsReleaseMismatch({ message: unpublished(status) });
        const before = yield* tags;
        const credentials =
          registry === npm
            ? yield* Effect.gen(function* () {
                const token = yield* Config.Redacted("NPM_TOKEN").pipe(
                  Config.option,
                  Effect.map(Option.filter((value) => Redacted.value(value) !== "")),
                );
                if (Option.isNone(token)) return {};
                const npmrc = path.join(directory, "npmrc");
                yield* fs.writeFileString(
                  npmrc,
                  "//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n",
                  { mode: 0o600 },
                );
                return { NPM_CONFIG_USERCONFIG: npmrc, NPM_TOKEN: Redacted.value(token.value) };
              })
            : {};
        yield* npmPublish({
          name: "apps",
          version,
          tag: "beta",
          integrity: local.integrity,
          registry,
          target: staged,
          args: ["--access", "public"],
          env: credentials,
          storedToken: "NPM_TOKEN",
        }).pipe(
          Effect.mapError(
            (error) =>
              new AppsReleaseMismatch({
                message: `${error.reason}\nInspect the registry; once it serves apps@${version}, rerunning compares it instead of publishing again.`,
              }),
          ),
        );
        const served = yield* lookup.pipe(
          Effect.timeout(15_000),
          Effect.retry({ schedule: Schedule.spaced(10_000), times: 90 }),
        );
        if (served.dist.integrity !== local.integrity)
          return yield* new AppsReleaseMismatch({
            message: `The registry serves apps@${version} with integrity ${served.dist.integrity}, not the local archive's ${local.integrity}.`,
          });
        const after = yield* tags.pipe(
          Effect.filterOrFail(
            (current) => current.beta === version,
            () => new NotServed({ status: 200 }),
          ),
          Effect.timeout(15_000),
          Effect.retry({ schedule: Schedule.spaced(10_000), times: 30 }),
        );
        if (before.latest !== undefined && after.latest !== before.latest)
          return yield* new AppsReleaseMismatch({
            message: `Publishing apps@${version} moved latest from ${before.latest} to ${after.latest}. Restore it by hand.`,
          });
        yield* Console.log(`Published apps@${version} with --tag beta; latest=${after.latest}`);
        if (interruptAfterPublish) {
          yield* Console.log(
            "Stopping after the publish and before the content check, as the rehearsal asked",
          );
          return yield* Effect.sync(() => process.exit(75));
        }
        return served;
      });
    const published =
      "published" in existing ? existing.published : yield* publishNew(existing.missing.status);

    const fetchArchive = (url: string) =>
      Effect.gen(function* () {
        const archive = yield* http.get(url);
        if (archive.status === 404) {
          yield* archive.text;
          return yield* new NotServed({ status: archive.status });
        }
        if (archive.status !== 200)
          return yield* new AppsReleaseMismatch({
            message: `npm answered ${url} for apps@${version} with status ${archive.status}.`,
          });
        return new Uint8Array(yield* archive.arrayBuffer);
      });
    const download = Effect.suspend(() =>
      fetchArchive(`${published.dist.tarball}?served=${randomUUID()}`),
    ).pipe(Effect.andThen(fetchArchive(published.dist.tarball)));
    const bytes = yield* download.pipe(
      Effect.tapError((error) =>
        error._tag === "NotServed"
          ? Console.log(`Waiting for npm to serve the archive of apps@${version}`)
          : Effect.void,
      ),
      Effect.retry({
        while: (error) => error._tag === "NotServed",
        schedule: archiveWait,
        times: attempts,
      }),
      Effect.catchTag("NotServed", () =>
        Effect.fail(
          new AppsReleaseMismatch({
            message: `npm lists apps@${version} but still answers 404 for its archive ${published.dist.tarball}.`,
          }),
        ),
      ),
    );
    const archiveIntegrity = integrityOf(bytes);
    if (archiveIntegrity !== published.dist.integrity)
      return yield* new AppsReleaseMismatch({
        message: `The npm archive of apps@${version} has integrity ${archiveIntegrity}, not its registry integrity ${published.dist.integrity}.`,
      });
    const remoteArchive = path.join(directory, "published.tgz");
    yield* fs.writeFile(remoteArchive, bytes);
    const differing = yield* differingFiles(
      yield* unpack(local.archive, path.join(directory, "staged")),
      yield* unpack(remoteArchive, path.join(directory, "published")),
    );
    if (differing.length > 0)
      return yield* new AppsReleaseMismatch({
        message: `packages/apps changed since apps@${version} was published; bump the version in packages/apps/package.json. See notes/apps-publishing.md. ${listFiles(differing)}`,
      });
    yield* Effect.log(`apps@${version} is published on npm and matches ${staged}.`);
  }).pipe(Effect.scoped, Effect.provide([FetchHttpClient.layer, NodeServices.layer])),
);
