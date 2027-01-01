import { WorkerEntrypoint } from "cloudflare:workers";
import { controlHandler, withoutAccountsRoute } from "@executor-js/apps-host/portable";
import type { AssetsLike } from "@executor-js/apps-host/stores/assets";
import { keptVendorSets } from "./apps-vendor-sets-kept.ts";
import {
  answered,
  beginKeeping,
  holdKeeping,
  purgeKeeping,
} from "./implementation/kept-app-removals.ts";
import {
  giveBackHostData,
  type HostDataBucket,
  type HostDataBuckets,
} from "./implementation/held-host-data.ts";
import { failureSummary } from "./implementation/failure-summary.ts";
import { defaultFileLimits } from "@executor-js/apps-host/contracts/limits";
import { r2FileStore, type R2FilesBucketLike } from "@executor-js/apps-host/stores/r2-files";
import { r2BuildStore, type R2BucketLike } from "@executor-js/apps-host/stores/r2";
import { Effect } from "effect";
import { HttpEffect, HttpServerResponse } from "effect/http";

interface AccountsAnswerer {
  readonly appsHostAccounts: (secret: string, request: Request) => Promise<Response>;
}

interface CapabilitiesEnvironment {
  readonly STORE: R2BucketLike & HostDataBucket;
  readonly FILES: R2FilesBucketLike & HostDataBucket;
  readonly HELD?: HostDataBucket;
  readonly ASSETS: AssetsLike;
  readonly APPS_ACCOUNTS?: AccountsAnswerer;
  readonly APPS_HOST_AUTH?: string;
}

const accountPath =
  /^\/apps\/[^/]+\/(accounts\/(token|owners|list|rejected)|settings\/read|events\/(due|start|release|result)|app-events\/record|starts\/allowed|removal\/(begin|finish|late))$/u;

const beginPath = /^\/apps\/([^/]+)\/removal\/begin$/u;
const keptPath = /^\/kept\/([^/]+)\/(hold|give-back)$/u;

const purgePath = /^\/files\/([^/]+)\/purge$/u;

const bucketsOf = (env: CapabilitiesEnvironment): HostDataBuckets | undefined =>
  env.HELD === undefined ? undefined : { files: env.FILES, platform: env.STORE, held: env.HELD };

const handlers = new WeakMap<object, (request: Request) => Promise<Response>>();

const handlerFor = (env: CapabilitiesEnvironment) => {
  const known = handlers.get(env);
  if (known !== undefined) return known;
  const stores = {
    builds: r2BuildStore(env.STORE),
    vendor: keptVendorSets(env.STORE, env.ASSETS),
    files: r2FileStore(env.FILES, defaultFileLimits),
  };
  const handler = HttpEffect.toWebHandler(
    controlHandler(stores, withoutAccountsRoute).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Apps host control request failed", {
          errors: failureSummary(cause),
        }).pipe(Effect.as(HttpServerResponse.empty({ status: 500 }))),
      ),
    ),
  );
  handlers.set(env, handler);
  return handler;
};

export class AppsHostControl extends WorkerEntrypoint<CapabilitiesEnvironment> {
  fetch(request: Request): Promise<Response> {
    const accounts = this.env.APPS_ACCOUNTS;
    const secret = this.env.APPS_HOST_AUTH;
    const { pathname } = new URL(request.url);
    if (accounts !== undefined && secret !== undefined && accountPath.test(pathname)) {
      const forward = (asked: Request) => accounts.appsHostAccounts(secret, asked);
      const removing = beginPath.exec(pathname)?.[1];
      return removing === undefined
        ? forward(request)
        : beginKeeping(bucketsOf(this.env), decodeURIComponent(removing), request, forward);
    }
    const [, kept, step] = keptPath.exec(pathname) ?? [];
    const buckets = bucketsOf(this.env);
    const begin = async (asked: Request) =>
      accounts === undefined || secret === undefined
        ? new Response(null, { status: 503 })
        : accounts.appsHostAccounts(secret, asked);
    if (kept !== undefined && buckets !== undefined) {
      const app = decodeURIComponent(kept);
      return step === "hold"
        ? holdKeeping(buckets, app, begin)
        : answered(app, giveBackHostData(buckets, app));
    }
    const answer = () => handlerFor(this.env)(request);
    const purged = purgePath.exec(pathname)?.[1];
    if (purged === undefined) return answer();
    return purgeKeeping(buckets, decodeURIComponent(purged), answer, begin);
  }
}

export default {
  fetch: (): Response => new Response(null, { status: 404 }),
};
