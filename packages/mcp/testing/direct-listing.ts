import {
  AppId,
  makeExecutorStorage,
  OwnerId,
  ToolName,
  ToolSearchListing,
  VersionId,
  type AppSlug,
  type Tool,
} from "@executor-js/sdk/core";
import { Effect, Layer, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { hostCrypto } from "../../sdk/src/implementation/host-crypto.ts";
import type { RankedPage } from "../../sdk/src/implementation/tool-search-store.ts";
import { makeToolSearch } from "../../sdk/src/implementation/tool-search.ts";
import { defaultMcpLimits, makeMcp, type McpBackend, type ToolMode } from "../src/index.ts";

const app = {
  id: AppId.make("app_notes"),
  slug: "notes" as AppSlug,
  name: "Notes",
  activeVersion: VersionId.make("dpl_notes"),
};
const accounts = { app: {} };
const listing = ToolSearchListing.make("listing_notes");
const protocol = "2025-06-18";
const version = { version: app.activeVersion, accounts };

export type ListedTool = Omit<Tool, "app" | "version" | "name"> & { readonly name: string };

const Answer = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({
      tools: Schema.optionalKey(
        Schema.Array(Schema.Struct({ name: Schema.String, inputSchema: Schema.Unknown })),
      ),
      structuredContent: Schema.optionalKey(Schema.Unknown),
    }),
  }),
);
const answerIn = (text: string) =>
  Schema.decodeEffect(Answer)(
    text
      .split("\n")
      .findLast((line) => line.startsWith("data:"))
      ?.slice("data:".length) ?? text,
  );

export const notesOverStorage = (listed: ReadonlyArray<ListedTool>) =>
  Effect.gen(function* () {
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    const crypto = yield* hostCrypto;
    const items = listed.map((tool): Tool => ({
      ...tool,
      app: app.id,
      version: app.activeVersion,
      name: ToolName.make(tool.name),
    }));
    yield* makeToolSearch({ store: storage.toolSearch, crypto }).index(
      { listing, owner: OwnerId.make("owner"), app: app.id, at: 1, ...version },
      { catalog: version, items, routers: [] },
    );
    const session = (toolMode: ToolMode, options: { readonly whole?: true } = {}) =>
      Effect.gen(function* () {
        const read: Array<RankedPage> = [];
        const store = storage.toolSearch;
        const search = makeToolSearch({
          crypto,
          store: {
            ...store,
            page: (input) =>
              store
                .page(options.whole === true ? { ...input, omitOutput: false } : input)
                .pipe(Effect.tap((page) => Effect.sync(() => read.push(page)))),
          },
        });
        const unused = Effect.die("not used by this test");
        const backend: McpBackend<Error> = {
          listApps: () => Effect.succeed([app]),
          hintAppBySlug: () => Effect.succeed(app),
          listAccounts: () => Effect.succeed({}),
          listTools: () => Effect.succeed({ ...version, items, routers: [] }),
          searchableTools: () => Effect.succeed({ listing, ...version, routers: [] }),
          searchTools: search.page,
          callTool: () => unused,
          resumeInvocation: () => unused,
          listSkills: () => unused,
          bundleSkills: () => unused,
          readSkill: () => unused,
          openSkill: () => unused,
          authorizeElicitation: () => unused,
          findEventSubscription: () => unused,
          subscribeEvent: () => unused,
          unsubscribeEvent: () => unused,
        };
        const host = yield* makeMcp({
          backend,
          caller: Effect.succeed("test"),
          mode: Effect.succeed("automatic"),
          toolMode: Effect.succeed(toolMode),
          instructions: "# Executor",
          limits: defaultMcpLimits,
          annotateSkillRead: () => Effect.void,
        });
        const send = (method: string, params: unknown, headers: Record<string, string>) =>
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
                    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
                  }),
                ),
              ),
            );
            return answered;
          });
        const opened = yield* send(
          "initialize",
          {
            protocolVersion: protocol,
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
          {},
        );
        const ask = (method: string, params: unknown) =>
          Effect.map(
            send(method, params, {
              "mcp-session-id": opened.session,
              "mcp-protocol-version": protocol,
            }),
            ({ text }) => text,
          );
        return {
          read,
          list: ask("tools/list", {}),
          listed: Effect.map(
            Effect.flatMap(ask("tools/list", {}), answerIn),
            ({ result }) => result.tools ?? [],
          ),
          call: (name: string, args: unknown) =>
            Effect.map(
              Effect.flatMap(ask("tools/call", { name, arguments: args }), answerIn),
              ({ result }) => result.structuredContent,
            ),
        };
      });
    return { session };
  });

export const notesStorage = Layer.mergeAll(
  pgliteLayer(),
  SecureRandom.layerWebCrypto,
  Digest.layerWebCrypto,
);
