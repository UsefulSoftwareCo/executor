import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { Console, Effect, FileSystem, Option, Schema, Stdio, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { HttpBody, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import type { PlatformError } from "effect/PlatformError";
import { uploadedFileContentType } from "@executor-js/sdk/upload-content-type";
import { FilesFailed } from "./client-error.ts";
import {
  access,
  connection,
  hostFailure,
  resolveHost,
  transport,
  type Host,
  type LocalServer,
} from "./cli.ts";

const Handle = Schema.Struct({
  id: Schema.String,
  sha256: Schema.String,
  size: Schema.Int,
  contentType: Schema.String,
  expiresAt: Schema.String,
});

const target = (host: Host, organization: Option.Option<string>) =>
  Effect.gen(function* () {
    const resolved = yield* access(host, organization);
    const prefix =
      resolved.organization === undefined
        ? "/api"
        : `/api/organizations/${encodeURIComponent(resolved.organization)}`;
    return {
      client: yield* transport(host.origin, resolved.token),
      files: `${prefix}/files`,
    };
  });

const checksumOf = (etag: string | undefined) => /^"sha256-([0-9a-f]{64})"$/u.exec(etag ?? "")?.[1];

const fileSha256 = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const hash = createHash("sha256");
    yield* fs
      .stream(path)
      .pipe(Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))));
    return hash.digest("hex");
  });

const existingSize = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(path))) return 0;
    return Number((yield* fs.stat(path)).size);
  });

const output = Flag.String("output").pipe(
  Flag.withDescription(
    "Save the file here. Without it the bytes go to stdout, which must not be a terminal",
  ),
  Flag.optional,
);

const get = <E, R>(localServer?: Effect.Effect<LocalServer, E, R>) =>
  Command.make("get", {
    ...connection,
    handle: Argument.String("handle").pipe(
      Argument.withDescription("The file handle id an app returned, such as from ctx.blobs"),
    ),
    output,
    resume: Flag.Boolean("resume").pipe(
      Flag.withDescription(
        "Continue a partial --output file with a byte range instead of starting again",
      ),
      Flag.withDefault(false),
    ),
  }).pipe(
    Command.withDescription(
      "Download a file's bytes and verify them against the file's SHA-256. With --output, prints the saved file as JSON {id, path, size, sha256}",
    ),
    Command.withExamples([
      {
        command: "executor files get <handle> --output report.pdf",
        description: "Save a file, verified",
      },
      {
        command: "executor files get <handle> --output big.bin --resume",
        description: "Finish an interrupted download",
      },
    ]),
    Command.withHandler((args) =>
      resolveHost(args.host, localServer, (host) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stdio = yield* Stdio.Stdio;
          const { client, files } = yield* target(host, args.organization);
          const url = `${files}/${encodeURIComponent(args.handle)}`;
          if (Option.isNone(args.output)) {
            if (process.stdout.isTTY) return yield* new FilesFailed({ reason: "terminal" });
            const response = yield* client
              .execute(HttpClientRequest.get(url))
              .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
            const hash = createHash("sha256");
            yield* response.stream.pipe(
              Stream.tap((chunk) => Effect.sync(() => hash.update(chunk))),
              Stream.run(stdio.stdout({ endOnDone: false })),
            );
            const expected = checksumOf(response.headers.etag);
            if (expected !== undefined && expected !== hash.digest("hex"))
              return yield* new FilesFailed({ reason: "checksum" });
            return;
          }
          const path = args.output.value;

          const validatorPath = `${path}.etag`;
          const exists = yield* fs.exists(path);
          if (exists && !args.resume) return yield* new FilesFailed({ reason: "exists" });
          const download = (
            offset: number,
          ): Effect.Effect<
            HttpClientResponse.HttpClientResponse,
            HttpClientError.HttpClientError | PlatformError,
            FileSystem.FileSystem
          > =>
            Effect.gen(function* () {
              const validator =
                offset > 0 && (yield* fs.exists(validatorPath))
                  ? (yield* fs.readFileString(validatorPath)).trim()
                  : "";
              const response = yield* client.execute(
                offset === 0
                  ? HttpClientRequest.get(url)
                  : HttpClientRequest.get(url, {
                      headers:
                        validator === ""
                          ? { range: `bytes=${offset}-` }
                          : { range: `bytes=${offset}-`, "if-range": validator },
                    }),
              );
              if (response.status === 416 && offset > 0) {
                const size = /^bytes \*\/(\d+)$/u.exec(
                  response.headers["content-range"] ?? "",
                )?.[1];
                if (size !== undefined && Number(size) === offset) return response;
                yield* fs.remove(path);
                yield* fs.remove(validatorPath, { force: true });
                return yield* download(0);
              }
              const ok = yield* HttpClientResponse.filterStatusOk(response);

              const resumed = ok.status === 206 && offset > 0;
              if (ok.headers.etag !== undefined)
                yield* fs.writeFileString(validatorPath, ok.headers.etag);
              yield* ok.stream.pipe(Stream.run(fs.sink(path, { flag: resumed ? "a" : "w" })));
              return ok;
            });
          const response = yield* download(exists ? yield* existingSize(path) : 0);
          const sha256 = yield* fileSha256(path);
          yield* fs.remove(validatorPath, { force: true });
          const expected = checksumOf(response.headers.etag);
          if (expected !== undefined && expected !== sha256)
            return yield* new FilesFailed({ reason: "checksum" });
          yield* Console.log(
            JSON.stringify(
              { id: args.handle, path, size: Number((yield* fs.stat(path)).size), sha256 },
              null,
              2,
            ),
          );
        }).pipe(Effect.catchIf(HttpClientError.isHttpClientError, hostFailure)),
      ),
    ),
  );

