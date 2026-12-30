import { expect } from "@effect/vitest";
import { facetIdentity } from "@executor-js/app-data/cloudflare";
import { property, tests } from "@executor-js/lab";
import { createHash } from "node:crypto";
import { Effect, Schema } from "effect";
import { appNetworkModule } from "../src/implementation/app-network.ts";
import { appWorker, hostModulesRevision } from "../src/implementation/app-runner.ts";
import { appFacetBridge, appRpcBridge } from "../src/implementation/worker-bridge.ts";
import declarations from "./app-worker-name.verifies.ts";

const Build = Schema.String.check(Schema.isPattern(/^bld_[a-z0-9]{1,12}$/u));

const loadedBesideApps = [
  appNetworkModule,
  appRpcBridge("app"),
  appRpcBridge("app", "call"),
  appFacetBridge("app"),
].join("\n");

tests(declarations, {
  "names-host-modules": property(
    { build: Build, database: Schema.Boolean },
    ({ build, database }) =>
      Effect.gen(function* () {
        expect(
          createHash("sha256").update(loadedBesideApps).digest("hex").slice(0, 12),
          "the modules loaded beside apps changed: set hostModulesRevision to this",
        ).toBe(hostModulesRevision);
        const invocation = {
          app: "app_one",
          build,
          database,
          command: { operation: "call", tool: "list", input: {} } as const,
          accounts: { app: {}, user: {} },
        };
        const worker = yield* appWorker(invocation);
        expect(worker.mode).toBe(database ? "facet" : "worker");
        expect(worker.name).toBe(`app_one:${worker.identity}`);
        expect(worker.identity).toBe((yield* appWorker(invocation)).identity);
        expect(worker.identity, "the name covers more than the app's own build").not.toBe(
          yield* facetIdentity(build, {}),
        );
      }),
  ),
});
