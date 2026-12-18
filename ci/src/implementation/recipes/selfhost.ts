import { Effect, FileSystem, Path, Schedule, Schema } from "effect";
import { scanNatives } from "../binaries.ts";
import { failure, noCheck, type BuildContext, type CheckContext, type Recipe } from "../recipe.ts";
import { copyTree } from "../store-local.ts";
import {
  dockerArch,
  imageArchitectures,
  pins,
  productId,
  target,
  type ImageArchitecture,
} from "../targets.ts";
import { releaseAnalytics } from "./cli.ts";
import { appsFramework, appsVendorSets, jsInputs, placeInTree } from "./js.ts";
import { collector } from "./collector.ts";

const recipeFile = "ci/src/implementation/recipes/selfhost.ts";

export const selfhostWeb = productId("selfhost-web");
export const selfhostRuntime = (arch: ImageArchitecture) => productId("selfhost-runtime", arch);
export const selfhostHost = (arch: ImageArchitecture) => productId("selfhost-host", arch);
export const selfhostSystem = (arch: ImageArchitecture) => productId("selfhost-system", arch);
export const image = (arch: ImageArchitecture) => productId("image", arch);

export const imageName = "ghcr.io/usefulsoftwareco/executor-selfhost";
export const imageArchive = (version: string, arch: ImageArchitecture) =>
  `executor-selfhost-${version}-${dockerArch(arch)}.oci.tar`;

const selfhostSources = [...jsInputs, "apps/hosted/**", recipeFile];

const webRecipe: Recipe = {
  id: selfhostWeb,
  target: "neutral",
  versioned: false,
  needsSigning: false,
  buildsOn: ["linux", "darwin"],
  sources: selfhostSources,
  needs: [],
  values: {},
  outputs: () => [{ path: "dist", role: "intermediate", kind: "tree" }],
  writesSourceTree: true,
  build: (context) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* context.run("bun", ["run", "--cwd", "apps/hosted/self-host/web", "build"], {
        cwd: context.root,
        env: { EXECUTOR_ENVIRONMENT: "self-host" },
      });
      yield* fs.copy(
        path.join(context.root, "apps/hosted/self-host/web/dist"),
        path.join(context.out, "dist"),
      );
    }).pipe(failure(context)),
  check: noCheck,
};

const runtimeRecipe = (arch: ImageArchitecture): Recipe => ({
  id: selfhostRuntime(arch),
  target: arch,
  versioned: false,
  needsSigning: false,
  buildsOn: ["linux", "darwin"],
  sources: selfhostSources,
  needs: [selfhostWeb, appsFramework, appsVendorSets],
  values: {},
  outputs: () => [{ path: "build", role: "intermediate", kind: "tree" }],
  writesSourceTree: true,
  build: (context) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* placeInTree(
        context,
        path.join(context.product(selfhostWeb), "dist"),
        "apps/hosted/self-host/web/dist",
      );
      yield* placeInTree(
        context,
        path.join(context.product(appsFramework), "dist"),
        "packages/apps/dist",
      );
      yield* context.run("bun", ["run", "--cwd", "apps/hosted/self-host", "package:runtime"], {
        cwd: context.root,
        env: { EXECUTOR_TARGET_ARCH: target(arch).arch, EXECUTOR_ENVIRONMENT: "self-host" },
      });
      const destination = path.join(context.out, "build/apps/hosted/self-host/dist/workerd");
      yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
      yield* copyTree(path.join(context.root, "apps/hosted/self-host/dist/workerd"), destination);
      yield* copyTree(
        path.join(context.product(appsVendorSets), "vendor"),
        path.join(destination, "apps-host-shipped/vendor"),
      );
      yield* context.run("chmod", ["-R", "u=rwX,go=rX", destination]);
    }).pipe(failure(context)),
  check: (context) => nativeCheck(context, "build", arch),
});

const nativeCheck = (context: CheckContext, relative: string, arch: ImageArchitecture) =>
  Effect.gen(function* () {
    const paths = yield* Path.Path;
    const scan = yield* scanNatives(paths.join(context.files, relative), target(arch));
    if (scan.foreign.length > 0)
      return yield* context.fail(`Not ${arch}: ${scan.foreign.slice(0, 10).join(", ")}`);
    if (scan.natives === 0) return yield* context.fail(`No native binary in ${relative}`);
    return { "native binaries": String(scan.natives), formats: JSON.stringify(scan.byFormat) };
  }).pipe(failure(context));

