import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dockerfileImages, suiteDockerfiles, suiteImages } from "../lab/src/contracts/images.ts";
import {
  dockerfilePath,
  givenStages,
  imagesForBuild,
  localImageIds,
  pinnedTag,
} from "../apps/hosted/self-host/scripts/image-stages.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const [mode, ...extra] = process.argv.slice(2);
if (mode !== "pull" && mode !== "list" && mode !== "pull-only" && mode !== "save") {
  process.stderr.write(
    "Usage: bun run images:pull [more Dockerfiles...]   pull every image the suites build from or start\n       node scripts/images.ts list [more Dockerfiles...]   the images the suites need here: without the ones only a stage already on this machine is built from\n       node scripts/images.ts pull-only <image>...   pull just these images\n       node scripts/images.ts save <file> <image>...   write these images to <file>, a digest-pinned one under its pinned tag\n",
  );
  process.exit(2);
}
const given =
  mode === "list"
    ? new Set(givenStages(root, process.arch, localImageIds).map(({ stage }) => stage))
    : new Set<string>();
const imagesOf = (file: string) => {
  const text = readFileSync(new URL(file, `file://${root}`), "utf8");
  return file === dockerfilePath && given.size > 0
    ? imagesForBuild(text, given)
    : dockerfileImages(text);
};
const images =
  mode === "pull-only"
    ? extra
    : mode === "save"
      ? extra.slice(1)
      : [
          ...new Set([...[...suiteDockerfiles, ...extra].flatMap(imagesOf), ...suiteImages]),
        ].toSorted();
if (mode === "list") {
  const named = images.map((image) => {
    const pinned = pinnedTag(image);
    return pinned !== undefined &&
      localImageIds(image) === undefined &&
      localImageIds(pinned) !== undefined
      ? pinned
      : image;
  });
  process.stdout.write(`${named.join("\n")}\n`);
  process.exit(0);
}
const docker = (args: ReadonlyArray<string>) => {
  const result = spawnSync("docker", args, { stdio: ["ignore", "ignore", "inherit"] });
  if (result.status !== 0) {
    process.stderr.write(`images: docker ${args.join(" ")} failed.\n`);
    process.exit(1);
  }
};
if (mode === "save") {
  const file = extra[0];
  if (file === undefined || images.length === 0) {
    process.stderr.write("images: save takes a file and at least one image.\n");
    process.exit(2);
  }
  docker(["image", "save", "-o", file, ...images.map((image) => pinnedTag(image) ?? image)]);
  process.stdout.write(`images: saved ${images.length} images to ${file}\n`);
  process.exit(0);
}
for (const image of images) {
  process.stdout.write(`images: ${image}\n`);
  docker(["pull", "--quiet", image]);
  const at = image.indexOf("@");
  if (at < 0) continue;
  docker([
    "tag",
    image,
    `executor-keep/${image.toLowerCase().replace(/[^a-z0-9._-]/gu, "-")}:pinned`,
  ]);
  docker(["tag", image, pinnedTag(image)!]);
  const name = image.slice(0, at);
  if (name.slice(name.lastIndexOf("/") + 1).includes(":")) docker(["tag", image, name]);
}
process.stdout.write(`images: ${images.length} images on this machine.\n`);
