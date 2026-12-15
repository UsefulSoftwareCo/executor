import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Data, Effect, Schema } from "effect";
import { AppId, type Executor } from "@executor-js/sdk/core";
import { appsHostDashboard } from "../src/node/dashboard-view.ts";
import { AppsHostPlane } from "../src/node/executor.ts";
import type { ActiveDeployment } from "../src/node/storage.ts";
import declarations from "./dashboard-deployments.verifies.ts";

class AppNotDeployed extends Data.TaggedError("AppNotDeployed")<{}> {}

const app = AppId.make("app_redeployed");

const deployment = (id: string): ActiveDeployment => ({
  app,
  id,
  owner: "owner",
  build: "build",
  source_commit: null,
  instructions: null,
  unavailable: null,
  skills: [],
  mcp_path: null,
  public_paths: [],
  tools_ttl_ms: null,
  listed_at: new Date(0),
  refreshed_at: new Date(0),
  needs_setup: null,
  created_at: new Date(0),
  description: null,
  per_member: false,
  deploying: false,
});

const tool = (name: string) => ({
  name,
  description: name,
  inputSchema: { type: "object" },
  readOnly: true,
});

tests(declarations, {
  "redeploy-shows-on-next-dashboard-read": property(
    { added: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })) },
    ({ added }) =>
      Effect.gen(function* () {
        const first = ["first"];
        const second = [...first, ...Array.from({ length: added }, (_, i) => `new_${i}`)];
        const tools = new Map([
          ["dpl_first", first],
          ["dpl_second", second],
        ]);
        let current = deployment("dpl_first");
        const plane = {
          active: () => Effect.sync(() => current),
          activeAll: Effect.sync(() => [current]),
          activeIdsFor: () => Effect.sync(() => [{ app: current.app, deployment: current.id }]),
          tools: (shown: ActiveDeployment) => Effect.succeed((tools.get(shown.id) ?? []).map(tool)),
          freshen: () => Effect.succeed(false),
          freshenLater: () => Effect.void,
        };
        const notDeployed = () => Effect.fail(new AppNotDeployed());
        const executor = {
          [AppsHostPlane]: plane,
          tools: { list: notDeployed, index: notDeployed, get: notDeployed },
          skills: {},
          schedules: {},
          webhooks: {},
          apps: { workflows: {}, workflowRuns: {} },
        } as unknown as Executor;
        const view = appsHostDashboard(executor, {
          caller: Effect.succeed({} as never),
        }).view(executor);

        const before = yield* view.tools.list({ app });
        expect(before.version).toBe("dpl_first");
        expect(before.items.map((item) => item.name)).toEqual(first);

        current = deployment("dpl_second");
        const after = yield* view.tools.list({ app });
        expect(after.version).toBe("dpl_second");
        expect(after.items.map((item) => item.name)).toEqual(second);
        const index = yield* view.tools.index({ app });
        expect(index.version).toBe("dpl_second");
        expect(index.items.map((item) => item.name)).toEqual(second);
      }),
  ),
});
