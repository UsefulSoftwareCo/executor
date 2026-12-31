import { protectGit } from "./protected-git.ts";
import { readWithin } from "./cloudflare-git-within.ts";
import { Clock, Context, Effect, Exit, Redacted, Schedule, Schema, Scope, Stream } from "effect";
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpMethod,
} from "effect/http";
import { captureTelemetry, pendingSpan, traceHeaders } from "@executor-js/telemetry";
import * as Git from "isomorphic-git";
import {
  AppCodeId,
  SourceError,
  SourceFiles,
  SourceAdmission,
  Branch,
  GitObjectId,
  SourceCommit,
  inlineBytes,
  appsMajorOfManifest,
  builtPageSourcePrefix,
  isNewFormatMajor,
  isServedAsIsPath,
  isUpload,
  publicFits,
  sourceFiles,
  sourceFits,
  sourceLimits,
  removedPaths,
  type RepositoryBackend,
  type SourceFile,
} from "@executor-js/sdk/core";

import type { ArtifactsTokens } from "../contracts/artifacts-tokens.ts";
import {
  buildTrees,
  commitObject,
  objectId,
  parseReport,
  pushObjects,
  type PackObject,
  type ReceivePackRefused,
  type RefUpdate,
} from "./git-pack.ts";

const blobsPerCall = 500;

const responseBytes = 32 * 1024 * 1024;

const historyCommits = 50;

interface RepositoryAccess {
  readonly remote: URL;
  readonly token: Redacted.Redacted<string>;
  readonly refresh: Effect.Effect<Redacted.Redacted<string>, SourceError>;
}

type GitRequest = Omit<Git.GitHttpRequest, "body"> & {
  readonly body?: Iterable<Uint8Array> | AsyncIterable<Uint8Array>;
};

const remoteSchema = Schema.URLFromString.check(
  Schema.makeFilter(
    (url) =>
      url.protocol === "https:" &&
      url.hostname.endsWith(".artifacts.cloudflare.net") &&
      url.username === "" &&
      url.password === "",
  ),
);
const failures = new WeakMap<
  SourceError,
  {
    readonly type: string;
    readonly status?: number;
    readonly frames?: readonly string[];
    readonly categories?: readonly string[];
  }
>();
const failure = (cause?: unknown) => {
  if (Schema.is(SourceError)(cause)) return cause;
  const error = new SourceError({ reason: "git" });
  if (cause instanceof Git.Errors.HttpError)
    failures.set(error, { type: "HttpError", status: cause.data.statusCode });
  else if (cause instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,79}$/.test(cause.name)) {
    const frames = (cause.stack ?? "")
      .split("\n")
      .slice(1)
      .filter((line) => /^\s+at [A-Za-z0-9_.$<>]+ \([^\s?]+\.js:\d+:\d+\)$/.test(line))
      .slice(0, 4);
    const categories = [
      "redirect",
      "signal",
      "header",
      "body",
      "url",
      "certificate",
      "request",
      "fetch",
      "i/o",
    ].filter((word) => cause.message.toLowerCase().includes(word));
    failures.set(error, { type: cause.name, frames, categories });
  }
  return error;
};
const rejectedToken = (status: number) => {
  const error = new SourceError({ reason: "git" });
  failures.set(error, { type: "RejectedToken", status });
  return error;
};
const observeFailure = (error: SourceError) =>
  Effect.gen(function* () {
    const details = failures.get(error);
    yield* Effect.annotateCurrentSpan("source.error.reason", error.reason);
    if (details !== undefined) {
      yield* Effect.annotateCurrentSpan("source.error.type", details.type);
      if (details.status !== undefined)
        yield* Effect.annotateCurrentSpan("source.error.http_status", details.status);
    }
    yield* Effect.logWarning("Managed Git operation failed", {
      reason: error.reason,
      ...details,
    });
  });

const pushAttributeChars = 1024;
const bounded = (text: string) => text.slice(0, pushAttributeChars);
const pushUpdates = (updates: ReadonlyArray<RefUpdate>) =>
  bounded(
    updates
      .map((update) => `${update.ref} ${update.old ?? "none"} ${update.new ?? "none"}`)
      .join("; "),
  );
