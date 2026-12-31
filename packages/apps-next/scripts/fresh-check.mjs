import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tarball = process.argv[2];
if (tarball === undefined) throw new Error("Usage: node scripts/fresh-check.mjs <apps-x.y.z.tgz>");

const dir = await mkdtemp(join(tmpdir(), "apps-fresh-"));
const project = join(dir, "app");
try {
  await cp(join(root, "template"), project, { recursive: true });
  await rm(join(project, "css.d.ts"), { force: true });
  const manifest = JSON.parse(await readFile(join(project, "package.json"), "utf8"));
  manifest.dependencies.apps = `file:${resolve(tarball)}`;
  await writeFile(join(project, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
  await writeFile(
    join(project, "exports-check.ts"),
    [
      'import "apps/theme.css";',
      'import { Session, App, Accounts, Provider, Settings, Access, Webhooks, Http, Ask, Changes, McpServer, Mcp, RemoteMcp, Parts } from "apps";',
      'import { entrySource } from "apps/entry";',
      'import * as Testing from "apps/testing";',
      'import * as Anthropic from "apps/providers/anthropic";',
      'import * as GitHub from "apps/providers/github";',
      'import * as Google from "apps/providers/google";',
      'import * as OpenAI from "apps/providers/openai";',
      'import * as Slack from "apps/providers/slack";',
      'import * as Page from "apps/page";',
      'import { OpenApi } from "apps/openapi";',
      'import { GraphQl } from "apps/graphql";',
      'import { Skills } from "apps/skills";',
      'import * as Source from "apps/source";',
      "export const seen = [Session, App, Accounts, Provider, Settings, Access, Webhooks, Http, Ask, Changes, McpServer, Mcp, RemoteMcp, Parts, entrySource, Testing, Anthropic, GitHub, Google, OpenAI, Slack, Page, OpenApi, GraphQl, Skills, Source];",
      "",
    ].join("\n"),
  );
  const env = { ...process.env, npm_config_cache: join(dir, ".npm") };
  delete env.npm_config_tag;
  const run = (command, args) =>
    execFileSync(command, args, { cwd: project, stdio: "inherit", env });
  run("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"]);
  run("npx", ["tsc", "--noEmit"]);
  run("npx", ["vitest", "run"]);
  console.log(`Fresh project check passed for ${tarball}`);
} finally {
  await rm(dir, { recursive: true, force: true });
}
