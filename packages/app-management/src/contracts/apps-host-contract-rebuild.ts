import type { Effect, Option } from "effect";
import { Schema } from "effect";

export const appsHostContractRebuildStepName = "16_rebuild_apps_host_on_contract_v2";

export const appsHostContractRebuildTarget = 2;

export const AppsHostContractRebuildOutcome = Schema.Literals([
  "rebuild",
  "rebuilt",
  "current",
  "source-missing",
  "deploying",
  "undeployed",
  "out-of-scope",
  "conflict",
  "limited",
  "build-failed",
  "not-upgraded",
  "removed",
  "failed",
  "gave-up",
]);
export type AppsHostContractRebuildOutcome = typeof AppsHostContractRebuildOutcome.Type;

export const appsHostContractRebuildChanged: ReadonlyArray<AppsHostContractRebuildOutcome> = [
  "rebuilt",
  "not-upgraded",
];

export interface AppsHostContractRebuildScope {
  readonly run: string;
  readonly all: boolean;
  readonly owners: ReadonlySet<string>;
  readonly apps: ReadonlySet<string>;
  readonly max: number | undefined;
}

export class AppsHostContractRebuildScopeInvalid extends Schema.TaggedError<AppsHostContractRebuildScopeInvalid>()(
  "AppsHostContractRebuildScopeInvalid",
  { token: Schema.String },
) {}

export interface AppsHostContractDeployment {
  readonly app: string;
  readonly id: string;
  readonly owner: string;
  readonly description: unknown;
  readonly deploying: boolean;
}

export interface AppsHostContractPlane {
  readonly activeAll: Effect.Effect<ReadonlyArray<AppsHostContractDeployment>, unknown>;
  readonly active: (app: string) => Effect.Effect<AppsHostContractDeployment | undefined, unknown>;
  readonly pages?:
    | {
        readonly versions?:
          | {
              readonly read: (
                app: string,
                version: string,
              ) => Effect.Effect<Option.Option<unknown>, unknown>;
            }
          | undefined;
      }
    | undefined;
}

export interface AppsHostContractRebuildSettings {
  readonly plane: AppsHostContractPlane;
  readonly scope: AppsHostContractRebuildScope;
  readonly pace?: number;
  readonly passes: number;
}
