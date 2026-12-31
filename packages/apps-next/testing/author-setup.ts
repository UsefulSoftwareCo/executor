/**
 * Assemble the example app as an author's project for the typecheck, outside
 * this package: `.local/apps-next-author/` at the repository root holds a copy
 * of `example/` and a `node_modules` where `apps` is this package and `effect`
 * is the package's own. Nothing links back into a directory that contains it.
 *
 *   node packages/apps-next/testing/author-setup.ts
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, "..");
const root = path.resolve(pkg, "..", "..");
const project = path.join(root, ".local", "apps-next-author");

execFileSync("bun", ["install", "--cwd", pkg, "--frozen-lockfile"], { stdio: "inherit" });
rmSync(project, { recursive: true, force: true });
cpSync(path.join(pkg, "example"), project, {
  recursive: true,
  filter: (source) => !source.split(path.sep).includes("node_modules"),
});
for (const [from, to] of [
  [path.join(pkg, "skills", "app-authoring", "samples"), path.join(project, "samples")],
  [path.join(pkg, "template"), path.join(project, "template")],
] as const) {
  cpSync(from, to, {
    recursive: true,
    filter: (source) => !source.split(path.sep).includes("node_modules"),
  });
}
const tsconfig = JSON.parse(readFileSync(path.join(project, "tsconfig.json"), "utf8"));
tsconfig.include = [
  "*.ts",
  "migrations",
  "samples/**/*.ts",
  "samples/**/*.tsx",
  "template/**/*.ts",
  "template/**/*.tsx",
];
tsconfig.compilerOptions = {
  ...tsconfig.compilerOptions,
  jsx: "react-jsx",
  lib: ["ES2023", "DOM", "DOM.Iterable"],
};
writeFileSync(path.join(project, "tsconfig.json"), JSON.stringify(tsconfig, null, 2));
writeFileSync(
  path.join(project, "tsconfig.skill.json"),
  JSON.stringify(
    {
      compilerOptions: JSON.parse(readFileSync(path.join(pkg, "template", "tsconfig.json"), "utf8"))
        .compilerOptions,
      include: ["samples/**/*.ts", "template/**/*.ts", "template/**/*.tsx"],
    },
    null,
    2,
  ),
);
const modules = path.join(project, "node_modules");
const link = (name: string, target: string) => {
  mkdirSync(path.dirname(path.join(modules, name)), { recursive: true });
  symlinkSync(target, path.join(modules, name), "dir");
};
link("apps", pkg);
for (const name of [
  "effect",
  "@effect/ai-openai",
  "@effect/vitest",
  "@effect/sql-sqlite-node",
  "@types/node",
  "@effect/atom-react",
  "react",
  "react-dom",
  "@types/react",
  "@types/react-dom",
]) {
  link(name, path.join(pkg, "node_modules", name));
}
