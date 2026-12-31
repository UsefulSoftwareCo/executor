import { type ListingUse, ToolPage, withListingUse } from "@executor-js/sdk/core";
import { Effect, Schema, Scope } from "effect";
import { HttpServerResponse } from "effect/http";
import { toolPageResponse } from "../src/implementation/tool-page-response.ts";

const pageOf = (tools: number, words: number) =>
  Schema.decodeUnknownEffect(ToolPage)({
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

export const answeredPage = (tools: number, words: number) =>
  Effect.gen(function* () {
    const page = yield* pageOf(tools, words);
    const response = HttpServerResponse.toWeb(
      yield* withListingUse((room) => toolPageResponse(page, room)),
    );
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

export const slowlyReadPage = (input: { readonly parts: number; readonly leaves: boolean }) =>
  Effect.gen(function* () {
    const page = yield* pageOf(300, 1_500);
    const scope = yield* Scope.make();
    const room: Array<number> = [];
    let takes = 0;
    let ended = 0;
    const use: ListingUse = {
      scope,
      page: undefined,
      written: (bytes) =>
        Effect.sync(() => {
          room.push(bytes);
          return {
            taken: Effect.sync(() => {
              takes += 1;
            }),
            shrunk: (left) => Effect.sync(() => room.push(left)),
            sent: Effect.sync(() => {
              ended += 1;
            }),
          };
        }),
    };
    const response = HttpServerResponse.toWeb(yield* toolPageResponse(page, use));
    const reader = response.body!.getReader();
    const parts: Array<Uint8Array> = [];
    const read = Effect.promise(async () => {
      const { done, value } = await reader.read();
      if (value !== undefined) parts.push(value);
      return done;
    });
    for (let part = 0; part < input.parts; part += 1) yield* read;
    const endedBefore = ended;
    yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 2_500)));
    if (input.leaves) yield* Effect.promise(() => reader.cancel());
    else while (!(yield* read));
    const whole = JSON.stringify(yield* Schema.encodeEffect(ToolPage)(page));
    return {
      room,
      endedBefore,
      ended,
      taken: takes > 0,
      same: Buffer.concat(parts).toString("utf8") === whole,
      bytes: new TextEncoder().encode(whole).byteLength,
    };
  });
