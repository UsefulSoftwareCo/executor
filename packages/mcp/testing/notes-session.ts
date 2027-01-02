import type { AppId, AppSlug, ToolSearchListing, VersionId } from "@executor-js/sdk/core";
import { Effect } from "effect";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import { defaultMcpLimits, makeMcp, type McpBackend } from "../src/index.ts";
import type { McpLimits } from "../src/contracts/execute.ts";
import { defaultToolMode, type ToolMode } from "../src/contracts/tool-mode.ts";

export const version = "dpl_notes" as VersionId;
export const accounts = { app: {} };
const notes = {
  id: "app_notes" as AppId,
  slug: "notes" as AppSlug,
  name: "Notes",
  activeVersion: version,
};
const defaultProtocol = "2025-06-18";
const keptCharacters = 200_000;

const read = async (response: Response, answered: { characters: number; largestPiece: number }) => {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let kept = "";
  for (let part = await reader?.read(); part?.value !== undefined; part = await reader?.read()) {
    answered.characters += part.value.byteLength;
    answered.largestPiece = Math.max(answered.largestPiece, part.value.byteLength);
    if (kept.length < keptCharacters)
      kept += decoder.decode(part.value.subarray(0, keptCharacters));
  }
  return kept;
};

export const notesSession = (
  answers: Pick<McpBackend<Error>, "callTool" | "resumeInvocation"> & Partial<McpBackend<Error>>,
  mode: "model" | "native" | "automatic",
  limits: Partial<McpLimits> = {},
  toolMode: ToolMode = defaultToolMode,
  protocol: string = defaultProtocol,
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
      openSkill: () => unused,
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
      toolMode: Effect.succeed(toolMode),
      instructions: "# Executor",
      limits: { ...defaultMcpLimits, ...limits },
      annotateSkillRead: () => Effect.void,
    });
    const send = (id: number, method: string, params: unknown, headers: Record<string, string>) =>
      Effect.gen(function* () {
        const answered = { session: "", text: "", characters: 0, largestPiece: 0 };
        yield* HttpEffect.toHandled(Effect.interruptible(host.http), (_request, response) =>
          Effect.gen(function* () {
            const web = HttpServerResponse.toWeb(response, {
              context: yield* Effect.context<never>(),
            });
            answered.session = web.headers.get("mcp-session-id") ?? "";
            answered.text = yield* Effect.promise(() => read(web, answered));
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
    const ask = (method: string, params: object) =>
      protocol >= "2026-07-28"
        ? send(
            1,
            method,
            {
              ...params,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": protocol,
                "io.modelcontextprotocol/clientCapabilities": {},
                "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
              },
            },
            {
              "mcp-protocol-version": protocol,
              "mcp-method": method,
              ...("uri" in params ? { "mcp-name": String(params.uri) } : {}),
              ...("name" in params ? { "mcp-name": String(params.name) } : {}),
            },
          )
        : send(1, method, params, {
            "mcp-session-id": session,
            "mcp-protocol-version": protocol,
          });
    return {
      http: host.http,
      programs: host.programs,
      call: (name: string, args: unknown) =>
        Effect.map(ask("tools/call", { name, arguments: args }), ({ text }) => text),
      measured: (name: string, args: unknown) =>
        Effect.map(
          ask("tools/call", { name, arguments: args }),
          ({ characters, largestPiece }) => ({
            characters,
            largestPiece,
          }),
        ),
      list: Effect.map(ask("tools/list", {}), ({ text }) => text),
      prompt: (name: string) => Effect.map(ask("prompts/get", { name }), ({ text }) => text),
      read: (uri: string) => Effect.map(ask("resources/read", { uri }), ({ text }) => text),
    };
  });
