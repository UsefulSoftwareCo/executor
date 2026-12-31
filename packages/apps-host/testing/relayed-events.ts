import type { McpBackend } from "@executor-js/mcp";
import { Effect, Redacted } from "effect";
import type { ControlPlane } from "../src/node/control-plane.ts";
import { describeCall, type CallSource } from "../src/node/host-client.ts";
import type { CallPins } from "../src/contracts/host-api.ts";
import { relayedEvents } from "../src/node/relayed-events.ts";

const target = { app: "app_desk", event: "note.added" };
const results: Readonly<Record<string, unknown>> = {
  "events/list": { events: [{ name: target.event, delivery: ["webhook"], inputSchema: {} }] },
  "events/subscribe": { refreshBefore: null },
};

export const relayedCalls = (pins: CallPins | undefined) =>
  Effect.gen(function* () {
    const calls: Array<{
      readonly method: string | null;
      readonly kind: string;
      readonly pins: unknown;
    }> = [];
    const asked: Array<string | null> = [];
    let kept: ReadonlyArray<string> | undefined;
    const served = relayedEvents({
      executor: {
        events: {
          definitions: () => Effect.succeed([]),
          relaySecret: () => Effect.succeed(Redacted.make("whsec_relay")),
          stop: () => Effect.void,
        },
      } as never,
      plane: {
        active: () => Effect.succeed({ mcp_path: "/mcp", build: "build_1" }),
        host: Effect.succeed({
          call: (_app: string, request: Request, _caller: unknown, source?: CallSource) => {
            const method = request.headers.get("mcp-method");
            calls.push({
              method,
              kind: describeCall(request, source ?? { via: "internal" }).kind,
              pins: source?.pins,
            });
            return Effect.succeed(Response.json({ result: results[method ?? ""] ?? {} }));
          },
        }),
      } as unknown as ControlPlane,
      backend: {
        subscribeEvent: (request: Parameters<McpBackend<Error>["subscribeEvent"]>[0]) =>
          Effect.sync(() => {
            kept = request.relayed?.accounts;
            return { id: "evs_1", refreshBefore: new Date(8.64e14) };
          }),
        unsubscribeEvent: () => Effect.void,
        findEventSubscription: () => Effect.succeed({ id: "evs_1", ...target, arguments: {} }),
      } as unknown as McpBackend<Error>,
      caller: Effect.succeed({ user: { id: "user_1" } } as never),
      accounts: (_app, event) => {
        asked.push(event);
        return Effect.succeed(pins);
      },
      relayUrl: (subscription) => `https://executor.example/${subscription}`,
    });
    const key = { arguments: {} };
    yield* served.subscribeEvent({ target, key } as never);
    yield* served.unsubscribeEvent({ key } as never);
    return { calls, kept, asked };
  });
