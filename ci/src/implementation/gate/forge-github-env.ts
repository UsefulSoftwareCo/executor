import { appendFileSync, readFileSync } from "node:fs";
import type { BaseRule } from "./forge.ts";

export type RunKind = "pull-request" | "rehearsal" | "mainline" | "branch" | "scheduled";

export type GithubEnvironment = {
  readonly repository: string;
  readonly server: string;
  readonly runId: string;
  readonly attempt: number;
  readonly event: string;
  readonly ref: string;
  readonly branch: string;
  readonly defaultBranch: string;
  readonly tested: string;
  readonly pullRequest: number | undefined;
  readonly kind: RunKind;
  readonly base: BaseRule;
};

type Payload = {
  readonly before?: string;
  readonly pull_request?: { readonly number: number };
  readonly repository?: { readonly default_branch: string };
};

const required = (env: NodeJS.ProcessEnv, name: string) => {
  const value = env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
};

export const isGithubActionsEnvironment = (env: NodeJS.ProcessEnv = process.env) =>
  env.GITHUB_ACTIONS === "true";

export const readGithubEnvironment = (env: NodeJS.ProcessEnv = process.env): GithubEnvironment => {
  const payload: Payload = JSON.parse(readFileSync(required(env, "GITHUB_EVENT_PATH"), "utf8"));
  const event = required(env, "GITHUB_EVENT_NAME");
  const branch = required(env, "GITHUB_REF_NAME");
  const defaultBranch = payload.repository?.default_branch ?? "main";
  const pullRequest = payload.pull_request?.number;
  const kind: RunKind =
    pullRequest !== undefined
      ? "pull-request"
      : event === "schedule" || event === "workflow_dispatch"
        ? "scheduled"
        : event === "push" && branch === defaultBranch
          ? "mainline"
          : "branch";
  const base: BaseRule =
    event === "pull_request"
      ? { kind: "merge-commit" }
      : kind === "mainline" && payload.before !== undefined
        ? { kind: "previous", commit: payload.before }
        : { kind: "merge-base", ref: `origin/${defaultBranch}` };
  return {
    repository: required(env, "GITHUB_REPOSITORY"),
    server: required(env, "GITHUB_SERVER_URL"),
    runId: required(env, "GITHUB_RUN_ID"),
    attempt: Number(required(env, "GITHUB_RUN_ATTEMPT")),
    event,
    ref: required(env, "GITHUB_REF"),
    branch,
    defaultBranch,
    tested: required(env, "GITHUB_SHA"),
    pullRequest,
    kind,
    base,
  };
};

export const writeGithubOutputs = (
  outputs: { readonly [name: string]: string },
  env: NodeJS.ProcessEnv = process.env,
) => {
  const file = env.GITHUB_OUTPUT;
  if (file === undefined || file === "") return;
  appendFileSync(
    file,
    Object.entries(outputs)
      .map(([name, value]) => `${name}=${value}\n`)
      .join(""),
  );
};

export const appendGithubSummary = (markdown: string, env: NodeJS.ProcessEnv = process.env) => {
  const file = env.GITHUB_STEP_SUMMARY;
  if (file !== undefined && file !== "") appendFileSync(file, `${markdown}\n`);
};

export const pushedAtOf = (env: NodeJS.ProcessEnv = process.env): string | undefined => {
  const path = env.GITHUB_EVENT_PATH;
  if (path === undefined || path === "") return undefined;
  const payload = JSON.parse(readFileSync(path, "utf8")) as {
    readonly repository?: { readonly pushed_at?: number | string };
    readonly pull_request?: { readonly updated_at?: string };
  };
  const pushed = payload.repository?.pushed_at;
  if (env.GITHUB_EVENT_NAME === "push" && typeof pushed === "number")
    return new Date(pushed * 1000).toISOString();
  if (env.GITHUB_EVENT_NAME === "pull_request") return payload.pull_request?.updated_at;
  return undefined;
};

export const forgeOutputSwitches: ReadonlySet<string> = new Set(["GITHUB_ACTIONS"]);