const hostRecipe = (arch: ImageArchitecture): Recipe => ({
  id: selfhostHost(arch),
  target: arch,
  versioned: false,
  needsSigning: false,
  buildsOn: ["linux"],
  sources: ["apps/hosted/self-host/native/**", recipeFile],
  needs: [],
  values: { builder: pins.goImage },
  outputs: () => [
    { path: "executor-host", role: "intermediate", kind: "file" },
    { path: "licenses", role: "intermediate", kind: "tree" },
    { path: "usr", role: "intermediate", kind: "tree" },
  ],
  writesSourceTree: false,
  build: (context) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const source = paths.join(context.scratch, "native");
      yield* copyTree(paths.join(context.root, "apps/hosted/self-host/native"), source);
      const user = (yield* context.capture("id", ["-u"])).trim();
      const group = (yield* context.capture("id", ["-g"])).trim();
      const cache = paths.join(context.scratch, "go");
      yield* fs.makeDirectory(cache);
      yield* context.run("docker", [
        "run",
        "--rm",
        "--user",
        `${user}:${group}`,
        "-e",
        "CGO_ENABLED=0",
        "-e",
        `GOARCH=${dockerArch(arch)}`,
        "-e",
        "GOOS=linux",
        "-e",
        "HOME=/work/go",
        "-e",
        "GOCACHE=/work/go/cache",
        "-e",
        "GOPATH=/work/go/path",
        "-e",
        "GOFLAGS=-buildvcs=false -modcacherw",
        "-v",
        `${source}:/work/src`,
        "-v",
        `${cache}:/work/go`,
        "-v",
        `${context.out}:/out`,
        "-w",
        "/work/src",
        pins.goImage,
        "sh",
        "-ec",
        [
          // external: a test binary built for another architecture cannot run here.
          "env -u GOARCH go vet ./...",
          "env -u GOARCH go test -count=1 ./...",
          "go build -trimpath -ldflags='-s -w' -o /out/executor-host .",
          `go list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Dir}}{{end}}{{end}}' . | sort -u | while read -r module directory; do mkdir -p "/out/licenses/$module" && cp "$directory"/LICENSE* "/out/licenses/$module/"; done`,
          "mkdir -p /out/usr/local/go && cp /usr/local/go/LICENSE /out/usr/local/go/LICENSE",
          "chmod -R u+w /out",
        ].join("\n"),
      ]);
    }).pipe(failure(context)),
  check: (context) => nativeCheck(context, "executor-host", arch),
});

const systemRecipe = (arch: ImageArchitecture): Recipe => ({
  id: selfhostSystem(arch),
  target: arch,
  versioned: false,
  needsSigning: false,
  buildsOn: ["linux"],
  sources: [
    "apps/hosted/self-host/Dockerfile",
    "apps/hosted/self-host/scripts/package-system.sh",
    recipeFile,
  ],
  needs: [],
  values: { base: pins.debianImage },
  outputs: () => [{ path: "runtime", role: "intermediate", kind: "tree" }],
  writesSourceTree: false,
  build: (context) =>
    Effect.gen(function* () {
      const paths = yield* Path.Path;
      const exported = paths.join(context.scratch, "system");
      yield* context.run("docker", [
        "buildx",
        "build",
        "--platform",
        `linux/${dockerArch(arch)}`,
        "--target",
        "system",
        "-f",
        paths.join(context.root, "apps/hosted/self-host/Dockerfile"),
        "--output",
        `type=local,dest=${exported}`,
        context.root,
      ]);
      yield* copyTree(paths.join(exported, "runtime"), paths.join(context.out, "runtime"));
    }).pipe(failure(context)),
  check: (context) => nativeCheck(context, "runtime", arch),
});

