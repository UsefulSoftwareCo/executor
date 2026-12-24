import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { Effect } from "effect";
import { withAppsHost } from "../src/node/executor.ts";

type Wrapped = ReturnType<typeof withAppsHost>;

export const deployCalls = (activeVersion: string | null) =>
  Effect.gen(function* () {
    const calls: Array<string> = [];
    const stopped = Effect.fail("stopped");
    const executor = {
      apps: {
        get: () => Effect.succeed({ id: "app_1", owner: "organization:acme", activeVersion }),
        deploy: () => stopped,
        deployChecked: () => {
          calls.push("deployChecked");
          return stopped;
        },
      },
    } as unknown as Parameters<Wrapped>[0];
    const wrapped = yield* withAppsHost({
      startup: "request",
      sql: () => stopped,
      toolSearch: { revive: () => undefined },
    } as unknown as Parameters<typeof withAppsHost>[0])(executor);
    yield* Effect.exit(
      wrapped.apps.deploy({
        app: "app_1",
        owner: "organization:acme",
        files: [],
      } as unknown as Parameters<Parameters<Wrapped>[0]["apps"]["deploy"]>[0]),
    );
    return calls;
  }).pipe(Effect.scoped, Effect.provide(NodeCrypto.layer));
