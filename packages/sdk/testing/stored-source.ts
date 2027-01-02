import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { compileJsonSchemaDecoder } from "apps/effect";
import { Cause, Effect, ErrorReporter, Exit, Option, Schema } from "effect";
import type { BlobKey, BlobStorage } from "../src/contracts/blobs.ts";
import { AppCodeId, AppId, BuildId, OwnerId, VersionId } from "../src/contracts/shared.ts";
import {
  SourceError,
  SourceFiles,
  inlineBytes,
  SourceCommit,
  type AppSourceStorage,
} from "../src/contracts/source.ts";
import {
  initialSourceKey,
  readInitialSource,
  recoverAppRepositories,
} from "../src/implementation/initial-source.ts";
import type { ExecutorDatabase } from "../src/implementation/storage.ts";
import { versionSourceKey, readVersionSource } from "../src/implementation/version-source.ts";
import { Version } from "../src/contracts/version.ts";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const clip = "ui/public/clip.bin";
const encoded = (files: unknown) => new TextEncoder().encode(JSON.stringify(files));

const store = (objects: Map<BlobKey, Uint8Array>) =>
  ({
    get: (key: BlobKey) => Effect.sync(() => Option.fromUndefinedOr(objects.get(key))),
  }) as unknown as BlobStorage;

const shown = (files: SourceFiles) => {
  const file = files.find(({ path }) => path === clip);
  return file === undefined || "object" in file
    ? "missing"
    : `${"encoding" in file ? file.encoding : "text"}:${sha256(inlineBytes(file))}`;
};

const read = (files: Effect.Effect<SourceFiles, unknown>) =>
  files.pipe(
    Effect.map(shown),
    Effect.catchCause(() => Effect.succeed("unreadable")),
  );

export interface Kept {
  readonly wanted: string;
  readonly created: string;
  readonly deployed: string;
  readonly answered: string;
  readonly called: string;
}

export const readsBack = (bytes: number): Effect.Effect<Kept> =>
  Effect.gen(function* () {
    const content = Buffer.alloc(
      bytes,
      Uint8Array.from({ length: 251 }, (_, index) => 255 - index),
    );
    const code = AppCodeId.make("code_clips");
    const version = VersionId.make("dpl_clips");
    const files: SourceFiles = [
      { path: "index.ts", content: "export default {};\n" },
      { path: clip, content: content.toString("base64"), encoding: "base64" },
    ];
    const blobs = store(
      new Map([
        [initialSourceKey(code), encoded(files)],
        [versionSourceKey(version), encoded(files)],
      ]),
    );
    const answer = Schema.toCodecJson(Version);
    const answered = Effect.gen(function* () {
      const sent = yield* Schema.encodeEffect(answer)(
        Version.make({
          id: version,
          code,
          owner: OwnerId.make("local"),
          sourceCommit: null,
          build: BuildId.make("bld_clips"),
          createdAt: new Date(0),
          files,
        }),
      );
      return (yield* Schema.decodeUnknownEffect(answer)(sent)).files;
    });
    const called = Effect.gen(function* () {
      const { schema, definitions } = Schema.toJsonSchemaDocument(SourceFiles, {
        onExcessProperty: "error",
      });
      const document = yield* Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Json))(
        {
          ...schema,
          $defs: definitions,
        },
      );
      const checked = yield* compileJsonSchemaDecoder(document);
      return yield* Schema.decodeUnknownEffect(SourceFiles)(
        yield* Schema.decodeUnknownEffect(checked)(files),
      );
    });
    return {
      wanted: `base64:${sha256(content)}`,
      created: yield* read(readInitialSource(blobs, code)),
      deployed: yield* read(readVersionSource(blobs, version)),
      answered: yield* read(answered),
      called: yield* read(called),
    };
  });

export type Waiting =
  | "readable"
  | "crashes"
  | "crashes and fails"
  | "not a source"
  | "missing"
  | "is stopped"
  | "crashes and is stopped";

const crash = () => Cause.die(new RangeError("Maximum call stack exceeded"));
const stopped = Cause.interrupt(567);

export const recovered = (
  apps: ReadonlyArray<Waiting>,
): Effect.Effect<{
  readonly finished: boolean;
  readonly saved: ReadonlyArray<number>;
  readonly reported: number;
}> =>
  Effect.gen(function* () {
    const rows = apps.map((_, index) => ({
      id: AppId.make(`app_${index}`),
      code: AppCodeId.make(`code_${index}`),
      repository: null,
    }));
    const saved = new Set<AppCodeId>();
    const blobs = {
      get: (key: BlobKey) => {
        const index = rows.findIndex(({ code }) => initialSourceKey(code) === key);
        const kind = apps[index];
        if (kind === "crashes") return Effect.failCause(crash());
        if (kind === "is stopped") return Effect.failCause(stopped);
        if (kind === "crashes and is stopped")
          return Effect.failCause(Cause.combine(crash(), stopped));
        if (kind === "missing") return Effect.succeed(Option.none());
        return Effect.succeed(
          Option.some(
            encoded(kind === "not a source" ? {} : [{ path: "index.ts", content: "export {};" }]),
          ),
        );
      },
    } as unknown as BlobStorage;
    const sources = {
      commit: () => Effect.void,
      workspace: (code: AppCodeId) => {
        if (apps[rows.findIndex((row) => row.code === code)] === "crashes and fails")
          return Effect.failCause(
            Cause.combine(Cause.fail(new SourceError({ reason: "storage" })), crash()),
          );
        saved.add(code);
        return Effect.succeed({
          revision: { code, commit: SourceCommit.make("a".repeat(40)) },
          files: [{ path: "index.ts", content: "export {};" }],
        });
      },
    } as unknown as AppSourceStorage;
    const database = {
      orm: () => ({ findMany: () => Effect.succeed(rows), updateMany: () => Effect.void }),
    } as unknown as ExecutorDatabase;
    let reported = 0;
    const finished = yield* recoverAppRepositories({ database, sources, blobs }).pipe(
      Effect.exit,
      Effect.map(Exit.isSuccess),
      Effect.provide(
        ErrorReporter.layer([
          ErrorReporter.make(({ cause }) => {
            if (Cause.squash(cause) instanceof RangeError) reported += 1;
          }),
        ]),
      ),
    );
    return {
      finished,
      saved: rows.flatMap(({ code }, index) => (saved.has(code) ? [index] : [])),
      reported,
    };
  }).pipe(Effect.orDie);

export const onBun = (sizes: ReadonlyArray<number>) =>
  Effect.promise(() => promisify(execFile)("bun", [import.meta.filename, sizes.join(",")])).pipe(
    Effect.map(({ stdout }) =>
      stdout
        .trim()
        .split("\n")
        .map((line): unknown => JSON.parse(line)),
    ),
  );

const sizes = process.argv[2];
if (sizes !== undefined && process.argv[1] === import.meta.filename)
  for (const bytes of sizes.split(","))
    process.stdout.write(`${JSON.stringify(await Effect.runPromise(readsBack(Number(bytes))))}\n`);
