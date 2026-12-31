import { existsSync, readdirSync } from "node:fs";
import type { Known } from "../ci/src/implementation/reuse/results.ts";

type Step = {
  readonly name: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly mustFinishFirst?: Step;
};

export type Copied = {
  readonly to: string;
  readonly from: ReadonlyArray<string>;
};

export type Project = {
  readonly path: string;
  readonly needs?: Step;
  readonly needsFirst?: true;
  readonly reads?: ReadonlyArray<string>;
  readonly copied?: Copied;
};

export type { Step };

const frameworkBuild = (fresh: boolean): Step => ({
  name: "framework:build",
  command: process.execPath,
  args: ["scripts/reuse.ts", "framework:build", "--here", ...(fresh ? ["--fresh"] : [])],
});

const appsNextInstall: Step = {
  name: "apps-next:install",
  command: "bun",
  args: ["install", "--cwd", "packages/apps-next", "--frozen-lockfile"],
};

const appsNextAuthorSetup: Step = {
  name: "apps-next:author-setup",
  command: process.execPath,
  args: ["packages/apps-next/testing/author-setup.ts"],
  mustFinishFirst: appsNextInstall,
};

const appsNextInstallReads = [
  "packages/apps-next/bun.lock",
  "packages/apps-next/bunfig.toml",
  "packages/apps-next/package.json",
];

const authorSetup = {
  needs: appsNextAuthorSetup,
  reads: [...appsNextInstallReads, "packages/apps-next/testing/author-setup.ts"],
};

const author: Copied = {
  to: ".local/apps-next-author",
  from: [
    "packages/apps-next/example",
    "packages/apps-next/skills/app-authoring/samples",
    "packages/apps-next/template",
  ],
};

// external: tsc fails a project with no input files, and test-apps/ can hold none.
const hasTypeScript = (directory: string): boolean =>
  existsSync(directory) &&
  readdirSync(directory, { recursive: true, encoding: "utf8" }).some(
    (file) => /\.tsx?$/u.test(file) && !file.split("/").includes("node_modules"),
  );

export const typecheckProjects = (fresh = false): ReadonlyArray<Project> => [
  { path: ".", needs: frameworkBuild(fresh), needsFirst: true },
  ...(existsSync("packages/apps-next")
    ? [
        { path: "packages/apps-next", needs: appsNextInstall, reads: appsNextInstallReads },
        { path: ".local/apps-next-author", ...authorSetup, copied: author },
        { path: ".local/apps-next-author/tsconfig.skill.json", ...authorSetup, copied: author },
        ...(hasTypeScript("packages/apps-next/test-apps")
          ? [
              {
                path: "packages/apps-next/test-apps",
                needs: appsNextInstall,
                reads: appsNextInstallReads,
              },
            ]
          : []),
      ]
    : []),
  { path: "apps/hosted/cloud/web" },
  { path: "apps/hosted/self-host/web" },
  { path: "apps/hosted/web" },
  { path: "apps/marketing/test" },
  { path: "apps/local/web" },
  { path: "apps/marketing" },
  { path: "scripts/releases" },
  { path: "apps/docs" },
  { path: "apps/mobile" },
  { path: "apps/mobile/test" },
];

export const typecheckStep = (project: Project): Known => ({
  id: `typecheck:${project.path}`,
  outputs: { kind: "none" },
});
