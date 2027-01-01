import {
  AppCodeId,
  BlobKey,
  RepositoryHost,
  gitBlobId,
  publicFileLimits,
  largeSourceBytes,
  makeDeclarationCache,
  isolateListingRoom,
  withSourceRoom,
  requestRejections,
  makeExecutorStorage,
  createExecutor,
  runtimeAdapter,
  AppId,
  AppSlug,
  OwnerId,
  SourceCommit,
  SourceError,
  SourceFiles,
  type RepositoryBackend,
} from "@executor-js/sdk/core";
import { dashboardBatchPath } from "@executor-js/dashboard-start/batch";
import { Deferred, Effect, Layer, Option, Redacted, Schema } from "effect";
import { SecureRandom, Digest } from "effect/crypto";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryBlobStore } from "@executor-js/sdk/blobs";
import {
  AppAccess,
  AppGitOrigins,
  AppGitAccess,
  AppIdentity,
  AppManagementHost,
  AppSourceView,
  appManagementApi,
  appManagementHandlers,
  gitRoutes,
} from "@executor-js/app-management";
import { SourceFormatter } from "@executor-js/app-management/contracts/source-display";
import { emptyDatabase } from "@executor-js/lab";
import { cloudApiRoutes, sourceTurns } from "../src/implementation/api-routes.ts";
import { HttpEffect, HttpRouter, HttpServer, HttpServerRequest } from "effect/http";
import { TestClock } from "effect/testing";
import { cachedWorkspaces } from "../src/implementation/workspace-cache.ts";
import { workspaceObjects } from "../src/implementation/workspace-objects.ts";

const code = AppCodeId.make("code_invoices");
const commitOf = (letter: string) => SourceCommit.make(letter.repeat(40));

interface Copy {
  readonly characters: number;
  readonly commit: string;
}
const bodyOf = ({ characters, commit }: Copy) =>
  new TextEncoder().encode(
    JSON.stringify({
      commit: commitOf(commit),
      files: [{ path: "index.ts", content: "x".repeat(characters) }],
    }),
  );

export const readBeside = (input: {
  readonly copy: Copy;
  readonly savedMeanwhile?: Copy;
  readonly repository: Copy;
  readonly limit: number;
}) =>
  Effect.gen(function* () {
    let stored = bodyOf(input.copy);
    let asked = 0;
    let largestLoaded = 0;
    const next = () => {
      asked += 1;
      if (asked === 2 && input.savedMeanwhile !== undefined) stored = bodyOf(input.savedMeanwhile);
      const body = stored;
      return {
        etag: "etag",
        size: body.length,
        readable: new Blob([body]).stream(),
        json: () =>
          Effect.sync(() => {
            largestLoaded = Math.max(largestLoaded, body.length);
            return JSON.parse(new TextDecoder().decode(body));
          }),
      };
    };
    let forgotten = false;
    const bucket = {
      head: () => Effect.sync(next),
      get: () => Effect.sync(next),
      put: () =>
        Effect.sync(() => {
          forgotten = true;
          return { etag: "etag" };
        }),
    } as unknown as Parameters<typeof workspaceObjects>[0];
    const git = {
      head: () => Effect.succeed(commitOf(input.repository.commit)),
      readWithin: (_code, _ref, bytes) =>
        input.repository.characters > bytes
          ? Effect.fail(new SourceError({ reason: "limit" }))
          : Effect.succeed({
              commit: commitOf(input.repository.commit),
              files: SourceFiles.make([
                { path: "index.ts", content: "x".repeat(input.repository.characters) },
              ]),
            }),
    } satisfies Partial<RepositoryBackend> as unknown as RepositoryBackend;
    const sources = cachedWorkspaces(git, workspaceObjects(bucket), (work) =>
      Effect.as(work, true),
    );
    const read = yield* sources.readWithin(code, "main", input.limit);
    return { commit: read.commit.slice(0, 1), largestLoaded, forgotten };
  });

