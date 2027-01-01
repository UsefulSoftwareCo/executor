import { getHeapStatistics, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { AppId, AppSlug, ToolSearchListing, VersionId } from "@executor-js/sdk/core";
import { Deferred, Effect, Fiber } from "effect";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import { defaultMcpLimits, makeMcp, type McpBackend } from "../src/index.ts";

setFlagsFromString("--expose-gc");
const runCollector = runInNewContext("gc") as () => void;
const collect = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve))).pipe(
  Effect.andThen(Effect.sync(runCollector)),
  Effect.repeat({ times: 5 }),
);
export const memoryInUse = Effect.map(collect, () => {
  const { used_heap_size, external_memory } = getHeapStatistics();
  return used_heap_size + external_memory;
});

const chunkBytes = 65_536;
const streamed = (message: unknown) => {
  const bytes = new TextEncoder().encode(JSON.stringify(message));
  return () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += chunkBytes)
          controller.enqueue(bytes.slice(at, at + chunkBytes));
        controller.close();
      },
    });
};

const version = "dpl_notes" as VersionId;
const notes = {
  id: "app_notes" as AppId,
  slug: "notes" as AppSlug,
  name: "Notes",
  activeVersion: version,
};
const accounts = { app: {} };

export const callWithLargeInput = (characters: number) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const unused = Effect.die("not used by this test");
    const backend: McpBackend<Error> = {
      listApps: () => Effect.succeed([notes]),
      hintAppBySlug: () => Effect.succeed(notes),
      listAccounts: () => Effect.succeed({}),
      listTools: () => Effect.succeed({ version, accounts, items: [], routers: [] }),
      searchableTools: () =>
        Effect.succeed({
          listing: "listing_notes" as ToolSearchListing,
          version,
          accounts,
          routers: [],
        }),
      searchTools: () => Effect.succeed({ items: [], remaining: 0, missing: [] }),
      callTool: ({ input }) =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(finish)),
          Effect.as({
            status: "completed" as const,
            value: { received: String((input as { readonly text: string }).text.length) },
          }),
        ),
      listSkills: () => unused,
      bundleSkills: () => unused,
      readSkill: () => unused,
      openSkill: () => unused,
      authorizeElicitation: () => Effect.void,
      resumeInvocation: () => unused,
      findEventSubscription: () => Effect.succeed(null),
      subscribeEvent: () => unused,
      unsubscribeEvent: () => unused,
    };
    const host = yield* makeMcp({
      backend,
      caller: Effect.succeed("test"),
      mode: Effect.succeed("model"),
      instructions: "# Executor",
      limits: defaultMcpLimits,
      annotateSkillRead: () => Effect.void,
    });
    const send = (body: () => ReadableStream<Uint8Array>, headers: Record<string, string>) =>
      Effect.gen(function* () {
        const answered = { session: "", text: "" };
        const init: RequestInit & { readonly duplex: "half" } = {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...headers,
          },
          body: body(),
          duplex: "half",
        };
        yield* HttpEffect.toHandled(host.http, (_request, response) =>
          Effect.gen(function* () {
            const web = HttpServerResponse.toWeb(response, {
              context: yield* Effect.context<never>(),
            });
            answered.session = web.headers.get("mcp-session-id") ?? "";
            answered.text = yield* Effect.promise(() => web.text());
          }),
        ).pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(new Request("http://mcp.test/mcp", init)),
          ),
        );
        return answered;
      });
    const protocol = "2025-06-18";
    const { session } = yield* send(
      streamed({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: {
          protocolVersion: protocol,
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      }),
      {},
    );
    const large = streamed({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "call",
        arguments: {
          calls: { path: "tools.notes.save", input: { text: "a".repeat(characters) } },
        },
      },
    });
    const before = yield* memoryInUse;
    const call = yield* Effect.forkChild(
      send(large, { "mcp-session-id": session, "mcp-protocol-version": protocol }),
    );
    yield* Deferred.await(started);
    const whileRunning = yield* memoryInUse;
    yield* Deferred.succeed(finish, undefined);
    const { text } = yield* Fiber.join(call);
    return { copies: (whileRunning - before) / characters, answer: text };
  }).pipe(Effect.scoped);
