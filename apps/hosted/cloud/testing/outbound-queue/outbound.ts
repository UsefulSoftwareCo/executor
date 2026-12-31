import { credentialFetch, credentialKey, outboundGroupHeader } from "@executor-js/sdk/workerd";
import { Effect } from "effect";
import { relayed, type RelayObjects } from "../../src/implementation/app-outbound-relay.ts";
import { appOutboundRoutes, withoutGroup } from "../../src/implementation/app-outbound-routes.ts";

interface Environment {
  readonly UPSTREAM: {
    fetch(request: Request, options?: { readonly signal: AbortSignal }): Promise<Response>;
  };
  readonly RELAY: RelayObjects;
}

const routes = appOutboundRoutes(1_000);
const ignoresCancel = (request: Request) => new URL(request.url).pathname === "/deaf";
const held = new Map<string, () => void>();
let key: CryptoKey | undefined;

export default {
  async fetch(
    received: Request,
    environment: Environment,
    context: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<Response> {
    const program = received.headers.get(outboundGroupHeader);
    if (program !== null && !held.has(program)) held.set(program, routes.hold(program));
    key ??= await Effect.runPromise(credentialKey("outbound queue test"));
    return credentialFetch(program === null ? received : withoutGroup(received), {
      app: "app_queue",
      key,
      egress: { refusePrivateAddresses: false, selfOrigin: undefined, privateOrigins: [] },
      send: (request) =>
        routes.send(
          program,
          request,
          {
            direct: (sent, options) =>
              environment.UPSTREAM.fetch(sent, ignoresCancel(sent) ? undefined : options),
            relay: (slot, sent) =>
              relayed(
                environment.RELAY,
                slot,
                ignoresCancel(sent) ? new Request(sent.url, { headers: sent.headers }) : sent,
              ),
          },
          [],
          (ended) => context.waitUntil(ended),
        ),
    });
  },
};
