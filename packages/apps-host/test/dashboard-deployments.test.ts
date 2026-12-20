import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { AppId, AppNotDeployed, ToolName, VersionId, type Executor } from "@executor-js/sdk/core";
import { appsHostDashboard } from "../src/node/dashboard-view.ts";
import { AppsHostPlane } from "../src/node/executor.ts";
import { withRequestLookups } from "../src/node/request-deployments.ts";
import type { ActiveDeployment } from "../src/node/storage.ts";
import declarations from "./dashboard-deployments.verifies.ts";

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

const tool = (name: string, field: string) => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: { [field]: { type: "string" } } },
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
          ["dpl_first", first.map((name) => tool(name, "oldField"))],
          ["dpl_second", second.map((name) => tool(name, "newField"))],
        ]);
        let current = deployment("dpl_first");
        const plane = {
          active: () => Effect.sync(() => current),
          activeAll: Effect.sync(() => [current]),
          activeIdsFor: () => Effect.sync(() => [{ app: current.app, deployment: current.id }]),
          tools: (shown: ActiveDeployment) => Effect.succeed(tools.get(shown.id) ?? []),
          freshen: () => Effect.succeed(false),
          freshenLater: () => Effect.void,
        };
        const notDeployed = () => Effect.fail(new AppNotDeployed({ app }));
        const fallbackTools: Pick<Executor["tools"], "list" | "index" | "get"> = {
          list: notDeployed,
          index: notDeployed,
          get: notDeployed,
        };
        const base = {
          tools: fallbackTools,
          skills: {},
          schedules: {},
          webhooks: {},
          apps: { workflows: {}, workflowRuns: {} },
        };
        const executor = Object.assign(base as Executor, { [AppsHostPlane]: plane });
        const view = appsHostDashboard(executor, {
          caller: Effect.succeed({ user: { id: "owner" }, organization: { id: "local" } }),
        }).view(executor);

        const list = view.tools.list({ app });
        const details = view.tools.get({ app, tool: ToolName.make("first") });
        const before = yield* list;
        expect(before.version).toBe("dpl_first");
        expect(before.items.map((item) => item.name)).toEqual(first);
        expect((yield* details).inputSchema).toEqual({
          type: "object",
          properties: { oldField: { type: "string" } },
        });

        current = deployment("dpl_second");
        const after = yield* list;
        expect(after.version).toBe("dpl_second");
        expect(after.items.map((item) => item.name)).toEqual(second);
        const index = yield* view.tools.index({ app, version: VersionId.make("dpl_second") });
        expect(index.version).toBe("dpl_second");
        expect(index.items.map((item) => item.name)).toEqual(second);
        expect((yield* details).inputSchema).toEqual({
          type: "object",
          properties: { newField: { type: "string" } },
        });
        const addedTool = yield* view.tools.get({ app, tool: ToolName.make("new_0") });
        expect(addedTool.version).toBe("dpl_second");
        expect(addedTool.name).toBe("new_0");

        yield* withRequestLookups(
          Effect.gen(function* () {
            expect((yield* list).version).toBe("dpl_second");
            current = deployment("dpl_first");
            expect((yield* list).version).toBe("dpl_second");
          }),
        );
        expect((yield* list).version).toBe("dpl_first");
      }),
  ),
});
