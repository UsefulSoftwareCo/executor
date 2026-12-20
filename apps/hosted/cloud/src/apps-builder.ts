import type { Fetcher } from "@cloudflare/workers-types";
import { HostPaths } from "@executor-js/apps-host/contracts/host-api";
import { storesControlFetch } from "@executor-js/apps-host/stores/control";
import { r2BuildStore, type R2BucketLike } from "@executor-js/apps-host/stores/r2";
import { supportedVendorSets, type AssetsLike } from "@executor-js/apps-host/stores/assets";
import {
  PAGE_VENDOR_DIRECTORY,
  PAGE_VENDOR_FILE,
} from "@executor-js/apps-host/contracts/page-vendor";
import {
  buildRouteWith,
  type BuildEnvironment,
  type PreparedVendorSets,
} from "@executor-js/apps-host/worker/entry";

type PageVendorSet = NonNullable<
  Awaited<ReturnType<NonNullable<PreparedVendorSets["pageVendor"]>>>
>;
import { keptVendorSets } from "./apps-vendor-sets-kept.ts";

interface BuilderEnvironment extends Omit<BuildEnvironment, "APPS_PACKAGE" | "CONTROL"> {
  readonly ASSETS: Fetcher;
  readonly STORE: R2BucketLike;
}

const appsPackage = (assets: Fetcher) =>
  assets
    .fetch("https://assets.invalid/apps-package.json")
    .then(
      (response: { json(): Promise<unknown> }) =>
        response.json() as Promise<Readonly<Record<string, string>>>,
    );

const vendorReads = (store: R2BucketLike, assets: AssetsLike) => {
  const answer = storesControlFetch({
    builds: r2BuildStore(store),
    vendor: keptVendorSets(store, assets),
  });
  return {
    fetch: (input: string, init?: RequestInit) => {
      const request = new Request(input, init);
      const route = new URL(request.url).pathname;
      if (route.startsWith("/page-vendor/") && !route.split("/").includes(".."))
        return assets.fetch(
          `https://assets.invalid/vendor/${PAGE_VENDOR_DIRECTORY}/${route.slice("/page-vendor/".length)}`,
        ) as unknown as Promise<Response>;
      return route.startsWith("/vendor/")
        ? answer(request)
        : Promise.resolve(new Response(null, { status: 404 }));
    },
  };
};

export default {
  async fetch(request: Request, env: BuilderEnvironment): Promise<Response> {
    if (request.headers.get("authorization") !== `Bearer ${env.AUTH}`)
      return new Response(null, { status: 401 });
    const route = HostPaths.parse(new URL(request.url).pathname);
    if (route?.kind !== "build" || request.method !== "POST")
      return new Response(null, { status: 404 });
    const assets = env.ASSETS as unknown as AssetsLike;
    const supported = await supportedVendorSets(assets);
    const pageVendor = async () => {
      const answer = await assets.fetch(`https://assets.invalid/vendor/${PAGE_VENDOR_FILE}`);
      return answer.ok ? (JSON.parse(await answer.text()) as PageVendorSet) : undefined;
    };
    return buildRouteWith({ supported, builtInPages: true, pageMode: "surface", pageVendor })(
      request,
      {
        ...env,
        APPS_PACKAGE: await appsPackage(env.ASSETS),
        CONTROL: vendorReads(
          env.STORE,
          env.ASSETS as unknown as AssetsLike,
        ) as unknown as BuildEnvironment["CONTROL"],
      },
    );
  },
};