const printable = (bytes: Uint8Array) =>
  bounded(
    Array.from(bytes.subarray(0, pushAttributeChars), (byte) =>
      byte >= 0x20 && byte < 0x7f && byte !== 0x5c
        ? String.fromCharCode(byte)
        : `\\x${byte.toString(16).padStart(2, "0")}`,
    ).join(""),
  );
const pushLines = (lines: ReadonlyArray<string>) => bounded(lines.join("; "));

const receivePackBusy = (error: SourceError | ReceivePackRefused) =>
  error._tag === "ReceivePackRefused" && error.message === "artifacts_git_receive_pack_busy";
const busyRetry = Schedule.exponential("100 millis").pipe(Schedule.jittered);
const busyAttempts = 6;

const gitCall = <A>(evaluate: () => Promise<A>) =>
  Effect.tryPromise({ try: evaluate, catch: failure });

export const cloudflareRepositories = (
  tokens: ArtifactsTokens,
  settings: { readonly accountId: string; readonly namespace: string },
): RepositoryBackend => {
  const remote = (id: AppCodeId) =>
    Schema.decodeUnknownEffect(remoteSchema)(
      `https://${settings.accountId}.artifacts.cloudflare.net/git/${settings.namespace}/${id}.git`,
    ).pipe(Effect.mapError(failure));
  const access = (id: AppCodeId): Effect.Effect<RepositoryAccess, SourceError> =>
    Effect.gen(function* () {
      const credential = yield* tokens.acquire(id, null);
      return {
        remote: yield* remote(id),
        token: credential.token,
        refresh: tokens.acquire(id, credential.generation).pipe(Effect.map((value) => value.token)),
      };
    });
  const create = (id: AppCodeId) =>
    Effect.gen(function* () {
      const token = yield* tokens.create(id);
      if (token === null) return null;
      return {
        remote: yield* remote(id),
        token,
        refresh: tokens.acquire(id, null).pipe(Effect.map((value) => value.token)),
      };
    });
  const authenticatedRequest = (
    value: RepositoryAccess,
    http: HttpClient.HttpClient,
    body: "replayable" | "streamed" = "replayable",
  ) => {
    let token = value.token;
    let refreshed = false;
    const scoped = HttpClient.withScope(http);
    return (request: HttpClientRequest.HttpClientRequest) =>
      Effect.gen(function* () {
        const send = Effect.gen(function* () {
          const scope = yield* Scope.fork(yield* Scope.Scope);
          const response = yield* scoped
            .execute(HttpClientRequest.bearerToken(request, token))
            .pipe(
              Scope.provide(scope),
              Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
              Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
              Effect.mapError(failure),
            );
          return { response, scope };
        });
        for (;;) {
          const { response, scope } = yield* send;
          const denial =
            response.status === 403
              ? new Uint8Array(yield* response.arrayBuffer.pipe(Effect.mapError(failure)))
              : undefined;
          const rejected =
            response.status === 401 ||
            (denial !== undefined &&
              new TextDecoder().decode(denial) === "Invalid or expired token");
          if (rejected) {
            yield* Scope.close(scope, Exit.void);
            if (refreshed) return yield* rejectedToken(response.status);
            refreshed = true;
            token = yield* value.refresh.pipe(
              Effect.withSpan("source.repository.token.refresh", {
                attributes: { "source.token.rejected_status": response.status },
              }),
            );
            if (body === "streamed") return yield* rejectedToken(response.status);
            continue;
          }
          if (denial !== undefined) {
            yield* Scope.close(scope, Exit.void);
            return { response, body: Stream.succeed(denial) };
          }
          return {
            response,
            body: response.stream.pipe(
              Stream.catch((error) =>
                error.reason instanceof HttpClientError.EmptyBodyError
                  ? Stream.empty
                  : Stream.fail(failure(error)),
              ),
              Stream.onExit((exit) => Scope.close(scope, exit)),
            ),
          };
        }
      });
  };
  const client = (
    value: RepositoryAccess,
    http: HttpClient.HttpClient,
    signal: AbortSignal,
    context: Context.Context<Scope.Scope>,
  ): Git.HttpClient => {
    const remote = value.remote;
    const send = authenticatedRequest(value, http);
    const run = Effect.runPromiseWith(context);
    return {
      request: (request: GitRequest) =>
        run(
          Effect.gen(function* () {
            const url = yield* Schema.decodeUnknownEffect(Schema.URLFromString)(request.url).pipe(
              Effect.mapError(failure),
            );
            if (url.origin !== remote.origin || !url.pathname.startsWith(`${remote.pathname}/`))
              return yield* failure(new Error("Unexpected Git destination"));
            const chunks: Uint8Array[] = [];
            let size = 0;
            if (request.body !== undefined) {
              const stream =
                Symbol.asyncIterator in request.body
                  ? Stream.fromAsyncIterable(request.body, failure)
                  : Stream.fromIterable(request.body);
              yield* stream.pipe(
                Stream.runForEach((chunk) =>
                  Effect.sync(() => {
                    size += chunk.length;
                    chunks.push(chunk);
                  }),
                ),
              );
            }
            const body = new Uint8Array(size);
            let offset = 0;
            for (const chunk of chunks) {
              body.set(chunk, offset);
              offset += chunk.length;
            }
            const method = request.method ?? "GET";
            if (!HttpMethod.isHttpMethod(method)) return yield* failure();
            const { response, responseBody, headersSpan } = yield* Effect.gen(function* () {
              const headersSpan = yield* Effect.currentSpan;
              const propagation = yield* traceHeaders;
              const outgoing = HttpClientRequest.make(method)(url, {
                headers: { ...request.headers, ...propagation },
              });
              const { response, body: responseBody } = yield* send(
                request.body === undefined
                  ? outgoing
                  : HttpClientRequest.bodyUint8Array(
                      outgoing,
                      body,
                      outgoing.headers["content-type"],
                    ),
              );
              yield* Effect.annotateCurrentSpan("http.response.status_code", response.status);
              return { response, responseBody, headersSpan };
            }).pipe(
              Effect.withSpan("source.git.http.headers", {
                kind: "client",
                attributes: {
                  "http.request.method": request.method ?? "GET",
                  "source.git.route": url.pathname.endsWith("/info/refs")
                    ? "refs"
                    : url.pathname.endsWith("/git-upload-pack")
                      ? "read-pack"
                      : "write-pack",
                },
              }),
            );
            const stream = Stream.unwrap(
              Effect.gen(function* () {
                const observed = yield* pendingSpan("source.git.http.body", {
                  parent: headersSpan,
                });
                let total = 0;
                return responseBody.pipe(
                  Stream.tap((chunk) =>
                    Effect.gen(function* () {
                      total += chunk.length;
                      if (total > responseBytes) return yield* new SourceError({ reason: "limit" });
                    }),
                  ),
                  Stream.onExit((exit) =>
                    Effect.gen(function* () {
                      observed.span.attribute("source.git.response.bytes", total);
                      yield* observed.finish(exit);
                    }),
                  ),
                );
              }),
            );
            const incoming = Stream.toAsyncIterableWith(stream, context)[Symbol.asyncIterator]();
            return {
              url: response.url,
              statusCode: response.status,
              statusMessage: "",
              headers: response.headers,
              body: {
                ...incoming,
                [Symbol.asyncIterator]() {
                  return this;
                },
              },
            };
          }),
          { signal },
        ),
    };
  };
  const withGit = <A>(
    name: string,
    value: RepositoryAccess,
    work: (http: Git.HttpClient) => Effect.Effect<A, SourceError>,
  ) =>
    Effect.gen(function* () {
      const telemetry = yield* captureTelemetry;
      const scope = yield* Scope.Scope;
      const context = Context.add(telemetry.context, Scope.Scope, scope);
      const controller = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (controller) => Effect.sync(() => controller.abort()),
      );
      const http = yield* HttpClient.HttpClient;
      return yield* work(client(value, http, controller.signal, context));
    }).pipe(Effect.withSpan(name), Effect.scoped, Effect.provide(FetchHttpClient.layer));
  return protectGit({
    history: (id) =>
      tokens
        .history(id, historyCommits)
        .pipe(Effect.withSpan("source.git.history"), Effect.tapError(observeFailure)),
    create: (id) => create(id).pipe(Effect.asVoid),
    head: (id, branch) =>
      Effect.gen(function* () {
        const name = yield* Schema.decodeUnknownEffect(Branch)(branch);
        const value = yield* access(id);
        const refs = yield* withGit("source.git.refs", value, (http) =>
          gitCall(() =>
            Git.listServerRefs({
              http,
              url: value.remote.href,
              prefix: `refs/heads/${name}`,
            }),
          ),
        );
        const ref = refs.find((ref) => ref.ref === `refs/heads/${name}`);
        return ref === undefined ? null : yield* Schema.decodeUnknownEffect(SourceCommit)(ref.oid);
      }).pipe(Effect.mapError(failure)),
    read: (id, ref) =>
      Effect.gen(function* () {
        if (!Schema.is(SourceCommit)(ref) && !Schema.is(Branch)(ref))
          return yield* new SourceError({ reason: "invalid-source" });
        const resolved = yield* tokens.resolve(id, ref);
        if (resolved === null) return yield* new SourceError({ reason: "not-found" });
        const entries = yield* tokens.tree(id, resolved.tree);
        for (const entry of entries)
          if (entry.type !== "blob" || (entry.mode !== "100644" && entry.mode !== "100755"))
            return yield* new SourceError({ reason: "invalid-source" });
        const chunks = <A>(items: ReadonlyArray<A>) =>
          Array.from({ length: Math.ceil(items.length / blobsPerCall) }, (_, index) =>
            items.slice(index * blobsPerCall, (index + 1) * blobsPerCall),
          );
        const blobsReadSoFar = new Map<
          string,
          { readonly size: number; readonly bytes?: Uint8Array | undefined }
        >();
        const read = (objects: ReadonlyArray<string>, mode: "sizes" | "bytes", budget: number) =>
          Effect.gen(function* () {
            const wanted = [...new Set(objects)].filter((object) => {
              const known = blobsReadSoFar.get(object);
              if (known === undefined) return true;
              return mode === "bytes" && known.bytes === undefined;
            });
            for (const page of wanted.length === 0
              ? []
              : yield* Effect.forEach(
                  chunks(wanted),
                  (chunk) => tokens.blobs(id, chunk, mode, budget),
                  { concurrency: 4 },
                ).pipe(Effect.map((pages) => pages.flat())))
              blobsReadSoFar.set(page.object, {
                size: page.size,
                bytes: page.bytes ?? blobsReadSoFar.get(page.object)?.bytes,
              });
            return objects.map((object) => {
              const known = blobsReadSoFar.get(object);
              return { object, size: known?.size ?? 0, bytes: known?.bytes ?? null };
            });
          });
        const admit = yield* SourceAdmission;
        if (admit !== undefined) {
          const sizes = yield* read(
            entries.map((entry) => entry.object),
            "sizes",
            0,
          );
          yield* admit(
            sizes.reduce((sum, blob) => sum + (blob.size <= sourceLimits.bytes ? blob.size : 0), 0),
          );
        }
        const classify = (newFormat: boolean) => {
          const servedAsIs = (path: string) => isServedAsIsPath(newFormat, path);
          return {
            code: entries.filter((entry) => !servedAsIs(entry.path)),
            served: entries
              .filter((entry) => servedAsIs(entry.path))
              .toSorted((a, b) => (a.path < b.path ? -1 : 1)),
          };
        };
        const gather = (newFormat: boolean) =>
          Effect.gen(function* () {
            const { code, served } = classify(newFormat);
            if (!sourceFits(code.length, 0)) return { fits: false as const, manifest: undefined };
            const codeBlobs = yield* read(
              code.map((entry) => entry.object),
              "bytes",
              sourceLimits.bytes,
            );
            const manifest =
              codeBlobs[code.findIndex((entry) => entry.path === "package.json")]?.bytes;
            const codeBytes = codeBlobs.reduce((sum, blob) => sum + blob.size, 0);
            if (
              !sourceFits(code.length, codeBytes) ||
              codeBlobs.some((blob) => blob.bytes === null)
            )
              return { fits: false as const, manifest };
            const sizes = yield* read(
              served.map((entry) => entry.object),
              "sizes",
              0,
            );
            if (
              !publicFits(
                served.length,
                sizes.reduce((sum, blob) => sum + blob.size, 0),
                Math.max(0, ...sizes.map((blob) => blob.size)),
              )
            )
              return { fits: false as const, manifest };
            let remaining = sourceLimits.bytes - codeBytes;
            const candidates: string[] = [];
            served.forEach((entry, index) => {
              const size = sizes[index]?.size ?? Number.POSITIVE_INFINITY;
              if (size > remaining) return;
              remaining -= size;
              candidates.push(entry.object);
            });
            const inline = new Map(
              (yield* read([...new Set(candidates)], "bytes", sourceLimits.bytes)).map((blob) => [
                blob.object,
                blob.bytes,
              ]),
            );
            const known = new Map<string, { size: number; bytes: Uint8Array | null | undefined }>();
            code.forEach((entry, index) =>
              known.set(entry.path, {
                size: codeBlobs[index]?.size ?? 0,
                bytes: codeBlobs[index]?.bytes,
              }),
            );
            served.forEach((entry, index) =>
              known.set(entry.path, {
                size: sizes[index]?.size ?? 0,
                bytes: candidates.includes(entry.object) ? inline.get(entry.object) : undefined,
              }),
            );
            return { fits: true as const, newFormat, manifest, known };
          });
        const formatOf = (bytes: Uint8Array | null | undefined) =>
          bytes !== null &&
          bytes !== undefined &&
          isNewFormatMajor(
            appsMajorOfManifest(new TextDecoder("utf-8", { fatal: false }).decode(bytes)),
          );
        const manifest = entries.find((entry) => entry.path === "package.json");
        const built = entries.some((entry) => entry.path.startsWith(builtPageSourcePrefix));
        const today = yield* gather(false);
        const gathered = today.fits
          ? today
          : manifest === undefined ||
              !built ||
              !formatOf(
                today.manifest ??
                  (yield* read([manifest.object], "bytes", sourceLimits.bytes))[0]?.bytes,
              )
            ? today
            : yield* gather(true);
        if (!gathered.fits) return yield* new SourceError({ reason: "limit" });
        const newFormat = gathered.newFormat || (built && formatOf(gathered.manifest));
        const { code, served } = classify(newFormat);
        const sizeOf = (path: string) => gathered.known.get(path)?.size ?? 0;
        if (
          newFormat !== gathered.newFormat &&
          (!sourceFits(
            code.length,
            code.reduce((sum, entry) => sum + sizeOf(entry.path), 0),
          ) ||
            !publicFits(
              served.length,
              served.reduce((sum, entry) => sum + sizeOf(entry.path), 0),
              Math.max(0, ...served.map((entry) => sizeOf(entry.path))),
            ))
        )
          return yield* new SourceError({ reason: "limit" });
        const utf8 = (bytes: Uint8Array) =>
          Effect.try({
            try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
            catch: () => new SourceError({ reason: "invalid-source" }),
          });
        const files: SourceFile[] = [];
        for (const entry of code) {
          const bytes = gathered.known.get(entry.path)?.bytes;
          if (bytes === null || bytes === undefined)
            return yield* new SourceError({ reason: "git" });
          files.push({ path: entry.path, content: yield* utf8(bytes) });
        }
        for (const entry of served) {
          const bytes = gathered.known.get(entry.path)?.bytes;
          const content =
            bytes === null || bytes === undefined
              ? undefined
              : yield* utf8(bytes).pipe(Effect.orElseSucceed(() => undefined));
          files.push(
            content === undefined
              ? { path: entry.path, object: entry.object, size: sizeOf(entry.path) }
              : { path: entry.path, content },
          );
        }
        return {
          commit: yield* Schema.decodeUnknownEffect(SourceCommit)(resolved.commit),
          files: yield* sourceFiles(yield* Schema.decodeUnknownEffect(SourceFiles)(files)),
        };
      }).pipe(
        Effect.mapError(failure),
        Effect.withSpan("source.git.read"),
        Effect.tapError(observeFailure),
      ),
    readWithin: readWithin(tokens),
    blob: (id, object) =>
      Effect.gen(function* () {
        const oid = yield* Schema.decodeUnknownEffect(GitObjectId)(object);
        const [blob] = yield* tokens.blobs(id, [oid], "bytes", Number.POSITIVE_INFINITY);
        if (blob?.bytes === null || blob?.bytes === undefined)
          return yield* new SourceError({ reason: "not-found" });
        return blob.bytes;
      }).pipe(
        Effect.mapError(failure),
        Effect.withSpan("source.git.blob"),
        Effect.tapError(observeFailure),
      ),
    file: (id, commit, path) =>
      Effect.gen(function* () {
        const bytes = yield* tokens.file(id, commit, path);
        if (bytes === null) return yield* new SourceError({ reason: "not-found" });
        return bytes;
      }).pipe(
        Effect.mapError(failure),
        Effect.withSpan("source.git.file"),
        Effect.tapError(observeFailure),
      ),
    commit: (input) =>
      Effect.gen(function* () {
        const files = yield* sourceFiles(input.files);
        const credentials =
          input.expected === null
            ? create(input.id).pipe(
                Effect.flatMap((created) =>
                  created === null ? access(input.id) : Effect.succeed(created),
                ),
              )
            : access(input.id);
        const value = yield* credentials;
        const listing = (commit: string) =>
          Effect.gen(function* () {
            const resolved = yield* tokens.resolve(input.id, commit);
            if (resolved === null) return yield* new SourceError({ reason: "conflict" });
            return yield* tokens.tree(input.id, resolved.tree);
          });
        const previous = input.expected === null ? [] : yield* listing(input.expected);
        const basis = input.basis ?? input.expected;
        const known = new Set(
          (basis === input.expected ? previous : basis === null ? [] : yield* listing(basis)).map(
            (entry) => entry.object,
          ),
        );
        const blobs = new Map<string, PackObject>();
        const entries: Array<{ path: string; object: string }> = [];
        for (const file of files) {
          if (isUpload(file)) {
            blobs.set(file.object, {
              type: "blob",
              object: file.object,
              size: file.size,
              read: file.read,
            });
            entries.push({ path: file.path, object: file.object });
          } else if ("object" in file) {
            if (!known.has(file.object))
              return yield* new SourceError({ reason: "invalid-source" });
            entries.push({ path: file.path, object: file.object });
          } else {
            const bytes = inlineBytes(file);
            const object = objectId("blob", bytes);
            blobs.set(object, {
              type: "blob",
              object,
              size: bytes.length,
              read: Effect.succeed(bytes),
            });
            entries.push({ path: file.path, object });
          }
        }
        const { tree, trees } = buildTrees(entries);
        const seconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
        const commitBytes = commitObject({
          tree,
          parents: input.expected === null ? [] : [input.expected],
          message: input.message,
          seconds,
        });
        const commit = objectId("commit", commitBytes);
        const ref = `refs/heads/${input.branch}`;
        const http = yield* HttpClient.HttpClient;
        const send = authenticatedRequest(value, http);
        yield* send(
          HttpClientRequest.get(`${value.remote.href}/info/refs?service=git-receive-pack`),
        ).pipe(
          Effect.flatMap(({ response, body }) =>
            response.status === 200
              ? Stream.runDrain(body)
              : Effect.fail(new SourceError({ reason: "git" })),
          ),
          Effect.scoped,
        );
        const receive = (
          updates: ReadonlyArray<RefUpdate>,
          body: Stream.Stream<Uint8Array, SourceError>,
        ) =>
          Effect.gen(function* () {
            yield* Effect.annotateCurrentSpan("source.git.push.updates", pushUpdates(updates));
            const { response, body: answer } = yield* send(
              HttpClientRequest.post(`${value.remote.href}/git-receive-pack`).pipe(
                HttpClientRequest.setHeader("accept", "application/x-git-receive-pack-result"),
                HttpClientRequest.bodyStream(body, {
                  contentType: "application/x-git-receive-pack-request",
                }),
              ),
            );
            yield* Effect.annotateCurrentSpan("http.response.status_code", response.status);
            if (response.status !== 200) return yield* new SourceError({ reason: "git" });
            const chunks = yield* Stream.runCollect(answer).pipe(
              Effect.tapError(() =>
                Effect.annotateCurrentSpan("source.git.push.failure", "report-stream"),
              ),
            );
            const out = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
            let offset = 0;
            for (const chunk of chunks) {
              out.set(chunk, offset);
              offset += chunk.length;
            }
            yield* Effect.annotateCurrentSpan("source.git.push.response_bytes", out.length);
            const report = yield* parseReport(out).pipe(
              Effect.tapError((error) =>
                error._tag === "ReceivePackRefused"
                  ? Effect.all([
                      Effect.annotateCurrentSpan("source.git.push.failure", "refused"),
                      Effect.annotateCurrentSpan("source.git.push.refusal", bounded(error.message)),
                    ])
                  : Effect.all([
                      Effect.annotateCurrentSpan("source.git.push.failure", "unreadable-report"),
                      Effect.annotateCurrentSpan("source.git.push.response", printable(out)),
                    ]),
              ),
            );
            yield* Effect.annotateCurrentSpan("source.git.push.report", pushLines(report.lines));
            const [target] = updates;
            const status = target === undefined ? undefined : report.refs.get(target.ref);
            yield* Effect.annotateCurrentSpan(
              "source.git.push.ref_status",
              status === undefined ? "unreported" : status === "ok" ? "ok" : status.refused,
            );
            return report;
          }).pipe(
            Effect.scoped,
            Effect.withSpan("source.git.push"),
            Effect.retry({ while: receivePackBusy, schedule: busyRetry, times: busyAttempts }),
            Effect.catchTag("ReceivePackRefused", (error) => Effect.fail(failure(error))),
          );
        const report = yield* pushObjects({
          receive,
          ref,
          expected: input.expected,
          commit: {
            type: "commit",
            object: commit,
            size: commitBytes.length,
            read: Effect.succeed(commitBytes),
          },
          trees: trees.map((entry) => ({
            type: "tree" as const,
            object: entry.object,
            size: entry.bytes.length,
            read: Effect.succeed(entry.bytes),
          })),
          blobs: [...blobs.values()],
          staging: `refs/heads/__executor/uploads/${crypto.randomUUID()}`,
          seconds,
        }).pipe(Effect.result);
        if (report._tag === "Failure" || report.success.refs.get(ref) !== "ok") {
          const current = yield* tokens.resolve(input.id, input.branch);
          if (current?.commit === commit)
            return {
              commit: yield* Schema.decodeUnknownEffect(SourceCommit)(commit),
              removed: removedPaths(
                previous.map((entry) => entry.path),
                files,
              ),
            };
          if ((current?.commit ?? null) !== input.expected)
            return yield* new SourceError({ reason: "conflict" });
          return yield* report._tag === "Failure"
            ? report.failure
            : new SourceError({ reason: "git" });
        }
        return {
          commit: yield* Schema.decodeUnknownEffect(SourceCommit)(commit),
          removed: removedPaths(
            previous.map((entry) => entry.path),
            files,
          ),
        };
      }).pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.mapError(failure),
        Effect.withSpan("source.git.commit"),
        Effect.tapError(observeFailure),
      ),
    request: (id, request) =>
      Effect.gen(function* () {
        const url = yield* Schema.decodeUnknownEffect(Schema.URLFromString)(request.url).pipe(
          Effect.mapError(failure),
        );
        const suffix = url.pathname.endsWith("/info/refs")
          ? "/info/refs"
          : url.pathname.endsWith("/git-upload-pack")
            ? "/git-upload-pack"
            : url.pathname.endsWith("/git-receive-pack")
              ? "/git-receive-pack"
              : null;
        if (suffix === null) return new Response(null, { status: 404 });
        const value = yield* access(id);
        const headers: Record<string, string> = {};
        for (const name of ["content-type", "git-protocol", "content-encoding"]) {
          const header = request.headers.get(name);
          if (header !== null) headers[name] = header;
        }
        const body = request.body;
        if (!HttpMethod.isHttpMethod(request.method)) return yield* failure();
        const outgoing = HttpClientRequest.make(request.method)(
          value.remote.href + suffix + url.search,
          {
            headers,
          },
        );
        const http = yield* HttpClient.HttpClient;
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const scope = yield* Scope.make();
            return yield* restore(
              Effect.gen(function* () {
                const { response, body: responseBody } = yield* authenticatedRequest(
                  value,
                  http,
                  body === null ? "replayable" : "streamed",
                )(
                  body === null
                    ? outgoing
                    : HttpClientRequest.setBody(
                        outgoing,
                        HttpBody.raw(body, { contentType: outgoing.headers["content-type"] }),
                      ),
                ).pipe(Scope.provide(scope));
                if (response.status >= 300 && response.status < 400) return yield* failure();
                if (
                  request.method === "HEAD" ||
                  response.status === 204 ||
                  response.status === 205
                ) {
                  yield* Scope.close(scope, Exit.void);
                  return new Response(null, { status: response.status, headers: response.headers });
                }
                const stream = yield* Stream.toReadableStreamEffect(
                  responseBody.pipe(Stream.onExit((exit) => Scope.close(scope, exit))),
                );
                return new Response(stream, { status: response.status, headers: response.headers });
              }),
            ).pipe(Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))));
          }),
        );
      }).pipe(Effect.provide(FetchHttpClient.layer), Effect.tapError(observeFailure)),
  });
};
