import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { packBundle, type PackageRegistry } from "@executor-js/app-atproto";
import {
  inlineBytes,
  PublicationReference,
  PublicationSnapshot,
  type Registry,
  type RepositoryBackend,
} from "@executor-js/sdk/core";
import { resolvePublication } from "@executor-js/sdk/testing";
import { Effect, Schema } from "effect";
import { makeAtprotoRegistryStorage } from "../src/implementation/atproto-registry-storage.ts";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const clip = "ui/public/clip.bin";
const name = "@clips.executor.community/clips";
const commit = "a".repeat(40);

const shown = ({ files }: Pick<PublicationSnapshot, "files">) => {
  const file = files.find(({ path }) => path === clip);
  return file === undefined || "object" in file
    ? "missing"
    : `${"encoding" in file ? file.encoding : "text"}:${sha256(inlineBytes(file))}`;
};

export interface Listed {
  readonly wanted: string;
  readonly read: string;
  readonly answered: string;
  readonly added: string;
}

export const listed = (bytes: number): Effect.Effect<Listed> =>
  Effect.gen(function* () {
    const content = Buffer.alloc(
      bytes,
      Uint8Array.from({ length: 251 }, (_, index) => 255 - index),
    );
    const bundle = yield* packBundle([
      { path: "index.ts", bytes: new TextEncoder().encode("export default {};\n") },
      { path: "package.json", bytes: new TextEncoder().encode(JSON.stringify({ name })) },
      { path: clip, bytes: content },
    ]).pipe(Effect.orDie);
    const registry = {
      resolve: () =>
        Effect.succeed({
          name,
          did: "did:plc:clips",
          bundle: { cid: bundle.cid },
          source: { commit },
          manifest: { description: "Clips" },
          publishedAt: "2026-01-01T00:00:00.000Z",
        }),
      bundle: () => Effect.succeed(bundle.bytes),
    } as unknown as PackageRegistry;
    const storage = makeAtprotoRegistryStorage(
      registry,
      {} as Pick<RepositoryBackend, "read" | "file">,
    );
    const snapshot =
      storage.snapshot?.(name, commit) ?? Effect.die("Cloud's catalog reads whole packages");
    const answer = Schema.toCodecJson(PublicationSnapshot);
    const outcome = (read: Effect.Effect<Pick<PublicationSnapshot, "files">, unknown>) =>
      read.pipe(
        Effect.map(shown),
        Effect.catchCause(() => Effect.succeed("unreadable")),
      );
    const answered = snapshot.pipe(
      Effect.flatMap(Schema.encodeEffect(answer)),
      Effect.flatMap((sent) => Schema.decodeUnknownEffect(answer)(sent)),
      Effect.orDie,
    );
    const catalog = {
      origin: "https://executor.example",
      snapshot: () => answered,
    } as unknown as Registry;
    return {
      wanted: `base64:${sha256(content)}`,
      read: yield* outcome(snapshot),
      answered: yield* outcome(answered),
      added: yield* outcome(
        Schema.decodeUnknownEffect(PublicationReference)({ package: name, commit }).pipe(
          Effect.flatMap((reference) => resolvePublication(catalog, reference)),
        ),
      ),
    };
  });

export const listedOnBun = (sizes: ReadonlyArray<number>) =>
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
    process.stdout.write(`${JSON.stringify(await Effect.runPromise(listed(Number(bytes))))}\n`);
