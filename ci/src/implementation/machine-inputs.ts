import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  allStagesDigest,
  dockerfileStages,
  imageStageNames,
  imagesForBuild,
  stageInputs,
} from "../../../apps/hosted/self-host/scripts/image-stages.ts";
import { dockerfileImages, suiteImages } from "../../../lab/src/contracts/images.ts";

const repository = join(import.meta.dirname, "..", "..", "..");
const runner = `${process.env.RUNNER_OS ?? process.platform}-${process.env.RUNNER_ARCH ?? process.arch}`;

const filesUnder = (root: string, path: string): ReadonlyArray<string> => {
  const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
  if (stat === undefined) return [];
  if (!stat.isDirectory()) return [path];
  return readdirSync(join(root, path))
    .filter((name) => name !== "target" && name !== "node_modules")
    .toSorted()
    .flatMap((name) => filesUnder(root, join(path, name)));
};

const digestOf = (root: string, paths: ReadonlyArray<string>) => {
  const hash = createHash("sha256");
  for (const file of paths.flatMap((path) => filesUnder(root, path)))
    hash.update(
      `${file}\0${createHash("sha256")
        .update(readFileSync(join(root, file)))
        .digest("hex")}\n`,
    );
  return hash.digest("hex");
};

const playwright = (root: string): string => {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    readonly devDependencies?: Readonly<Record<string, string>>;
  };
  const version = manifest.devDependencies?.playwright;
  if (version === undefined) throw new Error("package.json pins no playwright");
  return version;
};

const installedPackages = () => {
  const listed = spawnSync("dpkg-query", ["-W", "-f", "${Package} ${Version} ${Architecture}\\n"], {
    encoding: "utf8",
  });
  if (listed.status !== 0) return "no-dpkg";
  return createHash("sha256").update(listed.stdout.split("\n").toSorted().join("\n")).digest("hex");
};

const toolchain = (root: string) => {
  const channel = /^channel\s*=\s*"([^"]+)"/mu.exec(
    readFileSync(join(root, "packages/telemetry/collector/rust-toolchain.toml"), "utf8"),
  )?.[1];
  if (channel === undefined) throw new Error("rust-toolchain.toml names no channel");
  const triple =
    process.arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu";
  return `${channel}-${triple}`;
};

export const machineInputKeys = (root = repository) => ({
  browser: `playwright-${process.env.RUNNER_OS ?? process.platform}-${process.env.RUNNER_ARCH ?? process.arch}-${playwright(root)}`,
  toolchain: toolchain(root),
  collector: `collector-v4-${runner}-${digestOf(root, [
    "packages/telemetry/collector",
    "packages/telemetry/scripts/build-collector.ts",
  ])}`,
  ffmpeg: `ffmpeg-debs-v1-${runner}-${installedPackages()}`,
  images_prefix: `self-host-inputs-v2-${runner}-`,
  workerd: `workerd-v2-${runner}-${digestOf(root, ["apps/hosted/self-host/workerd.json"])}`,
  images: `self-host-inputs-v2-${runner}-${createHash("sha256")
    .update(`${allStagesDigest(root, process.arch)}\0${suiteImages.join("\0")}`)
    .digest("hex")}`,
});

const stagesIn = (dockerfile: string) => {
  const stages = dockerfileStages(dockerfile);
  return imageStageNames.filter((stage) => stages.has(stage));
};

export const headImagesHeld = (headDockerfile: string) =>
  new Set([...imagesForBuild(headDockerfile, new Set(stagesIn(headDockerfile))), ...suiteImages]);

export const baseOnlyImages = (input: {
  readonly baseDockerfile: string;
  readonly headDockerfile: string;
  readonly sameFiles: (paths: ReadonlyArray<string>) => boolean;
}): ReadonlyArray<string> => {
  const shared = new Set(
    input.baseDockerfile === input.headDockerfile
      ? stagesIn(input.baseDockerfile).filter((stage) =>
          input.sameFiles(stageInputs(input.baseDockerfile, stage).files),
        )
      : [],
  );
  const held = headImagesHeld(input.headDockerfile);
  const needed =
    shared.size === 0
      ? dockerfileImages(input.baseDockerfile)
      : imagesForBuild(input.baseDockerfile, shared);
  return [...new Set(needed)].filter((image) => !held.has(image)).toSorted();
};

export const baseImagesKey = (images: ReadonlyArray<string>) =>
  images.length === 0
    ? ""
    : `self-host-base-images-v1-${runner}-${createHash("sha256").update(images.join("\n")).digest("hex")}`;

export const machineInputOutcome = (step: {
  readonly found: boolean;
  readonly made: string;
  readonly saved: string;
}) =>
  step.found
    ? "already saved"
    : step.made === "failed"
      ? "missing: could not be made"
      : step.made === "made" && step.saved === "success"
        ? "saved by this job"
        : step.made === "made"
          ? "missing: made, but the save failed"
          : "missing";

export const recordMachineInputs = (file: string) => {
  const caches = ["browser", "collector", "ffmpeg", "workerd", "images", "base_images"].map(
    (name) => {
      const read = (part: string) => process.env[`${name.toUpperCase()}_${part}`] ?? "";
      return {
        cache: name,
        key: read("KEY"),
        outcome:
          name === "base_images" && read("KEY") === ""
            ? "not needed: the base side builds from images the head's caches hold"
            : machineInputOutcome({
                found: read("FOUND") === "true",
                made: read("MADE"),
                saved: read("SAVED"),
              }),
      };
    },
  );
  const bun = (() => {
    try {
      const [line, saved] = readFileSync(
        join(process.env.RUNNER_TEMP ?? "", "bun-archive.txt"),
        "utf8",
      ).split("\n");
      const [key, hit] = line!.split(" ");
      return {
        cache: "bun",
        key: key ?? "",
        outcome:
          hit === "true"
            ? "already saved"
            : saved === "saved success"
              ? "saved by this job"
              : "missing",
      };
    } catch {
      return { cache: "bun", key: "", outcome: "missing: the Bun step did not run" };
    }
  })();
  const all = [bun, ...caches];
  const written = {
    schema: "executor-machine-inputs/v1",
    run: process.env.GITHUB_RUN_ID ?? "",
    ref: process.env.GITHUB_REF ?? "",
    sha: process.env.GITHUB_SHA ?? "",
    caches: all,
  };
  writeFileSync(file, `${JSON.stringify(written, null, 2)}\n`);
  const summary = [
    "### Machine inputs",
    "",
    `Caches for ${written.ref} at ${written.sha.slice(0, 10)}: one job saves each.`,
    "",
    "| Cache | Key | Outcome |",
    "| --- | --- | --- |",
    ...all.map((entry) => `| ${entry.cache} | \`${entry.key}\` | ${entry.outcome} |`),
  ].join("\n");
  if (process.env.GITHUB_STEP_SUMMARY !== undefined)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  process.stdout.write(`${summary}\n`);
  if (all.some((entry) => entry.outcome.startsWith("missing"))) process.exitCode = 1;
};
