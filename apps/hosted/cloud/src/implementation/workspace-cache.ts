import {
  admitSource,
  admitSourceFiles,
  isServedAsIsPath,
  SourceCommit,
  SourceError,
  SourceFiles,
  type AppCodeId,
  type BlobStoreError,
  type RepositoryBackend,
} from "@executor-js/sdk/core";
import { Effect, Option, Schedule, Schema } from "effect";

export interface WorkspaceObjects {
  readonly get: (
    code: AppCodeId,
    largest?: number,
  ) => Effect.Effect<
    Option.Option<{ readonly etag: string; readonly body: unknown }>,
    BlobStoreError | SourceError
  >;
  readonly put: (code: AppCodeId, body: Uint8Array) => Effect.Effect<string, BlobStoreError>;
  readonly replace: (
    code: AppCodeId,
    body: Uint8Array,
    etag: string,
  ) => Effect.Effect<boolean, BlobStoreError>;
}

const commitCacheName = "executor-private-commit-sources-v1";
const commitRetentionSeconds = 24 * 60 * 60;
const commitCacheUrl = (code: AppCodeId, commit: string) =>
  `https://cache.executor.internal/app-source/${encodeURIComponent(code)}/commits/${encodeURIComponent(commit)}.json`;

const openCommitCache = () =>
  typeof caches === "undefined"
    ? Effect.succeed<Cache | undefined>(undefined)
    : Effect.tryPromise({
        try: () => caches.open(commitCacheName),
        catch: () => undefined,
      }).pipe(Effect.catch(() => Effect.succeed<Cache | undefined>(undefined)));

const Entry = Schema.Union([
  Schema.Struct({ commit: SourceCommit, files: SourceFiles }),
  Schema.Struct({ commit: Schema.Null, invalidation: Schema.String }),
]);
const EntryJson = Schema.fromJsonString(Entry);
const decode = Schema.decodeUnknownOption(Entry);
const encode = (entry: typeof Entry.Type) =>
  Schema.encodeEffect(EntryJson)(entry).pipe(Effect.map((text) => new TextEncoder().encode(text)));
const unknownEntry = Effect.sync(
  () => ({ commit: null, invalidation: crypto.randomUUID() }) as const,
);