const contextDirectory = (context: BuildContext, arch: ImageArchitecture) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const base = paths.join(context.scratch, "contexts");
    const collected = paths.join(base, "collector/build/packages/telemetry/dist/collector");
    yield* fs.makeDirectory(collected, { recursive: true });
    for (const name of ["executor-collector", "NOTICE", "cargo-packages.txt", "licenses"])
      yield* copyTree(
        paths.join(context.product(collector(arch)), name),
        paths.join(collected, name),
      );
    const native = paths.join(base, "native");
    yield* fs.makeDirectory(native, { recursive: true });
    for (const name of ["executor-host", "licenses", "usr"])
      yield* copyTree(
        paths.join(context.product(selfhostHost(arch)), name),
        paths.join(native, name),
      );
    yield* context.run("chmod", ["-R", "u+rwX,go+rX,go-w", base]);
    return {
      build: context.product(selfhostRuntime(arch)),
      collector: paths.join(base, "collector"),
      native,
      system: context.product(selfhostSystem(arch)),
    };
  });

const OciIndex = Schema.Struct({
  manifests: Schema.NonEmptyArray(Schema.Struct({ digest: Schema.String })),
});

const imageRecipe = (arch: ImageArchitecture): Recipe => ({
  id: image(arch),
  target: arch,
  versioned: true,
  needsSigning: false,
  buildsOn: ["linux"],
  sources: ["apps/hosted/self-host/Dockerfile", "apps/hosted/self-host/entrypoint.sh", recipeFile],
  needs: [selfhostRuntime(arch), selfhostHost(arch), selfhostSystem(arch), collector(arch)],
  values: {
    analytics: releaseAnalytics() === undefined ? "none" : "set",
    sourceDateEpoch: pins.sourceDateEpoch,
  },
  outputs: (version) => [
    { path: imageArchive(version, arch), role: "image-archive", kind: "file" },
  ],
  writesSourceTree: false,
  build: (context) =>
    Effect.gen(function* () {
      const paths = yield* Path.Path;
      const version = context.version ?? (yield* context.fail("no version"));
      const contexts = yield* contextDirectory(context, arch);
      const analytics = releaseAnalytics();
      const archive = paths.join(context.out, imageArchive(version, arch));
      yield* context.run(
        "docker",
        [
          "buildx",
          "build",
          "--platform",
          `linux/${dockerArch(arch)}`,
          "-f",
          paths.join(context.root, "apps/hosted/self-host/Dockerfile"),
          ...Object.entries(contexts).flatMap(([name, directory]) => [
            "--build-context",
            `${name}=${directory}`,
          ]),
          "--build-arg",
          `EXECUTOR_BUILD_VERSION=${version}`,
          "--build-arg",
          `SOURCE_DATE_EPOCH=${pins.sourceDateEpoch}`,
          ...(analytics === undefined
            ? []
            : [
                "--build-arg",
                `EXECUTOR_POSTHOG_PUBLIC_KEY=${analytics.key}`,
                "--build-arg",
                `EXECUTOR_POSTHOG_HOST=${analytics.host}`,
              ]),
          "--provenance=false",
          "--output",
          `type=oci,dest=${archive},rewrite-timestamp=true,name=${imageName}:${version}`,
          context.root,
        ],
        { env: { SOURCE_DATE_EPOCH: pins.sourceDateEpoch } },
      );
      const listed = yield* context.capture("tar", ["-xOf", archive, "index.json"]);
      const index = Schema.decodeUnknownSync(Schema.fromJsonString(OciIndex))(listed);
      return { manifest: index.manifests[0].digest, tag: `${imageName}:${version}` };
    }).pipe(failure(context)),
  check: (context) => checkImage(context, arch),
});

const OciIndexEntries = Schema.Struct({
  manifests: Schema.Array(Schema.Struct({ digest: Schema.String, mediaType: Schema.String })),
});
const OciManifest = Schema.Struct({ config: Schema.Struct({ digest: Schema.String }) });
const OciConfig = Schema.Struct({
  architecture: Schema.String,
  config: Schema.Struct({ Env: Schema.optional(Schema.Array(Schema.String)) }),
});

const readOciConfig = (context: CheckContext, archive: string) =>
  Effect.gen(function* () {
    const member = (name: string) => context.capture("tar", ["-xOf", archive, name]);
    const blob = (digest: string) => member(`blobs/${digest.replace(":", "/")}`);
    let index = Schema.decodeUnknownSync(Schema.fromJsonString(OciIndexEntries))(
      yield* member("index.json"),
    );
    let entry = index.manifests[0];
    while (entry !== undefined && entry.mediaType.includes("index")) {
      index = Schema.decodeUnknownSync(Schema.fromJsonString(OciIndexEntries))(
        yield* blob(entry.digest),
      );
      entry = index.manifests[0];
    }
    if (entry === undefined) return yield* context.fail("The image archive holds no manifest");
    const manifest = Schema.decodeUnknownSync(Schema.fromJsonString(OciManifest))(
      yield* blob(entry.digest),
    );
    return Schema.decodeUnknownSync(Schema.fromJsonString(OciConfig))(
      yield* blob(manifest.config.digest),
    );
  });

