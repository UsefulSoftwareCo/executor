import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { AppId, AppSlug, VersionId } from "@executor-js/sdk/core";
import { Deferred, Effect, Fiber } from "effect";
import { HttpEffect } from "effect/http";
import { defaultMcpLimits, makeMcp, type McpBackend } from "../src/index.ts";

setFlagsFromString("--expose-gc");
const runCollector = runInNewContext("gc") as () => void;
const heldBytes = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve))).pipe(
  Effect.map(() => {
    runCollector();
    const { heapUsed, external } = process.memoryUsage();
    return heapUsed + external;
  }),
);

const app = (slug: string) => ({
  id: `app_${slug}` as AppId,
  slug: slug as AppSlug,
  name: slug,
  activeVersion: `dpl_${slug}` as VersionId,
});
const large = app("large");
const slow = app("slow");
const document = "---\nname: guide\ndescription: A guide.\n---\n";
const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

export const listWhileOneAppIsSlow = (input: { readonly files: number; readonly chars: number }) =>
  Effect.gen(function* () {
    const loaded = yield* Deferred.make<void>();
    const answer = yield* Deferred.make<void>();
    const unused = Effect.die("not used by this test");
    const bundle = (from: typeof large, files: ReadonlyArray<{ path: string; content: string }>) =>
      ({
        revision: "0".repeat(64),
        app: from,
        version: from.activeVersion,
        skills: [
          {
            name: "guide",
            description: "A guide.",
            files: [{ path: "SKILL.md", content: document }, ...files],
          },
        ],
      }) as never;
    const text = (index: number) =>
      Buffer.from(`${index}…`.padEnd(input.chars, "text ")).toString("utf8");
    const backend = {
      listApps: () => Effect.succeed([large, slow]),
      listAccounts: () => Effect.succeed({}),
      bundleSkills: ({ app }: { readonly app: AppId }) =>
        app === slow.id
          ? Effect.as(Deferred.await(answer), bundle(slow, []))
          : Effect.sync(() =>
              bundle(
                large,
                Array.from({ length: input.files }, (_, index) => ({
                  path: `text-${index}.md`,
                  content: text(index),
                })),
              ),
            ).pipe(Effect.tap(() => Deferred.succeed(loaded, undefined))),
      authorizeElicitation: () => Effect.void,
      findEventSubscription: () => Effect.succeed(null),
      listSkills: () => unused,
      readSkill: () => unused,
      openSkill: () => unused,
      listTools: () => unused,
      searchableTools: () => unused,
      searchTools: () => unused,
      callTool: () => unused,
      resumeInvocation: () => unused,
      subscribeEvent: () => unused,
      unsubscribeEvent: () => unused,
    } as unknown as McpBackend<Error>;
    const host = yield* makeMcp({
      backend,
      caller: Effect.succeed("caller"),
      mode: Effect.succeed("model"),
      instructions: "# Executor",
      limits: defaultMcpLimits,
      annotateSkillRead: () => Effect.void,
    });
    const list = Effect.promise(() =>
      HttpEffect.toWebHandler(host.http)(
        new Request("http://mcp.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "skills/list",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "skills/list",
            params: { _meta: meta },
          }),
        }),
      ).then((response) => response.text()),
    );
    const before = yield* heldBytes;
    const listing = yield* Effect.forkChild(list);
    yield* Deferred.await(loaded);
    let held = Number.POSITIVE_INFINITY;
    for (const _attempt of Array.from({ length: 40 }))
      held = Math.min(held, (yield* heldBytes) - before);
    yield* Deferred.succeed(answer, undefined);
    const reply = yield* Fiber.join(listing);
    return { held, listed: reply.match(/"digest"/g)?.length ?? 0 };
  }).pipe(Effect.scoped);
