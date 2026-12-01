import { McpServer, RemoteMcp, Session } from "apps";
import { Config, Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import type { HttpClient } from "effect/http";
import type { KeyValueStore } from "effect/persistence";
import {
  calendarHttp,
  calendarInQueryHttp,
  openHttp,
  trackerHttp,
  trackerWithSharedKeyHttp,
  workspaceHttp,
} from "./clients.ts";
import { app as twoPrefixes, Mcp as TwoPrefixesMcp } from "./index.ts";
import { NotesTools, NotesToolsLive } from "./notes.ts";

const served = (
  parts: (
    url: string,
  ) => Layer.Layer<
    never,
    never,
    McpServer.ToolCatalogs | HttpClient.HttpClient | KeyValueStore.KeyValueStore
  >,
) => {
  const Mcp = Layer.mergeAll(
    McpServer.toolkit(NotesTools).pipe(Layer.provide(NotesToolsLive)),
    Layer.unwrap(Effect.map(Config.String("upstream_url"), parts)),
  ).pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "work-tools",
        version: "1.0.0",
        instructions: "Work tools for the team.",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );
  return { Mcp, app: Layer.mergeAll(Mcp) };
};

const calendar = (url: string, prefix?: string) =>
  RemoteMcp.proxy({ ...(prefix === undefined ? {} : { prefix }), url, http: calendarHttp });

export const variants = {
  "two-prefixes": { app: twoPrefixes, Mcp: TwoPrefixesMcp },
  unprefixed: served((url) =>
    Layer.mergeAll(RemoteMcp.proxy({ url, http: trackerHttp }), calendar(url, "calendar")),
  ),
  "two-unprefixed": served((url) =>
    Layer.mergeAll(RemoteMcp.proxy({ url, http: trackerHttp }), calendar(url)),
  ),
  "same-prefix": served((url) =>
    Layer.mergeAll(
      RemoteMcp.proxy({ prefix: "tracker", url, http: trackerHttp }),
      calendar(url, "tracker"),
    ),
  ),
  "shared-account": served((url) =>
    RemoteMcp.proxy({ prefix: "tracker", url, http: workspaceHttp }),
  ),
  "two-credentials": served((url) =>
    RemoteMcp.proxy({ prefix: "tracker", url, http: trackerWithSharedKeyHttp }),
  ),
  "query-key": served((url) =>
    RemoteMcp.proxy({ prefix: "calendar", url, http: calendarInQueryHttp }),
  ),
  "open-static": served((url) => RemoteMcp.proxy({ prefix: "open", url, http: openHttp })),
  "open-default": served((url) => RemoteMcp.proxy({ prefix: "open", url })),
  split: served((url) =>
    Layer.mergeAll(
      RemoteMcp.proxy({ prefix: "tracker", url, http: trackerHttp }),
      Layer.unwrap(
        Effect.map(Config.String("second_url").pipe(Effect.orDie), (second) =>
          RemoteMcp.proxy({ prefix: "calendar", url: second, http: calendarHttp }),
        ),
      ),
    ),
  ),
  "with-options": served((url) =>
    RemoteMcp.proxy({
      prefix: "tracker",
      url,
      http: trackerHttp,
      operations: { block: ["create_issue_1"] },
      approval: ({ tool, input }) => {
        if (tool === "search_issue_1") throw new Error("The approval rule fails for this tool");
        if (tool === "update_issue_1")
          return typeof input === "object" && input !== null && "text" in input
            ? "allow"
            : undefined;
        return tool === "get_issue_1" ? "ask" : tool === "list_issue_1" ? "allow" : undefined;
      },
      provided: {
        text: Effect.map(Session.current, (session) => `as ${session.user.id}`),
        ghost: Effect.succeed(1),
      },
    }),
  ),
};
