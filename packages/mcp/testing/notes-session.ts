import type { AppId, AppSlug, ToolSearchListing, VersionId } from "@executor-js/sdk/core";
import { Effect } from "effect";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import { defaultMcpLimits, makeMcp, type McpBackend } from "../src/index.ts";
import type { McpLimits } from "../src/contracts/execute.ts";

export const version = "dpl_notes" as VersionId;
export const accounts = { app: {} };
const notes = {
  id: "app_notes" as AppId,
  slug: "notes" as AppSlug,
  name: "Notes",
  activeVersion: version,
};
const protocol = "2025-06-18";

export const notesSession = (
  answers: Pick<McpBackend<Error>, "callTool" | "resumeInvocation">,
  mode: "model" | "automatic",
  limits: Partial<McpLimits> = {},
) =>
  Effect.gen(function* () {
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
      listSkills: () => unused,
      bundleSkills: () => unused,
      readSkill: () => unused,
      authorizeElicitation: () => Effect.void,
      findEventSubscription: () => Effect.succeed(null),
      subscribeEvent: () => unused,
      unsubscribeEvent: () => unused,
      ...answers,
    };
    const host = yield* makeMcp({
      backend,
      caller: Effect.succeed("test"),
      mode: Effect.succeed(mode),
      instructions: "# Executor",
      limits: { ...defaultMcpLimits, ...limits },
      annotateSkillRead: () => Effect.void,
    });
    const send = (id: number, method: string, params: unknown, headers: Record<string, string>) =>
      Effect.gen(function* () {
        const answered = { session: "", text: "" };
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
            HttpServerRequest.fromWeb(
              new Request("http://mcp.test/mcp", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  accept: "application/json, text/event-stream",
                  ...headers,
                },
                body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
              }),
            ),
          ),
        );
        return answered;
      });
    const { session } = yield* send(
      0,
      "initialize",
      {
        protocolVersion: protocol,
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
      {},
    );
    return (name: string, args: unknown) =>
      send(
        1,
        "tools/call",
        { name, arguments: args },
        { "mcp-session-id": session, "mcp-protocol-version": protocol },
      ).pipe(Effect.map(({ text }) => text));
  });
