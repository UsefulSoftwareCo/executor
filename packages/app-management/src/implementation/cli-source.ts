import { Effect, FileSystem, Option, Path, type Redacted, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import type { PlatformError } from "effect/PlatformError";
import {
  SourceError,
  SourceFile,
  SourceFilePath,
  encodeBase64,
  gitBlobId,
  inlineBytes,
  appsMajorOfManifest,
  builtPageSourcePrefix,
  isNewFormatMajor,
  isServedAsIsPath,
  publicFileLimits,
  publicSourcePrefix,
  removedPaths,
  sourceLimits,
  type SourceFiles,
} from "@executor-js/sdk/core";
import { pushTree, type PushFile } from "@executor-js/app-source/git-client";
import { SourceRejected } from "../client-error.ts";
import { formatBytes, formatCount, ignoredSource } from "./format.ts";

export { formatBytes, formatCount, ignoredSource };

export interface LocalFile {
  readonly path: string;
  readonly size: number;
  readonly text?: string | undefined;
  readonly read: Effect.Effect<Uint8Array, SourceError>;
}

const EncodedFile = Schema.Struct({
  path: SourceFilePath,
  content: Schema.String,
  encoding: Schema.Literal("base64"),
});

const namedPaths = 20;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const decodeText = (bytes: Uint8Array) =>
  Effect.try({ try: () => utf8.decode(bytes), catch: () => "binary" as const }).pipe(Effect.option);

const largest = (files: ReadonlyArray<{ readonly path: string; readonly size: number }>) =>
  files.toSorted((left, right) => right.size - left.size).slice(0, 10);
const listed = (files: ReadonlyArray<{ readonly path: string; readonly size: number }>) =>
  files.map((file) => `${file.path} (${formatBytes(file.size)})`).join(", ");

const todaysLimits = (files: ReadonlyArray<{ readonly path: string; readonly size: number }>) => {
  const code = files.filter((file) => !isServedAsIsPath(false, file.path));
  const served = files.filter((file) => isServedAsIsPath(false, file.path));
  const fail = (reason: "files" | "bytes", detail: string, paths: ReadonlyArray<string>) =>
    Effect.fail(new SourceRejected({ reason, detail, paths: [...paths] }));
  if (code.length > sourceLimits.files)
    return fail(
      "files",
      `The source has ${formatCount(code.length)} files; Executor accepts at most ${formatCount(sourceLimits.files)}. That limit counts code, every file outside ${publicSourcePrefix}; files under ${publicSourcePrefix} have their own. The CLI already skips ${ignoredSource.join(", ")}; remove generated or unneeded files, or move files the page serves as they are into ${publicSourcePrefix}.`,
      [],
    );
  const codeBytes = code.reduce((sum, file) => sum + file.size, 0);
  if (codeBytes > sourceLimits.bytes)
    return fail(
      "bytes",
      `The code outside ${publicSourcePrefix} holds ${formatBytes(codeBytes)} (${formatCount(codeBytes)} bytes); Executor accepts at most ${formatBytes(sourceLimits.bytes)} (${formatCount(sourceLimits.bytes)} bytes). The largest files: ${listed(largest(code))}. Files the page serves as they are belong in ${publicSourcePrefix}, which has its own limits.`,
      largest(code).map((file) => file.path),
    );
  if (served.length > publicFileLimits.files)
    return fail(
      "files",
      `The source has ${formatCount(served.length)} files under ${publicSourcePrefix}; Executor accepts at most ${formatCount(publicFileLimits.files)}.`,
      [],
    );
  const oversized = served.filter((file) => file.size > publicFileLimits.fileBytes);
  if (oversized.length > 0)
    return fail(
      "bytes",
      `${formatCount(oversized.length)} ${oversized.length === 1 ? "file is" : "files are"} larger than ${formatCount(publicFileLimits.fileBytes)} bytes, the most one file under ${publicSourcePrefix} may hold: ${listed(oversized.slice(0, namedPaths))}.`,
      oversized.slice(0, namedPaths).map((file) => file.path),
    );
  const servedBytes = served.reduce((sum, file) => sum + file.size, 0);
  if (servedBytes > publicFileLimits.bytes)
    return fail(
      "bytes",
      `The files under ${publicSourcePrefix} hold ${formatBytes(servedBytes)}; Executor accepts at most ${formatCount(publicFileLimits.bytes)} bytes. The largest files: ${listed(largest(served))}.`,
      largest(served).map((file) => file.path),
    );
  return Effect.void;
};

const newFormatLimits = (
  files: ReadonlyArray<{ readonly path: string; readonly size: number }>,
) => {
  const code = files.filter((file) => !isServedAsIsPath(true, file.path));
  const served = files.filter((file) => isServedAsIsPath(true, file.path));
  const fail = (reason: "files" | "bytes", detail: string, paths: ReadonlyArray<string>) =>
    Effect.fail(new SourceRejected({ reason, detail, paths: [...paths] }));
  if (code.length > sourceLimits.files)
    return fail(
      "files",
      `The source has ${formatCount(code.length)} files; Executor accepts at most ${formatCount(sourceLimits.files)}. That limit counts code, every file outside ${publicSourcePrefix} and ${builtPageSourcePrefix}; files under those have their own. The CLI already skips ${ignoredSource.join(", ")}; remove generated or unneeded files, or move files the page serves as they are into ${publicSourcePrefix}.`,
      [],
    );
  const codeBytes = code.reduce((sum, file) => sum + file.size, 0);
  if (codeBytes > sourceLimits.bytes)
    return fail(
      "bytes",
      `The code outside ${publicSourcePrefix} and ${builtPageSourcePrefix} holds ${formatBytes(codeBytes)} (${formatCount(codeBytes)} bytes); Executor accepts at most ${formatBytes(sourceLimits.bytes)} (${formatCount(sourceLimits.bytes)} bytes). The largest files: ${listed(largest(code))}. Files the page serves as they are belong in ${publicSourcePrefix}, which has its own limits.`,
      largest(code).map((file) => file.path),
    );
  if (served.length > publicFileLimits.files)
    return fail(
      "files",
      `The source has ${formatCount(served.length)} files under ${publicSourcePrefix} and ${builtPageSourcePrefix}; Executor accepts at most ${formatCount(publicFileLimits.files)}.`,
      [],
    );
  const oversized = served.filter((file) => file.size > publicFileLimits.fileBytes);
  if (oversized.length > 0)
    return fail(
      "bytes",
      `${formatCount(oversized.length)} ${oversized.length === 1 ? "file is" : "files are"} larger than ${formatCount(publicFileLimits.fileBytes)} bytes, the most one file under ${publicSourcePrefix} or ${builtPageSourcePrefix} may hold: ${listed(oversized.slice(0, namedPaths))}.`,
      oversized.slice(0, namedPaths).map((file) => file.path),
    );
  const servedBytes = served.reduce((sum, file) => sum + file.size, 0);
  if (servedBytes > publicFileLimits.bytes)
    return fail(
      "bytes",
      `The files under ${publicSourcePrefix} and ${builtPageSourcePrefix} hold ${formatBytes(servedBytes)}; Executor accepts at most ${formatCount(publicFileLimits.bytes)} bytes. The largest files: ${listed(largest(served))}.`,
      largest(served).map((file) => file.path),
    );
  return Effect.void;
};

export const withinLimits = (
  newFormat: boolean,
  files: ReadonlyArray<{ readonly path: string; readonly size: number }>,
) => (newFormat ? newFormatLimits(files) : todaysLimits(files));

const invalid = (detail: string) => new SourceRejected({ reason: "invalid", detail, paths: [] });

const checkPaths = (files: ReadonlyArray<{ readonly path: string }>) =>
  Effect.gen(function* () {
    for (const file of files)
      if (!Schema.is(SourceFilePath)(file.path))
        return yield* invalid(`${JSON.stringify(file.path)} is not a valid source path.`);
    if (new Set(files.map((file) => file.path)).size !== files.length)
      return yield* invalid("The files are not a valid app source: expected unique paths.");
    if (!files.some((file) => file.path === "index.ts"))
      return yield* invalid("The files are not a valid app source: expected a root index.ts.");
  });

const binaryCode = (newFormat: boolean, files: ReadonlyArray<LocalFile>) =>
  Effect.gen(function* () {
    const binary = files.filter(
      (file) => !isServedAsIsPath(newFormat, file.path) && file.text === undefined,
    );
    if (binary.length > 0)
      return yield* new SourceRejected({
        reason: "binary",
        detail: `Executor stores code as UTF-8 text, and ${formatCount(binary.length)} ${binary.length === 1 ? "file is" : "files are"} not: ${binary
          .slice(0, namedPaths)
          .map((file) => file.path)
          .join(
            ", ",
          )}${binary.length > namedPaths ? `, and ${formatCount(binary.length - namedPaths)} more` : ""}${
          newFormat
            ? `. Only files under ${publicSourcePrefix} (served as they are) and ${builtPageSourcePrefix} (a page built before the deploy) may be binary: move files the page serves as they are into ${publicSourcePrefix}.`
            : `. Only files under ${publicSourcePrefix} may be binary: move files the page serves as they are there.`
        }`,
        paths: binary.slice(0, namedPaths).map((file) => file.path),
      });
  });

export const readSource = (location: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if ((yield* fs.stat(location)).type !== "Directory") {
      const entries = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Array(Schema.Union([EncodedFile, SourceFile]))),
      )(yield* fs.readFileString(location)).pipe(
        Effect.mapError((error) =>
          invalid(
            `${location} is not a source directory or a JSON array of {"path", "content"} files: ${error.message}`,
          ),
        ),
      );
      const files: LocalFile[] = [];
      for (const entry of entries) {
        if ("object" in entry)
          return yield* invalid(
            `${entry.path} names a stored blob; a JSON source carries every file's contents.`,
          );
        const decoded =
          "encoding" in entry
            ? Base64.decode(entry.content)
            : Result.succeed(new TextEncoder().encode(entry.content));
        if (Result.isFailure(decoded))
          return yield* invalid(
            `${entry.path} is marked base64, but its content is not standard base64.`,
          );
        const bytes = decoded.success;
        files.push({
          path: entry.path,
          size: bytes.length,
          text: "encoding" in entry ? undefined : entry.content,
          read: Effect.succeed(bytes),
        });
      }
      const newFormat = isNewFormatSource(files);
      yield* withinLimits(newFormat, files);
      yield* checkPaths(files);
      yield* binaryCode(newFormat, files);
      return files as ReadonlyArray<LocalFile>;
    }
    const manifestPath = path.join(location, "package.json");
    const manifestBytes = yield* fs.stat(manifestPath).pipe(
      Effect.flatMap((info) =>
        info.type === "File" && Number(info.size) <= sourceLimits.bytes
          ? Effect.map(fs.readFile(manifestPath), Option.some)
          : Effect.succeed(Option.none<Uint8Array>()),
      ),
      Effect.orElseSucceed(() => Option.none<Uint8Array>()),
    );
    const manifestText = Option.isSome(manifestBytes)
      ? Option.getOrUndefined(yield* decodeText(manifestBytes.value))
      : undefined;
    const newFormat = isNewFormatMajor(appsMajorOfManifest(manifestText));
    const refusesLinks = newFormat;
    const walk = (
      relative: ReadonlyArray<string>,
    ): Effect.Effect<
      ReadonlyArray<{ path: string; location: string; size: number }>,
      PlatformError | SourceRejected
    > =>
      Effect.gen(function* () {
        const directory = path.join(location, ...relative);
        const entries = (yield* fs.readDirectory(directory))
          .filter((entry) => !ignoredSource.includes(entry))
          .sort();
        const nested = yield* Effect.forEach(entries, (entry) =>
          Effect.gen(function* () {
            const segments = [...relative, entry];
            const file = path.join(directory, entry);
            if (refusesLinks && Option.isSome(yield* Effect.option(fs.readLink(file))))
              return yield* new SourceRejected({
                reason: "invalid",
                detail: `${segments.join("/")} is a symbolic link, and the CLI does not follow links. Copy what it points to into the app's directory, or remove the link.`,
                paths: [segments.join("/")],
              });
            const info = yield* fs.stat(file);
            if (info.type === "Directory") return yield* walk(segments);
            if (info.type !== "File") return [];
            return [{ path: segments.join("/"), location: file, size: Number(info.size) }];
          }),
        );
        return nested.flat();
      });
    const found = yield* walk([]);
    yield* withinLimits(newFormat, found);
    yield* checkPaths(found);
    const files: ReadonlyArray<LocalFile> = yield* Effect.forEach(found, (file) =>
      Effect.gen(function* () {
        const read = fs
          .readFile(file.location)
          .pipe(Effect.mapError(() => new SourceError({ reason: "storage" })));
        if (isServedAsIsPath(newFormat, file.path))
          return { path: file.path, size: file.size, read };
        const text =
          file.path === "package.json" && Option.isSome(manifestBytes)
            ? Option.fromUndefinedOr(manifestText)
            : yield* decodeText(yield* fs.readFile(file.location));
        return { path: file.path, size: file.size, text: Option.getOrUndefined(text), read };
      }),
    );
    yield* binaryCode(newFormat, files);
    return files;
  });

