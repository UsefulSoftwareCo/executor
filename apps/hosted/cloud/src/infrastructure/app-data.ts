import * as Cloudflare from "alchemy/Cloudflare";
import type { Effect } from "effect";
import type { makeFacetSupervisor, StoredData } from "@executor-js/app-data/cloudflare";
import type { RemoteAnswer, RemoteCapabilities } from "@executor-js/sdk/workerd";
import type { ObjectBuildReporting } from "../contracts/release.ts";
import { AppData } from "./app-data-worker.ts";

type FacetSupervisor = Effect.Success<ReturnType<typeof makeFacetSupervisor>>;
type Supervisor = Pick<FacetSupervisor, "invoke" | "cancel" | "evaluated" | "wake" | "restore"> & {
  readonly stored: () => Effect.Effect<StoredData>;
  readonly erase: () => Effect.Effect<boolean>;
  readonly cache: (
    namespace: string,
    command: unknown,
    trace?: string,
    invocation?: string,
  ) => Effect.Effect<unknown, Effect.Error<ReturnType<FacetSupervisor["observedCache"]>>>;
  readonly run: (
    invocation: string,
    capabilities: RemoteCapabilities,
  ) => Effect.Effect<RemoteAnswer>;
} & ObjectBuildReporting;
export class AppDataSupervisor extends Cloudflare.DurableObject<AppDataSupervisor, Supervisor>()(
  "AppDataSupervisor",
  { transferredFrom: "Api" },
) {}

export const appDataSupervisors = AppDataSupervisor.from(AppData);
