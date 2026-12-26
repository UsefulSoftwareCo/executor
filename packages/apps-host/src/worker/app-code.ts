import type {
  Fetcher,
  WorkerLoaderModule,
  WorkerLoaderWorkerCode,
} from "@cloudflare/workers-types";
import type { AppEnv } from "../../../apps-next/src/contract.ts";
import { reachableModules } from "@executor-js/app-data/worker-bundle";
import type { StoredBuild } from "../contracts/host-api.ts";

export const appCode = (options: {
  readonly stored: StoredBuild;
  readonly shared: Readonly<Record<string, string>>;
  readonly env: AppEnv;
  readonly globalOutbound: Fetcher;
  readonly tail: Fetcher | undefined;
  readonly cpuMs: number | undefined;
}): WorkerLoaderWorkerCode => ({
  compatibilityDate: "2026-07-30",
  compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  mainModule: options.stored.mainModule,
  modules: reachableModules(options.stored.mainModule, {
    ...Object.fromEntries(Object.entries(options.shared).map(([name, js]) => [name, { js }])),
    ...options.stored.modules,
  } as Record<string, WorkerLoaderModule | string>),
  env: options.env,
  globalOutbound: options.globalOutbound,
  ...(options.tail === undefined ? {} : { tails: [options.tail] }),
  ...(options.cpuMs === undefined ? {} : { limits: { cpuMs: options.cpuMs } }),
});
