import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist");
const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
// external: hosts load this package as its TypeScript sources (apps-host's appsPackage ships src/**/*.ts and *.css), so the published package is the same files, unbuilt.
await cp(join(root, "src"), join(out, "src"), {
  recursive: true,
  filter: (source) => !/\.(test|spec)\.ts$/u.test(source),
});
await writeFile(
  join(out, "package.json"),
  JSON.stringify(
    {
      name: manifest.name,
      version: manifest.version,
      description: "Author Executor apps with Effect: tools, pages, workflows, jobs and accounts.",
      license: "MIT",
      type: "module",
      exports: { ...manifest.exports, "./package.json": "./package.json" },
      files: ["src", "check-publish.mjs", "README.md"],
      dependencies: manifest.dependencies,
      executor: manifest.executor,
      peerDependencies: manifest.peerDependencies,
      peerDependenciesMeta: manifest.peerDependenciesMeta,
      publishConfig: { access: "public", tag: "next" },
      scripts: { prepublishOnly: "node check-publish.mjs" },
    },
    null,
    2,
  ) + "\n",
);
await cp(join(root, "scripts/check-publish.mjs"), join(out, "check-publish.mjs"));
await cp(join(root, "scripts/README.md"), join(out, "README.md"));
console.log(`Staged ${manifest.name}@${manifest.version} in ${out}`);