const largestEncodedFile = 2 * 1024 * 1024;

export const fitsRequest = (files: ReadonlyArray<LocalFile>) =>
  Effect.gen(function* () {
    if (files.reduce((sum, file) => sum + file.size, 0) > sourceLimits.bytes) return false;
    for (const file of files)
      if (
        file.text === undefined &&
        file.size > largestEncodedFile &&
        Option.isNone(yield* decodeText(yield* file.read))
      )
        return false;
    return true;
  });

export const requestFiles = (files: ReadonlyArray<LocalFile>) =>
  Effect.forEach(files, (file) =>
    Effect.gen(function* () {
      if (file.text !== undefined) return { path: file.path, content: file.text };
      const bytes = yield* file.read;
      const text = yield* decodeText(bytes);
      if (Option.isSome(text)) return { path: file.path, content: text.value };
      if (bytes.length > largestEncodedFile)
        return yield* new SourceRejected({
          reason: "invalid",
          detail: `${file.path} changed while the files were read. Nothing was sent. Run the command again once the file is complete.`,
          paths: [file.path],
        });
      return { path: file.path, content: encodeBase64(bytes), encoding: "base64" as const };
    }),
  ).pipe(
    Effect.flatMap((files) =>
      Schema.decodeUnknownEffect(Schema.NonEmptyArray(SourceFile))(files).pipe(
        Effect.mapError((error) =>
          invalid(`The files are not a valid app source: ${error.message}`),
        ),
      ),
    ),
  );

