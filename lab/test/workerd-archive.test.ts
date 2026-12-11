import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, FileSystem, Path, Schema } from "effect";
import { NodeServices } from "@effect/platform-node";
import {
  sha256Of,
  workerdArchivePath,
  workerdAssetOf,
  workerdFromArchives,
  type WorkerdPin,
} from "../../apps/hosted/self-host/scripts/workerd-pin.ts";
import { workerdArchiveArgs } from "../src/implementation/self-host.ts";
import declarations from "./workerd-archive.verifies.ts";

const Byte = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }));

tests(declarations, {
  "build-takes-only-the-pinned-archive": property(
    {
      bytes: Schema.Array(Byte).check(Schema.isBetweenLength(1, 64)),
      other: Schema.Array(Byte).check(Schema.isBetweenLength(1, 64)),
      arch: Schema.Literals(["x64", "arm64"]),
      stored: Schema.Literals(["the pinned archive", "other bytes", "nothing"]),
    },
    ({ bytes, other, arch, stored }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const archives = yield* fs.makeTempDirectoryScoped({ prefix: "workerd-archives-" });
          const pinned = new Uint8Array(bytes);
          const asset = { name: `workerd-${arch}.gz`, sha256: sha256Of(pinned) };
          const pin: WorkerdPin = {
            repository: "owner/workerd",
            release: "v1",
            assets: {
              "linux-64": arch === "x64" ? asset : { name: "x.gz", sha256: "0".repeat(64) },
              "linux-arm64": arch === "arm64" ? asset : { name: "a.gz", sha256: "0".repeat(64) },
            },
          };
          const file = workerdArchivePath(archives, pin, workerdAssetOf(pin, arch));
          const written =
            stored === "the pinned archive"
              ? pinned
              : stored === "other bytes"
                ? new Uint8Array(other)
                : undefined;
          if (written !== undefined) {
            yield* fs.makeDirectory(path.join(archives, pin.release), { recursive: true });
            yield* fs.writeFile(file, written);
          }
          const read = yield* Effect.promise(() =>
            workerdFromArchives(archives, pin, arch).then(
              (archive) => ({ archive }),
              (error: Error) => ({ error: error.message }),
            ),
          );
          const matches = written !== undefined && sha256Of(written) === asset.sha256;
          if (matches) expect("archive" in read && [...read.archive]).toEqual([...pinned]);
          else {
            expect("error" in read).toBe(true);
            expect("error" in read && read.error).toContain(file);
          }
          expect(workerdArchiveArgs(archives)).toEqual([
            "--build-context",
            `workerd-archives=${archives}`,
            "--build-arg",
            "EXECUTOR_WORKERD_ARCHIVES=/workerd-archives",
          ]);
          expect(workerdArchiveArgs("")).toEqual([]);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 40 },
  ),
});
