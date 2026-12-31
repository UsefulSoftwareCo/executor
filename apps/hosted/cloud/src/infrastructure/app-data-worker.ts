import * as Cloudflare from "alchemy/Cloudflare";
import type { ServedAppRunner } from "@executor-js/sdk/workerd";
import type { AppDataSupervisor } from "./app-data.ts";
import type { BuildReporting } from "../contracts/release.ts";
import type { AppCluster } from "./app-cluster.ts";

export class AppData extends Cloudflare.Worker<
  AppData,
  ServedAppRunner & BuildReporting,
  AppDataSupervisor | AppCluster
>()("AppData") {}