export const isNewFormatSource = (files: ReadonlyArray<Pick<LocalFile, "path" | "text">>) =>
  isNewFormatMajor(appsMajorOfManifest(files.find((file) => file.path === "package.json")?.text));

export const codeOnly = (files: ReadonlyArray<LocalFile>) => {
  const newFormat = isNewFormatSource(files);
  return files.filter((file) => !isServedAsIsPath(newFormat, file.path));
};

export const pushSource = (input: {
  readonly url: string;
  readonly headers: Redacted.Redacted<Readonly<Record<string, string>>>;
  readonly expected: string;
  readonly remote: SourceFiles;
  readonly files: ReadonlyArray<LocalFile>;
  readonly message: string;
}) =>
  Effect.gen(function* () {
    const present = new Set<string>();
    for (const file of input.remote)
      present.add("object" in file ? file.object : yield* gitBlobId(inlineBytes(file)));
    const files: ReadonlyArray<PushFile> = yield* Effect.forEach(
      input.files,
      (file) =>
        Effect.gen(function* () {
          const bytes =
            file.text === undefined ? yield* file.read : new TextEncoder().encode(file.text);
          return {
            path: file.path,
            object: yield* gitBlobId(bytes),
            size: bytes.length,
            read: file.text === undefined ? file.read : Effect.succeed(bytes),
          };
        }),
      { concurrency: 8 },
    );
    const pushed = yield* pushTree({
      url: input.url,
      headers: input.headers,
      expected: input.expected,
      present,
      files,
      message: input.message,
    });
    return {
      commit: pushed.commit,
      removed: removedPaths(
        input.remote.map((file) => file.path),
        files.map((file) => ({ path: file.path, content: "" })),
      ),
    };
  });
