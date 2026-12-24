import { type Handoff, makeHandoff } from "@executor-js/sdk/core";
import { Clock, Effect, Option } from "effect";
import { HttpServerResponse } from "effect/http";

export const listingSlots = 64;
export const listingWaitMillis = 30_000;

const listingMethods = new Set([
  "server/discover",
  "tools/list",
  "prompts/list",
  "resources/list",
  "resources/templates/list",
  "skills/list",
]);

export const isListing = (httpMethod: string, mcpMethod: string | undefined) =>
  httpMethod === "POST" && mcpMethod !== undefined && listingMethods.has(mcpMethod);

const busy = HttpServerResponse.jsonUnsafe(
  {
    jsonrpc: "2.0",
    id: null,
    error: {
      code: -32013,
      message:
        "This MCP session is answering too many list requests at once, and this one did not get its turn in time. Nothing was done. Retry in a few seconds.",
    },
  },
  { status: 503, headers: { "retry-after": "2", "cache-control": "no-store" } },
);

export const makeListingQueue = (slots = listingSlots, waitMillis = listingWaitMillis) => {
  const state = { running: 0 };
  const waiting: Array<Handoff<void>> = [];
  const release = Effect.suspend(() => {
    const next = waiting.shift();
    if (next !== undefined) return Effect.asVoid(next.settle(undefined));
    state.running -= 1;
    return Effect.void;
  });
  const abandon = (turn: Handoff<void>) =>
    Effect.suspend(() => {
      const at = waiting.indexOf(turn);
      if (at === -1) return release;
      waiting.splice(at, 1);
      return Effect.void;
    });
  return <E, R>(
    work: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ): Effect.Effect<HttpServerResponse.HttpServerResponse, E, R> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (state.running < slots) state.running += 1;
        else {
          const turn = makeHandoff<void>();
          const ahead = waiting.push(turn);
          const from = yield* Clock.currentTimeMillis;
          const given = yield* restore(Effect.timeoutOption(turn.await, waitMillis)).pipe(
            Effect.onInterrupt(() => abandon(turn)),
          );
          yield* Effect.annotateCurrentSpan({
            "executor.mcp.listing.ahead": ahead,
            "executor.mcp.listing.waited_ms": (yield* Clock.currentTimeMillis) - from,
          });
          if (Option.isNone(given)) {
            yield* abandon(turn);
            yield* Effect.annotateCurrentSpan("executor.mcp.refused", "listing-busy");
            return busy;
          }
        }
        return yield* restore(work).pipe(Effect.ensuring(release));
      }),
    );
};
