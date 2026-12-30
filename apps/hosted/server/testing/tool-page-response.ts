import { ToolPage } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import { toolPageResponse } from "../src/implementation/tool-page-response.ts";

export const answeredPage = (tools: number, words: number) =>
  Effect.gen(function* () {
    const page = yield* Schema.decodeUnknownEffect(ToolPage)({
      version: "dpl_one",
      accounts: { app: {}, user: {} },
      routers: [],
      items: Array.from({ length: tools }, (_, index) => ({
        app: "app_one",
        version: "dpl_one",
        name: `tool_${index}`,
        description: "wörd ".repeat(words),
        inputSchema: { type: "object" },
      })),
      ...(tools > 0 ? { next: `tool_${tools - 1}` } : {}),
    });
    const response = HttpServerResponse.toWeb(yield* toolPageResponse(page));
    const text = yield* Effect.promise(() => response.text());
    return {
      text,
      whole: JSON.stringify(yield* Schema.encodeEffect(ToolPage)(page)),
      status: response.status,
      contentType: response.headers.get("content-type"),
      contentLength: response.headers.get("content-length"),
      bytes: new TextEncoder().encode(text).byteLength,
    };
  });