export const cachedWorkspaces = (
  git: RepositoryBackend,
  objects: WorkspaceObjects,
  background: (work: Effect.Effect<void>) => Effect.Effect<boolean>,
): RepositoryBackend => {
  const invalidate = (code: AppCodeId) =>
    unknownEntry.pipe(
      Effect.flatMap(encode),
      Effect.flatMap((body) => objects.put(code, body)),
      Effect.retry({ times: 2, schedule: Schedule.exponential("100 millis") }),
      Effect.asVoid,
      Effect.catchCause(() =>
        Effect.logError("Workspace cache invalidation failed; the next read will repair it"),
      ),
      Effect.withSpan("source.workspace.cache.invalidate"),
    );
  const stored = (code: AppCodeId, largest?: number) =>
    objects.get(code, largest).pipe(
      Effect.map(
        Option.map((object) => ({
          etag: object.etag,
          entry: decode(object.body),
        })),
      ),
      Effect.catchTag("BlobStoreError", () =>
        Effect.annotateCurrentSpan("source.workspace.cache.unavailable", true).pipe(
          Effect.as(Option.none()),
        ),
      ),
    );
  const revalidate = (code: AppCodeId, commit: string) =>
    git.head(code, "main").pipe(
      Effect.flatMap((head) =>
        head === commit
          ? Effect.void
          : Effect.annotateCurrentSpan("source.workspace.cache.stale", true).pipe(
              Effect.andThen(invalidate(code)),
            ),
      ),
      Effect.catchCause(() => Effect.logWarning("Workspace cache revalidation failed")),
      Effect.withSpan("source.workspace.cache.revalidate"),
    );
  const workspace = (code: AppCodeId) =>
    Effect.gen(function* () {
      const current = yield* stored(code);
      const hit = Option.flatMap(current, ({ entry }) => entry).pipe(
        Option.flatMap((entry) =>
          entry.commit === null
            ? Option.none()
            : Option.some({ commit: entry.commit, files: entry.files }),
        ),
      );
      yield* Effect.annotateCurrentSpan(
        "source.workspace.cache",
        Option.isSome(hit) ? "hit" : "miss",
      );
      if (Option.isSome(hit)) {
        yield* background(revalidate(code, hit.value.commit));
        return hit.value;
      }
      const version = Option.isSome(current)
        ? Option.some(current.value.etag)
        : yield* unknownEntry.pipe(
            Effect.flatMap(encode),
            Effect.flatMap((body) => objects.put(code, body)),
            Effect.map(Option.some),
            Effect.catchCause(() => Effect.succeed(Option.none<string>())),
          );
      const snapshot = yield* git.read(code, "main");
      if (Option.isSome(version))
        yield* background(
          encode(snapshot).pipe(
            Effect.flatMap((body) => objects.replace(code, body, version.value)),
            Effect.flatMap((saved) =>
              Effect.annotateCurrentSpan("source.workspace.cache.saved", saved),
            ),
            Effect.catchCause(() => Effect.logWarning("Workspace cache write failed")),
            Effect.withSpan("source.workspace.cache.save"),
          ),
        );
      return snapshot;
    }).pipe(Effect.withSpan("source.workspace.cache.read"));
  const readCommitCache = (code: AppCodeId, commit: string) =>
    Effect.gen(function* () {
      const cache = yield* openCommitCache();
      if (cache === undefined) return Option.none<typeof Entry.Type>();
      const matched = yield* Effect.tryPromise({
        try: () => cache.match(commitCacheUrl(code, commit)),
        catch: () => undefined,
      }).pipe(Effect.catch(() => Effect.succeed<Response | undefined>(undefined)));
      if (matched === undefined) return Option.none<typeof Entry.Type>();
      const size = matched.headers.get("content-length");
      if (size !== null)
        yield* admitSource(Number(size)).pipe(
          Effect.onError(() =>
            Effect.ignore(Effect.tryPromise(async () => matched.body?.cancel())),
          ),
        );
      const body = yield* Effect.tryPromise({
        try: () => matched.json(),
        catch: () => undefined,
      }).pipe(Effect.catch(() => Effect.succeed(undefined)));
      const decoded = decode(body);
      if (size === null && Option.isSome(decoded) && decoded.value.commit !== null)
        yield* admitSourceFiles(decoded.value.files);
      return decoded;
    });
  const saveCommitCache = (code: AppCodeId, commit: string, body: Uint8Array) =>
    Effect.gen(function* () {
      const cache = yield* openCommitCache();
      if (cache === undefined) return;
      yield* Effect.tryPromise({
        try: () =>
          cache.put(
            commitCacheUrl(code, commit),
            new Response(new Uint8Array(body), {
              headers: {
                "content-type": "application/json",
                "cache-control": `public, max-age=${commitRetentionSeconds}`,
              },
            }),
          ),
        catch: () => undefined,
      }).pipe(Effect.catch(() => Effect.logWarning("Workspace commit cache write failed")));
    }).pipe(Effect.withSpan("source.workspace.commit_cache.save"));
  const revision = (code: AppCodeId, commit: string) =>
    Effect.gen(function* () {
      const cached = yield* readCommitCache(code, commit);
      const hit = Option.isSome(cached) && cached.value.commit === commit;
      yield* Effect.annotateCurrentSpan("source.workspace.commit_cache", hit ? "hit" : "miss");
      if (hit) return { commit: cached.value.commit, files: cached.value.files };
      const current = yield* stored(code);
      const entry = Option.flatMap(current, ({ entry }) => entry);
      if (Option.isSome(entry) && entry.value.commit === commit)
        return { commit: entry.value.commit, files: entry.value.files };
      const snapshot = yield* git.read(code, commit);
      yield* background(
        encode(snapshot).pipe(
          Effect.flatMap((body) => saveCommitCache(code, commit, body)),
          Effect.catchCause(() => Effect.logWarning("Workspace commit cache encode failed")),
        ),
      );
      return snapshot;
    }).pipe(Effect.withSpan("source.workspace.commit_cache.read"));
  const savedWithin = (code: AppCodeId, bytes: number) =>
    Effect.gen(function* () {
      const current = yield* stored(code, bytes);
      const entry = Option.getOrUndefined(Option.flatMap(current, ({ entry }) => entry));
      if (entry === undefined || entry.commit === null) return undefined;
      yield* background(revalidate(code, entry.commit));
      const [first, ...rest] = entry.files.filter(({ path }) => !isServedAsIsPath(true, path));
      return first === undefined
        ? undefined
        : { commit: entry.commit, files: [first, ...rest] as const };
    }).pipe(
      Effect.catchCause(() => Effect.succeed(undefined)),
      Effect.tap((found) =>
        Effect.annotateCurrentSpan("source.workspace.cache", found === undefined ? "miss" : "hit"),
      ),
      Effect.withSpan("source.workspace.cache.read_within"),
    );
  return {
    ...git,
    readWithin: (code, ref, bytes) =>
      ref === "main"
        ? Effect.flatMap(savedWithin(code, bytes), (found) =>
            found === undefined ? git.readWithin(code, ref, bytes) : Effect.succeed(found),
          )
        : git.readWithin(code, ref, bytes),
    read: (code, ref) =>
      ref === "main"
        ? workspace(code)
        : Schema.is(SourceCommit)(ref)
          ? revision(code, ref)
          : git.read(code, ref),
    commit: (input) =>
      input.branch === "main"
        ? git.commit(input).pipe(Effect.ensuring(invalidate(input.id)))
        : git.commit(input),
    request: (code, request) =>
      new URL(request.url).pathname.endsWith("/git-receive-pack")
        ? Effect.gen(function* () {
            const response = yield* git.request(code, request);
            const body = yield* Effect.tryPromise({
              try: () => response.arrayBuffer(),
              catch: () => new SourceError({ reason: "git" }),
            });
            return new Response(response.body === null ? null : body, {
              status: response.status,
              headers: response.headers,
            });
          }).pipe(Effect.ensuring(invalidate(code)))
        : git.request(code, request),
  };
};
