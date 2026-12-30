import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join, relative } from "node:path";

export const dockerfilePath = "apps/hosted/self-host/Dockerfile";

export const stageRegistry = "executor-stage.invalid";

export const imageStageNames = [
  "build-tools",
  "collector-out",
  "native-out",
  "system-out",
] as const;
export type ImageStage = (typeof imageStageNames)[number];

type Stage = {
  readonly images: Set<string>;
  readonly stages: Set<string>;
  readonly files: Set<string>;
};

export const dockerfileStages = (text: string): ReadonlyMap<string, Stage> => {
  const stages = new Map<string, Stage>();
  let current: Stage | undefined;
  const lines = text.replace(/\\\n/gu, " ").split("\n");
  for (const raw of lines) {
    const line = raw.trim();
    const from = /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/iu.exec(line);
    if (from !== null) {
      current = { images: new Set(), stages: new Set(), files: new Set() };
      const base = from[1]!.toLowerCase();
      if (stages.has(base)) current.stages.add(base);
      else if (base !== "scratch" && !base.includes("$")) current.images.add(from[1]!);
      else if (base.includes("$"))
        for (const name of stages.keys())
          if (name.startsWith(base.slice(0, base.indexOf("$")))) current.stages.add(name);
      stages.set((from[2] ?? `#${stages.size}`).toLowerCase(), current);
      continue;
    }
    if (current === undefined) continue;
    const mount = [...line.matchAll(/--mount=\S*from=([^,\s]+)/giu)].map((match) => match[1]!);
    for (const name of mount)
      if (stages.has(name.toLowerCase())) current.stages.add(name.toLowerCase());
    const copy = /^COPY\s+(.*)$/iu.exec(line);
    if (copy === null) continue;
    const words = copy[1]!.split(/\s+/u);
    const source = words.find((word) => word.startsWith("--from="))?.slice("--from=".length);
    const paths = words.filter((word) => !word.startsWith("--")).slice(0, -1);
    if (source === undefined) for (const path of paths) current.files.add(path.replace(/\/$/u, ""));
    else if (stages.has(source.toLowerCase())) current.stages.add(source.toLowerCase());
    else current.images.add(source);
  }
  return stages;
};

export const stageInputs = (
  text: string,
  stage: string,
  given: ReadonlySet<string> = new Set(),
) => {
  const stages = dockerfileStages(text);
  const images = new Set<string>();
  const files = new Set<string>();
  const seen = new Set<string>();
  const visit = (name: string) => {
    if (seen.has(name) || given.has(name)) return;
    seen.add(name);
    const found = stages.get(name);
    if (found === undefined) throw new Error(`${dockerfilePath} has no stage ${name}`);
    for (const image of found.images) images.add(image);
    for (const file of found.files) files.add(file);
    for (const inner of found.stages) visit(inner);
  };
  visit(stage);
  return { images: [...images].toSorted(), files: [...files].toSorted() };
};

const skipped = new Set(["node_modules", "target", "dist", ".git"]);

const filesUnder = (checkout: string, path: string): ReadonlyArray<string> => {
  const absolute = join(checkout, path);
  const stat = lstatSync(absolute, { throwIfNoEntry: false });
  if (stat === undefined) return [];
  if (!stat.isDirectory()) return [path];
  return readdirSync(absolute)
    .filter((name) => !skipped.has(name))
    .toSorted()
    .flatMap((name) => filesUnder(checkout, join(path, name)));
};

const fileDigest = (checkout: string, path: string) => {
  const absolute = join(checkout, path);
  const stat = lstatSync(absolute);
  const content = stat.isSymbolicLink()
    ? `link:${readlinkSync(absolute)}`
    : createHash("sha256").update(readFileSync(absolute)).digest("hex");
  return `${relative(checkout, absolute)}\0${stat.mode & 0o111 ? "x" : "-"}\0${content}`;
};

export const stageInputsDigest = (checkout: string, stage: ImageStage, arch: string) => {
  const dockerfile = readFileSync(join(checkout, dockerfilePath), "utf8");
  const hash = createHash("sha256");
  hash.update(`${stage}\0${arch}\0${dockerfile}`);
  const files = new Set(
    stageInputs(dockerfile, stage).files.flatMap((path) => filesUnder(checkout, path)),
  );
  for (const file of [...files].toSorted()) hash.update(`${fileDigest(checkout, file)}\n`);
  return hash.digest("hex");
};

export const allStagesDigest = (checkout: string, arch: string) =>
  createHash("sha256")
    .update(imageStageNames.map((stage) => stageInputsDigest(checkout, stage, arch)).join("\n"))
    .digest("hex");

export const finalStage = (text: string) => [...dockerfileStages(text).keys()].at(-1)!;

