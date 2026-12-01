import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { createHash, randomUUID } from "node:crypto";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const relinkApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "relinked-accounts",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { Activity, Workflow, WorkflowEngine } from "effect/workflow"

const Key = Provider.apiKey({ name: "Relinked key service", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")
const Outcome = Schema.Struct({ ok: Schema.Boolean, fingerprint: Schema.optionalKey(Schema.String), error: Schema.optionalKey(Schema.String) })
const describe = (account: Effect.Effect<Accounts.Account, unknown, any>) =>
  Effect.gen(function*() {
    const credential = yield* (yield* account).credential
    const digest = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(Redacted.value(credential.token))))
    return { ok: true, fingerprint: hex(digest).slice(0, 16) }
  }).pipe(Effect.catch((error: any) => Effect.succeed({ ok: false, error: String(error._tag) })))
const user = accounts.user as Record<string, Accounts.UserAccount>

export const Check = Workflow.make("Check", {
  payload: { id: Schema.String, userId: Schema.String },
  success: Outcome,
  idempotencyKey: ({ id }) => id,
})
const CheckLive = Check.toLayer(({ userId }) =>
  Activity.make({ name: "resolve", success: Outcome, execute: describe(user["key"]!.of(userId)) }),
)

const Of = Tool.make("of", { parameters: Schema.Struct({ userId: Schema.String }), success: Outcome }).annotate(Tool.Readonly, true)
const Run = Tool.make("check", {
  parameters: Schema.Struct({ id: Schema.String, userId: Schema.String }),
  success: Outcome,
  dependencies: [WorkflowEngine.WorkflowEngine],
}).annotate(Tool.Readonly, true)
const RunId = Tool.make("checkId", {
  parameters: Schema.Struct({ id: Schema.String, userId: Schema.String }),
  success: Schema.String,
}).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Of, Run, RunId)
const ToolsLive = Tools.toLayer({
  of: ({ userId }) => describe(user["key"]!.of(userId)),
  check: ({ id, userId }) => Check.execute({ id, userId }).pipe(Effect.orDie),
  checkId: ({ id, userId }) => Check.executionId({ id, userId }).pipe(Effect.orDie),
})

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "relinked-accounts",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
export const app = Layer.mergeAll(Mcp, CheckLive)
`,
  },
];

const Outcome = Schema.Struct({
  ok: Schema.Boolean,
  fingerprint: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ path: Schema.String, ok: Schema.Literal(true), value: Outcome }),
  }),
});
const fingerprintOf = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 16);

layer(HostedLive, { excludeTestServices: true })("A member's replaced link", (it) => {
  it.effect(
    scenarios.selfHostAppsRelinkedAccount.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, agent, setAudience, linkKey, userOf } =
            yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const app = yield* deploy(
            actors.owner,
            `Relinked ${randomUUID().slice(0, 8)}`,
            relinkApp,
          );
          yield* setAudience(app.id, { kind: "everyone" });
          const member = yield* userOf(actors.member);
          const owner = yield* agent(actors.owner, "owner");
          const tool = `tools[${JSON.stringify(app.slug)}]`;
          const resolve = (step: string) =>
            Effect.map(
              owner.tool(
                step,
                "call",
                { calls: { path: `${tool}.of`, input: { userId: member.id } } },
                Called,
              ),
              (called) => called.execution.value.value,
            );
          const check = (step: string, id: string) =>
            Effect.map(
              owner.tool(
                step,
                "call",
                { calls: { path: `${tool}.check`, input: { id, userId: member.id } } },
                Called,
              ),
              (called) => called.execution.value.value,
            );
          const first = fingerprintOf("first-key");
          const second = fingerprintOf("second-key");
          yield* linkKey(actors.member, app.id, "key", "first-key");
          const before = {
            tool: yield* resolve("of(member) with the first key"),
            workflow: yield* check("A workflow with the first key", "before"),
          };
          yield* linkKey(actors.member, app.id, "key", "second-key");
          const straightAfter = {
            tool: yield* resolve("of(member) straight after the replacement"),
            newWorkflow: yield* check("A new workflow straight after", "straight-after"),
            sameWorkflow: yield* check("The first workflow again, straight after", "before"),
          };
          const runId = (yield* owner.tool(
            "The first workflow's run id",
            "call",
            { calls: { path: `${tool}.checkId`, input: { id: "before", userId: member.id } } },
            Schema.Struct({
              execution: Schema.Struct({
                ok: Schema.Literal(true),
                value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.String }),
              }),
            }),
          )).execution.value.value;
          const rerun = yield* owner.raw("Rerun the first workflow with appRuns.rerun", "execute", {
            code: `return await tools.executor.appRuns.rerun({ path: { app: ${JSON.stringify(app.id)}, run: ${JSON.stringify(`workflow:Check:${runId}`)} } })`,
          });
          const rerunResult = yield* check("The first workflow once its rerun ends", "before");
          const named = (outcome: { readonly fingerprint?: string | undefined }) =>
            outcome.fingerprint === first
              ? "first"
              : outcome.fingerprint === second
                ? "second"
                : `other ${JSON.stringify(outcome)}`;
          const seen = {
            before: { tool: named(before.tool), workflow: named(before.workflow) },
            rerun: {
              answer: rerun.structuredContent,
              result: named(rerunResult),
            },
            straightAfter: {
              tool: named(straightAfter.tool),
              newWorkflow: named(straightAfter.newWorkflow),
              sameWorkflow: named(straightAfter.sameWorkflow),
            },
          };
          yield* evidence.json("relinked.json", seen);
          expect(seen.before, "with the first key linked, both read it").toEqual({
            tool: "first",
            workflow: "first",
          });
          expect(
            seen.straightAfter,
            "straight after the member replaces their key, a tool and a new workflow read the new one; the first workflow asked again by its id answers the result it stored",
          ).toEqual({ tool: "second", newWorkflow: "second", sameWorkflow: "first" });
          expect(
            seen.rerun.result,
            "the first workflow, rerun with appRuns.rerun, starts over and reads the new key",
          ).toBe("second");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    180_000,
  );
});
