import type { McpBackend } from "@executor-js/mcp";
import { type Grant, GrantId } from "@executor-js/mcp-auth";
import type { ExecutorEvents } from "@executor-js/sdk/core";
import { Effect, Redacted } from "effect";
import {
  servedAppsDatabase,
  servedAppsHost,
} from "../../../../packages/apps-host/testing/served-apps.ts";
import { localOperator } from "../src/implementation/apps-host.ts";
import { localMcpBackend } from "../src/implementation/mcp.ts";

export const localSubscriber = (grant: string) =>
  Effect.gen(function* () {
    const host = yield* servedAppsHost;
    const asked: Array<Parameters<ExecutorEvents["subscribe"]>[0]> = [];
    const full: Grant = {
      id: GrantId.make(grant),
      policy: { kind: "all" },
      target: { kind: "mcp", mode: "model" },
    };
    const backend: McpBackend<Error> = localMcpBackend(
      host.sql,
      {
        ...host.executor,
        events: {
          ...host.executor.events,
          subscribe: (request) => {
            asked.push(request);
            return Effect.die("the test only reads what is asked");
          },
        },
      },
      grant,
      Effect.succeed(full),
    );
    yield* backend
      .subscribeEvent({
        target: { app: null, event: null },
        key: {
          callbackUrl: "https://agent.example/events",
          name: "executor.app_event",
          arguments: {},
        },
        secret: Redacted.make(`whsec_${Buffer.alloc(32, 7).toString("base64")}`),
      })
      .pipe(Effect.exit);
    return asked.map(({ subject, key }) => ({ member: subject, grant: key.principal }));
  }).pipe(Effect.scoped, Effect.provide(servedAppsDatabase));

export const operator = localOperator.user.id;