const put = <E, R>(localServer?: Effect.Effect<LocalServer, E, R>) =>
  Command.make("put", {
    ...connection,
    path: Argument.Path("path", { pathType: "file", mustExist: true }).pipe(
      Argument.withDescription("The file to upload"),
    ),
    contentType: Flag.String("content-type").pipe(
      Flag.withDescription(
        "The file's content type; defaults to the one its extension names, or application/octet-stream",
      ),
      Flag.optional,
    ),
  }).pipe(
    Command.withDescription(
      "Upload a file and print its handle as JSON {id, sha256, size, contentType, expiresAt}. Uploading bytes the organization already holds returns that file's handle",
    ),
    Command.withExamples([
      {
        command: "executor files put ./report.pdf",
        description: "Store a file and print its handle",
      },
    ]),
    Command.withHandler((args) =>
      resolveHost(args.host, localServer, (host) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          if ((yield* fs.stat(args.path)).type !== "File")
            return yield* new FilesFailed({ reason: "not-a-file" });
          const { client, files } = yield* target(host, args.organization);
          // external: Effect's fetch client sends a Stream body chunked and drops content-length; a file Blob keeps it, which Cloud and self-host require.
          const file = yield* Effect.tryPromise({
            try: () => openAsBlob(args.path),
            catch: () => new FilesFailed({ reason: "not-a-file" }),
          });
          const request = HttpClientRequest.put(files, {
            headers: {
              "x-executor-content-type": Option.getOrElse(args.contentType, () =>
                uploadedFileContentType(args.path),
              ),
            },
          }).pipe(HttpClientRequest.setBody(HttpBody.raw(file, { contentLength: file.size })));
          const response = yield* client
            .execute(request)
            .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
          const handle = yield* response.json.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Handle)),
          );
          yield* Console.log(JSON.stringify(handle, null, 2));
        }).pipe(Effect.catchIf(HttpClientError.isHttpClientError, hostFailure)),
      ),
    ),
  );

export const filesCommand = <E = never, R = never>(
  localServer?: Effect.Effect<LocalServer, E, R>,
) =>
  Command.make("files").pipe(
    Command.withDescription(
      "Download and upload the files an organization's apps keep by handle. Output is JSON on stdout. A failure exits 1 and prints the error's message, code, HTTP status and recovery on stderr, and as JSON on stdout when stdout is not a terminal. Uses the same host and credentials as executor apps",
    ),
    Command.withSubcommands([get(localServer), put(localServer)]),
  );
