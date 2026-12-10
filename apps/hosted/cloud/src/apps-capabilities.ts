import { WorkerEntrypoint } from "cloudflare:workers";
import { controlHandler, withoutAccountsRoute } from "@executor-js/apps-host/portable";
import type { AssetsLike } from "@executor-js/apps-host/stores/assets";
import { keptVendorSets } from "./apps-vendor-sets-kept.ts";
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
  readonly STORE: R2BucketLike;
  readonly FILES: R2FilesBucketLike;
  readonly ASSETS: AssetsLike;
  readonly APPS_ACCOUNTS?: AccountsAnswerer;
  readonly APPS_HOST_AUTH?: string;
  readonly VENDOR_ASSETS_HIDDEN_FOR_TEST?: string;
  readonly PURGE_REFUSED_FOR_TEST?: string;
}

const accountPath =
  /^\/apps\/[^/]+\/(accounts\/(token|owners|list|rejected)|settings\/read|events\/(due|start|release|result)|app-events\/record)$/u;

const handlers = new WeakMap<object, (request: Request) => Promise<Response>>();

const handlerFor = (env: CapabilitiesEnvironment) => {
  const known = handlers.get(env);
  if (known !== undefined) return known;
  const stores = {
    builds: r2BuildStore(env.STORE),
    vendor: keptVendorSets(
      env.STORE,
      env.VENDOR_ASSETS_HIDDEN_FOR_TEST === "true" ? undefined : env.ASSETS,
    ),
    files: r2FileStore(env.FILES, defaultFileLimits, {
      purgeRefusedForTest: env.PURGE_REFUSED_FOR_TEST === "true",
    }),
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
    if (
      accounts !== undefined &&
      secret !== undefined &&
      accountPath.test(new URL(request.url).pathname)
    )
      return accounts.appsHostAccounts(secret, request);
    return handlerFor(this.env)(request);
  }
}

export default {
  fetch: (): Response => new Response(null, { status: 404 }),
};
