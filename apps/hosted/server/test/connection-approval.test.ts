import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { ApprovalMode, ConnectionId, mcpResource, type McpAddress } from "@executor-js/mcp-auth";
import { Effect } from "effect";
import { answerConsent, answerDevice } from "../testing/agent-sign-in.ts";
import { origin, startAuthHost } from "../testing/auth-host.ts";
import declarations from "./connection-approval.verifies.ts";

const asks = ConnectionId.make("asks");
const open = ConnectionId.make("open");
const app = {
  app: "app_00000000-0000-4000-8000-000000000001",
  runsAs: [{ kind: "app" }],
  tools: { kind: "all" },
};
const address = (address: McpAddress) => mcpResource(origin, address);

const start = Effect.gen(function* () {
  const host = yield* startAuthHost("off");
  const member = yield* Effect.promise(() => host.person("member"));
  yield* Effect.promise(() => host.join(member.id, "member"));
  const owner = { userId: member.id, resource: host.team };
  const call = (
    name: "createMcpConnection" | "updateMcpConnection",
    body: Readonly<Record<string, unknown>>,
  ) =>
    Effect.promise(async (): Promise<Record<string, unknown> | number> => {
      const api: Record<string, unknown> = { ...host.api() };
      const endpoint = api[name];
      if (typeof endpoint !== "function") throw new Error(`No ${name}`);
      try {
        return await endpoint({
          body: { ...owner, name: "Connection", policy: { apps: [app] }, ...body },
        });
      } catch (error) {
        return typeof error === "object" && error !== null && "statusCode" in error
          ? Number(error.statusCode)
          : Promise.reject(error);
      }
    });
  const stored = (id: ConnectionId) =>
    (host.tables["mcpConnection"] ?? []).find((row) => row["id"] === id);
  return { host, agent: host.browser(), member, call, stored };
});

tests(declarations, {
  "sign-ins-need-the-connections-approval": property(
    {},
    () =>
      Effect.gen(function* () {
        const { agent, call, host, member } = yield* start;
        yield* call("createMcpConnection", { id: asks, approval: "browser" });
        yield* call("createMcpConnection", { id: open });
        const signIns = {
          browser: async (asked: Parameters<typeof answerConsent>[3]) =>
            (await answerConsent(agent, member, host.team, asked)).consent,
          device: (asked: Parameters<typeof answerDevice>[3]) =>
            answerDevice(agent, member, host.team, asked),
        };
        const grants = () => (host.tables["mcpGrant"] ?? []).length;
        for (const [flow, answer] of Object.entries(signIns))
          for (const connection of [asks, open])
            for (const mode of ApprovalMode.literals)
              for (const asked of [
                { resource: address({ mode, connection }) },
                { resource: address({ mode: "model", connection }), settings: { mode } },
                {
                  resource: address({ mode: "browser" }),
                  settings: { mode, access: { kind: "connection" as const, id: connection } },
                },
              ]) {
                const before = grants();
                const response = yield* Effect.promise(() => answer(asked));
                const allowed = connection === open || mode === "browser";
                expect(
                  { flow, asked, status: response.status, created: grants() - before },
                  yield* Effect.promise(() => response.clone().text()),
                ).toEqual({ flow, asked, status: allowed ? 200 : 403, created: allowed ? 1 : 0 });
              }
      }),
    { runs: 1 },
  ),
  "kept-from-creation": property(
    {},
    () =>
      Effect.gen(function* () {
        const { call, stored } = yield* start;
        const ordinary = JSON.stringify({ apps: [app] });
        const required = JSON.stringify({ apps: [app], approval: "browser" });
        const inPolicy = { apps: [app], approval: "browser" };

        expect(yield* call("createMcpConnection", { id: open, policy: inPolicy })).toMatchObject({
          policy: { apps: [app] },
        });
        expect(stored(open)?.["policy"]).toBe(ordinary);
        expect(yield* call("createMcpConnection", { id: open, approval: "browser" })).toBe(409);
        const edited = yield* call("updateMcpConnection", {
          id: open,
          policy: inPolicy,
          approval: "browser",
        });
        expect(edited).toHaveProperty("policy", { apps: [app] });
        expect(stored(open)?.["policy"]).toBe(ordinary);

        const created = yield* call("createMcpConnection", { id: asks, approval: "browser" });
        expect(created).toMatchObject({ policy: { approval: "browser" } });
        expect(yield* call("createMcpConnection", { id: asks, approval: "browser" })).toEqual(
          created,
        );
        yield* call("updateMcpConnection", { id: asks, name: "Renamed" });
        expect(stored(asks)).toMatchObject({ name: "Renamed", policy: required });
      }),
    { runs: 1 },
  ),
});