const checkImage = (context: CheckContext, arch: ImageArchitecture) =>
  Effect.gen(function* () {
    const paths = yield* Path.Path;
    const version = context.version ?? (yield* context.fail("no version"));
    const archive = paths.join(context.files, imageArchive(version, arch));
    const config = yield* readOciConfig(context, archive);
    const env = config.config.Env ?? [];
    const facts: Record<string, string> = {
      "image config": `${config.architecture} ${JSON.stringify(env).slice(0, 180)}`,
    };
    if (config.architecture !== dockerArch(arch))
      return yield* context.fail(`The image is ${config.architecture}, not ${dockerArch(arch)}`);
    if (!env.includes(`EXECUTOR_BUILD_VERSION=${version}`))
      return yield* context.fail(`The image does not set EXECUTOR_BUILD_VERSION=${version}`);
    if (arch !== "linux-x64") return { ...facts, run: "not run here: another architecture" };
    const loaded = (yield* context.capture("docker", ["load", "--input", archive])).trim();
    const listed = (yield* context.capture("docker", [
      "images",
      "--quiet",
      `${imageName}:${version}`,
    ])).trim();
    const reference =
      /Loaded image(?: ID)?: (\S+)/u.exec(loaded)?.[1] ??
      (listed === "" ? undefined : `${imageName}:${version}`);
    if (reference === undefined)
      return {
        ...facts,
        run: "not run here: this Docker loaded no image from the archive; the release's verification runs the pushed image",
      };
    const cleanup = context
      .run("docker", ["image", "rm", "--force", reference])
      .pipe(Effect.ignore);
    return yield* Effect.gen(function* () {
      return { ...facts, ...(yield* runImage(context, reference, version)) };
    }).pipe(Effect.ensuring(cleanup));
  }).pipe(failure(context));

const runImage = (context: CheckContext, reference: string, version: string) =>
  Effect.gen(function* () {
    const secret = Array.from(
      { length: 64 },
      (_, index) => "0123456789abcdef"[(index * 7) % 16],
    ).join("");
    const container = (yield* context.capture("docker", [
      "run",
      "--detach",
      "--publish",
      "127.0.0.1::4400",
      "--env",
      "BETTER_AUTH_URL=http://127.0.0.1:4400",
      "--env",
      `BETTER_AUTH_SECRET=${secret}`,
      "--env",
      `EXECUTOR_ENCRYPTION_KEY=${secret}`,
      reference,
    ])).trim();
    const stop = context.run("docker", ["rm", "--force", container]).pipe(Effect.ignore);
    return yield* Effect.gen(function* () {
      const port = (yield* context.capture("docker", ["port", container, "4400/tcp"]))
        .trim()
        .split(":")
        .at(-1);
      const headers = yield* context
        .capture("curl", [
          "--silent",
          "--fail",
          "--max-time",
          "5",
          "--dump-header",
          "-",
          "--output",
          "/dev/null",
          `http://127.0.0.1:${port}/health`,
        ])
        .pipe(
          Effect.flatMap((text) =>
            /executor-build/iu.test(text)
              ? Effect.succeed(text)
              : Effect.fail(context.fail(`no answer yet: ${text}`)),
          ),
          Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 60 }),
        );
      const build = /^executor-build:\s*(\S+)/imu.exec(headers)?.[1];
      if (build !== version)
        return yield* context.fail(`/health answered with build ${build ?? "none"}`);
      const health = (yield* context.capture("docker", [
        "exec",
        container,
        "executor-host",
        "health",
      ])).trim();
      return {
        "/health executor-build": build,
        "executor-host health": health === "" ? "ok" : health,
      };
    }).pipe(Effect.ensuring(stop));
  });

export const selfhostRecipes: ReadonlyArray<Recipe> = [
  webRecipe,
  ...imageArchitectures.flatMap((arch) => [
    runtimeRecipe(arch),
    hostRecipe(arch),
    systemRecipe(arch),
    imageRecipe(arch),
  ]),
];
