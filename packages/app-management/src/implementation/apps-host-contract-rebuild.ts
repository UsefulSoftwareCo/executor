import { AppId, OwnerId, VersionId, type Executor } from "@executor-js/sdk/core";
import { Effect, Option, Schema } from "effect";
import {
  dataStepPaused,
  type DataStep,
  type DataStepItemProgress,
  type DataStepMode,
} from "../contracts/data-steps.ts";
import {
  appsHostContractRebuildChanged,
  appsHostContractRebuildTarget,
  AppsHostContractRebuildScopeInvalid,
  type AppsHostContractDeployment,
  type AppsHostContractRebuildOutcome,
  type AppsHostContractRebuildScope,
  type AppsHostContractRebuildSettings,
} from "../contracts/apps-host-contract-rebuild.ts";

export interface AppsHostContractRebuildHost {
  readonly executor: { readonly apps: Pick<Executor["apps"], "activate"> };
  readonly appsHostContractRebuild?: AppsHostContractRebuildSettings;
}

export const appsHostContractRebuildScope = (text: string) =>
  Effect.gen(function* () {
    const tokens = [...new Set(text.split(/[\s,]+/u).filter((token) => token !== ""))].toSorted();
    const owners = new Set<string>();
    const apps = new Set<string>();
    let all = false;
    let max: number | undefined;
    for (const token of tokens) {
      const [kind, value = "", ...rest] = token.split(":");
      if (token === "all") all = true;
      else if (kind === "organization" && value !== "" && rest.length === 0) owners.add(token);
      else if (kind === "app" && value !== "" && rest.length === 0) apps.add(value);
      else if (kind === "max" && /^\d+$/u.test(value) && rest.length === 0 && max === undefined)
        max = Number(value);
      else return yield* new AppsHostContractRebuildScopeInvalid({ token });
    }
    if (max !== undefined && !all && owners.size === 0 && apps.size === 0)
      return yield* new AppsHostContractRebuildScopeInvalid({ token: `max:${max}` });
    const digest = yield* Effect.promise(() =>
      crypto.subtle.digest("SHA-256", new TextEncoder().encode(tokens.join(" "))),
    );
    const hex = Array.from(new Uint8Array(digest).slice(0, 8), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const scope: AppsHostContractRebuildScope = {
      run: `apply:scope-${hex}`,
      all,
      owners,
      apps,
      max,
    };
    return scope;
  });

const Described = Schema.Struct({ contractVersion: Schema.Number });
const decodeDescribed = Schema.decodeUnknownOption(Described);

export const contractVersionOf = (description: unknown): number | undefined =>
  Option.getOrUndefined(Option.map(decodeDescribed(description), (found) => found.contractVersion));

const onTarget = (deployment: AppsHostContractDeployment) =>
  (contractVersionOf(deployment.description) ?? 0) >= appsHostContractRebuildTarget;

const Failure = Schema.Struct({
  _tag: Schema.String,
  stage: Schema.optional(Schema.Unknown),
});
const decodeFailure = Schema.decodeUnknownOption(Failure);

const outcomeOf = (error: unknown): AppsHostContractRebuildOutcome => {
  const failure = Option.getOrUndefined(decodeFailure(error));
  switch (failure?._tag) {
    case "AppNotFound":
      return "removed";
    case "AppVersionChanged":
      return "conflict";
    case "DeployLimitReached":
      return "limited";
    case "BuildMemoryExceeded":
      return "build-failed";
    case "VersionBuildFailed":
      return failure.stage === "dependencies" ? "failed" : "build-failed";
    default:
      return "failed";
  }
};

interface Compiler {
  builds: number;
  readonly pace: number | undefined;
}

const admitted = (compiler: Compiler) =>
  compiler.pace === undefined || compiler.builds < compiler.pace;

const rebuildApp = (
  host: AppsHostContractRebuildHost,
  settings: AppsHostContractRebuildSettings,
  listed: AppsHostContractDeployment,
  mode: DataStepMode,
  progress: DataStepItemProgress,
  compiler: Compiler,
) =>
  Effect.gen(function* () {
    const { plane, scope } = settings;
    const active = yield* plane.active(listed.app);
    if (active === undefined) return "undeployed" as const;
    if (onTarget(active)) return "current" as const;
    if (mode === "apply") {
      if (!(scope.all || scope.owners.has(active.owner) || scope.apps.has(active.app)))
        return "out-of-scope" as const;
      if (
        scope.max !== undefined &&
        (yield* progress.count(appsHostContractRebuildChanged)) >= scope.max
      )
        return "out-of-scope" as const;
    }
    if (active.deploying) return "deploying" as const;
    const kept =
      plane.pages?.versions === undefined
        ? Option.none()
        : yield* plane.pages.versions.read(active.app, active.id);
    if (Option.isNone(kept)) return "source-missing" as const;
    if (mode === "report") return "rebuild" as const;

    if (!admitted(compiler)) return dataStepPaused;
    compiler.builds += 1;
    const from = contractVersionOf(active.description) ?? null;
    yield* Effect.log("Apps host app rebuild started", {
      app: active.app,
      replaced: active.id,
      from,
      to: appsHostContractRebuildTarget,
    });
    const deployment = VersionId.make(active.id);
    yield* host.executor.apps.activate({
      app: AppId.make(active.app),
      owner: OwnerId.make(active.owner),
      version: deployment,
      expectedVersion: deployment,
    });
    const now = yield* plane.active(active.app);
    if (now === undefined) return "undeployed" as const;
    if (!onTarget(now)) {
      yield* Effect.logError("Apps host app rebuilt but its build still speaks an older contract", {
        app: active.app,
        replaced: active.id,
        version: now.id,
        contractVersion: contractVersionOf(now.description) ?? null,
      });
      return "not-upgraded" as const;
    }
    yield* Effect.log("Apps host app rebuilt", {
      app: active.app,
      replaced: active.id,
      version: now.id,
      from,
      to: appsHostContractRebuildTarget,
    });
    return "rebuilt" as const;
  }).pipe(
    Effect.catch((error) => {
      const outcome = outcomeOf(error);
      return (
        outcome === "removed" || outcome === "conflict" || outcome === "limited"
          ? Effect.void
          : Effect.logWarning("Apps host app rebuild failed", {
              app: listed.app,
              outcome,
              error,
            })
      ).pipe(Effect.as(outcome));
    }),
    Effect.tap((outcome) => Effect.annotateCurrentSpan("apps.contract_rebuild.outcome", outcome)),
    Effect.withSpan("apps.contract_rebuild.app", {
      attributes: { "app.id": listed.app, "apps.contract_rebuild.mode": mode },
    }),
  );

export const appsHostContractRebuildStep = (
  host: AppsHostContractRebuildHost,
  name: string,
): DataStep<never> => {
  const settings = host.appsHostContractRebuild;
  const compiler: Compiler = { builds: 0, pace: settings?.pace };
  return {
    name,
    retry: ["conflict", "limited", "deploying", "failed"],
    expected: ["conflict", "limited", "deploying"],
    ...(settings === undefined
      ? {}
      : {
          applyRun: settings.scope.run,
          exhausted: {
            passes: settings.passes,
            outcomes: {
              conflict: "gave-up",
              limited: "gave-up",
              deploying: "gave-up",
              failed: "gave-up",
            },
          },
        }),
    ...(compiler.pace === undefined ? {} : { more: Effect.sync(() => admitted(compiler)) }),
    items:
      settings === undefined
        ? Effect.succeed([])
        : settings.plane.activeAll.pipe(
            Effect.map((deployments) =>
              deployments.map((deployment) => ({
                id: deployment.app,
                owner: deployment.owner,
                run: (mode: DataStepMode, progress: DataStepItemProgress) =>
                  rebuildApp(host, settings, deployment, mode, progress, compiler),
              })),
            ),
          ),
  };
};
