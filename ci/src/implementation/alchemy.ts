import { planArguments } from "@executor-js/hosted-cloud/production-deploy";
import { Config, Effect, Path, Redacted, Schema } from "effect";
import { DeployFailed, type AlchemyResult } from "../contracts/deploy.ts";
import { appsPlatformLoader, repositoryRoot } from "./bundles.ts";
import { output, run } from "./run.ts";

const stackName = "executor-next-hosted";

const cloudDirectory = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(yield* path.fromFileUrl(repositoryRoot), "apps/hosted/cloud");
});

const appsPlatformNodeOptions = Effect.gen(function* () {
  if (process.env.EXECUTOR_APPS_PLATFORM !== "true") return {};
  const path = yield* Path.Path;
  const loader = appsPlatformLoader(yield* path.fromFileUrl(repositoryRoot));
  const existing = process.env.NODE_OPTIONS ?? "";
  return { NODE_OPTIONS: `${existing === "" ? "" : `${existing} `}--import=${loader}` };
});

const alchemyBin = Effect.map(cloudDirectory, (cloud) => `${cloud}/node_modules/.bin/alchemy`);

const finished =
  /\[([A-Za-z][\w-]*)\] (created|updated|deleted|replaced)\b.*\(([\d.]+)(ms|s)\)\s*$/u;

export const parseAlchemy = (lines: ReadonlyArray<string>): AlchemyResult => {
  const plan = lines
    .map((line) => /Plan: (.*)$/u.exec(line)?.[1])
    .find((value) => value !== undefined);
  const resourceSeconds: Record<string, number> = {};
  const changed: Array<string> = [];
  for (const line of lines) {
    const match = finished.exec(line);
    if (match === null) continue;
    const [, id = "", action = "", amount = "0", unit = "s"] = match;
    if (!changed.includes(`${id} ${action}`)) changed.push(`${id} ${action}`);
    resourceSeconds[id] = unit === "ms" ? Number(amount) / 1000 : Number(amount);
  }
  return {
    plan: plan ?? (lines.some((line) => /no changes/iu.test(line)) ? "no changes" : "unknown"),
    changed,
    resourceSeconds,
  };
};

export const alchemyDeploy = (
  stage: string,
  env: Readonly<Record<string, string>>,
  options: { readonly dryRun?: boolean; readonly stack?: string } = {},
) =>
  Effect.gen(function* () {
    const lines = yield* run(
      "deploy",
      yield* alchemyBin,
      options.dryRun === true
        ? planArguments(stage)
        : [
            "deploy",
            ...(options.stack === undefined ? [] : [options.stack]),
            "--stage",
            stage,
            "--yes",
            "--no-input",
          ],
      {
        cwd: yield* cloudDirectory,
        env: {
          ...env,
          ...(yield* appsPlatformNodeOptions),
          ALCHEMY_STAGE: stage,
          CI: "true",
        },
      },
    );
    return parseAlchemy(lines);
  });

export const analyticsDeploy = (stage: string) =>
  Effect.gen(function* () {
    const enabled = yield* Config.Boolean("POSTHOG_ENABLED").pipe(
      Config.withDefault(false),
      Effect.mapError(
        () => new DeployFailed({ phase: "deploy", message: "POSTHOG_ENABLED is not a boolean" }),
      ),
    );
    if (!enabled) return null;
    return yield* alchemyDeploy(stage, {}, { stack: "alchemy.posthog.ts" });
  });

const WorkerState = Schema.Struct({
  resourceType: Schema.Literal("Cloudflare.Worker"),
  logicalId: Schema.String,
  attr: Schema.Struct({ workerName: Schema.String }),
});
const isWorkerState = Schema.is(WorkerState);

const reviveState = (_key: string, value: unknown): unknown => {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if ("__redacted__" in record && Object.keys(record).length === 1)
      return Redacted.make(record.__redacted__);
  }
  return value;
};

export const stackOutput = (stack: string, stage: string) =>
  Effect.gen(function* () {
    const text = yield* output(
      yield* alchemyBin,
      ["state", "read", `${stack}/${stage}/output`, "--backend", "cloudflare"],
      { cwd: yield* cloudDirectory },
    ).pipe(
      Effect.mapError(
        () =>
          new DeployFailed({
            phase: "bundles",
            message: `alchemy state read ${stack}/${stage}/output failed`,
          }),
      ),
    );
    const start = text.indexOf("{");
    if (start === -1)
      return yield* new DeployFailed({
        phase: "bundles",
        message: `alchemy state output for ${stack}/${stage} was not JSON`,
      });
    return yield* Effect.try({
      try: () => JSON.parse(text.slice(start), reviveState) as unknown,
      catch: () =>
        new DeployFailed({
          phase: "bundles",
          message: `alchemy state output for ${stack}/${stage} was not readable`,
        }),
    });
  });

export const workerScripts = (stage: string) =>
  Effect.gen(function* () {
    const text = yield* output(
      yield* alchemyBin,
      ["state", "read", `${stackName}/${stage}`, "--recursive", "--backend", "cloudflare"],
      { cwd: yield* cloudDirectory },
    ).pipe(
      Effect.mapError(
        () => new DeployFailed({ phase: "versions", message: "alchemy state read failed" }),
      ),
    );
    const start = text.indexOf("{");
    const entries = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
    )(text.slice(start)).pipe(
      Effect.mapError(
        () => new DeployFailed({ phase: "versions", message: "alchemy state was not readable" }),
      ),
    );
    return Object.fromEntries(
      Object.values(entries).flatMap((entry) =>
        isWorkerState(entry) ? [[entry.logicalId, entry.attr.workerName] as const] : [],
      ),
    );
  });
