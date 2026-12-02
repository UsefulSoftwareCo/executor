import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Path, Schema } from "effect";
import {
  dockerfilePath,
  imageStageNames,
  imagesForBuild,
  stageRegistry,
  stageTag,
  givenStages,
  pinnedTag,
  takesPackageCache,
} from "../../apps/hosted/self-host/scripts/image-stages.ts";
import {
  cacheEntriesFor,
  packagesForInstall,
  parseLock,
} from "../../apps/hosted/self-host/scripts/image-packages.ts";
import { givenInputArgs } from "../src/implementation/self-host.ts";
import declarations from "./self-host-inputs.verifies.ts";

const Byte = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }));

const stageFiles = {
  "collector-out": [
    "packages/telemetry/collector/Cargo.toml",
    "packages/telemetry/collector/src/main.rs",
    "packages/telemetry/scripts/build-collector.ts",
  ],
  "native-out": ["apps/hosted/self-host/native/go.mod", "apps/hosted/self-host/native/main.go"],
  "system-out": ["apps/hosted/self-host/scripts/package-system.sh"],
} as const;
const elsewhere = ["apps/hosted/self-host/src/server.ts", "packages/apps/src/index.ts"] as const;

const Change = Schema.Literals([
  "nothing",
  "dockerfile",
  ...Object.values(stageFiles).flat(),
  ...elsewhere,
  "packages/telemetry/collector/target/debug/build.log",
]);

const dockerfileText = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.readFileString(
    yield* path.fromFileUrl(new URL(`../../${dockerfilePath}`, import.meta.url)),
  );
});

const writeCheckout = (
  root: string,
  dockerfile: string,
  contents: Uint8Array,
  change: typeof Change.Type,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files = [
      ...Object.values(stageFiles).flat(),
      ...elsewhere,
      "packages/telemetry/collector/target/debug/build.log",
    ];
    for (const file of files) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
      yield* fs.writeFile(
        path.join(root, file),
        change === file ? new Uint8Array([...contents, 1]) : contents,
      );
    }
    yield* fs.makeDirectory(path.dirname(path.join(root, dockerfilePath)), { recursive: true });
    yield* fs.writeFileString(
      path.join(root, dockerfilePath),
      change === "dockerfile" ? `${dockerfile}\n# moved\n` : dockerfile,
    );
  });

