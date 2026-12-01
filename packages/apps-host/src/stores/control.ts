import { Effect, Option } from "effect";
import type { BuildStoreShape, VendorStoreShape } from "./r2.ts";

export { platformVendorOwner } from "./r2.ts";

export interface StoresControl {
  readonly builds: BuildStoreShape;
  readonly vendor: VendorStoreShape;
}

const buildPath = /^\/builds\/([^/]+)$/u;
const vendorPath = /^\/vendor\/([0-9a-f]{64})$/u;

const json = (text: string) =>
  new Response(text, { status: 200, headers: { "content-type": "application/json" } });

const empty = (status: number) => new Response(null, { status });

const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(effect);

export const storesControlFetch =
  (control: StoresControl) =>
  async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const build = buildPath.exec(url.pathname)?.[1];
    if (build !== undefined) {
      if (request.method !== "GET" && request.method !== "HEAD") return empty(405);
      const stored = await run(control.builds.get(decodeURIComponent(build)));
      if (Option.isNone(stored)) return empty(404);
      return request.method === "HEAD" ? empty(200) : json(stored.value);
    }
    const key = vendorPath.exec(url.pathname)?.[1];
    if (key === undefined) return empty(404);
    if (request.method === "HEAD") return empty((await run(control.vendor.has(key))) ? 200 : 404);
    if (request.method !== "GET") return empty(405);
    const stored = await run(control.vendor.get(key));
    return Option.isNone(stored) ? empty(404) : json(stored.value);
  };
