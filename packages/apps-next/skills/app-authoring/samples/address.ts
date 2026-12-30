import { App } from "apps";
import { Effect } from "effect";

// #region address
// Where a service should send this app's webhooks, and whether it can at all: most services
// deliver only to a public https address on the standard port. A local or self-hosted Executor
// gives an app an address like http://app-<id>.localhost:4789, which nothing outside reaches.
export const webhookTarget = Effect.map(App.url, (base) => {
  const address = new URL(base);
  const reachable =
    address.protocol === "https:" &&
    address.port === "" &&
    !address.hostname.endsWith(".localhost");
  return { url: `${base}/webhooks/service`, reachable };
});
// #endregion address
