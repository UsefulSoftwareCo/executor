import { Effect } from "effect";
import { parseUrl } from "@executor-js/utils/url";

const wildcard =
  /^https:\/\/\*\.((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59}))$/u;

export const refusedBrowserHost = (hosts: readonly string[]) =>
  Effect.gen(function* () {
    for (const host of hosts) {
      if (!host.includes("*")) {
        if (parseUrl(host)?.origin !== host || host.endsWith(".localhost")) return host;
        continue;
      }
      const parent = wildcard.exec(host)?.[1];
      if (parent === undefined || host.length > 261 || parent.endsWith(".localhost")) return host;
      // external: Cloud Worker size budgets; the public suffix list is large.
      const { getDomain } = yield* Effect.promise(() => import("tldts"));
      if (!getDomain(parent, { allowPrivateDomains: true })) return host;
    }
    return undefined;
  });