export const imagesForBuild = (text: string, given: ReadonlySet<string>) =>
  stageInputs(text, finalStage(text), given).images;

export type ImageIds = (image: string) => string | undefined;

export const givenStages = (checkout: string, arch: string, ids: ImageIds) => {
  const stages = dockerfileStages(readFileSync(join(checkout, dockerfilePath), "utf8"));
  return imageStageNames.flatMap((stage) => {
    if (!stages.has(stage)) return [];
    const tag = stageTag(checkout, stage, arch);
    return ids(tag) !== undefined ? [{ stage, tag }] : [];
  });
};

export const takesPackageCache = (dockerfile: string) =>
  dockerfileStages(dockerfile).has("packages-cache");

export const stageTag = (checkout: string, stage: ImageStage, arch: string) =>
  `${stageRegistry}/${stage}:${stageInputsDigest(checkout, stage, arch).slice(0, 40)}`;

export const pinnedTag = (image: string) => {
  const at = image.indexOf("@sha256:");
  if (at < 0) return undefined;
  const name = image
    .slice(0, at)
    .toLowerCase()
    .replace(/[^a-z0-9._-]/gu, "-");
  return `${stageRegistry}/pinned/${name}:${image.slice(at + 1).replace(":", "-")}`;
};

export const pinnedContexts = (images: ReadonlyArray<string>, ids: ImageIds) =>
  images.flatMap((image) => {
    const tag = pinnedTag(image);
    return tag !== undefined && ids(tag) !== undefined ? [{ stage: image, tag }] : [];
  });

export const localImageIds: ImageIds = (image) => {
  const inspected = spawnSync("docker", ["image", "inspect", "--format", "{{.Id}}", image], {
    encoding: "utf8",
  });
  return inspected.status === 0 ? inspected.stdout.trim() : undefined;
};

export const dockerArch = (arch: string) => (arch === "x64" ? "amd64" : arch);

const docker = (args: ReadonlyArray<string>, cwd?: string) => {
  const result = spawnSync("docker", args, { cwd, stdio: ["ignore", "inherit", "inherit"] });
  if (result.status !== 0) {
    process.stderr.write(`image stages: docker ${args.slice(0, 3).join(" ")} failed\n`);
    process.exit(1);
  }
};

const usage = `Usage: node apps/hosted/self-host/scripts/image-stages.ts <command> <checkout>
  key <checkout>          the digest of every stage's inputs, for a cache key
  tags <checkout>         each stage's image tag, from its inputs and its base images on this machine
  build <checkout> [--no-cache]  build each stage whose tag is not on this machine (fetches what it needs);
                          --no-cache builds every step again rather than reuse Docker's build cache
  save <checkout> <file>  write the stage images and the images a build from them needs to <file>
`;

if (import.meta.main) {
  const [command, checkout, file] = process.argv.slice(2);
  if (command === undefined || checkout === undefined) {
    process.stderr.write(usage);
    process.exit(2);
  }
  const arch = process.arch;
  if (command === "key") {
    process.stdout.write(`${allStagesDigest(checkout, arch)}\n`);
    process.exit(0);
  }
  const tags = imageStageNames.map((stage) => ({
    stage,
    tag: stageTag(checkout, stage, arch),
  }));
  if (command === "tags") {
    for (const { stage, tag } of tags)
      process.stdout.write(
        `${stage} ${tag} ${localImageIds(tag) === undefined ? "absent" : "here"}\n`,
      );
    process.exit(0);
  }
  if (command === "build") {
    for (const { stage, tag } of tags) {
      if (localImageIds(tag) !== undefined) {
        process.stdout.write(`image stages: ${stage} is on this machine as ${tag}\n`);
        continue;
      }
      const started = performance.now();
      docker(
        [
          "buildx",
          "build",
          "--progress",
          "quiet",
          "--load",
          ...(process.argv.includes("--no-cache") ? ["--no-cache"] : []),
          "--target",
          stage,
          "-f",
          dockerfilePath,
          "-t",
          tag,
          ".",
        ],
        checkout,
      );
      process.stdout.write(
        `image stages: built ${stage} as ${tag} in ${Math.round(performance.now() - started)} ms\n`,
      );
    }
    process.exit(0);
  }
  if (command === "save" && file !== undefined) {
    const named = tags.map(({ tag }) => tag);
    if (named.some((tag) => localImageIds(tag) === undefined)) {
      process.stderr.write("image stages: build every stage before saving them\n");
      process.exit(1);
    }
    const images = process.argv.slice(5).map((image) => pinnedTag(image) ?? image);
    docker(["image", "save", "-o", file, ...named, ...images]);
    process.stdout.write(`image stages: saved ${named.length} stages to ${file}\n`);
    process.exit(0);
  }
  process.stderr.write(usage);
  process.exit(2);
}