tests(declarations, {
  "a-stage-is-named-by-its-inputs": property(
    {
      contents: Schema.Array(Byte).check(Schema.isBetweenLength(0, 24)),
      change: Change,
    },
    ({ contents, change }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dockerfile = yield* dockerfileText;
          const before = yield* fs.makeTempDirectoryScoped({ prefix: "stages-a-" });
          const after = yield* fs.makeTempDirectoryScoped({ prefix: "stages-b-" });
          const bytes = new Uint8Array(contents);
          yield* writeCheckout(before, dockerfile, bytes, "nothing");
          yield* writeCheckout(after, dockerfile, bytes, change);
          const expected = new Set<string>(
            change === "dockerfile"
              ? imageStageNames
              : Object.entries(stageFiles).flatMap(([stage, files]) =>
                  (files as ReadonlyArray<string>).includes(change) ? [stage] : [],
                ),
          );
          for (const stage of imageStageNames) {
            const was = stageTag(before, stage, "x64");
            const is = stageTag(after, stage, "x64");
            expect(was.startsWith(`${stageRegistry}/${stage}:`)).toBe(true);
            expect([stage, was !== is]).toEqual([stage, expected.has(stage)]);
          }
          expect(stageRegistry.endsWith(".invalid")).toBe(true);
          expect(stageTag(before, "native-out", "arm64")).not.toBe(
            stageTag(before, "native-out", "x64"),
          );
          expect(path.isAbsolute(before)).toBe(true);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 40 },
  ),
  "a-build-asks-only-for-images-it-still-reads": property(
    {
      given: Schema.Array(Schema.Literals(imageStageNames)).check(Schema.isBetweenLength(0, 4)),
      packages: Schema.Boolean,
    },
    ({ given, packages }) =>
      Effect.gen(function* () {
        const dockerfile = yield* dockerfileText;
        const stages = new Set<string>(given);
        const images = imagesForBuild(dockerfile, stages);
        const expected = [
          "gcr.io/distroless/cc-debian12@sha256:e5d81ddde149641e2a9ba55be4545bc125c67de07508b03ba4c22e6eb0ded5aa",
          ...(stages.has("system-out")
            ? []
            : [
                "debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e",
              ]),
          ...(stages.has("native-out")
            ? []
            : [
                "golang:1.27.2-bookworm@sha256:5cf287a799e6b94384bad13d16b14904c531f51ba65792237e122ce42b392f61",
              ]),
          ...(stages.has("build-tools") && stages.has("collector-out")
            ? []
            : [
                "node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c",
              ]),
          ...(stages.has("build-tools")
            ? []
            : [
                "oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d",
              ]),
        ].toSorted();
        expect(images).toEqual(expected);
        for (const image of expected)
          expect([
            image,
            pinnedTag(image)?.startsWith(`${stageRegistry}/pinned/`) ?? false,
          ]).toEqual([image, image.includes("@sha256:")]);
        const named = [...stages].map((stage) => ({ stage, tag: `${stageRegistry}/${stage}:k` }));
        expect(givenInputArgs(named, packages ? "/cache" : undefined)).toEqual([
          ...named.flatMap(({ stage, tag }) => [
            "--build-context",
            `${stage}=docker-image://${tag}`,
          ]),
          ...(packages
            ? ["--build-context", "bun-cache=/cache", "--build-arg", "EXECUTOR_PACKAGES=cache"]
            : []),
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
    { runs: 30 },
  ),
  "an-older-dockerfile-is-given-only-what-it-names": property(
    {
      without: Schema.Array(Schema.Literals([...imageStageNames, "packages-cache"])).check(
        Schema.isBetweenLength(0, 5),
      ),
    },
    ({ without }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const missing = new Set<string>(without);
          const blocks = (yield* dockerfileText).split(/\n(?=FROM )/u);
          const kept = blocks
            .filter((block) => {
              const name = /^FROM\s+\S+\s+AS\s+(\S+)/u.exec(block)?.[1];
              return name === undefined || !missing.has(name);
            })
            .join("\n");
          const checkout = yield* fs.makeTempDirectoryScoped({ prefix: "older-dockerfile-" });
          yield* fs.makeDirectory(path.dirname(path.join(checkout, dockerfilePath)), {
            recursive: true,
          });
          yield* fs.writeFileString(path.join(checkout, dockerfilePath), kept);
          const given = givenStages(checkout, "x64", () => "sha256:on-this-machine").map(
            ({ stage }) => stage,
          );
          expect(given).toEqual(imageStageNames.filter((stage) => !missing.has(stage)));
          expect(takesPackageCache(kept)).toBe(!missing.has("packages-cache"));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 30 },
  ),
  "the-install-is-given-what-bun-lock-resolves": property(
    {
      aliased: Schema.Boolean,
      nested: Schema.Boolean,
      prerelease: Schema.Boolean,
      viaWorkspace: Schema.Boolean,
    },
    ({ aliased, nested, prerelease, viaWorkspace }) =>
      Effect.sync(() => {
        const version = prerelease ? "2.0.1-rc.20" : "2.0.1";
        const target = aliased ? "h3-v2" : "h3";
        const lock = parseLock(
          JSON.stringify({
            workspaces: {
              "": { name: "root", devDependencies: { vitest: "5.0.1" } },
              "apps/hosted/self-host": {
                name: "@executor-js/hosted-self-host",
                dependencies: viaWorkspace
                  ? { "@executor-js/sdk": "workspace:*" }
                  : { server: "1.0.0" },
              },
              "packages/sdk": { name: "@executor-js/sdk", dependencies: { server: "1.0.0" } },
              "apps/docs": { name: "docs", dependencies: { astro: "7.0.0" } },
            },
            packages: {
              server: [
                "server@1.0.0",
                "",
                { dependencies: { [target]: version, "@scope/x": "1" } },
                "sha",
              ],
              [nested ? "server/@scope/x" : "@scope/x"]: ["@scope/x@1.0.0", "", {}, "sha"],
              [target]: [`h3@${version}`, "", { dependencies: { uncrypto: "^0.1.3" } }, "sha"],
              uncrypto: ["uncrypto@0.1.3", "", {}, "sha"],
              vitest: ["vitest@5.0.1", "", { dependencies: { tinypool: "1" } }, "sha"],
              tinypool: ["tinypool@1.0.0", "", {}, "sha"],
              astro: ["astro@7.0.0", "", {}, "sha"],
            },
          }),
        );
        const names = packagesForInstall(lock, ["@executor-js/hosted-self-host"]);
        expect([...names].toSorted()).toEqual(["@scope/x", "h3", "server", "uncrypto"]);
        const stored = prerelease ? "2.0.1-8bc09c44e267e26f" : version;
        const entries = [
          `h3@${stored}@@@1`,
          "h3@1.15.11@@@1",
          "h3",
          "@scope/x@1.0.0@@@1",
          "server@1.0.0@@@1",
          "uncrypto@0.1.3@@@1",
          "tinypool@1.0.0@@@1",
          "astro@7.0.0@@@1",
        ];
        expect([...cacheEntriesFor(entries, names)].toSorted()).toEqual(
          [
            `h3@${stored}@@@1`,
            "h3@1.15.11@@@1",
            "@scope/x@1.0.0@@@1",
            "server@1.0.0@@@1",
            "uncrypto@0.1.3@@@1",
          ].toSorted(),
        );
      }),
    { runs: 16 },
  ),
});