export const sourceReaders = () => {
  const declarations = makeDeclarationCache();
  let reached = (): Effect.Effect<unknown> => Effect.void;
  const room: typeof declarations.room = {
    ...declarations.room,
    take: (load) => Effect.andThen(Effect.suspend(reached), declarations.room.take(load)),
  };
  const policy = { ...isolateListingRoom, waitMillis: 500 };
  const serve = withSourceRoom(room, policy);
  const loaded: string[] = [];
  const body = bodyOf({ characters: 20, commit: "a" });
  const read = (name: string, size: number) => {
    const bucket = {
      get: () =>
        Effect.succeed({
          etag: "etag",
          size,
          json: () =>
            Effect.suspend(() => {
              loaded.push(name);
              return Effect.as(reached(), JSON.parse(new TextDecoder().decode(body)));
            }),
        }),
    } as unknown as Parameters<typeof workspaceObjects>[0];
    const git = {
      head: () => Effect.succeed(commitOf("a")),
      read: () => Effect.die("An occupied room must not turn a saved copy into a miss"),
    } as unknown as RepositoryBackend;
    return cachedWorkspaces(git, workspaceObjects(bucket), () => Effect.succeed(false)).read(
      code,
      "main",
    );
  };
  const listFits = Effect.suspend(() => {
    const ends: Effect.Effect<void>[] = [];
    return room
      .take({
        policy,
        bytes: policy.largeBytes,
        waitMillis: 0,
        yields: () => false,
        hold: {
          keep: (end) => {
            ends.push(end);
            return true;
          },
          release: Effect.void,
        },
      })
      .pipe(
        Effect.ensuring(
          Effect.suspend(() => Effect.forEach(ends, (end) => end, { discard: true })),
        ),
      );
  });
  const downloads = (content: string) =>
    Effect.gen(function* () {
      const api = appManagementApi("/api", AppAccess);
      const owner = OwnerId.make("owner");
      const services = yield* Layer.build(emptyDatabase());
      const database = yield* makeExecutorStorage({ provider: "postgresql" }).pipe(
        Effect.provideContext(services),
      );
      yield* database.migrate;
      yield* database.orm("4.0.21").create("apps", {
        id: AppId.make("app_source"),
        code,
        repository: code,
        owner,
        slug: AppSlug.make("source"),
        name: "Source",
        activeDeployment: null,
        copiedFrom: null,
        createdAt: new Date(0),
      });
      let count = 0;
      const queued = yield* Deferred.make<void>();
      const executor = yield* createExecutor({
        database,
        git: {
          ...memoryRepositories(),
          read: () =>
            Effect.gen(function* () {
              count++;
              if (count === 2) yield* Deferred.succeed(queued, undefined);
              yield* read(`download-${count}`, isolateListingRoom.largeBytes);
              return {
                commit: commitOf("a"),
                files: SourceFiles.make([{ path: "index.ts", content }]),
              };
            }),
        },
        blobs: memoryBlobStore(),
        markdown: markdownRefusals,
        runtime: runtimeAdapter({} as never),
        secret: Redacted.make("0".repeat(64)),
      }).pipe(Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]));
      const handle = yield* cloudApiRoutes(api, room).pipe(
        Layer.provide(appManagementHandlers(api, api.identifier)),
        Layer.provide(
          Layer.succeed(AppAccess, (response) =>
            response.pipe(
              Effect.provideService(AppIdentity, {
                owner,
                readOwner: owner,
                scope: "example",
                namespace: null,
                canWrite: true,
                canPublishVersions: false,
                protectedApps: [],
              }),
            ),
          ),
        ),
        Layer.provide(requestRejections),
        HttpRouter.provideRequest(
          Layer.mergeAll(
            Layer.succeed(AppGitOrigins, () => ["https://git.example"]),
            Layer.succeed(SourceFormatter, { format: (files) => Effect.succeed(files) }),
            Layer.succeed(
              AppManagementHost,
              Effect.succeed({
                executor,
                access: () => Effect.succeed([{ visible: true, manage: true, edit: true }]),
              }),
            ),
          ),
        ),
        Layer.provide(HttpServer.layerServices),
        HttpRouter.toHttpEffect,
      );
      const download = Effect.gen(function* () {
        const response = yield* handle.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("https://dashboard.example/api/apps/app_source/workspace"),
            ),
          ),
        );
        if (
          response.status !== 200 ||
          response.body._tag !== "Raw" ||
          !(response.body.body instanceof ReadableStream)
        )
          return yield* Effect.die("Expected a source stream");
        const reader = (response.body.body as ReadableStream<Uint8Array>).getReader();
        return {
          pull: Effect.promise(() => reader.read()),
          cancel: Effect.promise(() => reader.cancel()),
          finish: Effect.promise(async () => {
            const decoder = new TextDecoder();
            let text = "";
            let largest = 0;
            while (true) {
              const part = await reader.read();
              if (part.done) break;
              largest = Math.max(largest, part.value.length);
              text += decoder.decode(part.value, { stream: true });
            }
            const { files } = Schema.decodeUnknownSync(Schema.fromJsonString(AppSourceView))(
              text + decoder.decode(),
            );
            return { files, largest };
          }),
        };
      });
      const respond = HttpEffect.toWebHandlerWith<never, Effect.Services<typeof handle>>(
        yield* Effect.context(),
      )(handle);
      const batch = Effect.promise(() =>
        respond(
          new Request(`https://dashboard.example${dashboardBatchPath}`, {
            method: "POST",
            headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
            body: JSON.stringify({
              reads: ["app_missing", "app_source"].map((app, id) => ({
                id,
                group: "appManagement",
                endpoint: "source",
                params: { app },
                query: {},
              })),
            }),
          }),
        ),
      );
      return { download, batch, queued: Deferred.await(queued) };
    });
  const newApps = Effect.gen(function* () {
    const owner = OwnerId.make("owner");
    const services = yield* Layer.build(emptyDatabase());
    const database = yield* makeExecutorStorage({ provider: "postgresql" }).pipe(
      Effect.provideContext(services),
    );
    yield* database.migrate;
    const blobs = memoryBlobStore();
    const opened: string[] = [];
    let open = 0;
    let most = 0;
    const image = new TextEncoder().encode("image");
    const object = yield* gitBlobId(image);
    const stored = (paths: ReadonlyArray<string>, size: number) =>
      paths.map((path) => ({ path: `ui/public/${path}`, object, size }));
    const storedFiles: Record<string, ReturnType<typeof stored>> = {
      image: stored(["image.png"], publicFileLimits.fileBytes),
      images: stored(["left.png", "right.png"], largeSourceBytes / 2),
    };
    for (const name of ["one", "two", "three", "image", "images"]) {
      yield* database.orm("4.0.21").create("apps", {
        id: AppId.make(`app_${name}`),
        code: AppCodeId.make(`code_${name}`),
        repository: null,
        owner,
        slug: AppSlug.make(name),
        name,
        activeDeployment: null,
        copiedFrom: null,
        createdAt: new Date(0),
      });
      const named = storedFiles[name] ?? [];
      yield* blobs.put(
        BlobKey.make(`app-source/code_${name}/initial.json`),
        new TextEncoder().encode(JSON.stringify([{ path: "index.ts", content: name }, ...named])),
      );
      if (named.length > 0)
        yield* blobs.put(BlobKey.make(`app-public/code_${name}/${object}`), image);
    }
    const isLarge = (key: string) => !/^app-source\/code_images?\//.test(key);
    const executor = yield* createExecutor({
      database,
      git: memoryRepositories(),
      blobs: {
        ...blobs,
        stream: (key, range) =>
          blobs
            .stream(key, range)
            .pipe(
              Effect.map(
                Option.map((body) =>
                  isLarge(key) ? { ...body, size: isolateListingRoom.largeBytes } : body,
                ),
              ),
            ),
        get: (key) =>
          isLarge(key)
            ? Effect.acquireUseRelease(
                Effect.suspend(() => {
                  opened.push(key.split("/")[1] ?? key);
                  most = Math.max(most, ++open);
                  return reached();
                }),
                () =>
                  Effect.andThen(
                    Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve))),
                    blobs.get(key),
                  ),
                () => Effect.sync(() => void open--),
              )
            : blobs.get(key),
      },
      markdown: markdownRefusals,
      runtime: runtimeAdapter({} as never),
      secret: Redacted.make("0".repeat(64)),
    }).pipe(Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]));
    const identity = {
      owner,
      readOwner: owner,
      scope: "example",
      namespace: null,
      canWrite: true,
      canPublishVersions: false,
      protectedApps: [],
    };
    const git = yield* gitRoutes.pipe(
      Layer.provide(sourceTurns(room)),
      HttpRouter.provideRequest(
        Layer.mergeAll(
          Layer.succeed(AppGitAccess, { authenticate: () => Effect.succeed(identity) }),
          Layer.succeed(
            AppManagementHost,
            Effect.succeed({
              executor,
              access: () => Effect.succeed([{ visible: true, manage: true, edit: true }]),
            }),
          ),
        ),
      ),
      Layer.provide(HttpServer.layerServices),
      HttpRouter.toHttpEffect,
    );
    const respond = HttpEffect.toWebHandlerWith<never, Effect.Services<typeof git>>(
      yield* Effect.context(),
    )(git);
    return {
      opened,
      most: () => most,
      recover: executor[RepositoryHost].recover,
      clone: (name: string) =>
        Effect.promise(() =>
          respond(
            new Request(
              `https://git.example/git/example/${name}.git/info/refs?service=git-upload-pack`,
            ),
          ),
        ),
    };
  });
  const start = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.forkScoped(work, { startImmediately: true });
  const startUntilTurn = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const signal = yield* Deferred.make<void>();
      reached = () => Deferred.succeed(signal, undefined);
      const fiber = yield* start(Effect.ensuring(work, Deferred.succeed(signal, undefined)));
      yield* Deferred.await(signal);
      reached = () => Effect.void;
      return fiber;
    });
  const pass = (ms: number) =>
    Effect.gen(function* () {
      for (let left = ms; left > 0; left -= 25) yield* TestClock.adjust(Math.min(25, left));
    });
  return { loaded, serve, read, listFits, start, startUntilTurn, pass, downloads, newApps };
};
