import { registerHooks } from "node:module";
import { withTsx } from "../../../../packages/dashboard-start/test/tsx.ts";

// external: Vite replaces import.meta.env while it builds a dashboard. Node, which loads these modules for a test, leaves it undefined, and the lab has already loaded this one, so the test needs a copy under its own address.
const read = "/dashboard-start/src/contracts/api.ts";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context);
    return found.url.endsWith(read) ? { ...found, url: `${found.url}?server` } : found;
  },
  load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith(`${read}?server`)) return loaded;
    const source =
      typeof loaded.source === "string" ? loaded.source : new TextDecoder().decode(loaded.source);
    return { ...loaded, source: source.replaceAll("import.meta.env.SSR", "true") };
  },
});
const load = async () => {
  const { appsWaitingForSetupAtom, hostedAppAccountsAtom, hostedRunsAtom } =
    await import("../src/contracts/apps-host.ts");
  const { apiFetchAtom } = await import("@executor-js/dashboard-start/api");
  const { HostedFailure } = await import("../src/implementation/components/dashboard-bindings.tsx");
  return {
    apiFetchAtom,
    appsWaitingForSetupAtom,
    hostedAppAccountsAtom,
    hostedRunsAtom,
    HostedFailure,
  };
};
export const {
  apiFetchAtom,
  appsWaitingForSetupAtom,
  hostedAppAccountsAtom,
  hostedRunsAtom,
  HostedFailure,
} = await withTsx(load).finally(() => hooks.deregister());
