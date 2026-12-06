import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Path, Schema } from "effect";
import {
  baseImagesKey,
  baseOnlyImages,
  headImagesHeld,
  machineInputKeys,
  machineInputOutcome,
} from "../src/implementation/machine-inputs.ts";
import declarations from "./machine-inputs.verifies.ts";

const Byte = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }));

const files = {
  "package.json": "browser",
  "packages/telemetry/collector/rust-toolchain.toml": "toolchain",
  "packages/telemetry/collector/src/main.rs": "collector",
  "packages/telemetry/scripts/build-collector.ts": "collector",
  "apps/hosted/self-host/workerd.json": "workerd",
  "apps/hosted/self-host/native/main.go": "images",
  "apps/hosted/self-host/scripts/package-system.sh": "images",
  "apps/hosted/self-host/src/server.ts": "none",
  "journeys/test/a.journey.ts": "none",
} as const;
type File = keyof typeof files;
const Change = Schema.Literals(["nothing", ...(Object.keys(files) as Array<File>)]);

const contentOf = (file: File, bytes: string, changed: boolean) => {
  const suffix = changed ? "-moved" : "";
  if (file === "package.json")
    return JSON.stringify({ devDependencies: { playwright: `1.63.0${suffix}` } });
  if (file === "packages/telemetry/collector/rust-toolchain.toml")
    return `[toolchain]\nchannel = "1.100.0${suffix}"\n`;
  return `${bytes}${suffix}`;
};

const writeCheckout = (root: string, dockerfile: string, bytes: string, change: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const file of Object.keys(files) as Array<File>) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
      yield* fs.writeFileString(path.join(root, file), contentOf(file, bytes, change === file));
    }
    yield* fs.writeFileString(path.join(root, "apps/hosted/self-host/Dockerfile"), dockerfile);
  });

tests(declarations, {
  "keys-follow-pins-not-checkouts": property(
    {
      bytes: Schema.Array(Byte).check(Schema.isBetweenLength(0, 16)),
      change: Change,
      depth: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
    },
    ({ bytes, change, depth }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dockerfile = yield* fs.readFileString(
            yield* path.fromFileUrl(
              new URL("../../apps/hosted/self-host/Dockerfile", import.meta.url),
            ),
          );
          const text = bytes.map((byte) => byte.toString(16)).join("");
          const one = yield* fs.makeTempDirectoryScoped({ prefix: "inputs-after-" });
          const other = path.join(
            yield* fs.makeTempDirectoryScoped({ prefix: "inputs-before-" }),
            ...Array.from({ length: depth }, (_, index) => `journeys-base-build-${index}`),
            "checkout",
          );
          yield* writeCheckout(one, dockerfile, text, "nothing");
          yield* writeCheckout(other, dockerfile, text, change);
          const was = machineInputKeys(one);
          const is = machineInputKeys(other);
          const moved = change === "nothing" ? "none" : files[change];
          const expected = new Set<string>(
            moved === "none" ? [] : moved === "toolchain" ? ["toolchain", "collector"] : [moved],
          );
          if (moved === "collector" || moved === "toolchain") expected.add("images");
          for (const name of Object.keys(was) as Array<keyof typeof was>)
            expect([name, was[name] !== is[name]]).toEqual([name, expected.has(name)]);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 40 },
  ),
  "the-base-side-is-given-the-images-only-it-needs": property(
    {
      base: Schema.Literals(["the head's", "another final base", "another Go"]),
      sameFiles: Schema.Boolean,
    },
    ({ base, sameFiles }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const head = yield* fs.readFileString(
          yield* path.fromFileUrl(
            new URL("../../apps/hosted/self-host/Dockerfile", import.meta.url),
          ),
        );
        const baseDockerfile =
          base === "another final base"
            ? head.replace(
                /^FROM gcr\.io\/distroless\/cc-debian12@sha256:[0-9a-f]+$/mu,
                "FROM gcr.io/distroless/cc-debian12:latest",
              )
            : base === "another Go"
              ? head.replace(
                  "FROM golang:1.27.2-bookworm@sha256:5cf287a799e6b94384bad13d16b14904c531f51ba65792237e122ce42b392f61 AS native",
                  "FROM golang:1.28.0-bookworm AS native",
                )
              : head;
        expect(baseDockerfile !== head).toBe(base !== "the head's");
        const images = baseOnlyImages({
          baseDockerfile,
          headDockerfile: head,
          sameFiles: () => sameFiles,
        });
        const held = headImagesHeld(head);
        for (const image of images) expect([image, held.has(image)]).toEqual([image, false]);
        if (base === "the head's" && sameFiles) expect(images).toEqual([]);
        else {
          expect(images).toContain(
            "debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e",
          );
          expect(images).toContain(
            "oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d",
          );
          expect(images).toContain(
            base === "another Go"
              ? "golang:1.28.0-bookworm"
              : "golang:1.27.2-bookworm@sha256:5cf287a799e6b94384bad13d16b14904c531f51ba65792237e122ce42b392f61",
          );
        }
        if (base === "another final base")
          expect(images).toContain("gcr.io/distroless/cc-debian12:latest");
        expect(images).not.toContain(
          "busybox:latest@sha256:a46257e06c82ad85242d0d38077d0a52d9896389ca60a1a59d3463db586e5fa4",
        );
        expect(images).not.toContain(
          "node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c",
        );
        expect(baseImagesKey(images) === "").toBe(images.length === 0);
        expect(baseImagesKey(images)).toBe(baseImagesKey([...images]));
      }).pipe(Effect.provide(NodeServices.layer)),
    { runs: 24 },
  ),
  "the-record-says-what-was-saved": property(
    {
      found: Schema.Boolean,
      made: Schema.Literals(["", "made", "failed"]),
      saved: Schema.Literals(["", "success", "failure", "skipped"]),
    },
    ({ found, made, saved }) =>
      Effect.sync(() => {
        const outcome = machineInputOutcome({ found, made, saved });
        const savedNow = !found && made === "made" && saved === "success";
        expect(outcome === "already saved" || outcome === "saved by this job").toBe(
          found || savedNow,
        );
        expect(outcome === "saved by this job").toBe(savedNow);
      }),
    { runs: 24 },
  ),
});
